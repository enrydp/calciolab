from __future__ import annotations
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any
from sqlalchemy.orm import Session

from app.models import Bet, Match, OddsSnapshot, User
from app.services.poisson import compute_market_consensus


def compute_bet_profit(status: str, odds: float, stake: float) -> float:
    st = (status or "PENDING").upper()
    if st == "WON":
        return round(stake * (odds - 1.0), 2)
    if st == "LOST":
        return round(-stake, 2)
    return 0.0


def compute_clv_pct(taken_odds: float, closing_odds: float | None, closing_fair_odds: float | None = None) -> tuple[float | None, float | None]:
    """
    Calcola il Closing Line Value (CLV %):
    confronta la quota presa dall'utente con la quota fair di chiusura (senza margine).
    Se è fornita solo closing_odds (con margine), stima closing_fair_odds rimuovendo un aggio medio del 4.5%.
    CLV > 0% indica che l'utente ha battuto il mercato di chiusura (valore reale nel lungo periodo).
    """
    fair = closing_fair_odds
    if fair is None and closing_odds is not None and closing_odds > 1.0:
        # Rimozione aggio stimato (4.5%) per confronto fair
        fair = round(closing_odds * 1.045, 3) if closing_odds < 1.15 else round(1.0 / ((1.0 / closing_odds) / 1.045), 3)
    if fair and fair > 1.0:
        clv = round(((taken_odds / fair) - 1.0) * 100.0, 2)
        return fair, clv
    return None, None


def lookup_market_closing_line(
    db: Session,
    match_id: int | None,
    market: str,
    selection: str,
) -> tuple[float | None, float | None]:
    """
    Recupera l'ultima quota di mercato (e la quota fair no-vig di consenso)
    per una partita collegata nel DB.
    """
    if not match_id:
        return None, None
    snaps = (
        db.query(OddsSnapshot)
        .filter(OddsSnapshot.match_id == match_id, OddsSnapshot.market == market)
        .order_by(OddsSnapshot.captured_at.asc())
        .all()
    )
    if not snaps:
        return None, None

    latest_by_bm: dict[str, dict[str, float]] = defaultdict(dict)
    for s in snaps:
        latest_by_bm[s.bookmaker][s.selection] = s.odds

    consensus = compute_market_consensus(dict(latest_by_bm)).get("consensus", {})
    sel_info = consensus.get(selection)
    if not sel_info:
        return None, None
    return float(sel_info["best_odds"]), float(sel_info["fair_odds"])


def compute_user_stats(bets: list[Bet]) -> dict[str, Any]:
    ordered = sorted(bets, key=lambda b: b.created_at)
    settled = [b for b in ordered if b.status in ("WON", "LOST", "VOID")]
    graded = [b for b in ordered if b.status in ("WON", "LOST")]
    pending = [b for b in ordered if b.status == "PENDING"]

    wins = sum(1 for b in graded if b.status == "WON")
    losses = sum(1 for b in graded if b.status == "LOST")
    voids = sum(1 for b in settled if b.status == "VOID")

    total_staked_graded = sum(b.stake for b in graded)
    total_profit = sum(b.profit for b in settled)
    roi_pct = round((total_profit / total_staked_graded) * 100.0, 2) if total_staked_graded > 0 else 0.0
    win_rate_pct = round((wins / len(graded)) * 100.0, 2) if graded else 0.0
    avg_odds = round(sum(b.odds for b in ordered) / len(ordered), 2) if ordered else 0.0
    avg_stake = round(sum(b.stake for b in ordered) / len(ordered), 2) if ordered else 0.0

    # Serie di vincite (attuale e migliore)
    current_streak = 0
    best_streak = 0
    running = 0
    for b in graded:
        if b.status == "WON":
            running += 1
            if running > best_streak:
                best_streak = running
        else:
            running = 0
    current_streak = running

    # CLV
    clv_bets = [b for b in ordered if b.clv_pct is not None]
    avg_clv_pct = round(sum(b.clv_pct for b in clv_bets) / len(clv_bets), 2) if clv_bets else None
    beat_clv_count = sum(1 for b in clv_bets if (b.clv_pct or 0) > 0)
    beat_clv_pct = round((beat_clv_count / len(clv_bets)) * 100.0, 2) if clv_bets else None

    # Andamento nel tempo (timeline cumulativa)
    timeline: list[dict[str, Any]] = []
    cum_profit = 0.0
    cum_staked = 0.0
    for idx, b in enumerate(graded, start=1):
        cum_profit += b.profit
        cum_staked += b.stake
        dt_ref = b.settled_at or b.created_at
        timeline.append({
            "index": idx,
            "date": dt_ref.strftime("%d/%m"),
            "iso_date": dt_ref.isoformat(),
            "match_label": b.match_label,
            "profit_delta": round(b.profit, 2),
            "cumulative_profit": round(cum_profit, 2),
            "cumulative_roi_pct": round((cum_profit / cum_staked) * 100.0, 2) if cum_staked > 0 else 0.0,
        })

    # Rendimento per campionato
    def _group_breakdown(key_fn) -> list[dict[str, Any]]:
        buckets: dict[str, dict[str, Any]] = defaultdict(
            lambda: {"bets": 0, "wins": 0, "losses": 0, "staked": 0.0, "profit": 0.0, "clv_list": []}
        )
        for b in graded:
            k = key_fn(b) or "Altro"
            buckets[k]["bets"] += 1
            if b.status == "WON":
                buckets[k]["wins"] += 1
            else:
                buckets[k]["losses"] += 1
            buckets[k]["staked"] += b.stake
            buckets[k]["profit"] += b.profit
            if b.clv_pct is not None:
                buckets[k]["clv_list"].append(b.clv_pct)
        out = []
        for k, d in buckets.items():
            out.append({
                "name": k,
                "bets": d["bets"],
                "wins": d["wins"],
                "losses": d["losses"],
                "win_rate_pct": round((d["wins"] / d["bets"]) * 100.0, 2) if d["bets"] else 0.0,
                "staked": round(d["staked"], 2),
                "profit": round(d["profit"], 2),
                "roi_pct": round((d["profit"] / d["staked"]) * 100.0, 2) if d["staked"] > 0 else 0.0,
                "avg_clv_pct": round(sum(d["clv_list"]) / len(d["clv_list"]), 2) if d["clv_list"] else None,
            })
        out.sort(key=lambda x: x["profit"], reverse=True)
        return out

    by_league = _group_breakdown(lambda b: b.league_name)
    by_market = _group_breakdown(lambda b: b.market)
    by_bookmaker = _group_breakdown(lambda b: b.bookmaker)

    return {
        "total_bets": len(ordered),
        "settled_bets": len(settled),
        "pending_bets": len(pending),
        "wins": wins,
        "losses": losses,
        "voids": voids,
        "total_staked": round(total_staked_graded, 2),
        "total_profit": round(total_profit, 2),
        "roi_pct": roi_pct,
        "win_rate_pct": win_rate_pct,
        "avg_odds": avg_odds,
        "avg_stake": avg_stake,
        "current_win_streak": current_streak,
        "best_win_streak": best_streak,
        "clv": {
            "tracked_bets": len(clv_bets),
            "avg_clv_pct": avg_clv_pct,
            "beat_closing_line_count": beat_clv_count,
            "beat_closing_line_pct": beat_clv_pct,
            "verdict": (
                "Valore reale positivo: stai battendo la quota di chiusura in media."
                if (avg_clv_pct is not None and avg_clv_pct > 0.5)
                else (
                    "In linea con il mercato di chiusura."
                    if (avg_clv_pct is not None and avg_clv_pct >= -0.5)
                    else (
                        "CLV negativo: valuta di entrare prima sui movimenti quota o cercare quote migliori."
                        if avg_clv_pct is not None
                        else "Aggiungi o collega partite per tracciare il Closing Line Value."
                    )
                )
            ),
        },
        "timeline": timeline,
        "by_league": by_league,
        "by_market": by_market,
        "by_bookmaker": by_bookmaker,
    }


def compute_group_leaderboard(db: Session, period: str = "all", sort_by: str = "roi") -> list[dict[str, Any]]:
    now = datetime.now(timezone.utc)
    cutoff = None
    if period == "week":
        cutoff = now - timedelta(days=7)
    elif period == "month":
        cutoff = now - timedelta(days=30)

    users = db.query(User).order_by(User.id.asc()).all()
    rows: list[dict[str, Any]] = []
    for u in users:
        q = db.query(Bet).filter(Bet.user_id == u.id)
        if cutoff:
            q = q.filter(Bet.created_at >= cutoff)
        bets = q.all()
        st = compute_user_stats(bets)
        rows.append({
            "user_id": u.id,
            "username": u.username,
            "avatar_color": u.avatar_color,
            "favorite_bookmaker": u.favorite_bookmaker,
            "total_bets": st["total_bets"],
            "settled_bets": st["settled_bets"],
            "wins": st["wins"],
            "losses": st["losses"],
            "win_rate_pct": st["win_rate_pct"],
            "total_profit": st["total_profit"],
            "roi_pct": st["roi_pct"],
            "current_win_streak": st["current_win_streak"],
            "best_win_streak": st["best_win_streak"],
            "avg_clv_pct": st["clv"]["avg_clv_pct"],
            "beat_closing_line_pct": st["clv"]["beat_closing_line_pct"],
        })

    sort_key_map = {
        "roi": lambda r: (r["roi_pct"], r["total_profit"]),
        "profit": lambda r: (r["total_profit"], r["roi_pct"]),
        "streak": lambda r: (r["current_win_streak"], r["best_win_streak"], r["roi_pct"]),
        "clv": lambda r: (r["avg_clv_pct"] if r["avg_clv_pct"] is not None else -999.0, r["roi_pct"]),
        "win_rate": lambda r: (r["win_rate_pct"], r["wins"]),
    }
    key_fn = sort_key_map.get(sort_by, sort_key_map["roi"])
    rows.sort(key=key_fn, reverse=True)
    for idx, r in enumerate(rows, start=1):
        r["rank"] = idx
    return rows
