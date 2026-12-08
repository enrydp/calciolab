from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import Bet, Match, User
from app.schemas import BetCreateRequest, BetUpdateRequest
from app.services.analytics import (
    compute_bet_profit,
    compute_clv_pct,
    compute_user_stats,
    lookup_market_closing_line,
)
from app.services.bet_settlement import auto_settle_pending_bets

router = APIRouter(prefix="/api/bets", tags=["Registro Personale"])

VALID_STATUSES = {"PENDING", "WON", "LOST", "VOID"}


def _serialize_bet(b: Bet) -> dict:
    return {
        "id": b.id,
        "user_id": b.user_id,
        "match_id": b.match_id,
        "league_name": b.league_name,
        "match_label": b.match_label,
        "commence_time": b.commence_time.isoformat() if b.commence_time else None,
        "market": b.market,
        "selection": b.selection,
        "odds": b.odds,
        "stake": b.stake,
        "bookmaker": b.bookmaker,
        "status": b.status,
        "profit": b.profit,
        "closing_odds": b.closing_odds,
        "closing_fair_odds": b.closing_fair_odds,
        "clv_pct": b.clv_pct,
        "notes": b.notes,
        "is_shared": b.is_shared,
        "shared_at": b.shared_at.isoformat() if b.shared_at else None,
        "created_at": b.created_at.isoformat(),
        "settled_at": b.settled_at.isoformat() if b.settled_at else None,
    }


@router.get("")
def list_my_bets(
    status: str | None = Query(default=None),
    league: str | None = Query(default=None),
    market: str | None = Query(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(Bet).filter(Bet.user_id == user.id)
    if status and status != "ALL":
        q = q.filter(Bet.status == status.upper())
    if league and league != "ALL":
        q = q.filter(Bet.league_name == league)
    if market and market != "ALL":
        q = q.filter(Bet.market == market)
    bets = q.order_by(Bet.created_at.desc()).all()
    return {"bets": [_serialize_bet(b) for b in bets]}


@router.post("")
def create_bet(
    payload: BetCreateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    st = payload.status.upper()
    if st not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail="Stato giocata non valido.")

    now = datetime.now(timezone.utc)
    commence_dt = payload.commence_time
    league_name = payload.league_name
    match_label = payload.match_label.strip()
    closing_odd = payload.closing_odds
    closing_fair = None

    if payload.match_id:
        m = db.query(Match).filter(Match.id == payload.match_id).first()
        if m:
            commence_dt = m.commence_time
            league_name = m.league_name
            if not match_label:
                match_label = f"{m.home_team} - {m.away_team}"
            mkt_close, mkt_fair = lookup_market_closing_line(db, m.id, payload.market, payload.selection)
            if closing_odd is None and mkt_close is not None:
                closing_odd = mkt_close
                closing_fair = mkt_fair

    # Regola bacheca: condivisione consentita solo PRIMA dell'inizio della partita
    if payload.is_shared:
        if commence_dt:
            c_aware = commence_dt if commence_dt.tzinfo else commence_dt.replace(tzinfo=timezone.utc)
            if c_aware <= now:
                raise HTTPException(
                    status_code=400,
                    detail="Puoi condividere in bacheca solo giocate prima del calcio d'inizio della partita.",
                )
        if st != "PENDING":
            raise HTTPException(
                status_code=400,
                detail="Solo le giocate in attesa (pre-match) possono essere condivise in bacheca.",
            )

    closing_fair, clv_pct = compute_clv_pct(payload.odds, closing_odd, closing_fair)
    profit = compute_bet_profit(st, payload.odds, payload.stake)

    bet = Bet(
        user_id=user.id,
        match_id=payload.match_id,
        league_name=league_name,
        match_label=match_label,
        commence_time=commence_dt,
        market=payload.market,
        selection=payload.selection.strip(),
        odds=round(payload.odds, 2),
        stake=round(payload.stake, 2),
        bookmaker=payload.bookmaker.strip() or user.favorite_bookmaker,
        status=st,
        profit=profit,
        closing_odds=closing_odd,
        closing_fair_odds=closing_fair,
        clv_pct=clv_pct,
        notes=payload.notes.strip() if payload.notes else None,
        is_shared=payload.is_shared,
        shared_at=now if payload.is_shared else None,
        settled_at=now if st in ("WON", "LOST", "VOID") else None,
    )
    db.add(bet)
    db.commit()
    db.refresh(bet)
    return _serialize_bet(bet)


@router.patch("/{bet_id}")
def update_bet(
    bet_id: int,
    payload: BetUpdateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    bet = db.query(Bet).filter(Bet.id == bet_id, Bet.user_id == user.id).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Giocata non trovata.")

    now = datetime.now(timezone.utc)

    if payload.odds is not None:
        bet.odds = round(payload.odds, 2)
    if payload.stake is not None:
        bet.stake = round(payload.stake, 2)
    if payload.notes is not None:
        bet.notes = payload.notes.strip()
    if payload.closing_odds is not None:
        bet.closing_odds = round(payload.closing_odds, 2)
        bet.closing_fair_odds = None  # ricalcola da nuova closing_odds
    if payload.status is not None:
        st = payload.status.upper()
        if st not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail="Stato giocata non valido.")
        bet.status = st
        bet.settled_at = now if st in ("WON", "LOST", "VOID") else None

    if payload.is_shared is not None:
        if payload.is_shared and not bet.is_shared:
            if bet.commence_time:
                c_aware = bet.commence_time if bet.commence_time.tzinfo else bet.commence_time.replace(tzinfo=timezone.utc)
                if c_aware <= now:
                    raise HTTPException(
                        status_code=400,
                        detail="La partita è già iniziata: non puoi più condividere questa giocata in bacheca.",
                    )
            if bet.status != "PENDING":
                raise HTTPException(
                    status_code=400,
                    detail="Puoi condividere in bacheca solo giocate pre-match in attesa.",
                )
            bet.is_shared = True
            bet.shared_at = now
        elif not payload.is_shared:
            bet.is_shared = False

    # Se collegata a partita e closing_odds mancante, prova aggiornamento automatico dal mercato
    if bet.closing_odds is None and bet.match_id:
        mkt_close, mkt_fair = lookup_market_closing_line(db, bet.match_id, bet.market, bet.selection)
        if mkt_close is not None:
            bet.closing_odds = mkt_close
            bet.closing_fair_odds = mkt_fair

    fair, clv = compute_clv_pct(bet.odds, bet.closing_odds, bet.closing_fair_odds)
    bet.closing_fair_odds = fair
    bet.clv_pct = clv
    bet.profit = compute_bet_profit(bet.status, bet.odds, bet.stake)

    db.commit()
    db.refresh(bet)
    return _serialize_bet(bet)


@router.delete("/{bet_id}")
def delete_bet(
    bet_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    bet = db.query(Bet).filter(Bet.id == bet_id, Bet.user_id == user.id).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Giocata non trovata.")
    db.delete(bet)
    db.commit()
    return {"ok": True}


@router.get("/stats/me")
def get_my_stats(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    bets = db.query(Bet).filter(Bet.user_id == user.id).all()
    return compute_user_stats(bets)


@router.post("/auto-settle")
async def trigger_auto_settle(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await auto_settle_pending_bets(db, user=user, scope="user")
