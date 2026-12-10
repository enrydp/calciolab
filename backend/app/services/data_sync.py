from __future__ import annotations
import asyncio
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import Any
from zoneinfo import ZoneInfo
import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import ApiCache, HistoricalMatch, Match, OddsSnapshot, TeamStats, User
from app.services.notifications import set_active_group_odds_slot
from app.services.poisson import (
    compute_expected_goals,
    compute_market_consensus,
    derive_multigol_market_from_totals,
    evaluate_value_bets,
    get_league_dixon_coles_rho,
    poisson_match_probabilities,
)

# Priorità bookmaker per catturare sempre i riferimenti sharp (Pinnacle/Betfair) + ADM/EU principali
_BOOKMAKER_PRIORITY_ORDER: tuple[str, ...] = (
    "pinnacle",
    "betfair_ex_eu",
    "betfair",
    "matchbook",
    "marathonbet",
    "bet365",
    "snai",
    "sisal",
    "eurobet",
    "lottomatica",
    "goldbet",
    "williamhill",
    "unibet_eu",
    "unibet",
    "betclic",
    "onexbet",
    "1xbet",
)


def _select_prioritized_bookmakers(bookmakers: list[dict[str, Any]], max_count: int = 10) -> list[dict[str, Any]]:
    """Ordina i bookmaker dando massima priorità agli sharp (Pinnacle, Betfair) e ai principali ADM/EU."""
    if not bookmakers:
        return []

    def _prio(bm: dict[str, Any]) -> tuple[int, str]:
        key = str(bm.get("key") or "").strip().lower()
        title = str(bm.get("title") or "").strip().lower()
        for idx, hint in enumerate(_BOOKMAKER_PRIORITY_ORDER):
            if hint == key or hint in key or hint in title:
                return idx, title
        return len(_BOOKMAKER_PRIORITY_ORDER), title

    return sorted(bookmakers, key=_prio)[:max_count]

logger = logging.getLogger("calciolab.sync")


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_effective_match_status(match: Match, now: datetime | None = None) -> str:
    now_utc = now or datetime.now(timezone.utc)
    if (match.status or "").upper() == "FINISHED":
        return "FINISHED"
    commence_utc = _to_utc(match.commence_time)
    if commence_utc <= now_utc - timedelta(hours=2):
        return "FINISHED"
    if commence_utc <= now_utc:
        return "LIVE"
    return "SCHEDULED"


def is_match_played_or_started(match: Match, now: datetime | None = None) -> bool:
    return compute_effective_match_status(match, now=now) != "SCHEDULED"

# Mappatura campionati supportati tra The Odds API e football-data.org
LEAGUES = [
    {"code": "SA", "name": "Serie A", "odds_sport": "soccer_italy_serie_a", "fd_code": "SA", "apif_id": 135},
    {"code": "SB", "name": "Serie B", "odds_sport": "soccer_italy_serie_b", "fd_code": "SB", "apif_id": 136},
    {"code": "PL", "name": "Premier League", "odds_sport": "soccer_epl", "fd_code": "PL", "apif_id": 39},
    {"code": "PD", "name": "La Liga", "odds_sport": "soccer_spain_la_liga", "fd_code": "PD", "apif_id": 140},
    {"code": "BL1", "name": "Bundesliga", "odds_sport": "soccer_germany_bundesliga", "fd_code": "BL1", "apif_id": 78},
    {"code": "CL", "name": "Champions League", "odds_sport": "soccer_uefa_champs_league", "fd_code": "CL", "apif_id": 2},
    {"code": "EL", "name": "Europa League", "odds_sport": "soccer_uefa_europa_league", "fd_code": "EL", "apif_id": 3},
]


def _get_cache(db: Session, key: str) -> ApiCache | None:
    row = db.query(ApiCache).filter(ApiCache.cache_key == key).first()
    if not row:
        return None
    exp = row.expires_at
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if exp > datetime.now(timezone.utc):
        return row
    return None


def _set_cache(
    db: Session,
    key: str,
    source: str,
    payload: Any,
    ttl_minutes: int | None = None,
    requests_remaining: int | None = None,
    requests_used: int | None = None,
) -> ApiCache:
    now = datetime.now(timezone.utc)
    ttl = ttl_minutes if ttl_minutes is not None else settings.SYNC_INTERVAL_MINUTES
    expires = now + timedelta(minutes=ttl)
    row = db.query(ApiCache).filter(ApiCache.cache_key == key).first()
    text = json.dumps(payload, default=str)
    if row:
        row.source = source
        row.payload_json = text
        row.fetched_at = now
        row.expires_at = expires
        if requests_remaining is not None:
            row.requests_remaining = requests_remaining
        if requests_used is not None:
            row.requests_used = requests_used
    else:
        row = ApiCache(
            cache_key=key,
            source=source,
            payload_json=text,
            fetched_at=now,
            expires_at=expires,
            requests_remaining=requests_remaining,
            requests_used=requests_used,
        )
        db.add(row)
    db.commit()
    return row


def resolve_odds_api_candidates(user: User | None = None) -> tuple[list[tuple[int | None, str]], bool]:
    """
    Restituisce (candidates, is_personal) per The Odds API:
    - se l'utente ha una chiave personale, usa SOLO quella [(None, key)], True
    - altrimenti usa le chiavi configurate del gruppo [(slot, key), ...] ordinate dallo slot attivo, False
    """
    personal_key = (getattr(user, "the_odds_api_key", "") or "").strip() if user is not None else ""
    if personal_key:
        return [(None, personal_key)], True
    group_slots = settings.get_group_odds_api_slots()
    return [(slot, key) for slot, key in group_slots], False


def _resolve_live_keys(user: User | None = None) -> tuple[str, str, str]:
    """Restituisce (the_odds_api_key, football_data_api_key, api_football_key) dando priorità alle chiavi personali dell'utente."""
    candidates, _ = resolve_odds_api_candidates(user)
    odds_key = candidates[0][1] if candidates else ""
    fd_key = ((getattr(user, "football_data_api_key", "") or "").strip() if user is not None else "") or (
        settings.FOOTBALL_DATA_API_KEY or ""
    ).strip()
    apif_key = ((getattr(user, "api_football_key", "") or "").strip() if user is not None else "") or (
        settings.API_FOOTBALL_KEY or ""
    ).strip()
    return odds_key, fd_key, apif_key


def _parse_odds_quota_headers(resp: httpx.Response) -> tuple[int | None, int | None]:
    rem: int | None = None
    used: int | None = None
    try:
        if "x-requests-remaining" in resp.headers:
            rem = int(float(resp.headers["x-requests-remaining"]))
    except Exception:
        rem = None
    try:
        if "x-requests-used" in resp.headers:
            used = int(float(resp.headers["x-requests-used"]))
    except Exception:
        used = None
    return rem, used


def is_odds_quota_or_auth_error(resp: httpx.Response) -> bool:
    """Riconosce errori di crediti esauriti / quota / chiave non valida su The Odds API."""
    if resp.status_code in (401, 402, 429):
        return True
    if resp.status_code == 403:
        try:
            body = resp.json()
            code = str(body.get("error_code", "")).upper()
            msg = str(body.get("message", "")).lower()
            if code in ("OUT_OF_USAGE_CREDITS", "INVALID_KEY", "EXCEEDED_FREQ_LIMIT"):
                return True
            if any(tok in msg for tok in ("credit", "quota", "usage", "limit")):
                return True
        except Exception:
            pass
    return False


async def request_the_odds_api_with_failover(
    client: httpx.AsyncClient,
    url: str,
    params_without_key: dict[str, Any],
    candidates: list[tuple[int | None, str]],
    exhausted_slots: set[int],
    is_personal: bool = False,
) -> tuple[httpx.Response | None, int | None, int | None, int | None, int | None]:
    """
    Esegue una GET su The Odds API con failover automatico tra le chiavi del gruppo (1..4).
    Restituisce (response, used_slot, req_remaining, req_used, recommended_active_slot).
    """
    last_resp: httpx.Response | None = None
    last_slot: int | None = None
    last_rem: int | None = None
    last_used: int | None = None

    for idx, (slot, key) in enumerate(candidates):
        if not is_personal and slot is not None and slot in exhausted_slots:
            continue
        params = {**params_without_key, "apiKey": key}
        resp = await client.get(url, params=params)
        rem, used = _parse_odds_quota_headers(resp)
        last_resp, last_slot, last_rem, last_used = resp, slot, rem, used

        if not is_personal and slot is not None and is_odds_quota_or_auth_error(resp):
            exhausted_slots.add(slot)
            logger.warning(
                "The Odds API chiave gruppo #%s esaurita o non valida (HTTP %s): passo alla chiave successiva.",
                slot,
                resp.status_code,
            )
            continue

        recommended_slot: int | None = None
        if not is_personal and slot is not None:
            if resp.status_code == 200 and rem is not None and rem <= 0:
                exhausted_slots.add(slot)
                # Pre-seleziona la prossima chiave disponibile per le chiamate successive
                next_avail = [
                    s for s, _ in candidates[idx + 1 :] if s is not None and s not in exhausted_slots
                ]
                recommended_slot = next_avail[0] if next_avail else slot
                logger.info(
                    "The Odds API chiave gruppo #%s arrivata a 0 crediti residui; prossimo slot attivo: #%s.",
                    slot,
                    recommended_slot,
                )
            elif resp.status_code == 200:
                recommended_slot = slot

        return resp, slot, rem, used, recommended_slot

    return last_resp, last_slot, last_rem, last_used, None


async def verify_live_data_keys(
    odds_key: str = "",
    fd_key: str = "",
    apif_key: str = "",
) -> dict[str, dict[str, Any]]:
    """Verifica a costo zero le chiavi Dati Live Partite & Quote."""
    results: dict[str, dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=12.0) as client:
        ok_clean = (odds_key or "").strip()
        if not ok_clean:
            results["the_odds_api"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get("https://api.the-odds-api.com/v4/sports/", params={"apiKey": ok_clean})
                if resp.status_code == 200:
                    rem = resp.headers.get("x-requests-remaining")
                    msg = f"Valida ({rem} crediti residui)" if rem else "Valida"
                    results["the_odds_api"] = {"status": "ok", "ok": True, "message": msg}
                else:
                    results["the_odds_api"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["the_odds_api"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        fd_clean = (fd_key or "").strip()
        if not fd_clean:
            results["football_data"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.football-data.org/v4/competitions/SA",
                    headers={"X-Auth-Token": fd_clean},
                )
                if resp.status_code == 200:
                    results["football_data"] = {"status": "ok", "ok": True, "message": "Valida (Serie A accessibile)"}
                else:
                    results["football_data"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["football_data"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        af_clean = (apif_key or "").strip()
        if not af_clean:
            results["api_football"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://v3.football.api-sports.io/status",
                    headers={"x-apisports-key": af_clean},
                )
                if resp.status_code == 200:
                    payload = resp.json()
                    errs = payload.get("errors")
                    if errs and (isinstance(errs, dict) and len(errs) > 0 or isinstance(errs, list) and len(errs) > 0):
                        results["api_football"] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave rifiutata: {str(errs)[:80]}",
                        }
                    else:
                        req_info = payload.get("response", {}).get("requests", {})
                        cur = req_info.get("current")
                        lim = req_info.get("limit_day")
                        msg = f"Valida ({cur}/{lim} oggi)" if cur is not None and lim is not None else "Valida"
                        results["api_football"] = {"status": "ok", "ok": True, "message": msg}
                else:
                    results["api_football"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["api_football"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}
    return results


def _get_rome_hour(now_utc: datetime) -> int:
    try:
        return now_utc.astimezone(ZoneInfo("Europe/Rome")).hour
    except Exception:
        # Fallback CET (UTC+1) se tzdata non è disponibile sull'host
        return now_utc.astimezone(timezone(timedelta(hours=1))).hour


def _league_has_imminent_match(db: Session, league_code: str | None, now: datetime, window_hours: int) -> bool:
    q = db.query(Match).filter(Match.is_demo.is_(False), Match.status != "FINISHED")
    if league_code:
        q = q.filter(Match.league_code == league_code)
    cutoff = now + timedelta(hours=max(1, window_hours))
    for m in q.all():
        ct = _to_utc(m.commence_time)
        if now - timedelta(minutes=15) <= ct <= cutoff:
            return True
    return False


def is_in_odds_quiet_hours(db: Session, now: datetime | None = None) -> bool:
    """
    Restituisce True nella fascia notturna (default 00:00–08:00 Europe/Rome)
    quando nessuna partita reale inizia entro le prossime 2 ore.
    """
    now_utc = now or datetime.now(timezone.utc)
    start_h = int(settings.ODDS_QUIET_START_HOUR) % 24
    end_h = int(settings.ODDS_QUIET_END_HOUR) % 24
    if start_h == end_h:
        return False
    cur_h = _get_rome_hour(now_utc)
    if start_h < end_h:
        in_window = start_h <= cur_h < end_h
    else:
        in_window = cur_h >= start_h or cur_h < end_h
    if not in_window:
        return False
    return not _league_has_imminent_match(db, None, now_utc, window_hours=2)


def get_league_effective_ttl_minutes(db: Session, league_code: str, now: datetime | None = None) -> int:
    """
    TTL adattivo per campionato:
    - 60 min se il campionato ha almeno una partita in partenza entro 3 ore (pre-match & closing line)
    - SYNC_INTERVAL_MINUTES (default 240 min = 4 ore) negli altri casi
    """
    now_utc = now or datetime.now(timezone.utc)
    base_ttl = max(15, int(settings.SYNC_INTERVAL_MINUTES))
    prematch_ttl = max(15, int(settings.ODDS_PREMATCH_INTERVAL_MINUTES))
    if prematch_ttl < base_ttl and _league_has_imminent_match(
        db, league_code, now_utc, window_hours=int(settings.ODDS_PREMATCH_WINDOW_HOURS)
    ):
        return prematch_ttl
    return base_ttl


def _is_league_cache_fresh(db: Session, league_code: str, now: datetime) -> tuple[bool, ApiCache | None, int]:
    eff_ttl = get_league_effective_ttl_minutes(db, league_code, now)
    row = db.query(ApiCache).filter(ApiCache.cache_key == f"the_odds_api_league_{league_code}").first()
    if not row:
        return False, None, eff_ttl
    fetched = _to_utc(row.fetched_at)
    if fetched + timedelta(minutes=eff_ttl) > now:
        return True, row, eff_ttl
    return False, row, eff_ttl


async def sync_odds_from_the_odds_api(
    db: Session,
    force: bool = False,
    user: User | None = None,
    league_codes: list[str] | None = None,
    respect_quiet_hours: bool = False,
) -> dict[str, Any]:
    """
    Scarica le quote in tempo reale da The Odds API (regione EU, mercati h2h e totals)
    con budget ottimizzato (~2.000 crediti/mese senza perdere affidabilità):
    - cache adattiva per singolo campionato (4h di base, 60 min se una partita inizia entro 3h)
    - pausa notturna automatica (00:00–08:00 ora italiana) se nessuna partita inizia entro 2h
    - finestra commenceTimeTo a 5 giorni (0 crediti per i campionati fermi o senza turno)
    - failover automatico tra le chiavi del gruppo (fino a 4)
    """
    candidates, is_personal = resolve_odds_api_candidates(user)
    if not candidates:
        return {
            "source": "demo",
            "status": "no_api_key",
            "message": "Chiave THE_ODDS_API_KEY non configurata: attivi i dati demo realistici.",
            "matches_updated": 0,
        }

    now = datetime.now(timezone.utc)
    if respect_quiet_hours and not force and is_in_odds_quiet_hours(db, now):
        main_cache = db.query(ApiCache).filter(ApiCache.cache_key == "the_odds_api_all_leagues").first()
        return {
            "source": "the_odds_api",
            "status": "quiet_hours",
            "fetched_at": main_cache.fetched_at.isoformat() if main_cache else None,
            "requests_remaining": main_cache.requests_remaining if main_cache else None,
            "requests_used": main_cache.requests_used if main_cache else None,
            "active_key_slot": None if is_personal else settings.THE_ODDS_API_ACTIVE_SLOT,
            "message": f"Pausa notturna attiva ({settings.ODDS_QUIET_START_HOUR:02d}:00–{settings.ODDS_QUIET_END_HOUR:02d}:00): nessun credito consumato.",
            "matches_updated": 0,
        }

    normalized_codes = [c.strip().upper() for c in (league_codes or []) if c and c.strip().upper() != "ALL"]
    target_leagues = [lg for lg in LEAGUES if not normalized_codes or lg["code"] in normalized_codes]
    if not target_leagues:
        target_leagues = list(LEAGUES)

    cache_key = "the_odds_api_all_leagues"
    leagues_to_fetch: list[tuple[dict[str, Any], int]] = []
    skipped_cached_leagues: list[str] = []
    for lg in target_leagues:
        is_fresh, _row, eff_ttl = _is_league_cache_fresh(db, lg["code"], now)
        if not force and is_fresh:
            skipped_cached_leagues.append(lg["code"])
        else:
            leagues_to_fetch.append((lg, eff_ttl))

    if not leagues_to_fetch:
        main_cache = db.query(ApiCache).filter(ApiCache.cache_key == cache_key).first()
        return {
            "source": "the_odds_api",
            "status": "cached",
            "fetched_at": main_cache.fetched_at.isoformat() if main_cache else None,
            "expires_at": main_cache.expires_at.isoformat() if main_cache else None,
            "requests_remaining": main_cache.requests_remaining if main_cache else None,
            "requests_used": main_cache.requests_used if main_cache else None,
            "active_key_slot": None if is_personal else settings.THE_ODDS_API_ACTIVE_SLOT,
            "leagues_cached": skipped_cached_leagues,
            "matches_updated": 0,
            "message": (
                f"Quote servite dalla cache (refresh ogni {settings.SYNC_INTERVAL_MINUTES} min, "
                f"{settings.ODDS_PREMATCH_INTERVAL_MINUTES} min nel pre-match)."
            ),
        }

    matches_updated = 0
    snapshots_added = 0
    req_remaining = None
    req_used = None
    errors: list[str] = []
    exhausted_slots: set[int] = set()
    active_slot_used: int | None = None
    recommended_active_slot: int | None = None
    synced_league_codes: list[str] = []
    lookahead_days = max(1, int(settings.ODDS_LOOKAHEAD_DAYS))
    commence_time_to = (now + timedelta(days=lookahead_days)).strftime("%Y-%m-%dT%H:%M:%SZ")

    async with httpx.AsyncClient(timeout=18.0) as client:
        for lg, eff_ttl in leagues_to_fetch:
            if not is_personal and all(s in exhausted_slots for s, _ in candidates if s is not None):
                errors.append(f"{lg['name']}: tutte le chiavi The Odds API del gruppo hanno esaurito i crediti")
                continue
            url = f"https://api.the-odds-api.com/v4/sports/{lg['odds_sport']}/odds/"
            params = {
                "regions": "eu",
                "markets": "h2h,totals",
                "oddsFormat": "decimal",
                "commenceTimeTo": commence_time_to,
            }
            try:
                resp, used_slot, rem, used, rec_slot = await request_the_odds_api_with_failover(
                    client,
                    url,
                    params,
                    candidates,
                    exhausted_slots,
                    is_personal=is_personal,
                )
                if rem is not None:
                    req_remaining = rem
                if used is not None:
                    req_used = used
                if used_slot is not None:
                    active_slot_used = used_slot
                if rec_slot is not None:
                    recommended_active_slot = rec_slot
                if resp is None:
                    errors.append(f"{lg['name']}: nessuna chiave The Odds API disponibile")
                    continue
                if resp.status_code != 200:
                    errors.append(f"{lg['name']}: HTTP {resp.status_code}")
                    continue
                events = resp.json()
            except Exception as exc:
                errors.append(f"{lg['name']}: {exc}")
                continue

            synced_league_codes.append(lg["code"])
            league_matches_count = 0
            for ev in events[:12]:
                ext_id = f"oddsapi_{ev['id']}"
                home_team = ev.get("home_team", "")
                away_team = ev.get("away_team", "")
                commence_raw = ev.get("commence_time")
                try:
                    commence_dt = datetime.fromisoformat(commence_raw.replace("Z", "+00:00"))
                except Exception:
                    continue

                match = db.query(Match).filter(Match.external_id == ext_id).first()
                is_new = False
                if not match:
                    match = Match(
                        external_id=ext_id,
                        league_code=lg["code"],
                        league_name=lg["name"],
                        home_team=home_team,
                        away_team=away_team,
                        commence_time=commence_dt,
                        status="SCHEDULED" if commence_dt > now else "LIVE",
                        is_demo=False,
                    )
                    db.add(match)
                    db.flush()
                    is_new = True
                else:
                    match.commence_time = commence_dt
                    match.is_demo = False
                    if commence_dt <= now and match.status == "SCHEDULED":
                        match.status = "LIVE"
                    match.updated_at = now

                matches_updated += 1
                league_matches_count += 1
                near_kickoff = timedelta(0) <= (commence_dt - now) <= timedelta(minutes=25)

                for bm in _select_prioritized_bookmakers(ev.get("bookmakers", []), max_count=10):
                    bm_title = bm.get("title", bm.get("key", "Bookmaker"))
                    for mkt in bm.get("markets", []):
                        mkey = mkt.get("key")
                        if mkey == "h2h":
                            for out in mkt.get("outcomes", []):
                                name = out.get("name", "")
                                price = float(out.get("price", 0))
                                if price <= 1.0:
                                    continue
                                if name == home_team:
                                    sel = "1"
                                elif name == away_team:
                                    sel = "2"
                                else:
                                    sel = "X"
                                db.add(
                                    OddsSnapshot(
                                        match_id=match.id,
                                        bookmaker=bm_title,
                                        market="1X2",
                                        selection=sel,
                                        odds=round(price, 2),
                                        captured_at=now,
                                        is_opening=is_new,
                                        is_closing=near_kickoff,
                                    )
                                )
                                snapshots_added += 1
                        elif mkey in ("totals", "alternate_totals"):
                            for out in mkt.get("outcomes", []):
                                point = out.get("point")
                                if point is None:
                                    pt_val = 2.5
                                else:
                                    try:
                                        pt_val = float(point)
                                    except Exception:
                                        continue
                                if abs(pt_val - 2.5) <= 0.01:
                                    mkt_code, line_lbl = "OU25", "2.5"
                                elif abs(pt_val - 1.5) <= 0.01:
                                    mkt_code, line_lbl = "OU15", "1.5"
                                elif abs(pt_val - 3.5) <= 0.01:
                                    mkt_code, line_lbl = "OU35", "3.5"
                                elif abs(pt_val - 0.5) <= 0.01:
                                    mkt_code, line_lbl = "OU05", "0.5"
                                elif abs(pt_val - 4.5) <= 0.01:
                                    mkt_code, line_lbl = "OU45", "4.5"
                                elif abs(pt_val - 5.5) <= 0.01:
                                    mkt_code, line_lbl = "OU55", "5.5"
                                else:
                                    continue
                                name = out.get("name", "")
                                price = float(out.get("price", 0))
                                if price <= 1.0:
                                    continue
                                sel = f"Over {line_lbl}" if name.lower().startswith("over") else f"Under {line_lbl}"
                                db.add(
                                    OddsSnapshot(
                                        match_id=match.id,
                                        bookmaker=bm_title,
                                        market=mkt_code,
                                        selection=sel,
                                        odds=round(price, 2),
                                        captured_at=now,
                                        is_opening=is_new,
                                        is_closing=near_kickoff,
                                    )
                                )
                                snapshots_added += 1
            db.commit()
            # Salva cache dedicata del campionato con TTL aggiornato (60 min se c'è un match imminente, altrimenti 4h)
            post_ttl = get_league_effective_ttl_minutes(db, lg["code"], now)
            _set_cache(
                db,
                f"the_odds_api_league_{lg['code']}",
                "the_odds_api",
                {"league_code": lg["code"], "matches_updated": league_matches_count},
                ttl_minutes=post_ttl if league_matches_count > 0 else max(eff_ttl, settings.SYNC_INTERVAL_MINUTES),
                requests_remaining=req_remaining,
                requests_used=req_used,
            )

    # Aggiorna lo stato delle partite già terminate nel database
    finished_cutoff = now - timedelta(hours=2)
    stale_matches = db.query(Match).filter(Match.status != "FINISHED").all()
    stale_changed = False
    for sm in stale_matches:
        if _to_utc(sm.commence_time) <= finished_cutoff:
            sm.status = "FINISHED"
            sm.updated_at = now
            stale_changed = True
    if stale_changed:
        db.commit()

    # Rimuovi le partite demo una volta scaricate partite reali
    if matches_updated > 0:
        demo_matches = db.query(Match).filter(Match.is_demo.is_(True)).all()
        for dm in demo_matches:
            db.delete(dm)
        db.commit()

    if not is_personal and recommended_active_slot is not None:
        set_active_group_odds_slot(db, recommended_active_slot)

    summary = {
        "source": "the_odds_api",
        "status": "synced",
        "matches_updated": matches_updated,
        "snapshots_added": snapshots_added,
        "leagues_synced": synced_league_codes,
        "leagues_cached": skipped_cached_leagues,
        "requests_remaining": req_remaining,
        "requests_used": req_used,
        "active_key_slot": None if is_personal else (recommended_active_slot or active_slot_used or settings.THE_ODDS_API_ACTIVE_SLOT),
        "errors": errors,
        "fetched_at": now.isoformat(),
    }
    _set_cache(
        db,
        cache_key,
        "the_odds_api",
        summary,
        ttl_minutes=settings.SYNC_INTERVAL_MINUTES,
        requests_remaining=req_remaining,
        requests_used=req_used,
    )
    return summary


async def sync_btts_odds_for_matches(
    db: Session,
    matches: list[Match],
    user: User | None = None,
    force: bool = False,
    cache_minutes: int | None = None,
    include_extra_markets: bool = False,
) -> dict[str, Any]:
    """
    Scarica on-demand le quote reali Gol/NoGol (BTTS) — e opzionalmente Doppia Chance (DC),
    Draw No Bet (DNB) e Over/Under 1.5 / 3.5 — da The Odds API tramite endpoint per singolo evento
    con cache adattiva per partita (default 6 ore; 90 min se la partita inizia entro 2 ore).
    Supporta failover automatico tra le chiavi del gruppo (fino a 4) e fallback sicuro a solo BTTS.
    """
    candidates, is_personal = resolve_odds_api_candidates(user)
    if not candidates:
        return {
            "status": "no_api_key",
            "fetched_matches": 0,
            "cached_matches": 0,
            "snapshots_added": 0,
            "message": "Chiave THE_ODDS_API_KEY non configurata.",
        }

    base_cache_minutes = max(30, int(cache_minutes if cache_minutes is not None else settings.BTTS_CACHE_MINUTES))
    sport_by_code = {lg["code"]: lg["odds_sport"] for lg in LEAGUES}
    now = datetime.now(timezone.utc)
    to_fetch: list[tuple[Match, str, str, int]] = []
    cached_count = 0
    skipped_count = 0
    cache_prefix = "extramkts_event_" if include_extra_markets else "btts_event_"

    for m in matches:
        if m.is_demo or not (m.external_id or "").startswith("oddsapi_"):
            skipped_count += 1
            continue
        if is_match_played_or_started(m, now=now):
            skipped_count += 1
            continue
        sport = sport_by_code.get(m.league_code)
        if not sport:
            skipped_count += 1
            continue
        event_id = m.external_id[len("oddsapi_") :]
        if not event_id:
            skipped_count += 1
            continue

        # TTL adattivo: 90 min se il match parte entro 2h, altrimenti base_cache_minutes (default 360 min = 6h)
        is_imminent = timedelta(0) <= (_to_utc(m.commence_time) - now) <= timedelta(hours=2)
        eff_match_ttl = min(base_cache_minutes, 90) if is_imminent else base_cache_minutes

        cache_key = f"{cache_prefix}{m.id}"
        if not force:
            cached_row = db.query(ApiCache).filter(ApiCache.cache_key == cache_key).first()
            if cached_row and _to_utc(cached_row.fetched_at) + timedelta(minutes=eff_match_ttl) > now:
                cached_count += 1
                continue

        if not force and not include_extra_markets:
            recent_snap = (
                db.query(OddsSnapshot)
                .filter(
                    OddsSnapshot.match_id == m.id,
                    OddsSnapshot.market == "BTTS",
                    OddsSnapshot.captured_at >= now - timedelta(minutes=eff_match_ttl),
                )
                .first()
            )
            if recent_snap:
                _set_cache(db, cache_key, "the_odds_api_btts", {"cached": True}, ttl_minutes=eff_match_ttl)
                cached_count += 1
                continue

        to_fetch.append((m, sport, event_id, eff_match_ttl))

    if not to_fetch:
        return {
            "status": "cached" if cached_count > 0 else "skipped",
            "fetched_matches": 0,
            "cached_matches": cached_count,
            "skipped_matches": skipped_count,
            "snapshots_added": 0,
        }

    sem = asyncio.Semaphore(4)
    errors: list[str] = []
    exhausted_slots: set[int] = set()
    requested_markets = "btts,double_chance,draw_no_bet,alternate_totals" if include_extra_markets else "btts"

    async def _fetch_one(
        client: httpx.AsyncClient, m: Match, sport: str, event_id: str, eff_match_ttl: int
    ) -> dict[str, Any]:
        url = f"https://api.the-odds-api.com/v4/sports/{sport}/events/{event_id}/odds"
        params = {
            "regions": "eu",
            "markets": requested_markets,
            "oddsFormat": "decimal",
        }
        async with sem:
            try:
                if not is_personal and all(s in exhausted_slots for s, _ in candidates if s is not None):
                    return {
                        "match": m,
                        "eff_ttl": eff_match_ttl,
                        "ok": False,
                        "status_code": 401,
                        "error": f"{m.home_team} - {m.away_team}: crediti esauriti su tutte le chiavi del gruppo",
                        "remaining": None,
                        "used": None,
                        "recommended_slot": None,
                        "bookmakers": [],
                    }
                resp, _used_slot, rem, used, rec_slot = await request_the_odds_api_with_failover(
                    client,
                    url,
                    params,
                    candidates,
                    exhausted_slots,
                    is_personal=is_personal,
                )
                # Se un mercato extra non è supportato su questo campionato (HTTP 422), ritenta con solo btts
                if include_extra_markets and resp is not None and resp.status_code == 422:
                    resp, _used_slot, rem, used, rec_slot = await request_the_odds_api_with_failover(
                        client,
                        url,
                        {"regions": "eu", "markets": "btts", "oddsFormat": "decimal"},
                        candidates,
                        exhausted_slots,
                        is_personal=is_personal,
                    )
                if resp is None or resp.status_code != 200:
                    code = resp.status_code if resp is not None else 0
                    return {
                        "match": m,
                        "eff_ttl": eff_match_ttl,
                        "ok": False,
                        "status_code": code,
                        "error": f"{m.home_team} - {m.away_team}: HTTP {code}",
                        "remaining": rem,
                        "used": used,
                        "recommended_slot": rec_slot,
                        "bookmakers": [],
                    }
                data = resp.json()
                return {
                    "match": m,
                    "eff_ttl": eff_match_ttl,
                    "ok": True,
                    "status_code": 200,
                    "error": None,
                    "remaining": rem,
                    "used": used,
                    "recommended_slot": rec_slot,
                    "bookmakers": data.get("bookmakers") or [],
                }
            except Exception as exc:
                return {
                    "match": m,
                    "eff_ttl": eff_match_ttl,
                    "ok": False,
                    "status_code": 0,
                    "error": f"{m.home_team} - {m.away_team}: {exc}",
                    "remaining": None,
                    "used": None,
                    "recommended_slot": None,
                    "bookmakers": [],
                }

    async with httpx.AsyncClient(timeout=16.0) as client:
        fetched_rows = list(
            await asyncio.gather(*(_fetch_one(client, m, sp, eid, eff_ttl) for m, sp, eid, eff_ttl in to_fetch))
        )

    fetched_matches = 0
    snapshots_added = 0
    last_remaining: int | None = None
    last_used: int | None = None
    last_recommended_slot: int | None = None

    for row in fetched_rows:
        m: Match = row["match"]
        if row["remaining"] is not None:
            last_remaining = row["remaining"]
        if row["used"] is not None:
            last_used = row["used"]
        if row.get("recommended_slot") is not None:
            last_recommended_slot = row["recommended_slot"]

        cache_key = f"{cache_prefix}{m.id}"
        if not row["ok"]:
            errors.append(row["error"])
            if row["status_code"] in (404, 422):
                _set_cache(db, cache_key, "the_odds_api_btts", {"empty": True}, ttl_minutes=60)
            continue

        existing_mkts = {
            r[0]
            for r in db.query(OddsSnapshot.market)
            .filter(OddsSnapshot.match_id == m.id)
            .distinct()
            .all()
        }
        near_kickoff = timedelta(0) <= (_to_utc(m.commence_time) - now) <= timedelta(minutes=25)
        added_for_match = 0
        ht_low = (m.home_team or "").strip().lower()
        at_low = (m.away_team or "").strip().lower()

        for bm in _select_prioritized_bookmakers(row["bookmakers"], max_count=10):
            bm_title = bm.get("title", bm.get("key", "Bookmaker"))
            for mkt in bm.get("markets", []):
                mkey = mkt.get("key")
                if mkey == "btts":
                    for out in mkt.get("outcomes", []):
                        oname = (out.get("name") or "").strip().lower()
                        price = float(out.get("price", 0) or 0)
                        if price <= 1.0:
                            continue
                        if oname in ("yes", "gol", "si", "sì"):
                            sel = "Gol"
                        elif oname in ("no", "nogol", "no gol"):
                            sel = "NoGol"
                        else:
                            continue
                        db.add(
                            OddsSnapshot(
                                match_id=m.id,
                                bookmaker=bm_title,
                                market="BTTS",
                                selection=sel,
                                odds=round(price, 2),
                                captured_at=now,
                                is_opening="BTTS" not in existing_mkts,
                                is_closing=near_kickoff,
                            )
                        )
                        added_for_match += 1
                        snapshots_added += 1
                elif mkey == "double_chance":
                    for out in mkt.get("outcomes", []):
                        oname = (out.get("name") or "").strip().lower()
                        price = float(out.get("price", 0) or 0)
                        if price <= 1.0:
                            continue
                        sel = None
                        if oname in ("1x", "home/draw", "home or draw") or (ht_low and ht_low in oname and ("draw" in oname or "x" in oname)):
                            sel = "1X"
                        elif oname in ("x2", "draw/away", "draw or away", "away/draw") or (at_low and at_low in oname and ("draw" in oname or "x" in oname)):
                            sel = "X2"
                        elif oname in ("12", "home/away", "home or away") or (ht_low and at_low and ht_low in oname and at_low in oname):
                            sel = "12"
                        if not sel:
                            continue
                        db.add(
                            OddsSnapshot(
                                match_id=m.id,
                                bookmaker=bm_title,
                                market="DC",
                                selection=sel,
                                odds=round(price, 2),
                                captured_at=now,
                                is_opening="DC" not in existing_mkts,
                                is_closing=near_kickoff,
                            )
                        )
                        added_for_match += 1
                        snapshots_added += 1
                elif mkey == "draw_no_bet":
                    for out in mkt.get("outcomes", []):
                        oname = (out.get("name") or "").strip().lower()
                        price = float(out.get("price", 0) or 0)
                        if price <= 1.0:
                            continue
                        sel = None
                        if oname in ("1", "home", "1 dnb") or (ht_low and oname == ht_low):
                            sel = "1 DNB"
                        elif oname in ("2", "away", "2 dnb") or (at_low and oname == at_low):
                            sel = "2 DNB"
                        if not sel:
                            continue
                        db.add(
                            OddsSnapshot(
                                match_id=m.id,
                                bookmaker=bm_title,
                                market="DNB",
                                selection=sel,
                                odds=round(price, 2),
                                captured_at=now,
                                is_opening="DNB" not in existing_mkts,
                                is_closing=near_kickoff,
                            )
                        )
                        added_for_match += 1
                        snapshots_added += 1
                elif mkey == "alternate_totals":
                    for out in mkt.get("outcomes", []):
                        point = out.get("point")
                        if point is None:
                            continue
                        try:
                            pt_val = float(point)
                        except Exception:
                            continue
                        if abs(pt_val - 1.5) <= 0.01:
                            mkt_code, line_lbl = "OU15", "1.5"
                        elif abs(pt_val - 3.5) <= 0.01:
                            mkt_code, line_lbl = "OU35", "3.5"
                        elif abs(pt_val - 0.5) <= 0.01:
                            mkt_code, line_lbl = "OU05", "0.5"
                        elif abs(pt_val - 4.5) <= 0.01:
                            mkt_code, line_lbl = "OU45", "4.5"
                        elif abs(pt_val - 5.5) <= 0.01:
                            mkt_code, line_lbl = "OU55", "5.5"
                        else:
                            continue
                        oname = (out.get("name") or "").strip().lower()
                        price = float(out.get("price", 0) or 0)
                        if price <= 1.0:
                            continue
                        sel = f"Over {line_lbl}" if oname.startswith("over") else f"Under {line_lbl}"
                        db.add(
                            OddsSnapshot(
                                match_id=m.id,
                                bookmaker=bm_title,
                                market=mkt_code,
                                selection=sel,
                                odds=round(price, 2),
                                captured_at=now,
                                is_opening=mkt_code not in existing_mkts,
                                is_closing=near_kickoff,
                            )
                        )
                        added_for_match += 1
                        snapshots_added += 1

        if added_for_match > 0:
            fetched_matches += 1
        _set_cache(
            db,
            cache_key,
            "the_odds_api_btts",
            {"snapshots_added": added_for_match},
            ttl_minutes=row["eff_ttl"] if added_for_match > 0 else 60,
            requests_remaining=row["remaining"],
            requests_used=row["used"],
        )
        if include_extra_markets:
            _set_cache(
                db,
                f"btts_event_{m.id}",
                "the_odds_api_btts",
                {"snapshots_added": added_for_match},
                ttl_minutes=row["eff_ttl"] if added_for_match > 0 else 60,
                requests_remaining=row["remaining"],
                requests_used=row["used"],
            )

    if snapshots_added > 0:
        db.commit()

    if not is_personal and last_recommended_slot is not None:
        set_active_group_odds_slot(db, last_recommended_slot)

    # Aggiorna il contatore crediti residui globale in ApiCache
    if last_remaining is not None or last_used is not None:
        main_cache = db.query(ApiCache).filter(ApiCache.cache_key == "the_odds_api_all_leagues").first()
        if main_cache:
            if last_remaining is not None:
                main_cache.requests_remaining = last_remaining
            if last_used is not None:
                main_cache.requests_used = last_used
            db.commit()

    return {
        "status": "synced" if fetched_matches > 0 else ("cached" if cached_count > 0 else "empty"),
        "fetched_matches": fetched_matches,
        "cached_matches": cached_count,
        "skipped_matches": skipped_count,
        "snapshots_added": snapshots_added,
        "requests_remaining": last_remaining,
        "requests_used": last_used,
        "errors": errors,
    }


async def sync_stats_from_football_api(
    db: Session, force: bool = False, user: User | None = None
) -> dict[str, Any]:
    """
    Scarica classifiche, gol fatti/subiti casa/trasferta e risultati reali da
    football-data.org oppure API-Football (con cache 15 min).
    Usa prima le chiavi personali dell'utente (se configurate) e in fallback quelle del gruppo.
    """
    _, fd_key, apif_key = _resolve_live_keys(user)
    if not fd_key and not apif_key:
        return {
            "source": "demo",
            "status": "no_api_key",
            "message": "Chiavi FOOTBALL_DATA_API_KEY / API_FOOTBALL_KEY non configurate: statistiche squadre in modalità demo.",
        }

    cache_key = "football_stats_sync"
    if not force:
        cached = _get_cache(db, cache_key)
        if cached:
            return {
                "source": cached.source,
                "status": "cached",
                "fetched_at": cached.fetched_at.isoformat(),
                "expires_at": cached.expires_at.isoformat(),
            }

    now = datetime.now(timezone.utc)
    teams_updated = 0
    errors: list[str] = []

    if fd_key:
        source = "football-data.org"
        headers = {"X-Auth-Token": fd_key}
        async with httpx.AsyncClient(timeout=18.0, headers=headers) as client:
            for lg in LEAGUES:
                if lg["code"] in ("CL", "EL"):
                    continue
                url = f"https://api.football-data.org/v4/competitions/{lg['fd_code']}/standings"
                try:
                    resp = await client.get(url)
                    if resp.status_code == 403 and lg["code"] == "SB":
                        # Serie B richiede piano avanzato su football-data.org: salta silenziosamente
                        continue
                    if resp.status_code != 200:
                        errors.append(f"{lg['name']}: HTTP {resp.status_code}")
                        continue
                    data = resp.json()
                except Exception as exc:
                    errors.append(f"{lg['name']}: {exc}")
                    continue

                standings = data.get("standings", [])
                home_map = {}
                away_map = {}
                total_map = {}
                for st in standings:
                    st_type = st.get("type")
                    for row in st.get("table", []):
                        tname = row.get("team", {}).get("shortName") or row.get("team", {}).get("name")
                        if not tname:
                            continue
                        if st_type == "HOME":
                            home_map[tname] = row
                        elif st_type == "AWAY":
                            away_map[tname] = row
                        elif st_type == "TOTAL":
                            total_map[tname] = row

                for tname, tot in total_map.items():
                    h_row = home_map.get(tname, {})
                    a_row = away_map.get(tname, {})
                    existing = (
                        db.query(TeamStats)
                        .filter(TeamStats.league_code == lg["code"], TeamStats.team_name == tname)
                        .first()
                    )
                    ph = int(h_row.get("playedGames", max(1, tot.get("playedGames", 0) // 2)))
                    pa = int(a_row.get("playedGames", max(1, tot.get("playedGames", 0) - ph)))
                    gfh = int(h_row.get("goalsFor", tot.get("goalsFor", 0) // 2))
                    gah = int(h_row.get("goalsAgainst", tot.get("goalsAgainst", 0) // 2))
                    gfa = int(a_row.get("goalsFor", tot.get("goalsFor", 0) - gfh))
                    gaa = int(a_row.get("goalsAgainst", tot.get("goalsAgainst", 0) - gah))
                    form_raw = (tot.get("form") or "").replace(",", "")[:5]
                    pts = int(tot.get("points", 0))

                    if existing:
                        existing.played_home = ph
                        existing.played_away = pa
                        existing.goals_for_home = gfh
                        existing.goals_against_home = gah
                        existing.goals_for_away = gfa
                        existing.goals_against_away = gaa
                        existing.points = pts
                        existing.form = form_raw
                        existing.updated_at = now
                    else:
                        db.add(
                            TeamStats(
                                league_code=lg["code"],
                                team_name=tname,
                                season="2026/27",
                                played_home=ph,
                                played_away=pa,
                                goals_for_home=gfh,
                                goals_against_home=gah,
                                goals_for_away=gfa,
                                goals_against_away=gaa,
                                points=pts,
                                form=form_raw,
                                updated_at=now,
                            )
                        )
                    teams_updated += 1
            db.commit()
    else:
        source = "api-football"
        headers = {"x-apisports-key": apif_key}
        season_year = now.year if now.month >= 7 else now.year - 1
        async with httpx.AsyncClient(timeout=18.0, headers=headers) as client:
            for lg in LEAGUES:
                if lg["code"] in ("CL", "EL"):
                    continue
                url = "https://v3.football.api-sports.io/standings"
                try:
                    resp = await client.get(url, params={"league": lg["apif_id"], "season": season_year})
                    if resp.status_code != 200:
                        errors.append(f"{lg['name']}: HTTP {resp.status_code}")
                        continue
                    data = resp.json()
                    entries = data.get("response", [{}])[0].get("league", {}).get("standings", [[]])[0]
                except Exception as exc:
                    errors.append(f"{lg['name']}: {exc}")
                    continue

                for row in entries:
                    tname = row.get("team", {}).get("name")
                    if not tname:
                        continue
                    h_row = row.get("home", {})
                    a_row = row.get("away", {})
                    existing = (
                        db.query(TeamStats)
                        .filter(TeamStats.league_code == lg["code"], TeamStats.team_name == tname)
                        .first()
                    )
                    ph = int(h_row.get("played", 0))
                    pa = int(a_row.get("played", 0))
                    gfh = int(h_row.get("goals", {}).get("for", 0))
                    gah = int(h_row.get("goals", {}).get("against", 0))
                    gfa = int(a_row.get("goals", {}).get("for", 0))
                    gaa = int(a_row.get("goals", {}).get("against", 0))
                    pts = int(row.get("points", 0))
                    form_raw = (row.get("form") or "")[:5]

                    if existing:
                        existing.played_home = ph
                        existing.played_away = pa
                        existing.goals_for_home = gfh
                        existing.goals_against_home = gah
                        existing.goals_for_away = gfa
                        existing.goals_against_away = gaa
                        existing.points = pts
                        existing.form = form_raw
                        existing.updated_at = now
                    else:
                        db.add(
                            TeamStats(
                                league_code=lg["code"],
                                team_name=tname,
                                season=f"{season_year}/{str(season_year + 1)[-2:]}",
                                played_home=ph,
                                played_away=pa,
                                goals_for_home=gfh,
                                goals_against_home=gah,
                                goals_for_away=gfa,
                                goals_against_away=gaa,
                                points=pts,
                                form=form_raw,
                                updated_at=now,
                            )
                        )
                    teams_updated += 1
            db.commit()

    payload = {
        "source": source,
        "status": "synced",
        "teams_updated": teams_updated,
        "errors": errors,
        "fetched_at": now.isoformat(),
    }
    _set_cache(db, cache_key, source, payload, ttl_minutes=max(15, settings.SYNC_INTERVAL_MINUTES))
    return payload


def _find_team_stats(db_stats: list[TeamStats], league_code: str, team_name: str) -> dict[str, Any] | None:
    needle = team_name.lower().strip()
    exact = None
    partial = None
    for s in db_stats:
        sn = s.team_name.lower().strip()
        if s.league_code == league_code and sn == needle:
            exact = s
            break
        if needle in sn or sn in needle:
            partial = s
    chosen = exact or partial
    if not chosen:
        return None
    return {
        "played_home": chosen.played_home,
        "played_away": chosen.played_away,
        "goals_for_home": chosen.goals_for_home,
        "goals_against_home": chosen.goals_against_home,
        "goals_for_away": chosen.goals_for_away,
        "goals_against_away": chosen.goals_against_away,
        "points": chosen.points,
        "form": chosen.form,
    }


def _league_goal_averages(db_stats: list[TeamStats], league_code: str) -> tuple[float, float]:
    lg_rows = [s for s in db_stats if s.league_code == league_code and (s.played_home + s.played_away) > 0]
    if not lg_rows:
        return 1.50, 1.18
    ph = sum(s.played_home for s in lg_rows)
    pa = sum(s.played_away for s in lg_rows)
    gfh = sum(s.goals_for_home for s in lg_rows)
    gfa = sum(s.goals_for_away for s in lg_rows)
    return (gfh / ph if ph else 1.50), (gfa / pa if pa else 1.18)


def build_recent_games_index(db: Session, max_days: int = 180) -> dict[str, list[dict[str, Any]]]:
    """
    Costruisce un indice {team_lower: [{gf, ga, days_ago, is_home}, ...]} dalle partite
    terminate nel DB (Match FINISHED + HistoricalMatch) per il Poisson con decadimento temporale.
    """
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=max_days)
    by_team: dict[str, list[dict[str, Any]]] = defaultdict(list)

    finished_matches = (
        db.query(Match)
        .filter(
            Match.status == "FINISHED",
            Match.home_score.isnot(None),
            Match.away_score.isnot(None),
        )
        .order_by(Match.commence_time.desc())
        .limit(600)
        .all()
    )
    for m in finished_matches:
        dt = _to_utc(m.commence_time)
        if dt < cutoff or dt > now:
            continue
        days_ago = max(0.0, (now - dt).total_seconds() / 86400.0)
        hg, ag = int(m.home_score), int(m.away_score)
        by_team[m.home_team.strip().lower()].append({"gf": hg, "ga": ag, "days_ago": days_ago, "is_home": True})
        by_team[m.away_team.strip().lower()].append({"gf": ag, "ga": hg, "days_ago": days_ago, "is_home": False})

    hist_rows = (
        db.query(HistoricalMatch)
        .filter(HistoricalMatch.match_date >= cutoff)
        .order_by(HistoricalMatch.match_date.desc())
        .limit(800)
        .all()
    )
    for h in hist_rows:
        dt = _to_utc(h.match_date)
        if dt > now:
            continue
        days_ago = max(0.0, (now - dt).total_seconds() / 86400.0)
        hg, ag = int(h.home_goals), int(h.away_goals)
        by_team[h.home_team.strip().lower()].append({"gf": hg, "ga": ag, "days_ago": days_ago, "is_home": True})
        by_team[h.away_team.strip().lower()].append({"gf": ag, "ga": hg, "days_ago": days_ago, "is_home": False})

    for k in by_team:
        by_team[k].sort(key=lambda g: g["days_ago"])
        by_team[k] = by_team[k][:12]
    return dict(by_team)


def build_match_analysis(
    match: Match,
    snapshots: list[OddsSnapshot],
    all_team_stats: list[TeamStats],
    min_edge_pct: float = 2.0,
    recent_games_index: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """
    Assembla per una singola partita:
    - Quote per bookmaker + miglior quota evidenziata + riferimento sharp (Pinnacle/Betfair)
    - Rimozione margine (de-vig) e consenso di mercato su 1X2, OU25, BTTS, DC, OU15, OU35, DNB
    - Modello Poisson Dixon-Coles con decadimento temporale (time-decay) e rho per campionato
    - Value bet + probabilità ibrida + livello di fiducia
    - Movimenti delle quote (calo/rialzo rispetto all'apertura)
    """
    # Raggruppa gli snapshot per (market, bookmaker, selection) in ordine cronologico
    grouped: dict[tuple[str, str, str], list[OddsSnapshot]] = defaultdict(list)
    for snap in sorted(snapshots, key=lambda s: s.captured_at):
        grouped[(snap.market, snap.bookmaker, snap.selection)].append(snap)

    # Costruisci ultime quote per mercato e bookmaker
    latest_by_market_bm: dict[str, dict[str, dict[str, float]]] = defaultdict(lambda: defaultdict(dict))
    opening_by_market_sel: dict[tuple[str, str], list[float]] = defaultdict(list)
    current_by_market_sel: dict[tuple[str, str], list[float]] = defaultdict(list)
    timeline_by_market_sel: dict[tuple[str, str], dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    for (mkt, bm, sel), series in grouped.items():
        first_snap = series[0]
        last_snap = series[-1]
        latest_by_market_bm[mkt][bm][sel] = round(last_snap.odds, 2)
        opening_by_market_sel[(mkt, sel)].append(first_snap.odds)
        current_by_market_sel[(mkt, sel)].append(last_snap.odds)
        for snap in series:
            ts_bucket = snap.captured_at.strftime("%d/%m %H:%M")
            timeline_by_market_sel[(mkt, sel)][ts_bucket].append(snap.odds)

    # Calcola consenso & de-vig (sharp-weighted) per tutti i mercati supportati
    markets_odds: dict[str, Any] = {}
    for mkt in ("1X2", "OU25", "BTTS", "DC", "OU15", "OU35", "DNB"):
        bm_map = dict(latest_by_market_bm.get(mkt, {}))
        markets_odds[mkt] = compute_market_consensus(bm_map)

    # Deriva probabilità di mercato Multigol da linee alternate_totals (0.5..5.5) se presenti
    over_line_probs: dict[float, float] = {}
    for mkt_k, line_val, ov_sel in (
        ("OU05", 0.5, "Over 0.5"),
        ("OU15", 1.5, "Over 1.5"),
        ("OU25", 2.5, "Over 2.5"),
        ("OU35", 3.5, "Over 3.5"),
        ("OU45", 4.5, "Over 4.5"),
        ("OU55", 5.5, "Over 5.5"),
    ):
        if mkt_k in markets_odds:
            c_ov = markets_odds[mkt_k].get("consensus", {}).get(ov_sel)
        else:
            c_ov = compute_market_consensus(dict(latest_by_market_bm.get(mkt_k, {}))).get("consensus", {}).get(ov_sel)
        if c_ov:
            ref_p = c_ov.get("sharp_fair_prob") if c_ov.get("sharp_fair_prob") is not None else c_ov.get("fair_prob")
            if ref_p is not None:
                over_line_probs[line_val] = float(ref_p)
    multigol_market = derive_multigol_market_from_totals(over_line_probs)

    # Calcola modello Poisson con time-decay e Dixon-Coles rho per campionato
    h_stats = _find_team_stats(all_team_stats, match.league_code, match.home_team)
    a_stats = _find_team_stats(all_team_stats, match.league_code, match.away_team)
    avg_h, avg_a = _league_goal_averages(all_team_stats, match.league_code)
    h_recent = None
    a_recent = None
    if recent_games_index:
        h_recent = recent_games_index.get(match.home_team.strip().lower())
        a_recent = recent_games_index.get(match.away_team.strip().lower())
    lam_h, lam_a, min_sample = compute_expected_goals(
        h_stats,
        a_stats,
        avg_h,
        avg_a,
        home_recent_games=h_recent,
        away_recent_games=a_recent,
    )
    rho = get_league_dixon_coles_rho(match.league_code)
    poisson_res = poisson_match_probabilities(lam_h, lam_a, rho=rho)

    # Calcola Value Bet
    value_bets = evaluate_value_bets(
        poisson_res,
        markets_odds,
        sample_games=min_sample if min_sample > 0 else 8,
        min_edge_pct=min_edge_pct,
    )

    # Rilevazione movimenti quote (apertura vs attuale)
    movements: list[dict[str, Any]] = []
    for (mkt, sel), open_list in opening_by_market_sel.items():
        curr_list = current_by_market_sel.get((mkt, sel), [])
        if not open_list or not curr_list:
            continue
        avg_open = sum(open_list) / len(open_list)
        avg_curr = sum(curr_list) / len(curr_list)
        diff = avg_curr - avg_open
        pct_change = (diff / avg_open) * 100.0 if avg_open > 0 else 0.0
        direction = "STABILE"
        if pct_change <= -3.0:
            direction = "CALO"
        elif pct_change >= 3.0:
            direction = "RIALZO"

        hist_points = [
            {"time": t, "avg_odds": round(sum(vals) / len(vals), 2)}
            for t, vals in timeline_by_market_sel[(mkt, sel)].items()
        ]
        commence_iso = _to_utc(match.commence_time).isoformat()
        movements.append({
            "match_id": match.id,
            "match_label": f"{match.home_team} - {match.away_team}",
            "league_name": match.league_name,
            "commence_time": commence_iso,
            "market": mkt,
            "selection": sel,
            "opening_avg_odds": round(avg_open, 2),
            "current_avg_odds": round(avg_curr, 2),
            "delta": round(diff, 2),
            "pct_change": round(pct_change, 2),
            "direction": direction,
            "history": hist_points,
        })

    movements.sort(key=lambda x: abs(x["pct_change"]), reverse=True)
    effective_status = compute_effective_match_status(match)
    commence_iso = _to_utc(match.commence_time).isoformat()

    return {
        "id": match.id,
        "external_id": match.external_id,
        "league_code": match.league_code,
        "league_name": match.league_name,
        "home_team": match.home_team,
        "away_team": match.away_team,
        "commence_time": commence_iso,
        "status": effective_status,
        "home_score": match.home_score,
        "away_score": match.away_score,
        "is_demo": match.is_demo,
        "home_form": h_stats["form"] if h_stats else "",
        "away_form": a_stats["form"] if a_stats else "",
        "home_stats": h_stats,
        "away_stats": a_stats,
        "sample_games": min_sample,
        "poisson": poisson_res,
        "markets": markets_odds,
        "multigol_market": multigol_market,
        "value_bets": value_bets,
        "movements": movements,
    }


def get_sync_status(db: Session, user: User | None = None) -> dict[str, Any]:
    odds_cache = db.query(ApiCache).filter(ApiCache.cache_key == "the_odds_api_all_leagues").first()
    stats_cache = db.query(ApiCache).filter(ApiCache.cache_key == "football_stats_sync").first()
    odds_candidates, odds_is_personal = resolve_odds_api_candidates(user)
    _, fd_key, apif_key = _resolve_live_keys(user)
    has_odds = bool(odds_candidates)
    has_stats = bool(fd_key or apif_key)
    return {
        "sync_interval_minutes": settings.SYNC_INTERVAL_MINUTES,
        "odds_prematch_interval_minutes": settings.ODDS_PREMATCH_INTERVAL_MINUTES,
        "odds_quiet_hours": f"{settings.ODDS_QUIET_START_HOUR:02d}:00-{settings.ODDS_QUIET_END_HOUR:02d}:00",
        "odds_lookahead_days": settings.ODDS_LOOKAHEAD_DAYS,
        "odds_api_configured": has_odds,
        "odds_api_keys_count": len(odds_candidates),
        "odds_api_active_slot": None if (not has_odds or odds_is_personal) else settings.THE_ODDS_API_ACTIVE_SLOT,
        "odds_api_scope": ("personale" if odds_is_personal else "gruppo") if has_odds else None,
        "stats_api_configured": has_stats,
        "ai_provider": settings.ai_provider,
        "is_demo_mode": not has_odds,
        "odds_last_sync": odds_cache.fetched_at.isoformat() if odds_cache else None,
        "odds_next_sync": odds_cache.expires_at.isoformat() if odds_cache else None,
        "odds_requests_remaining": odds_cache.requests_remaining if odds_cache else None,
        "odds_requests_used": odds_cache.requests_used if odds_cache else None,
        "stats_last_sync": stats_cache.fetched_at.isoformat() if stats_cache else None,
    }
