from __future__ import annotations
from datetime import datetime, timedelta, timezone
import logging
from typing import Any
import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import GroupSettings, Notification

logger = logging.getLogger("calciolab.notifications")


def mask_secret(value: str) -> str:
    clean = (value or "").strip()
    if not clean:
        return ""
    if len(clean) <= 8:
        return "••••" + clean[-2:]
    return f"{clean[:4]}••••{clean[-4:]}"


def get_or_create_group_settings(db: Session) -> GroupSettings:
    gs = db.query(GroupSettings).first()
    if not gs:
        gs = GroupSettings(
            group_name="Calcio Lab — Gruppo Amici",
            value_bet_min_edge_pct=4.0,
            telegram_enabled=bool(settings.TELEGRAM_BOT_TOKEN and settings.TELEGRAM_CHAT_ID),
            telegram_bot_token=settings.TELEGRAM_BOT_TOKEN,
            telegram_chat_id=settings.TELEGRAM_CHAT_ID,
            notify_value_bets=True,
            gemini_api_key=settings.GEMINI_API_KEY,
            gemini_model=settings.GEMINI_MODEL,
            openrouter_api_key=settings.OPENROUTER_API_KEY,
            openrouter_model=settings.OPENROUTER_MODEL or "openrouter/free",
            openai_api_key=settings.OPENAI_API_KEY,
            openai_model=settings.OPENAI_MODEL,
            deepseek_api_key=settings.DEEPSEEK_API_KEY,
            deepseek_model=settings.DEEPSEEK_MODEL,
            ai_provider_preference=settings.AI_PROVIDER_PREFERENCE or "auto",
            the_odds_api_key=settings.THE_ODDS_API_KEY,
            the_odds_api_key_2=settings.THE_ODDS_API_KEY_2,
            the_odds_api_key_3=settings.THE_ODDS_API_KEY_3,
            the_odds_api_key_4=settings.THE_ODDS_API_KEY_4,
            the_odds_api_active_slot=1,
            football_data_api_key=settings.FOOTBALL_DATA_API_KEY,
            api_football_key=settings.API_FOOTBALL_KEY,
            ai_daily_limit=settings.AI_DAILY_LIMIT,
        )
        db.add(gs)
        db.commit()
        db.refresh(gs)
    return gs


def get_group_odds_slots_from_model(gs: GroupSettings) -> list[tuple[int, str]]:
    return [
        (1, (gs.the_odds_api_key or "").strip()),
        (2, (gs.the_odds_api_key_2 or "").strip()),
        (3, (gs.the_odds_api_key_3 or "").strip()),
        (4, (gs.the_odds_api_key_4 or "").strip()),
    ]


def normalize_group_odds_active_slot(gs: GroupSettings) -> int:
    slots = get_group_odds_slots_from_model(gs)
    configured = [slot for slot, key in slots if key]
    current = int(getattr(gs, "the_odds_api_active_slot", 1) or 1)
    if not configured:
        return 1
    if current in configured:
        return current
    return configured[0]


def set_active_group_odds_slot(db: Session, slot: int) -> None:
    """Aggiorna lo slot attivo (1..4) di The Odds API del gruppo sia in runtime che su DB."""
    if slot not in (1, 2, 3, 4):
        return
    settings.THE_ODDS_API_ACTIVE_SLOT = slot
    gs = get_or_create_group_settings(db)
    if gs.the_odds_api_active_slot != slot:
        gs.the_odds_api_active_slot = slot
        db.commit()


def apply_group_settings_to_runtime(db: Session) -> GroupSettings:
    """Sincronizza le chiavi API salvate in DB con l'oggetto settings runtime."""
    gs = get_or_create_group_settings(db)
    settings.GEMINI_API_KEY = (gs.gemini_api_key or "").strip()
    settings.GEMINI_MODEL = (gs.gemini_model or "gemini-2.5-flash").strip()
    settings.OPENROUTER_API_KEY = (gs.openrouter_api_key or "").strip()
    or_model = (gs.openrouter_model or "openrouter/free").strip()
    settings.OPENROUTER_MODEL = (
        or_model if (or_model.lower() == "openrouter/free" or or_model.lower().endswith(":free")) else "openrouter/free"
    )
    settings.OPENAI_API_KEY = (gs.openai_api_key or "").strip()
    settings.OPENAI_MODEL = (gs.openai_model or "gpt-4o-mini").strip()
    settings.DEEPSEEK_API_KEY = (gs.deepseek_api_key or "").strip()
    settings.DEEPSEEK_MODEL = (gs.deepseek_model or "deepseek-chat").strip()
    settings.AI_PROVIDER_PREFERENCE = (gs.ai_provider_preference or "auto").strip().lower()
    settings.THE_ODDS_API_KEY = (gs.the_odds_api_key or "").strip()
    settings.THE_ODDS_API_KEY_2 = (gs.the_odds_api_key_2 or "").strip()
    settings.THE_ODDS_API_KEY_3 = (gs.the_odds_api_key_3 or "").strip()
    settings.THE_ODDS_API_KEY_4 = (gs.the_odds_api_key_4 or "").strip()
    active_slot = normalize_group_odds_active_slot(gs)
    if gs.the_odds_api_active_slot != active_slot:
        gs.the_odds_api_active_slot = active_slot
        db.commit()
    settings.THE_ODDS_API_ACTIVE_SLOT = active_slot
    settings.FOOTBALL_DATA_API_KEY = (gs.football_data_api_key or "").strip()
    settings.API_FOOTBALL_KEY = (gs.api_football_key or "").strip()
    settings.AI_DAILY_LIMIT = int(gs.ai_daily_limit or 50)
    return gs


async def send_telegram_message(db: Session, text: str) -> dict[str, Any]:
    gs = get_or_create_group_settings(db)
    token = (gs.telegram_bot_token or settings.TELEGRAM_BOT_TOKEN).strip()
    chat_id = (gs.telegram_chat_id or settings.TELEGRAM_CHAT_ID).strip()

    if not token or not chat_id:
        return {
            "sent": False,
            "reason": "Configura TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID in .env o nelle impostazioni gruppo.",
        }

    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                url,
                json={"chat_id": chat_id, "text": text, "parse_mode": "HTML"},
            )
            if resp.status_code == 200:
                return {"sent": True, "status_code": 200}
            return {"sent": False, "status_code": resp.status_code, "reason": resp.text[:200]}
    except Exception as exc:
        logger.warning("Errore invio Telegram: %s", exc)
        return {"sent": False, "reason": str(exc)}


async def notify_new_value_bets(db: Session, analyzed_matches: list[dict[str, Any]]) -> int:
    """
    Crea notifiche in-app (e invia alert Telegram se abilitato) per le nuove
    value bet con edge >= soglia gruppo, evitando duplicati nelle ultime 12 ore.
    """
    gs = get_or_create_group_settings(db)
    if not gs.notify_value_bets:
        return 0

    threshold = gs.value_bet_min_edge_pct or 4.0
    cutoff = datetime.now(timezone.utc) - timedelta(hours=12)
    created = 0
    tg_lines: list[str] = []

    for m in analyzed_matches:
        for vb in m.get("value_bets", []):
            if vb["edge_pct"] < threshold:
                continue
            title = f"Value Bet ({vb['confidence']}): {m['home_team']} - {m['away_team']}"
            exists = (
                db.query(Notification)
                .filter(
                    Notification.match_id == m["id"],
                    Notification.title == title,
                    Notification.created_at >= cutoff,
                )
                .first()
            )
            if exists:
                continue

            msg = (
                f"{m['league_name']} • {vb['market']} ({vb['selection']}) — "
                f"Miglior quota {vb['best_odds']:.2f} ({vb['best_bookmaker']}) | "
                f"Prob. Poisson {vb['model_prob_pct']:.1f}% | Edge +{vb['edge_pct']:.1f}%"
            )
            db.add(
                Notification(
                    user_id=None,
                    kind="VALUE_BET",
                    title=title,
                    message=msg,
                    match_id=m["id"],
                )
            )
            created += 1
            tg_lines.append(f"• <b>{m['home_team']} - {m['away_team']}</b>: {vb['market']} {vb['selection']} @ <b>{vb['best_odds']:.2f}</b> ({vb['best_bookmaker']}) — Edge +{vb['edge_pct']:.1f}% [{vb['confidence']}]")

    if created:
        db.commit()
        if gs.telegram_enabled and tg_lines:
            header = "⚽ <b>Calcio Lab — Nuove Value Bet (Analisi Poisson)</b>\n"
            footer = "\n<i>Nota: strumento statistico informativo, Calcio Lab non piazza scommesse.</i>"
            await send_telegram_message(db, header + "\n".join(tg_lines[:8]) + footer)

    return created
