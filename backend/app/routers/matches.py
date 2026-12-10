from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import HistoricalMatch, Match, OddsSnapshot, TeamStats, User
from app.schemas import BacktestRequest
from app.services.data_sync import (
    _to_utc,
    build_match_analysis,
    build_recent_games_index,
    get_sync_status,
    is_match_played_or_started,
    sync_btts_odds_for_matches,
    sync_odds_from_the_odds_api,
    sync_stats_from_football_api,
)
from app.services.notifications import notify_new_value_bets
from app.services.poisson import run_poisson_backtest

router = APIRouter(prefix="/api/matches", tags=["Partite, Quote e Analisi"])


@router.get("")
def list_matches(
    league: str | None = Query(default=None),
    only_value_bets: bool = Query(default=False),
    min_edge_pct: float = Query(default=2.0, ge=0.0, le=30.0),
    include_played: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(Match).order_by(Match.commence_time.asc())
    if league and league != "ALL":
        q = q.filter(Match.league_code == league)
    matches = q.all()
    all_stats = db.query(TeamStats).all()

    now = datetime.now(timezone.utc)
    upcoming_matches: list[Match] = []
    played_matches: list[Match] = []
    for m in matches:
        if is_match_played_or_started(m, now=now):
            played_matches.append(m)
        else:
            upcoming_matches.append(m)

    upcoming_matches.sort(key=lambda m: _to_utc(m.commence_time))
    played_matches.sort(key=lambda m: _to_utc(m.commence_time), reverse=True)
    selected_matches = upcoming_matches + played_matches if include_played else upcoming_matches

    recent_idx = build_recent_games_index(db)
    results = []
    for m in selected_matches:
        snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all()
        analysis = build_match_analysis(
            m, snaps, all_stats, min_edge_pct=min_edge_pct, recent_games_index=recent_idx
        )
        if only_value_bets and not analysis["value_bets"]:
            continue
        results.append(analysis)

    return {
        "matches": results,
        "played_count": len(played_matches),
        "upcoming_count": len(upcoming_matches),
        "sync_status": get_sync_status(db, user=user),
    }


@router.get("/sync/status")
def sync_status(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return get_sync_status(db, user=user)


@router.post("/sync")
async def trigger_sync(
    force: bool = Query(default=False),
    league: str | None = Query(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    league_codes = [league.strip().upper()] if league and league.strip().upper() != "ALL" else None
    odds_res = await sync_odds_from_the_odds_api(db, force=force, user=user, league_codes=league_codes)
    stats_res = await sync_stats_from_football_api(db, force=force, user=user)

    # Verifica nuove value bet per notifiche (solo partite ancora da giocare)
    now = datetime.now(timezone.utc)
    matches = [
        m
        for m in db.query(Match).order_by(Match.commence_time.asc()).all()
        if not is_match_played_or_started(m, now=now)
    ]
    all_stats = db.query(TeamStats).all()
    analyzed = [
        build_match_analysis(m, db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all(), all_stats)
        for m in matches
    ]
    alerts_created = await notify_new_value_bets(db, analyzed)

    return {
        "odds": odds_res,
        "stats": stats_res,
        "new_value_bet_alerts": alerts_created,
        "sync_status": get_sync_status(db, user=user),
    }


@router.get("/movements/all")
def list_all_movements(
    min_abs_pct: float = Query(default=3.0, ge=0.0, le=50.0),
    direction: str | None = Query(default=None),  # CALO, RIALZO
    include_played: bool = Query(default=False),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    now = datetime.now(timezone.utc)
    matches = db.query(Match).order_by(Match.commence_time.asc()).all()
    played_count = sum(1 for m in matches if is_match_played_or_started(m, now=now))
    if not include_played:
        matches = [m for m in matches if not is_match_played_or_started(m, now=now)]
    all_stats = db.query(TeamStats).all()
    all_moves = []
    for m in matches:
        snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all()
        analysis = build_match_analysis(m, snaps, all_stats)
        for mv in analysis["movements"]:
            if abs(mv["pct_change"]) < min_abs_pct:
                continue
            if direction and mv["direction"] != direction:
                continue
            mv["status"] = analysis["status"]
            all_moves.append(mv)

    all_moves.sort(key=lambda x: abs(x["pct_change"]), reverse=True)
    return {"movements": all_moves, "played_count": played_count}


@router.get("/backtest/options")
def backtest_options(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    seasons = sorted({r[0] for r in db.query(HistoricalMatch.season).distinct().all()})
    leagues = sorted(
        {(r[0], r[1]) for r in db.query(HistoricalMatch.league_code, HistoricalMatch.league_name).distinct().all()}
    )
    total = db.query(HistoricalMatch).count()
    return {
        "total_historical_matches": total,
        "seasons": seasons,
        "leagues": [{"code": c, "name": n} for c, n in leagues],
    }


@router.post("/backtest")
def execute_backtest(
    payload: BacktestRequest,
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    q = db.query(HistoricalMatch)
    if payload.league_code and payload.league_code != "ALL":
        q = q.filter(HistoricalMatch.league_code == payload.league_code)
    if payload.season and payload.season != "ALL":
        q = q.filter(HistoricalMatch.season == payload.season)
    rows = q.order_by(HistoricalMatch.match_date.asc()).all()

    hist_dicts = [
        {
            "league_code": r.league_code,
            "league_name": r.league_name,
            "season": r.season,
            "match_date": r.match_date,
            "home_team": r.home_team,
            "away_team": r.away_team,
            "home_goals": r.home_goals,
            "away_goals": r.away_goals,
            "odd_1": r.odd_1,
            "odd_x": r.odd_x,
            "odd_2": r.odd_2,
            "odd_over25": r.odd_over25,
            "odd_under25": r.odd_under25,
            "odd_btts_yes": r.odd_btts_yes,
            "odd_btts_no": r.odd_btts_no,
        }
        for r in rows
    ]
    return run_poisson_backtest(
        hist_dicts,
        min_edge_pct=payload.min_edge_pct,
        market_filter=payload.market,
        min_history_matches=payload.min_history_matches,
    )


@router.post("/{match_id}/sync-btts")
async def sync_match_btts(
    match_id: int,
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    match = db.query(Match).filter(Match.id == match_id).first()
    if not match:
        raise HTTPException(status_code=404, detail="Partita non trovata.")
    sync_res = await sync_btts_odds_for_matches(db, [match], user=user, force=force)
    snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == match.id).all()
    all_stats = db.query(TeamStats).all()
    return {
        "btts_sync": sync_res,
        "match": build_match_analysis(match, snaps, all_stats, min_edge_pct=1.0),
        "sync_status": get_sync_status(db, user=user),
    }


@router.get("/{match_id}")
def get_match_detail(
    match_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    match = db.query(Match).filter(Match.id == match_id).first()
    if not match:
        raise HTTPException(status_code=404, detail="Partita non trovata.")
    snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == match.id).all()
    all_stats = db.query(TeamStats).all()
    recent_idx = build_recent_games_index(db)
    return build_match_analysis(match, snaps, all_stats, min_edge_pct=1.0, recent_games_index=recent_idx)
