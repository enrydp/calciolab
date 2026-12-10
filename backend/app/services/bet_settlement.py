from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import re
import unicodedata
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Bet, Match, Notification, User
from app.services.analytics import compute_bet_profit, compute_clv_pct, lookup_market_closing_line
from app.services.data_sync import (
    LEAGUES,
    _get_cache,
    _resolve_live_keys,
    _set_cache,
    _to_utc,
    request_the_odds_api_with_failover,
    resolve_odds_api_candidates,
)
from app.services.notifications import set_active_group_odds_slot

logger = logging.getLogger("calciolab.settlement")

# Mappatura ESPN Scoreboard (endpoint pubblico gratuito, nessuna API key richiesta)
ESPN_LEAGUES: dict[str, list[str]] = {
    "SA": ["ita.1"],
    "SB": ["ita.2"],
    "PL": ["eng.1"],
    "PD": ["esp.1"],
    "BL1": ["ger.1"],
    "FL1": ["fra.1"],
    "CL": ["uefa.champions"],
    "EL": ["uefa.europa"],
    "ECL": ["uefa.europa.conf"],
}

LEAGUE_NAME_TO_CODE: dict[str, str] = {
    "serie a": "SA",
    "serie b": "SB",
    "premier league": "PL",
    "la liga": "PD",
    "laliga": "PD",
    "primera division": "PD",
    "bundesliga": "BL1",
    "ligue 1": "FL1",
    "champions league": "CL",
    "uefa champions league": "CL",
    "europa league": "EL",
    "uefa europa league": "EL",
    "conference league": "ECL",
}

# Alias comuni ITA/ENG per abbinare nomi squadra tra fonti diverse
TEAM_ALIASES: dict[str, str] = {
    "inter milan": "inter",
    "fc internazionale": "inter",
    "fc internazionale milano": "inter",
    "internazionale": "inter",
    "ac milan": "milan",
    "as roma": "roma",
    "ss lazio": "lazio",
    "ssc napoli": "napoli",
    "juventus fc": "juventus",
    "atalanta bc": "atalanta",
    "acf fiorentina": "fiorentina",
    "bologna fc": "bologna",
    "bologna fc 1909": "bologna",
    "torino fc": "torino",
    "udinese calcio": "udinese",
    "genoa cfc": "genoa",
    "como 1907": "como",
    "cagliari calcio": "cagliari",
    "hellas verona": "verona",
    "hellas verona fc": "verona",
    "parma calcio": "parma",
    "parma calcio 1913": "parma",
    "us lecce": "lecce",
    "empoli fc": "empoli",
    "venezia fc": "venezia",
    "ac monza": "monza",
    "us sassuolo": "sassuolo",
    "us sassuolo calcio": "sassuolo",
    "pisa sc": "pisa",
    "spezia calcio": "spezia",
    "us cremonese": "cremonese",
    "palermo fc": "palermo",
    "ssc bari": "bari",
    "cesena fc": "cesena",
    "uc sampdoria": "sampdoria",
    "ss juve stabia": "juve stabia",
    "brescia calcio": "brescia",
    "bayern monaco": "bayern munich",
    "fc bayern munchen": "bayern munich",
    "fc bayern munich": "bayern munich",
    "bayern munchen": "bayern munich",
    "bayer 04 leverkusen": "bayer leverkusen",
    "eintracht francoforte": "eintracht frankfurt",
    "rb lipsia": "rb leipzig",
    "stoccarda": "stuttgart",
    "vfb stuttgart": "stuttgart",
    "borussia dortmund": "dortmund",
    "bvb": "dortmund",
    "man city": "manchester city",
    "manchester city fc": "manchester city",
    "man utd": "manchester united",
    "man united": "manchester united",
    "manchester united fc": "manchester united",
    "tottenham hotspur": "tottenham",
    "spurs": "tottenham",
    "newcastle united": "newcastle",
    "brighton hove albion": "brighton",
    "brighton and hove albion": "brighton",
    "wolverhampton wanderers": "wolves",
    "wolverhampton": "wolves",
    "nottingham forest": "nottingham forest",
    "nottm forest": "nottingham forest",
    "west ham united": "west ham",
    "aston villa fc": "aston villa",
    "arsenal fc": "arsenal",
    "chelsea fc": "chelsea",
    "liverpool fc": "liverpool",
    "fulham fc": "fulham",
    "real madrid cf": "real madrid",
    "fc barcelona": "barcelona",
    "barcellona": "barcelona",
    "atletico de madrid": "atletico madrid",
    "club atletico de madrid": "atletico madrid",
    "athletic bilbao": "athletic club",
    "athletic club bilbao": "athletic club",
    "real sociedad de futbol": "real sociedad",
    "villarreal cf": "villarreal",
    "siviglia": "sevilla",
    "sevilla fc": "sevilla",
    "paris saint germain": "psg",
    "paris saint-germain": "psg",
    "paris sg": "psg",
    "olympique marseille": "marsiglia",
    "olympique de marseille": "marsiglia",
    "olympique lyonnais": "lione",
    "olympique lyon": "lione",
}

NOISE_TOKENS = {
    "fc", "cf", "ac", "as", "ss", "sc", "us", "uc", "bc", "cfc", "ssc", "acf", "vfb", "sv",
    "calcio", "club", "sporting", "athletic", "de", "la", "el", "1909", "1907", "1913", "04",
}


def normalize_team_name(name: str) -> str:
    raw = unicodedata.normalize("NFKD", (name or "").strip().lower())
    ascii_str = "".join(ch for ch in raw if not unicodedata.combining(ch))
    cleaned = re.sub(r"[^a-z0-9\s]", " ", ascii_str)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned in TEAM_ALIASES:
        return TEAM_ALIASES[cleaned]
    tokens = [t for t in cleaned.split(" ") if t and t not in NOISE_TOKENS]
    reduced = " ".join(tokens) if tokens else cleaned
    return TEAM_ALIASES.get(reduced, reduced)


def teams_match(a: str, b: str) -> bool:
    na = normalize_team_name(a)
    nb = normalize_team_name(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    if (len(na) >= 4 and na in nb) or (len(nb) >= 4 and nb in na):
        return True
    ta = set(na.split())
    tb = set(nb.split())
    if not ta or not tb:
        return False
    inter = ta & tb
    if not inter:
        return False
    # Evita falsi positivi come "manchester city" vs "manchester united"
    if len(ta) >= 2 and len(tb) >= 2 and inter == {"manchester"}:
        return False
    if len(ta) >= 2 and len(tb) >= 2 and inter == {"real"}:
        return False
    if len(ta) >= 2 and len(tb) >= 2 and inter == {"atletico"}:
        return False
    if len(ta) >= 2 and len(tb) >= 2 and inter == {"borussia"}:
        return False
    overlap = len(inter) / min(len(ta), len(tb))
    return overlap >= 0.75 and any(len(tok) >= 4 for tok in inter)


def split_match_label(label: str) -> tuple[str, str] | None:
    text = (label or "").strip()
    if not text:
        return None
    m = re.split(r"\s+(?:-|–|—|vs\.?|v\.?)\s+", text, maxsplit=1, flags=re.IGNORECASE)
    if len(m) == 2 and m[0].strip() and m[1].strip():
        return m[0].strip(), m[1].strip()
    if "-" in text:
        parts = text.split("-", 1)
        if parts[0].strip() and parts[1].strip():
            return parts[0].strip(), parts[1].strip()
    return None


def _evaluate_single_condition(market_raw: str, selection_raw: str, hg: int, ag: int) -> str | None:
    mkt = (market_raw or "").strip().lower()
    sel = (selection_raw or "").strip().lower().replace(",", ".")
    sel_compact = re.sub(r"\s+", " ", sel).strip()
    total = hg + ag

    # 0. Multigol (Partita / Casa / Ospite: es. "MG 1-3", "Multigol 2-4", "MG Casa 1-3", "MG Ospite 1-2")
    is_mg_ctx = any(k in mkt for k in ("multigol", "multi gol", "multigoal", "mg")) or bool(
        re.search(r"\b(multigol|multi\s*gol|multigoal|mg)\b", sel_compact)
    )
    if is_mg_ctx:
        mg_side = "total"
        if any(w in sel_compact or w in mkt for w in ("casa", "home", "sq1", "squadra 1")):
            mg_side = "home"
        elif any(w in sel_compact or w in mkt for w in ("ospite", "trasferta", "away", "sq2", "squadra 2")):
            mg_side = "away"
        val_goals = hg if mg_side == "home" else (ag if mg_side == "away" else total)
        mg_range = re.search(r"(\d+)\s*[-/–]\s*(\d+)", sel_compact)
        if mg_range:
            lo, hi = int(mg_range.group(1)), int(mg_range.group(2))
            if lo <= hi:
                return "WON" if (lo <= val_goals <= hi) else "LOST"
        mg_plus = re.search(r"(\d+)\s*\+", sel_compact)
        if mg_plus:
            lo = int(mg_plus.group(1))
            return "WON" if val_goals >= lo else "LOST"

    # 1. Risultato esatto (es. "2-1", "0:0")
    exact_m = re.fullmatch(r"(\d+)\s*[-:]\s*(\d+)", sel_compact)
    if exact_m:
        eh, ea = int(exact_m.group(1)), int(exact_m.group(2))
        return "WON" if (hg == eh and ag == ea) else "LOST"

    # 2. Draw No Bet (DNB 1 / DNB 2 / rimborso pareggio)
    if "dnb" in mkt or "draw no bet" in mkt or "rimborso" in mkt or sel_compact.startswith("dnb"):
        tok = sel_compact.replace("dnb", "").strip()
        if tok in ("1", "casa", "home"):
            if hg > ag:
                return "WON"
            return "VOID" if hg == ag else "LOST"
        if tok in ("2", "trasferta", "away"):
            if ag > hg:
                return "WON"
            return "VOID" if hg == ag else "LOST"

    # 3. Over / Under (qualsiasi linea X.5 o intera)
    ou_m = re.search(r"\b(over|under|o|u)\s*(\d+(?:\.\d+)?)\b", sel_compact)
    if ou_m and (ou_m.group(1) in ("over", "under") or "ou" in mkt or "over" in mkt or "under" in mkt):
        kind = ou_m.group(1)
        line = float(ou_m.group(2))
        if kind in ("over", "o"):
            if total > line:
                return "WON"
            return "VOID" if total == line else "LOST"
        else:
            if total < line:
                return "WON"
            return "VOID" if total == line else "LOST"

    # 4. BTTS / Gol / NoGol
    if sel_compact in ("gol", "goal", "gg", "btts yes", "si", "sì", "yes") or (
        ("btts" in mkt or "gol" in mkt) and sel_compact in ("gol", "gg", "si", "yes")
    ):
        return "WON" if (hg > 0 and ag > 0) else "LOST"
    if sel_compact in ("nogol", "no gol", "no goal", "nogoal", "ng", "btts no", "no") or (
        ("btts" in mkt or "gol" in mkt) and sel_compact in ("nogol", "ng", "no")
    ):
        return "WON" if (hg == 0 or ag == 0) else "LOST"

    # 5. Doppia Chance (1X, X2, 12)
    dc_clean = sel_compact.replace(" ", "").upper()
    if dc_clean in ("1X", "X1"):
        return "WON" if hg >= ag else "LOST"
    if dc_clean in ("X2", "2X"):
        return "WON" if ag >= hg else "LOST"
    if dc_clean in ("12", "21"):
        return "WON" if hg != ag else "LOST"

    # 6. 1X2 standard
    if dc_clean == "1" or sel_compact in ("casa", "home"):
        return "WON" if hg > ag else "LOST"
    if dc_clean == "X" or sel_compact in ("pareggio", "draw"):
        return "WON" if hg == ag else "LOST"
    if dc_clean == "2" or sel_compact in ("trasferta", "away"):
        return "WON" if ag > hg else "LOST"

    return None


def evaluate_bet_outcome(market: str, selection: str, home_goals: int, away_goals: int) -> str | None:
    """
    Valuta automaticamente l'esito di una giocata dato il risultato finale dei 90 minuti.
    Supporta 1X2, Doppia Chance, Over/Under (qualsiasi linea), Gol/NoGol, DNB,
    Risultato Esatto e Combo con '+' o '&' (es. '1 + Over 1.5', '1X + Gol').
    Restituisce 'WON', 'LOST', 'VOID' oppure None se il mercato non è valutabile in automatico.
    """
    sel_str = (selection or "").strip()
    if not sel_str:
        return None

    # Supporto combo (es. "1 + Over 1.5", "1X & Gol")
    if "+" in sel_str or "&" in sel_str:
        parts = [p.strip() for p in re.split(r"[+&]", sel_str) if p.strip()]
        if len(parts) >= 2:
            sub_results = [_evaluate_single_condition(market, p, home_goals, away_goals) for p in parts]
            if any(r is None for r in sub_results):
                return None
            if any(r == "LOST" for r in sub_results):
                return "LOST"
            if all(r == "WON" for r in sub_results):
                return "WON"
            return "VOID"

    return _evaluate_single_condition(market, sel_str, home_goals, away_goals)


def _league_code_for_bet(bet: Bet) -> str | None:
    ln = (bet.league_name or "").strip().lower()
    if ln in LEAGUE_NAME_TO_CODE:
        return LEAGUE_NAME_TO_CODE[ln]
    for name_key, code in LEAGUE_NAME_TO_CODE.items():
        if name_key in ln:
            return code
    return None


async def _fetch_scores_football_data(
    client: httpx.AsyncClient,
    fd_key: str,
    league_codes: set[str],
    date_from: str,
    date_to: str,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    headers = {"X-Auth-Token": fd_key}
    fd_supported = {lg["code"]: lg["fd_code"] for lg in LEAGUES if lg["code"] not in ("SB", "EL")}
    for code in sorted(league_codes):
        fd_code = fd_supported.get(code)
        if not fd_code:
            continue
        url = f"https://api.football-data.org/v4/competitions/{fd_code}/matches"
        try:
            resp = await client.get(
                url,
                headers=headers,
                params={"status": "FINISHED", "dateFrom": date_from, "dateTo": date_to},
            )
            if resp.status_code != 200:
                continue
            for m in resp.json().get("matches", []):
                ft = (m.get("score") or {}).get("fullTime") or {}
                hg = ft.get("home")
                ag = ft.get("away")
                if hg is None or ag is None:
                    continue
                home_t = (m.get("homeTeam") or {}).get("shortName") or (m.get("homeTeam") or {}).get("name") or ""
                away_t = (m.get("awayTeam") or {}).get("shortName") or (m.get("awayTeam") or {}).get("name") or ""
                home_full = (m.get("homeTeam") or {}).get("name") or home_t
                away_full = (m.get("awayTeam") or {}).get("name") or away_t
                utc_date = m.get("utcDate")
                try:
                    dt = datetime.fromisoformat(utc_date.replace("Z", "+00:00")) if utc_date else None
                except Exception:
                    dt = None
                out.append({
                    "league_code": code,
                    "home_team": home_full,
                    "home_short": home_t,
                    "away_team": away_full,
                    "away_short": away_t,
                    "home_score": int(hg),
                    "away_score": int(ag),
                    "commence_time": dt,
                    "source": "football-data.org",
                })
        except Exception as exc:
            logger.debug("football-data scores %s errore: %s", code, exc)
    return out


async def _fetch_scores_api_football(
    client: httpx.AsyncClient,
    apif_key: str,
    league_codes: set[str],
    now: datetime,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    headers = {"x-apisports-key": apif_key}
    season_year = now.year if now.month >= 7 else now.year - 1
    apif_map = {lg["code"]: lg["apif_id"] for lg in LEAGUES}
    for code in sorted(league_codes):
        lid = apif_map.get(code)
        if not lid:
            continue
        try:
            resp = await client.get(
                "https://v3.football.api-sports.io/fixtures",
                headers=headers,
                params={"league": lid, "season": season_year, "last": 25},
            )
            if resp.status_code != 200:
                continue
            for item in resp.json().get("response", []):
                st_short = ((item.get("fixture") or {}).get("status") or {}).get("short", "")
                if st_short not in ("FT", "AET", "PEN"):
                    continue
                # Per i bookmaker ADM fa fede il punteggio dei 90' regolamentari (fulltime)
                ft = (item.get("score") or {}).get("fulltime") or {}
                hg = ft.get("home")
                ag = ft.get("away")
                if hg is None or ag is None:
                    goals = item.get("goals") or {}
                    hg, ag = goals.get("home"), goals.get("away")
                if hg is None or ag is None:
                    continue
                teams = item.get("teams") or {}
                home_t = (teams.get("home") or {}).get("name") or ""
                away_t = (teams.get("away") or {}).get("name") or ""
                dt_raw = (item.get("fixture") or {}).get("date")
                try:
                    dt = datetime.fromisoformat(dt_raw.replace("Z", "+00:00")) if dt_raw else None
                except Exception:
                    dt = None
                out.append({
                    "league_code": code,
                    "home_team": home_t,
                    "home_short": home_t,
                    "away_team": away_t,
                    "away_short": away_t,
                    "home_score": int(hg),
                    "away_score": int(ag),
                    "commence_time": dt,
                    "source": "api-football",
                })
        except Exception as exc:
            logger.debug("api-football scores %s errore: %s", code, exc)
    return out


async def _fetch_scores_the_odds_api(
    client: httpx.AsyncClient,
    candidates: list[tuple[int | None, str]],
    league_codes: set[str],
    is_personal: bool = False,
) -> tuple[list[dict[str, Any]], int | None]:
    out: list[dict[str, Any]] = []
    odds_map = {lg["code"]: lg["odds_sport"] for lg in LEAGUES}
    exhausted_slots: set[int] = set()
    recommended_slot: int | None = None

    for code in sorted(league_codes):
        sport = odds_map.get(code)
        if not sport:
            continue
        if not is_personal and all(s in exhausted_slots for s, _ in candidates if s is not None):
            break
        url = f"https://api.the-odds-api.com/v4/sports/{sport}/scores/"
        try:
            resp, _used_slot, _rem, _used, rec_slot = await request_the_odds_api_with_failover(
                client,
                url,
                {"daysFrom": 3},
                candidates,
                exhausted_slots,
                is_personal=is_personal,
            )
            if rec_slot is not None:
                recommended_slot = rec_slot
            if resp is None or resp.status_code != 200:
                continue
            for ev in resp.json():
                if not ev.get("completed"):
                    continue
                home_t = ev.get("home_team") or ""
                away_t = ev.get("away_team") or ""
                scores = ev.get("scores") or []
                hg = None
                ag = None
                for sc in scores:
                    sname = sc.get("name", "")
                    sval = sc.get("score")
                    if sval is None:
                        continue
                    try:
                        iv = int(sval)
                    except Exception:
                        continue
                    if sname == home_t:
                        hg = iv
                    elif sname == away_t:
                        ag = iv
                if hg is None or ag is None:
                    continue
                dt_raw = ev.get("commence_time")
                try:
                    dt = datetime.fromisoformat(dt_raw.replace("Z", "+00:00")) if dt_raw else None
                except Exception:
                    dt = None
                out.append({
                    "league_code": code,
                    "external_id": f"oddsapi_{ev.get('id', '')}",
                    "home_team": home_t,
                    "home_short": home_t,
                    "away_team": away_t,
                    "away_short": away_t,
                    "home_score": hg,
                    "away_score": ag,
                    "commence_time": dt,
                    "source": "The Odds API",
                })
        except Exception as exc:
            logger.debug("the-odds-api scores %s errore: %s", code, exc)
    return out, recommended_slot


async def _fetch_scores_espn_public(
    client: httpx.AsyncClient,
    league_codes: set[str],
    start_dt: datetime,
    end_dt: datetime,
) -> list[dict[str, Any]]:
    """Fallback pubblico gratuito senza API Key via ESPN Soccer Scoreboard."""
    out: list[dict[str, Any]] = []
    date_range = f"{start_dt.strftime('%Y%m%d')}-{end_dt.strftime('%Y%m%d')}"
    slugs_to_query: list[tuple[str, str]] = []
    seen_slugs: set[str] = set()
    for code in sorted(league_codes):
        for slug in ESPN_LEAGUES.get(code, []):
            if slug not in seen_slugs:
                seen_slugs.add(slug)
                slugs_to_query.append((code, slug))

    for code, slug in slugs_to_query:
        url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/scoreboard"
        try:
            resp = await client.get(url, params={"dates": date_range, "limit": 100})
            if resp.status_code != 200:
                continue
            for ev in resp.json().get("events", []):
                comps = ev.get("competitions") or []
                if not comps:
                    continue
                comp = comps[0]
                st_type = (comp.get("status") or {}).get("type") or {}
                if not st_type.get("completed"):
                    continue
                st_name = (st_type.get("name") or "").upper()
                if any(bad in st_name for bad in ("POSTPONED", "CANCELED", "CANCELLED", "ABANDONED")):
                    continue
                home_c = next((c for c in comp.get("competitors", []) if c.get("homeAway") == "home"), None)
                away_c = next((c for c in comp.get("competitors", []) if c.get("homeAway") == "away"), None)
                if not home_c or not away_c:
                    continue
                try:
                    hg = int(home_c.get("score"))
                    ag = int(away_c.get("score"))
                except Exception:
                    continue
                h_team = (home_c.get("team") or {}).get("displayName") or ""
                h_short = (home_c.get("team") or {}).get("shortDisplayName") or h_team
                a_team = (away_c.get("team") or {}).get("displayName") or ""
                a_short = (away_c.get("team") or {}).get("shortDisplayName") or a_team
                dt_raw = ev.get("date")
                try:
                    dt = datetime.fromisoformat(dt_raw.replace("Z", "+00:00")) if dt_raw else None
                except Exception:
                    dt = None
                out.append({
                    "league_code": code,
                    "home_team": h_team,
                    "home_short": h_short,
                    "away_team": a_team,
                    "away_short": a_short,
                    "home_score": hg,
                    "away_score": ag,
                    "commence_time": dt,
                    "source": "ESPN",
                })
        except Exception as exc:
            logger.debug("ESPN scores %s errore: %s", slug, exc)
    return out


def _find_matching_score(
    home_team: str,
    away_team: str,
    commence_time: datetime | None,
    results: list[dict[str, Any]],
    external_id: str | None = None,
) -> dict[str, Any] | None:
    if external_id:
        for r in results:
            if r.get("external_id") and r["external_id"] == external_id:
                return r

    best: dict[str, Any] | None = None
    best_diff = float("inf")
    c_utc = _to_utc(commence_time) if commence_time is not None else None

    for r in results:
        h_ok = teams_match(home_team, r["home_team"]) or teams_match(home_team, r.get("home_short", ""))
        a_ok = teams_match(away_team, r["away_team"]) or teams_match(away_team, r.get("away_short", ""))
        if not (h_ok and a_ok):
            continue
        r_dt = r.get("commence_time")
        if c_utc is not None and r_dt is not None:
            diff_hours = abs((_to_utc(r_dt) - c_utc).total_seconds()) / 3600.0
            if diff_hours > 72.0:
                continue
            if diff_hours < best_diff:
                best_diff = diff_hours
                best = r
        else:
            if best is None:
                best = r
    return best


async def auto_settle_pending_bets(
    db: Session,
    user: User | None = None,
    scope: str = "user",
) -> dict[str, Any]:
    """
    Controlla automaticamente i risultati finali reali per le giocate PENDING
    e aggiorna status (WON/LOST/VOID), profit, settled_at e punteggio sui Match in DB.
    """
    now = datetime.now(timezone.utc)
    q = db.query(Bet).filter(Bet.status == "PENDING")
    if scope == "user" and user is not None:
        q = q.filter(Bet.user_id == user.id)
    pending_bets = q.order_by(Bet.created_at.desc()).all()

    if not pending_bets:
        return {
            "checked_count": 0,
            "settled_count": 0,
            "pending_remaining": 0,
            "sources_used": [],
            "settled_bets": [],
            "unmatched": [],
            "message": "Non ci sono giocate in attesa (PENDING) da verificare.",
        }

    # Identifica quali giocate hanno partite potenzialmente già concluse (inizio >= 95 min fa, o senza data)
    cutoff = now - timedelta(minutes=95)
    eligible_bets: list[Bet] = []
    unmatched: list[dict[str, Any]] = []
    linked_matches: dict[int, Match] = {}

    match_ids = {b.match_id for b in pending_bets if b.match_id}
    if match_ids:
        for m in db.query(Match).filter(Match.id.in_(match_ids)).all():
            linked_matches[m.id] = m

    leagues_needed: set[str] = set()
    earliest_dt = now - timedelta(days=7)

    for b in pending_bets:
        m = linked_matches.get(b.match_id) if b.match_id else None
        eff_commence = b.commence_time or (m.commence_time if m else None)
        already_scored = bool(m and m.home_score is not None and m.away_score is not None and (m.status or "").upper() == "FINISHED")
        if eff_commence is not None and not already_scored:
            if _to_utc(eff_commence) > cutoff:
                unmatched.append({
                    "bet_id": b.id,
                    "match_label": b.match_label,
                    "reason": "Partita non ancora terminata",
                })
                continue
            if _to_utc(eff_commence) < earliest_dt:
                earliest_dt = max(now - timedelta(days=21), _to_utc(eff_commence) - timedelta(days=1))

        eligible_bets.append(b)
        code = (m.league_code if m and m.league_code else None) or _league_code_for_bet(b)
        if code:
            leagues_needed.add(code)

    if not eligible_bets:
        return {
            "checked_count": 0,
            "settled_count": 0,
            "pending_remaining": len(pending_bets),
            "sources_used": [],
            "settled_bets": [],
            "unmatched": unmatched,
            "message": f"Tutte le {len(pending_bets)} giocate in attesa riguardano partite non ancora concluse.",
        }

    # Se non siamo riusciti a mappare alcun campionato specifico, controlla i campionati principali
    if not leagues_needed:
        leagues_needed = {"SA", "SB", "PL", "PD", "BL1", "CL", "EL"}

    # Raccogli risultati dalle fonti reali (solo per le giocate non già risolte in DB)
    needs_remote = any(
        not (
            b.match_id
            and b.match_id in linked_matches
            and linked_matches[b.match_id].home_score is not None
            and linked_matches[b.match_id].away_score is not None
            and (linked_matches[b.match_id].status or "").upper() == "FINISHED"
        )
        for b in eligible_bets
    )

    remote_results: list[dict[str, Any]] = []
    sources_used: list[str] = []

    if needs_remote:
        odds_candidates, odds_is_personal = resolve_odds_api_candidates(user)
        _, fd_key, apif_key = _resolve_live_keys(user)
        date_from = earliest_dt.strftime("%Y-%m-%d")
        date_to = (now + timedelta(days=1)).strftime("%Y-%m-%d")
        async with httpx.AsyncClient(timeout=14.0) as client:
            if fd_key:
                fd_res = await _fetch_scores_football_data(client, fd_key, leagues_needed, date_from, date_to)
                if fd_res:
                    remote_results.extend(fd_res)
                    sources_used.append("football-data.org")
            if apif_key:
                af_res = await _fetch_scores_api_football(client, apif_key, leagues_needed, now)
                if af_res:
                    remote_results.extend(af_res)
                    sources_used.append("api-football")
            # Fallback pubblico gratuito ESPN (copre tutti i campionati inclusa Serie B senza API key)
            espn_res = await _fetch_scores_espn_public(client, leagues_needed, earliest_dt, now + timedelta(days=1))
            if espn_res:
                remote_results.extend(espn_res)
                sources_used.append("ESPN")
            # Interroga The Odds API scores solo se restano giocate ancora senza risultato (risparmia crediti)
            if odds_candidates:
                still_missing = False
                for b in eligible_bets:
                    m = linked_matches.get(b.match_id) if b.match_id else None
                    if m and m.home_score is not None and m.away_score is not None and (m.status or "").upper() == "FINISHED":
                        continue
                    teams = (m.home_team, m.away_team) if m else split_match_label(b.match_label)
                    if not teams:
                        continue
                    ext_id = m.external_id if m else None
                    c_dt = b.commence_time or (m.commence_time if m else None)
                    if not _find_matching_score(teams[0], teams[1], c_dt, remote_results, external_id=ext_id):
                        still_missing = True
                        break
                if still_missing:
                    cooldown_min = max(15, int(settings.ODDS_SCORES_COOLDOWN_MINUTES))
                    eligible_score_leagues = {
                        code for code in leagues_needed if not _get_cache(db, f"the_odds_api_scores_{code}")
                    }
                    if eligible_score_leagues:
                        od_res, rec_slot = await _fetch_scores_the_odds_api(
                            client, odds_candidates, eligible_score_leagues, is_personal=odds_is_personal
                        )
                        for code in eligible_score_leagues:
                            _set_cache(
                                db,
                                f"the_odds_api_scores_{code}",
                                "the_odds_api_scores",
                                {"checked": True},
                                ttl_minutes=cooldown_min,
                            )
                        if not odds_is_personal and rec_slot is not None:
                            set_active_group_odds_slot(db, rec_slot)
                        if od_res:
                            remote_results.extend(od_res)
                            sources_used.append("The Odds API")

    settled_bets: list[dict[str, Any]] = []

    for b in eligible_bets:
        m = linked_matches.get(b.match_id) if b.match_id else None
        hg: int | None = None
        ag: int | None = None
        src_name = ""

        if m and m.home_score is not None and m.away_score is not None and (m.status or "").upper() == "FINISHED":
            hg, ag = int(m.home_score), int(m.away_score)
            src_name = "DB Calcio Lab"
        else:
            if m:
                h_name, a_name = m.home_team, m.away_team
                ext_id = m.external_id
                c_dt = b.commence_time or m.commence_time
            else:
                parsed_teams = split_match_label(b.match_label)
                if not parsed_teams:
                    unmatched.append({
                        "bet_id": b.id,
                        "match_label": b.match_label,
                        "reason": "Formato nome partita non riconoscibile (usa 'Casa - Trasferta')",
                    })
                    continue
                h_name, a_name = parsed_teams
                ext_id = None
                c_dt = b.commence_time

            found = _find_matching_score(h_name, a_name, c_dt, remote_results, external_id=ext_id)
            if not found:
                unmatched.append({
                    "bet_id": b.id,
                    "match_label": b.match_label,
                    "reason": "Risultato finale non ancora disponibile dalle fonti online",
                })
                continue

            hg = int(found["home_score"])
            ag = int(found["away_score"])
            src_name = found["source"]

            # Salva il punteggio anche sulla partita collegata in DB
            if m is not None:
                m.home_score = hg
                m.away_score = ag
                m.status = "FINISHED"
                m.updated_at = now

        outcome = evaluate_bet_outcome(b.market, b.selection, hg, ag)
        if outcome is None:
            unmatched.append({
                "bet_id": b.id,
                "match_label": b.match_label,
                "reason": f"Risultato trovato ({hg}-{ag}), ma mercato '{b.market} {b.selection}' richiede conferma manuale",
            })
            continue

        # Aggiorna closing line se mancante
        if b.closing_odds is None and b.match_id:
            mkt_close, mkt_fair = lookup_market_closing_line(db, b.match_id, b.market, b.selection)
            if mkt_close is not None:
                b.closing_odds = mkt_close
                b.closing_fair_odds = mkt_fair
        fair, clv = compute_clv_pct(b.odds, b.closing_odds, b.closing_fair_odds)
        b.closing_fair_odds = fair
        b.clv_pct = clv

        b.status = outcome
        b.profit = compute_bet_profit(outcome, b.odds, b.stake)
        b.settled_at = now
        auto_tag = f"[Esito auto: {hg}-{ag} • {src_name}]"
        if b.notes:
            if "[Esito auto:" not in b.notes:
                b.notes = f"{b.notes} {auto_tag}"[:500]
        else:
            b.notes = auto_tag

        # Notifica in-app all'utente
        esito_it = "VINTA" if outcome == "WON" else ("PERSA" if outcome == "LOST" else "RIMBORSATA")
        db.add(
            Notification(
                user_id=b.user_id,
                kind="BET_SETTLED",
                title=f"Giocata {esito_it}: {b.match_label} ({hg}-{ag})",
                message=(
                    f"{b.market} {b.selection} @ {b.odds:.2f} — Risultato finale {hg}-{ag} ({src_name}). "
                    f"Profitto: {b.profit:+.2f}€."
                ),
                match_id=b.match_id,
            )
        )

        settled_bets.append({
            "bet_id": b.id,
            "match_label": b.match_label,
            "score": f"{hg}-{ag}",
            "market": b.market,
            "selection": b.selection,
            "status": outcome,
            "profit": b.profit,
            "source": src_name,
        })

    if settled_bets or any(
        m.home_score is not None for m in linked_matches.values()
    ):
        db.commit()
        try:
            from app.services.ai_performance import settle_pending_ai_picks
            settle_pending_ai_picks(db)
        except Exception as ai_exc:
            logger.debug("Settlement AI picks collegato saltato: %s", ai_exc)

    pending_remaining = len(pending_bets) - len(settled_bets)
    if settled_bets:
        won_c = sum(1 for s in settled_bets if s["status"] == "WON")
        lost_c = sum(1 for s in settled_bets if s["status"] == "LOST")
        void_c = sum(1 for s in settled_bets if s["status"] == "VOID")
        parts_txt = []
        if won_c:
            parts_txt.append(f"{won_c} {'vinta' if won_c == 1 else 'vinte'}")
        if lost_c:
            parts_txt.append(f"{lost_c} {'persa' if lost_c == 1 else 'perse'}")
        if void_c:
            parts_txt.append(f"{void_c} {'rimborsata' if void_c == 1 else 'rimborsate'}")
        src_txt = f" • Fonti: {', '.join(sources_used)}" if sources_used else ""
        msg = f"Aggiornate automaticamente {len(settled_bets)} giocate ({', '.join(parts_txt)}){src_txt}."
    else:
        src_txt = f" (fonti consultate: {', '.join(sources_used)})" if sources_used else ""
        msg = f"Verificate {len(eligible_bets)} giocate: nessun nuovo risultato finale disponibile al momento{src_txt}."

    return {
        "checked_count": len(eligible_bets),
        "settled_count": len(settled_bets),
        "pending_remaining": pending_remaining,
        "sources_used": sources_used,
        "settled_bets": settled_bets,
        "unmatched": unmatched,
        "message": msg,
    }
