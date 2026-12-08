from collections import defaultdict
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
import httpx
from sqlalchemy.orm import Session

from app.auth import get_current_user, require_admin
from app.config import settings as runtime_settings
from app.database import get_db
from app.models import Bet, BetComment, BetReaction, GroupSettings, Notification, User
from app.schemas import CommentCreateRequest, GroupSettingsUpdateRequest, ReactionToggleRequest
from app.services.ai_assistant import (
    DEFAULT_OPENROUTER_FREE_MODEL,
    is_openrouter_free_model,
    normalize_openrouter_free_model,
)
from app.services.analytics import compute_group_leaderboard
from app.services.notifications import (
    apply_group_settings_to_runtime,
    get_group_odds_slots_from_model,
    get_or_create_group_settings,
    mask_secret,
    normalize_group_odds_active_slot,
    send_telegram_message,
    set_active_group_odds_slot,
)

router = APIRouter(prefix="/api/group", tags=["Gruppo, Classifica e Bacheca"])

ALLOWED_EMOJIS = ["🔥", "👏", "👀", "💪", "🎯", "⚽"]


@router.get("/leaderboard")
def get_leaderboard(
    period: str = Query(default="all"),  # all, month, week
    sort_by: str = Query(default="roi"),  # roi, profit, streak, clv, win_rate
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    return {
        "period": period,
        "sort_by": sort_by,
        "leaderboard": compute_group_leaderboard(db, period=period, sort_by=sort_by),
    }


@router.get("/board")
def get_group_board(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shared_bets = (
        db.query(Bet)
        .filter(Bet.is_shared.is_(True))
        .order_by(Bet.shared_at.desc(), Bet.created_at.desc())
        .limit(60)
        .all()
    )
    now = datetime.now(timezone.utc)
    items = []
    for b in shared_bets:
        author = b.user
        comments = sorted(b.comments, key=lambda c: c.created_at)
        rx_counts: dict[str, int] = defaultdict(int)
        my_rx: set[str] = set()
        for r in b.reactions:
            rx_counts[r.emoji] += 1
            if r.user_id == current_user.id:
                my_rx.add(r.emoji)

        is_prematch = False
        if b.shared_at and b.commence_time:
            sh = b.shared_at if b.shared_at.tzinfo else b.shared_at.replace(tzinfo=timezone.utc)
            cm = b.commence_time if b.commence_time.tzinfo else b.commence_time.replace(tzinfo=timezone.utc)
            is_prematch = sh < cm

        kickoff_passed = False
        if b.commence_time:
            cm = b.commence_time if b.commence_time.tzinfo else b.commence_time.replace(tzinfo=timezone.utc)
            kickoff_passed = cm <= now

        items.append({
            "id": b.id,
            "author": {
                "id": author.id,
                "username": author.username,
                "avatar_color": author.avatar_color,
            },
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
            "clv_pct": b.clv_pct,
            "notes": b.notes,
            "shared_at": b.shared_at.isoformat() if b.shared_at else b.created_at.isoformat(),
            "is_prematch_verified": is_prematch,
            "kickoff_passed": kickoff_passed,
            "comments": [
                {
                    "id": c.id,
                    "user_id": c.user_id,
                    "username": c.user.username,
                    "avatar_color": c.user.avatar_color,
                    "content": c.content,
                    "created_at": c.created_at.isoformat(),
                }
                for c in comments
            ],
            "reactions": [
                {"emoji": em, "count": rx_counts.get(em, 0), "reacted_by_me": em in my_rx}
                for em in ALLOWED_EMOJIS
            ],
        })

    return {"items": items, "allowed_emojis": ALLOWED_EMOJIS}


@router.post("/board/{bet_id}/comments")
def add_comment(
    bet_id: int,
    payload: CommentCreateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    bet = db.query(Bet).filter(Bet.id == bet_id, Bet.is_shared.is_(True)).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Giocata condivisa non trovata.")
    c = BetComment(bet_id=bet.id, user_id=user.id, content=payload.content.strip())
    db.add(c)
    db.commit()
    db.refresh(c)
    return {
        "id": c.id,
        "user_id": user.id,
        "username": user.username,
        "avatar_color": user.avatar_color,
        "content": c.content,
        "created_at": c.created_at.isoformat(),
    }


@router.post("/board/{bet_id}/reactions")
def toggle_reaction(
    bet_id: int,
    payload: ReactionToggleRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    bet = db.query(Bet).filter(Bet.id == bet_id, Bet.is_shared.is_(True)).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Giocata condivisa non trovata.")
    emoji = payload.emoji.strip()
    if emoji not in ALLOWED_EMOJIS:
        raise HTTPException(status_code=400, detail="Reazione non supportata.")

    existing = (
        db.query(BetReaction)
        .filter(BetReaction.bet_id == bet.id, BetReaction.user_id == user.id, BetReaction.emoji == emoji)
        .first()
    )
    if existing:
        db.delete(existing)
        toggled = False
    else:
        db.add(BetReaction(bet_id=bet.id, user_id=user.id, emoji=emoji))
        toggled = True
    db.commit()
    return {"emoji": emoji, "reacted": toggled}


@router.get("/notifications")
def list_notifications(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    rows = (
        db.query(Notification)
        .filter((Notification.user_id.is_(None)) | (Notification.user_id == user.id))
        .order_by(Notification.created_at.desc())
        .limit(40)
        .all()
    )
    unread = sum(1 for r in rows if not r.is_read)
    return {
        "unread_count": unread,
        "notifications": [
            {
                "id": r.id,
                "kind": r.kind,
                "title": r.title,
                "message": r.message,
                "match_id": r.match_id,
                "is_read": r.is_read,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
    }


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    db.query(Notification).filter(
        (Notification.user_id.is_(None)) | (Notification.user_id == user.id)
    ).update({"is_read": True}, synchronize_session=False)
    db.commit()
    return {"ok": True}


def _serialize_group_settings(gs: GroupSettings) -> dict:
    odds_slots = get_group_odds_slots_from_model(gs)
    configured_odds_slots = [slot for slot, key in odds_slots if key]
    active_odds_slot = normalize_group_odds_active_slot(gs) if configured_odds_slots else None
    return {
        "group_name": gs.group_name,
        "value_bet_min_edge_pct": gs.value_bet_min_edge_pct,
        "telegram_enabled": gs.telegram_enabled,
        "telegram_configured": bool(gs.telegram_bot_token and gs.telegram_chat_id),
        "telegram_chat_id": gs.telegram_chat_id,
        "notify_value_bets": gs.notify_value_bets,
        "active_ai_provider": runtime_settings.ai_provider,
        "gemini_configured": bool((gs.gemini_api_key or "").strip()),
        "gemini_api_key_masked": mask_secret(gs.gemini_api_key),
        "gemini_model": gs.gemini_model or "gemini-2.5-flash",
        "openrouter_configured": bool((gs.openrouter_api_key or "").strip()),
        "openrouter_api_key_masked": mask_secret(gs.openrouter_api_key),
        "openrouter_model": normalize_openrouter_free_model(gs.openrouter_model, strict=False),
        "openai_configured": bool((gs.openai_api_key or "").strip()),
        "openai_api_key_masked": mask_secret(gs.openai_api_key),
        "openai_model": gs.openai_model or "gpt-4o-mini",
        "deepseek_configured": bool((gs.deepseek_api_key or "").strip()),
        "deepseek_api_key_masked": mask_secret(gs.deepseek_api_key),
        "deepseek_model": gs.deepseek_model or "deepseek-chat",
        "ai_provider_preference": (gs.ai_provider_preference or "auto").strip().lower(),
        "the_odds_api_configured": bool(configured_odds_slots),
        "the_odds_api_key_1_configured": bool((gs.the_odds_api_key or "").strip()),
        "the_odds_api_key_masked": mask_secret(gs.the_odds_api_key),
        "the_odds_api_key_2_configured": bool((gs.the_odds_api_key_2 or "").strip()),
        "the_odds_api_key_2_masked": mask_secret(gs.the_odds_api_key_2),
        "the_odds_api_key_3_configured": bool((gs.the_odds_api_key_3 or "").strip()),
        "the_odds_api_key_3_masked": mask_secret(gs.the_odds_api_key_3),
        "the_odds_api_key_4_configured": bool((gs.the_odds_api_key_4 or "").strip()),
        "the_odds_api_key_4_masked": mask_secret(gs.the_odds_api_key_4),
        "the_odds_api_active_slot": active_odds_slot,
        "the_odds_api_configured_count": len(configured_odds_slots),
        "football_data_configured": bool((gs.football_data_api_key or "").strip()),
        "football_data_api_key_masked": mask_secret(gs.football_data_api_key),
        "api_football_configured": bool((gs.api_football_key or "").strip()),
        "api_football_key_masked": mask_secret(gs.api_football_key),
        "ai_daily_limit": gs.ai_daily_limit or 50,
    }


@router.get("/settings")
def get_settings_endpoint(
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    gs = get_or_create_group_settings(db)
    return _serialize_group_settings(gs)


@router.get("/settings/keybackup")
def export_keybackup_endpoint(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    gs = get_or_create_group_settings(db)
    return {
        "app": "Calcio Lab",
        "version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "keys": {
            "gemini_api_key": gs.gemini_api_key or "",
            "gemini_model": gs.gemini_model or "gemini-2.5-flash",
            "openrouter_api_key": gs.openrouter_api_key or "",
            "openrouter_model": normalize_openrouter_free_model(gs.openrouter_model, strict=False),
            "openai_api_key": gs.openai_api_key or "",
            "openai_model": gs.openai_model or "gpt-4o-mini",
            "deepseek_api_key": gs.deepseek_api_key or "",
            "deepseek_model": gs.deepseek_model or "deepseek-chat",
            "ai_provider_preference": (gs.ai_provider_preference or "auto").strip().lower(),
            "the_odds_api_key": gs.the_odds_api_key or "",
            "the_odds_api_key_2": gs.the_odds_api_key_2 or "",
            "the_odds_api_key_3": gs.the_odds_api_key_3 or "",
            "the_odds_api_key_4": gs.the_odds_api_key_4 or "",
            "football_data_api_key": gs.football_data_api_key or "",
            "api_football_key": gs.api_football_key or "",
            "ai_daily_limit": gs.ai_daily_limit or 50,
            "telegram_bot_token": gs.telegram_bot_token or "",
            "telegram_chat_id": gs.telegram_chat_id or "",
        },
    }


@router.post("/settings/test-keys")
async def test_api_keys_endpoint(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    gs = get_or_create_group_settings(db)
    results: dict[str, dict] = {}

    async with httpx.AsyncClient(timeout=12.0) as client:
        # 1. Google Gemini (endpoint metadati modello: 0 token consumati)
        gem_key = (gs.gemini_api_key or "").strip()
        gem_model = (gs.gemini_model or "gemini-2.5-flash").strip()
        if not gem_key:
            results["gemini"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{gem_model}",
                    params={"key": gem_key},
                )
                if resp.status_code == 200:
                    results["gemini"] = {"status": "ok", "ok": True, "message": f"Valida ({gem_model})"}
                else:
                    err_detail = ""
                    try:
                        err_detail = resp.json().get("error", {}).get("message", "")
                    except Exception:
                        pass
                    # Controlla se almeno la chiave è valida interrogando /models
                    list_resp = await client.get(
                        "https://generativelanguage.googleapis.com/v1beta/models",
                        params={"key": gem_key, "pageSize": 50},
                    )
                    if list_resp.status_code == 200:
                        models_data = list_resp.json().get("models", [])
                        valid_ids = [
                            m.get("name", "").replace("models/", "")
                            for m in models_data
                            if "generateContent" in (m.get("supportedGenerationMethods") or [])
                        ]
                        flash_picks = [
                            m for m in valid_ids if any(k in m for k in ("flash", "gemma-3"))
                        ][:4] or valid_ids[:4]
                        sugg = f" Prova: {', '.join(flash_picks)}" if flash_picks else ""
                        results["gemini"] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave valida, ma modello '{gem_model}' non riconosciuto.{sugg}",
                        }
                    else:
                        msg_clean = f": {err_detail[:90]}" if err_detail else ""
                        results["gemini"] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave Gemini non valida (HTTP {resp.status_code}){msg_clean}",
                        }
            except Exception as exc:
                results["gemini"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 1b. OpenRouter (solo modelli free, /auth/key: 0 token consumati)
        or_key = (gs.openrouter_api_key or "").strip()
        or_model = (gs.openrouter_model or DEFAULT_OPENROUTER_FREE_MODEL).strip() or DEFAULT_OPENROUTER_FREE_MODEL
        if not or_key:
            results["openrouter"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        elif not is_openrouter_free_model(or_model):
            results["openrouter"] = {
                "status": "error",
                "ok": False,
                "message": f"Modello '{or_model}' non gratuito: usa 'openrouter/free' o un modello ':free'.",
            }
        else:
            try:
                resp = await client.get(
                    "https://openrouter.ai/api/v1/auth/key",
                    headers={"Authorization": f"Bearer {or_key}"},
                )
                if resp.status_code == 200:
                    key_data = resp.json().get("data") or {}
                    if key_data.get("disabled"):
                        results["openrouter"] = {
                            "status": "error",
                            "ok": False,
                            "message": "Chiave OpenRouter disabilitata",
                        }
                    else:
                        results["openrouter"] = {
                            "status": "ok",
                            "ok": True,
                            "message": f"Valida ({or_model} • solo free)",
                        }
                else:
                    results["openrouter"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["openrouter"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 2. OpenAI (lista modelli: 0 token consumati)
        oai_key = (gs.openai_api_key or "").strip()
        if not oai_key:
            results["openai"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={"Authorization": f"Bearer {oai_key}"},
                )
                if resp.status_code == 200:
                    results["openai"] = {"status": "ok", "ok": True, "message": "Valida"}
                else:
                    results["openai"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["openai"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 2b. DeepSeek (/models: 0 token + saldo opzionale)
        ds_key = (gs.deepseek_api_key or "").strip()
        ds_model = (gs.deepseek_model or "deepseek-chat").strip()
        if not ds_key:
            results["deepseek"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.deepseek.com/models",
                    headers={"Authorization": f"Bearer {ds_key}"},
                )
                if resp.status_code == 200:
                    bal_note = ""
                    try:
                        b_resp = await client.get(
                            "https://api.deepseek.com/user/balance",
                            headers={"Authorization": f"Bearer {ds_key}"},
                        )
                        if b_resp.status_code == 200:
                            b_data = b_resp.json()
                            infos = b_data.get("balance_infos") or []
                            if infos:
                                bal = infos[0].get("total_balance")
                                cur = infos[0].get("currency", "USD")
                                if bal is not None:
                                    bal_note = f", saldo {bal} {cur}"
                    except Exception:
                        pass
                    results["deepseek"] = {"status": "ok", "ok": True, "message": f"Valida ({ds_model}{bal_note})"}
                else:
                    results["deepseek"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["deepseek"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 3. The Odds API (/v4/sports: 0 crediti consumati) — fino a 4 chiavi del gruppo con failover
        odds_slot_defs = [
            (1, "the_odds_api", (gs.the_odds_api_key or "").strip()),
            (2, "the_odds_api_2", (gs.the_odds_api_key_2 or "").strip()),
            (3, "the_odds_api_3", (gs.the_odds_api_key_3 or "").strip()),
            (4, "the_odds_api_4", (gs.the_odds_api_key_4 or "").strip()),
        ]
        valid_odds_slots_with_credits: list[int] = []
        for slot_num, res_key, odds_key in odds_slot_defs:
            if not odds_key:
                results[res_key] = {"status": "missing", "ok": False, "message": "Non configurata"}
                continue
            try:
                resp = await client.get(
                    "https://api.the-odds-api.com/v4/sports/",
                    params={"apiKey": odds_key},
                )
                if resp.status_code == 200:
                    rem = resp.headers.get("x-requests-remaining")
                    rem_int: int | None = None
                    try:
                        if rem is not None:
                            rem_int = int(float(rem))
                    except Exception:
                        rem_int = None
                    if rem_int is not None and rem_int <= 0:
                        results[res_key] = {
                            "status": "warning",
                            "ok": False,
                            "message": "Crediti esauriti (0 residui) — verrà usata un'altra chiave",
                        }
                    else:
                        msg = f"Valida ({rem_int} crediti residui)" if rem_int is not None else "Valida"
                        results[res_key] = {"status": "ok", "ok": True, "message": msg}
                        valid_odds_slots_with_credits.append(slot_num)
                else:
                    err_code = ""
                    try:
                        err_code = str(resp.json().get("error_code", "")).upper()
                    except Exception:
                        pass
                    if err_code == "OUT_OF_USAGE_CREDITS" or resp.status_code in (402, 429):
                        results[res_key] = {
                            "status": "warning",
                            "ok": False,
                            "message": f"Crediti esauriti (HTTP {resp.status_code}) — passerà alla chiave successiva",
                        }
                    else:
                        results[res_key] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave non valida (HTTP {resp.status_code})",
                        }
            except Exception as exc:
                results[res_key] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        if valid_odds_slots_with_credits:
            cur_slot = normalize_group_odds_active_slot(gs)
            if cur_slot not in valid_odds_slots_with_credits:
                set_active_group_odds_slot(db, valid_odds_slots_with_credits[0])

        # 4. Football-Data.org
        fd_key = (gs.football_data_api_key or "").strip()
        if not fd_key:
            results["football_data"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.football-data.org/v4/competitions/SA",
                    headers={"X-Auth-Token": fd_key},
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

        # 5. API-Football (/status: 0 richieste consumate)
        apif_key = (gs.api_football_key or "").strip()
        if not apif_key:
            results["api_football"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://v3.football.api-sports.io/status",
                    headers={"x-apisports-key": apif_key},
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

    return {"checked_at": datetime.now(timezone.utc).isoformat(), "results": results}


@router.patch("/settings")
def update_settings_endpoint(
    payload: GroupSettingsUpdateRequest,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    gs = get_or_create_group_settings(db)
    if payload.group_name is not None:
        gs.group_name = payload.group_name.strip()
    if payload.value_bet_min_edge_pct is not None:
        gs.value_bet_min_edge_pct = payload.value_bet_min_edge_pct
    if payload.telegram_enabled is not None:
        gs.telegram_enabled = payload.telegram_enabled
    if payload.telegram_bot_token is not None:
        gs.telegram_bot_token = payload.telegram_bot_token.strip()
    if payload.telegram_chat_id is not None:
        gs.telegram_chat_id = payload.telegram_chat_id.strip()
    if payload.notify_value_bets is not None:
        gs.notify_value_bets = payload.notify_value_bets
    if payload.gemini_api_key is not None:
        gs.gemini_api_key = payload.gemini_api_key.strip()
    if payload.gemini_model is not None and payload.gemini_model.strip():
        gs.gemini_model = payload.gemini_model.strip()
    if payload.openrouter_api_key is not None:
        gs.openrouter_api_key = payload.openrouter_api_key.strip()
    if payload.openrouter_model is not None and payload.openrouter_model.strip():
        try:
            gs.openrouter_model = normalize_openrouter_free_model(payload.openrouter_model, strict=True)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    if payload.openai_api_key is not None:
        gs.openai_api_key = payload.openai_api_key.strip()
    if payload.openai_model is not None and payload.openai_model.strip():
        gs.openai_model = payload.openai_model.strip()
    if payload.deepseek_api_key is not None:
        gs.deepseek_api_key = payload.deepseek_api_key.strip()
    if payload.deepseek_model is not None and payload.deepseek_model.strip():
        gs.deepseek_model = payload.deepseek_model.strip()
    if payload.ai_provider_preference is not None:
        pref = payload.ai_provider_preference.strip().lower()
        if pref in ("auto", "gemini", "openrouter", "deepseek", "openai"):
            gs.ai_provider_preference = pref
    if payload.the_odds_api_key is not None:
        gs.the_odds_api_key = payload.the_odds_api_key.strip()
    if payload.the_odds_api_key_2 is not None:
        gs.the_odds_api_key_2 = payload.the_odds_api_key_2.strip()
    if payload.the_odds_api_key_3 is not None:
        gs.the_odds_api_key_3 = payload.the_odds_api_key_3.strip()
    if payload.the_odds_api_key_4 is not None:
        gs.the_odds_api_key_4 = payload.the_odds_api_key_4.strip()
    gs.the_odds_api_active_slot = normalize_group_odds_active_slot(gs)
    if payload.football_data_api_key is not None:
        gs.football_data_api_key = payload.football_data_api_key.strip()
    if payload.api_football_key is not None:
        gs.api_football_key = payload.api_football_key.strip()
    if payload.ai_daily_limit is not None:
        gs.ai_daily_limit = payload.ai_daily_limit
    db.commit()
    db.refresh(gs)
    apply_group_settings_to_runtime(db)
    return {"ok": True, **_serialize_group_settings(gs)}


@router.post("/telegram/test")
async def test_telegram(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    res = await send_telegram_message(
        db,
        f"✅ <b>Calcio Lab</b> — Test notifiche riuscito (richiesto da {user.username}).\n"
        f"<i>Riceverai qui gli alert automatici per le nuove value bet del modello Poisson.</i>",
    )
    return res
