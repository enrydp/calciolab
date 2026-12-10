from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.models import AiPickEvaluation, AiRequestHistory, Match
from app.services.analytics import compute_clv_pct, lookup_market_closing_line
from app.services.bet_settlement import (
    LEAGUE_NAME_TO_CODE,
    _fetch_scores_espn_public,
    _find_matching_score,
    evaluate_bet_outcome,
    split_match_label,
    teams_match,
)

logger = logging.getLogger("calciolab.ai_performance")

PROVIDER_LABELS = {
    "gemini": "Google Gemini",
    "openrouter": "OpenRouter Free",
    "deepseek": "DeepSeek",
    "openai": "OpenAI / ChatGPT",
    "poisson": "Modello Poisson (Baseline)",
}


def _normalize_provider_id(raw_provider: str | None) -> tuple[str, str]:
    """Estrae (provider_id, model_name) da stringhe tipo 'gemini / gemini-2.5-flash (gruppo)'."""
    txt = (raw_provider or "").strip()
    low = txt.lower()
    if not txt or "locale" in low or "poisson" in low:
        return "poisson", "poisson-dixon-coles"
    for pid in ("gemini", "openrouter", "deepseek", "openai"):
        if low.startswith(pid):
            model = ""
            if "/" in txt:
                after = txt.split("/", 1)[1].strip()
                model = after.split("(", 1)[0].strip()
            return pid, model
    return low[:36], ""


def _parse_iso_dt(raw: Any) -> datetime | None:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def record_ai_pick_evaluations(
    db: Session,
    *,
    history_id: int | None,
    user_id: int | None,
    source_kind: str,
    provider: str,
    model_name: str,
    risk_profile: str,
    picks: list[dict[str, Any]],
) -> int:
    """Salva i pronostici emessi da un provider AI (o dalla baseline Poisson) per il tracking post-partita."""
    if not picks:
        return 0
    pid, inferred_model = _normalize_provider_id(provider)
    mname = (model_name or inferred_model or "")[:120]
    created = 0
    for pk in picks:
        if not isinstance(pk, dict):
            continue
        odd = float(pk.get("best_odds") or 0.0)
        if odd <= 1.0:
            continue
        mkt = str(pk.get("market") or "").strip()
        sel = str(pk.get("selection") or "").strip()
        if not mkt or not sel:
            continue
        mid = pk.get("match_id")
        try:
            mid_int = int(mid) if mid is not None else None
        except Exception:
            mid_int = None

        row = AiPickEvaluation(
            history_id=history_id,
            user_id=user_id,
            match_id=mid_int,
            match_label=str(pk.get("match_label") or "")[:200],
            league_name=str(pk.get("league_name") or "")[:80],
            commence_time=_parse_iso_dt(pk.get("commence_time")),
            source_kind=source_kind[:30],
            provider=pid,
            model_name=mname,
            risk_profile=(risk_profile or "BILANCIATO").upper()[:20],
            market=mkt[:30],
            selection=sel[:60],
            odds=round(odd, 2),
            stake_units=round(float(pk.get("suggested_stake_units") or 1.0), 2),
            ai_prob_pct=(
                round(float(pk["ai_prob_pct"]), 2) if pk.get("ai_prob_pct") is not None else None
            ),
            model_prob_pct=(
                round(float(pk["model_prob_pct"]), 2) if pk.get("model_prob_pct") is not None else None
            ),
            market_fair_prob_pct=(
                round(float(pk["market_fair_prob_pct"]), 2)
                if pk.get("market_fair_prob_pct") is not None
                else None
            ),
            sharp_fair_prob_pct=(
                round(float(pk["sharp_fair_prob_pct"]), 2)
                if pk.get("sharp_fair_prob_pct") is not None
                else None
            ),
            trap_risk=str(pk.get("trap_risk"))[:20] if pk.get("trap_risk") else None,
            status="PENDING",
        )
        db.add(row)
        created += 1

    if created:
        db.commit()
    return created


def backfill_ai_evaluations_from_history(db: Session, limit: int = 120) -> int:
    """Importa eventuali pronostici storici già salvati in AiRequestHistory non ancora presenti in AiPickEvaluation."""
    existing_hids = {
        r[0]
        for r in db.query(AiPickEvaluation.history_id)
        .filter(AiPickEvaluation.history_id.isnot(None))
        .distinct()
        .all()
    }
    rows = (
        db.query(AiRequestHistory)
        .filter(AiRequestHistory.kind.in_(["RECOMMENDATIONS", "COMPARE_PREDICTIONS"]))
        .order_by(AiRequestHistory.created_at.desc())
        .limit(limit)
        .all()
    )
    added = 0
    for h in rows:
        if h.id in existing_hids:
            continue
        try:
            res = json.loads(h.response_json or "{}")
        except Exception:
            continue
        profile = str(res.get("risk_profile") or "BILANCIATO")
        if h.kind == "RECOMMENDATIONS":
            picks = res.get("picks") or []
            if picks:
                added += record_ai_pick_evaluations(
                    db,
                    history_id=h.id,
                    user_id=h.user_id,
                    source_kind="RECOMMENDATIONS",
                    provider=str(res.get("provider") or h.provider or "poisson"),
                    model_name="",
                    risk_profile=profile,
                    picks=picks,
                )
        elif h.kind == "COMPARE_PREDICTIONS":
            for prov_res in res.get("results") or []:
                if prov_res.get("status") != "ok":
                    continue
                added += record_ai_pick_evaluations(
                    db,
                    history_id=h.id,
                    user_id=h.user_id,
                    source_kind="COMPARE_PREDICTIONS",
                    provider=str(prov_res.get("provider") or ""),
                    model_name=str(prov_res.get("model") or ""),
                    risk_profile=profile,
                    picks=prov_res.get("picks") or [],
                )
            p_base = res.get("poisson_baseline") or []
            if p_base:
                added += record_ai_pick_evaluations(
                    db,
                    history_id=h.id,
                    user_id=h.user_id,
                    source_kind="POISSON_BASELINE",
                    provider="poisson",
                    model_name="poisson-dixon-coles",
                    risk_profile=profile,
                    picks=p_base,
                )
    return added


def settle_pending_ai_picks(db: Session) -> dict[str, Any]:
    """
    Valuta automaticamente tutti gli AiPickEvaluation PENDING la cui partita è FINISHED con punteggio reale nel DB.
    Calcola anche profitto flat 1u, profitto a stake e CLV (rispetto alle quote di chiusura nel DB).
    """
    pending = (
        db.query(AiPickEvaluation)
        .filter(AiPickEvaluation.status == "PENDING")
        .order_by(AiPickEvaluation.created_at.desc())
        .all()
    )
    if not pending:
        return {"checked": 0, "settled": 0}

    finished_matches = (
        db.query(Match)
        .filter(
            Match.status == "FINISHED",
            Match.home_score.isnot(None),
            Match.away_score.isnot(None),
        )
        .all()
    )
    finished_by_id = {m.id: m for m in finished_matches}
    now = datetime.now(timezone.utc)
    settled_count = 0

    for ev in pending:
        match: Match | None = finished_by_id.get(ev.match_id) if ev.match_id else None
        if match is None and ev.match_label:
            parsed = split_match_label(ev.match_label)
            if parsed:
                ht, at = parsed
                for cand in finished_matches:
                    if teams_match(cand.home_team, ht) and teams_match(cand.away_team, at):
                        match = cand
                        break
        if match is None or match.home_score is None or match.away_score is None:
            continue

        hg, ag = int(match.home_score), int(match.away_score)
        outcome = evaluate_bet_outcome(ev.market, ev.selection, hg, ag)
        if outcome is None:
            continue

        ev.status = outcome
        ev.home_score = hg
        ev.away_score = ag
        ev.settled_at = now

        stake_u = max(0.5, float(ev.stake_units or 1.0))
        if outcome == "WON":
            ev.profit_units_flat = round(ev.odds - 1.0, 4)
            ev.profit_units_staked = round(stake_u * (ev.odds - 1.0), 4)
        elif outcome == "LOST":
            ev.profit_units_flat = -1.0
            ev.profit_units_staked = round(-stake_u, 4)
        else:
            ev.profit_units_flat = 0.0
            ev.profit_units_staked = 0.0

        # Calcola CLV usando le ultime quote registrate (closing line) su quel match/mercato/esito
        try:
            closing_raw, closing_fair = lookup_market_closing_line(db, match.id, ev.market, ev.selection)
            if closing_raw is not None:
                ev.closing_odds = closing_raw
                fair_val, clv_val = compute_clv_pct(ev.odds, closing_raw, closing_fair)
                ev.closing_fair_odds = fair_val
                ev.clv_pct = clv_val
        except Exception as exc:
            logger.debug("CLV calcolo AI pick %s saltato: %s", ev.id, exc)

        settled_count += 1

    if settled_count:
        db.commit()
    return {"checked": len(pending), "settled": settled_count}


async def settle_pending_ai_picks_with_remote_scores(db: Session) -> dict[str, Any]:
    """
    Recupera i risultati finali via ESPN pubblico (0 crediti) per eventuali partite dei pick AI
    già iniziate da >= 95 minuti senza score in DB, poi esegue il settlement automatico.
    """
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=95)
    pending = db.query(AiPickEvaluation).filter(AiPickEvaluation.status == "PENDING").all()
    if not pending:
        return {"checked": 0, "settled": 0}

    mids = {p.match_id for p in pending if p.match_id}
    matches_by_id = {m.id: m for m in db.query(Match).filter(Match.id.in_(mids)).all()} if mids else {}
    leagues_needed: set[str] = set()
    earliest_dt = now - timedelta(days=7)
    need_fetch_matches: list[Match] = []

    for p in pending:
        m = matches_by_id.get(p.match_id) if p.match_id else None
        if m and m.home_score is not None and m.away_score is not None and (m.status or "").upper() == "FINISHED":
            continue
        eff_dt = p.commence_time or (m.commence_time if m else None)
        if eff_dt is not None:
            dt_utc = eff_dt if eff_dt.tzinfo else eff_dt.replace(tzinfo=timezone.utc)
            if dt_utc > cutoff:
                continue
            if dt_utc < earliest_dt:
                earliest_dt = max(now - timedelta(days=21), dt_utc - timedelta(days=1))
        if m is not None:
            need_fetch_matches.append(m)
            if m.league_code:
                leagues_needed.add(m.league_code)
        elif p.league_name:
            code = LEAGUE_NAME_TO_CODE.get(p.league_name.strip().lower())
            if code:
                leagues_needed.add(code)

    if need_fetch_matches and leagues_needed:
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                espn_res = await _fetch_scores_espn_public(client, leagues_needed, earliest_dt, now + timedelta(days=1))
            updated_any = False
            for m in need_fetch_matches:
                found = _find_matching_score(m.home_team, m.away_team, m.commence_time, espn_res, external_id=m.external_id)
                if found:
                    m.home_score = int(found["home_score"])
                    m.away_score = int(found["away_score"])
                    m.status = "FINISHED"
                    m.updated_at = now
                    updated_any = True
            if updated_any:
                db.commit()
        except Exception as exc:
            logger.debug("Fetch remoto risultati AI performance saltato: %s", exc)

    return settle_pending_ai_picks(db)


def get_ai_performance_summary(
    db: Session,
    risk_profile: str | None = None,
    market: str | None = None,
    days: int | None = None,
) -> dict[str, Any]:
    """
    Aggrega hit rate, ROI (flat 1u e pesato a stake), Brier Score (AI vs Poisson) e CLV medio
    per ciascun provider AI confrontato con la baseline Poisson.
    """
    # Assicura backfill da storico + settlement automatico sui match già terminati
    backfill_ai_evaluations_from_history(db)
    settle_res = settle_pending_ai_picks(db)

    q = db.query(AiPickEvaluation)
    if risk_profile and risk_profile.strip().upper() not in ("", "ALL"):
        q = q.filter(AiPickEvaluation.risk_profile == risk_profile.strip().upper())
    if market and market.strip().upper() not in ("", "ALL"):
        q = q.filter(AiPickEvaluation.market == market.strip().upper())
    if days and days > 0:
        from datetime import timedelta
        cutoff = datetime.now(timezone.utc) - timedelta(days=int(days))
        q = q.filter(AiPickEvaluation.created_at >= cutoff)

    rows = q.order_by(AiPickEvaluation.created_at.desc()).all()

    by_provider: dict[str, list[AiPickEvaluation]] = defaultdict(list)
    by_market: dict[str, list[AiPickEvaluation]] = defaultdict(list)
    for r in rows:
        by_provider[r.provider].append(r)
        by_market[r.market].append(r)

    def _agg_bucket(items: list[AiPickEvaluation]) -> dict[str, Any]:
        total = len(items)
        pending = sum(1 for x in items if x.status == "PENDING")
        won = sum(1 for x in items if x.status == "WON")
        lost = sum(1 for x in items if x.status == "LOST")
        void = sum(1 for x in items if x.status == "VOID")
        decided = won + lost
        settled = decided + void

        flat_profit = sum(float(x.profit_units_flat or 0.0) for x in items if x.status in ("WON", "LOST"))
        staked_profit = sum(float(x.profit_units_staked or 0.0) for x in items if x.status in ("WON", "LOST"))
        staked_total = sum(max(0.5, float(x.stake_units or 1.0)) for x in items if x.status in ("WON", "LOST"))

        avg_odds = round(sum(float(x.odds) for x in items) / total, 2) if total else 0.0
        hit_rate = round((won / decided) * 100.0, 2) if decided else 0.0
        roi_flat = round((flat_profit / decided) * 100.0, 2) if decided else 0.0
        roi_staked = round((staked_profit / staked_total) * 100.0, 2) if staked_total > 0 else 0.0

        # Brier score (più basso = probabilità meglio calibrate; 0.25 = lancio moneta)
        brier_ai_vals: list[float] = []
        brier_model_vals: list[float] = []
        clv_vals: list[float] = []
        beat_clv = 0
        for x in items:
            if x.clv_pct is not None:
                clv_vals.append(float(x.clv_pct))
                if float(x.clv_pct) > 0:
                    beat_clv += 1
            if x.status not in ("WON", "LOST"):
                continue
            y = 1.0 if x.status == "WON" else 0.0
            if x.ai_prob_pct is not None:
                p_ai = max(0.01, min(0.99, float(x.ai_prob_pct) / 100.0))
                brier_ai_vals.append((p_ai - y) ** 2)
            if x.model_prob_pct is not None:
                p_m = max(0.01, min(0.99, float(x.model_prob_pct) / 100.0))
                brier_model_vals.append((p_m - y) ** 2)

        return {
            "total_picks": total,
            "settled_picks": settled,
            "pending_picks": pending,
            "won": won,
            "lost": lost,
            "void": void,
            "hit_rate_pct": hit_rate,
            "avg_odds": avg_odds,
            "profit_units_flat": round(flat_profit, 2),
            "roi_flat_pct": roi_flat,
            "profit_units_staked": round(staked_profit, 2),
            "roi_staked_pct": roi_staked,
            "brier_ai": round(sum(brier_ai_vals) / len(brier_ai_vals), 4) if brier_ai_vals else None,
            "brier_poisson": round(sum(brier_model_vals) / len(brier_model_vals), 4) if brier_model_vals else None,
            "avg_clv_pct": round(sum(clv_vals) / len(clv_vals), 2) if clv_vals else None,
            "beat_clv_pct": round((beat_clv / len(clv_vals)) * 100.0, 1) if clv_vals else None,
            "clv_tracked": len(clv_vals),
        }

    leaderboard: list[dict[str, Any]] = []
    for pid, items in by_provider.items():
        stats = _agg_bucket(items)
        models = sorted({x.model_name for x in items if x.model_name})
        leaderboard.append({
            "provider": pid,
            "label": PROVIDER_LABELS.get(pid, pid.title()),
            "models": models[:3],
            **stats,
        })
    leaderboard.sort(
        key=lambda r: (r["settled_picks"] > 0, r["roi_flat_pct"], r["hit_rate_pct"], r["total_picks"]),
        reverse=True,
    )

    market_breakdown = [
        {"market": mkt, **_agg_bucket(items)}
        for mkt, items in sorted(by_market.items())
    ]

    recent_picks = [
        {
            "id": r.id,
            "provider": r.provider,
            "label": PROVIDER_LABELS.get(r.provider, r.provider.title()),
            "model_name": r.model_name,
            "match_id": r.match_id,
            "match_label": r.match_label,
            "league_name": r.league_name,
            "risk_profile": r.risk_profile,
            "market": r.market,
            "selection": r.selection,
            "odds": r.odds,
            "stake_units": r.stake_units,
            "ai_prob_pct": r.ai_prob_pct,
            "model_prob_pct": r.model_prob_pct,
            "sharp_fair_prob_pct": r.sharp_fair_prob_pct,
            "trap_risk": r.trap_risk,
            "status": r.status,
            "score": (f"{r.home_score}-{r.away_score}" if r.home_score is not None and r.away_score is not None else None),
            "profit_units_flat": r.profit_units_flat,
            "clv_pct": r.clv_pct,
            "created_at": (r.created_at if r.created_at.tzinfo else r.created_at.replace(tzinfo=timezone.utc)).isoformat(),
        }
        for r in rows[:40]
    ]

    overall = _agg_bucket(rows)
    return {
        "overall": overall,
        "newly_settled": settle_res["settled"],
        "by_provider": leaderboard,
        "by_market": market_breakdown,
        "recent_picks": recent_picks,
    }
