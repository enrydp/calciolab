from __future__ import annotations
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import Any
import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import ApiCache, Match, OddsSnapshot, TeamStats
from app.services.poisson import (
    compute_expected_goals,
    compute_market_consensus,
    evaluate_value_bets,
    poisson_match_probabilities,
)

logger = logging.getLogger("calciolab.sync")

# Mappatura campionati supportati tra The Odds API e football-data.org
LEAGUES = [
    {"code": "SA", "name": "Serie A", "odds_sport": "soccer_italy_serie_a", "fd_code": "SA", "apif_id": 135},
    {"code": "PL", "name": "Premier League", "odds_sport": "soccer_epl", "fd_code": "PL", "apif_id": 39},
    {"code": "PD", "name": "La Liga", "odds_sport": "soccer_spain_la_liga", "fd_code": "PD", "apif_id": 140},
    {"code": "BL1", "name": "Bundesliga", "odds_sport": "soccer_germany_bundesliga", "fd_code": "BL1", "apif_id": 78},
    {"code": "CL", "name": "Champions League", "odds_sport": "soccer_uefa_champs_league", "fd_code": "CL", "apif_id": 2},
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


async def sync_odds_from_the_odds_api(db: Session, force: bool = False) -> dict[str, Any]:
    """
    Scarica le quote in tempo reale da The Odds API (regione EU, mercati h2h e totals)
    con caching a 15 minuti per non esaurire le chiamate del piano gratuito.
    """
    if not settings.has_odds_api:
        return {
            "source": "demo",
            "status": "no_api_key",
            "message": "Chiave THE_ODDS_API_KEY non configurata in .env: attivi i dati demo realistici.",
            "matches_updated": 0,
        }

    cache_key = "the_odds_api_all_leagues"
    if not force:
        cached = _get_cache(db, cache_key)
        if cached:
            return {
                "source": "the_odds_api",
                "status": "cached",
                "fetched_at": cached.fetched_at.isoformat(),
                "expires_at": cached.expires_at.isoformat(),
                "requests_remaining": cached.requests_remaining,
                "requests_used": cached.requests_used,
                "message": "Quote servite dalla cache (aggiornamento ogni 15 minuti).",
            }

    now = datetime.now(timezone.utc)
    matches_updated = 0
    snapshots_added = 0
    req_remaining = None
    req_used = None
    errors: list[str] = []

    async with httpx.AsyncClient(timeout=18.0) as client:
        for lg in LEAGUES:
            url = f"https://api.the-odds-api.com/v4/sports/{lg['odds_sport']}/odds/"
            params = {
                "apiKey": settings.THE_ODDS_API_KEY,
                "regions": "eu",
                "markets": "h2h,totals",
                "oddsFormat": "decimal",
            }
            try:
                resp = await client.get(url, params=params)
                if "x-requests-remaining" in resp.headers:
                    req_remaining = int(float(resp.headers["x-requests-remaining"]))
                if "x-requests-used" in resp.headers:
                    req_used = int(float(resp.headers["x-requests-used"]))
                if resp.status_code != 200:
                    errors.append(f"{lg['name']}: HTTP {resp.status_code}")
                    continue
                events = resp.json()
            except Exception as exc:
                errors.append(f"{lg['name']}: {exc}")
                continue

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
                near_kickoff = timedelta(0) <= (commence_dt - now) <= timedelta(minutes=25)

                for bm in ev.get("bookmakers", [])[:8]:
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
                        elif mkey == "totals":
                            for out in mkt.get("outcomes", []):
                                point = out.get("point")
                                if point is not None and abs(float(point) - 2.5) > 0.01:
                                    continue
                                name = out.get("name", "")
                                price = float(out.get("price", 0))
                                if price <= 1.0:
                                    continue
                                sel = "Over 2.5" if name.lower().startswith("over") else "Under 2.5"
                                db.add(
                                    OddsSnapshot(
                                        match_id=match.id,
                                        bookmaker=bm_title,
                                        market="OU25",
                                        selection=sel,
                                        odds=round(price, 2),
                                        captured_at=now,
                                        is_opening=is_new,
                                        is_closing=near_kickoff,
                                    )
                                )
                                snapshots_added += 1
            db.commit()

    # Rimuovi le partite demo una volta scaricate partite reali
    if matches_updated > 0:
        demo_matches = db.query(Match).filter(Match.is_demo.is_(True)).all()
        for dm in demo_matches:
            db.delete(dm)
        db.commit()

    summary = {
        "source": "the_odds_api",
        "status": "synced",
        "matches_updated": matches_updated,
        "snapshots_added": snapshots_added,
        "requests_remaining": req_remaining,
        "requests_used": req_used,
        "errors": errors,
        "fetched_at": now.isoformat(),
    }
    _set_cache(
        db,
        cache_key,
        "the_odds_api",
        summary,
        requests_remaining=req_remaining,
        requests_used=req_used,
    )
    return summary


async def sync_stats_from_football_api(db: Session, force: bool = False) -> dict[str, Any]:
    """
    Scarica classifiche, gol fatti/subiti casa/trasferta e risultati reali da
    football-data.org oppure API-Football (con cache 15 min).
    """
    if not settings.has_stats_api:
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

    if settings.FOOTBALL_DATA_API_KEY:
        source = "football-data.org"
        headers = {"X-Auth-Token": settings.FOOTBALL_DATA_API_KEY}
        async with httpx.AsyncClient(timeout=18.0, headers=headers) as client:
            for lg in LEAGUES:
                if lg["code"] == "CL":
                    continue
                url = f"https://api.football-data.org/v4/competitions/{lg['fd_code']}/standings"
                try:
                    resp = await client.get(url)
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
        headers = {"x-apisports-key": settings.API_FOOTBALL_KEY}
        season_year = now.year if now.month >= 7 else now.year - 1
        async with httpx.AsyncClient(timeout=18.0, headers=headers) as client:
            for lg in LEAGUES:
                if lg["code"] == "CL":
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


def build_match_analysis(
    match: Match,
    snapshots: list[OddsSnapshot],
    all_team_stats: list[TeamStats],
    min_edge_pct: float = 2.0,
) -> dict[str, Any]:
    """
    Assembla per una singola partita:
    - Quote per bookmaker + miglior quota evidenziata
    - Rimozione margine (de-vig) e consenso di mercato
    - Modello Poisson (1X2, Over/Under 2.5, Gol/NoGol)
    - Value bet + livello di fiducia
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

    # Calcola consenso & de-vig per ogni mercato
    markets_odds: dict[str, Any] = {}
    for mkt in ("1X2", "OU25", "BTTS"):
        bm_map = dict(latest_by_market_bm.get(mkt, {}))
        markets_odds[mkt] = compute_market_consensus(bm_map)

    # Calcola modello Poisson
    h_stats = _find_team_stats(all_team_stats, match.league_code, match.home_team)
    a_stats = _find_team_stats(all_team_stats, match.league_code, match.away_team)
    avg_h, avg_a = _league_goal_averages(all_team_stats, match.league_code)
    lam_h, lam_a, min_sample = compute_expected_goals(h_stats, a_stats, avg_h, avg_a)
    poisson_res = poisson_match_probabilities(lam_h, lam_a)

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
        movements.append({
            "match_id": match.id,
            "match_label": f"{match.home_team} - {match.away_team}",
            "league_name": match.league_name,
            "commence_time": match.commence_time.isoformat(),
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

    return {
        "id": match.id,
        "external_id": match.external_id,
        "league_code": match.league_code,
        "league_name": match.league_name,
        "home_team": match.home_team,
        "away_team": match.away_team,
        "commence_time": match.commence_time.isoformat(),
        "status": match.status,
        "home_score": match.home_score,
        "away_score": match.away_score,
        "is_demo": match.is_demo,
        "home_form": h_stats["form"] if h_stats else "",
        "away_form": a_stats["form"] if a_stats else "",
        "poisson": poisson_res,
        "markets": markets_odds,
        "value_bets": value_bets,
        "movements": movements,
    }


def get_sync_status(db: Session) -> dict[str, Any]:
    odds_cache = db.query(ApiCache).filter(ApiCache.cache_key == "the_odds_api_all_leagues").first()
    stats_cache = db.query(ApiCache).filter(ApiCache.cache_key == "football_stats_sync").first()
    return {
        "sync_interval_minutes": settings.SYNC_INTERVAL_MINUTES,
        "odds_api_configured": settings.has_odds_api,
        "stats_api_configured": settings.has_stats_api,
        "ai_provider": settings.ai_provider,
        "is_demo_mode": not settings.has_odds_api,
        "odds_last_sync": odds_cache.fetched_at.isoformat() if odds_cache else None,
        "odds_next_sync": odds_cache.expires_at.isoformat() if odds_cache else None,
        "odds_requests_remaining": odds_cache.requests_remaining if odds_cache else None,
        "odds_requests_used": odds_cache.requests_used if odds_cache else None,
        "stats_last_sync": stats_cache.fetched_at.isoformat() if stats_cache else None,
    }
