from datetime import datetime, timezone
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import Match, User
from app.schemas import (
    AiChatRequest,
    AiCompareChatRequest,
    AiComparePredictionsRequest,
    AiRecommendationsRequest,
    AiSlipParseTextRequest,
    PersonalAiKeysUpdateRequest,
)
from app.services.ai_assistant import (
    DEFAULT_OPENROUTER_FREE_MODEL,
    _get_ordered_ai_providers,
    chat_with_assistant,
    compare_ai_chat,
    compare_ai_predictions,
    delete_ai_history_item,
    generate_bet_recommendations,
    get_ai_quota_status,
    get_or_generate_match_news_summary,
    list_ai_history,
    normalize_openrouter_free_model,
    parse_bet_slip_image,
    parse_bet_slip_text,
    verify_ai_keys_live,
)
from app.services.ai_performance import (
    get_ai_performance_summary,
    settle_pending_ai_picks_with_remote_scores,
)
from app.services.data_sync import verify_live_data_keys
from app.services.notifications import mask_secret

router = APIRouter(prefix="/api/ai", tags=["Assistente AI"])


def _serialize_personal_keys(user: User) -> dict:
    chain = _get_ordered_ai_providers(user=user)
    first = chain[0] if chain else None
    has_live_personal = bool(
        (user.the_odds_api_key or "").strip()
        or (user.football_data_api_key or "").strip()
        or (user.api_football_key or "").strip()
    )
    has_personal = any(c["scope"] == "personale" for c in chain) or has_live_personal
    return {
        "has_personal_keys": has_personal,
        "effective_provider": (f"{first['provider']} / {first['model']} ({first['scope']})" if first else "locale"),
        "effective_scope": first["scope"] if first else "locale",
        "gemini_configured": bool((user.gemini_api_key or "").strip()),
        "gemini_api_key_masked": mask_secret(user.gemini_api_key or ""),
        "gemini_model": user.gemini_model or "gemini-2.5-flash",
        "openrouter_configured": bool((user.openrouter_api_key or "").strip()),
        "openrouter_api_key_masked": mask_secret(user.openrouter_api_key or ""),
        "openrouter_model": normalize_openrouter_free_model(user.openrouter_model, strict=False),
        "deepseek_configured": bool((user.deepseek_api_key or "").strip()),
        "deepseek_api_key_masked": mask_secret(user.deepseek_api_key or ""),
        "deepseek_model": user.deepseek_model or "deepseek-chat",
        "openai_configured": bool((user.openai_api_key or "").strip()),
        "openai_api_key_masked": mask_secret(user.openai_api_key or ""),
        "openai_model": user.openai_model or "gpt-4o-mini",
        "ai_provider_preference": (user.ai_provider_preference or "auto").strip().lower(),
        "the_odds_api_configured": bool((user.the_odds_api_key or "").strip()),
        "the_odds_api_key_masked": mask_secret(user.the_odds_api_key or ""),
        "football_data_configured": bool((user.football_data_api_key or "").strip()),
        "football_data_api_key_masked": mask_secret(user.football_data_api_key or ""),
        "api_football_configured": bool((user.api_football_key or "").strip()),
        "api_football_key_masked": mask_secret(user.api_football_key or ""),
    }


@router.get("/status")
def ai_status(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return get_ai_quota_status(db, user=user)


@router.get("/my-keys")
def get_my_ai_keys(user: User = Depends(get_current_user)):
    return _serialize_personal_keys(user)


@router.patch("/my-keys")
def update_my_ai_keys(
    payload: PersonalAiKeysUpdateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if payload.gemini_api_key is not None:
        user.gemini_api_key = payload.gemini_api_key.strip()
    if payload.gemini_model is not None and payload.gemini_model.strip():
        user.gemini_model = payload.gemini_model.strip()
    if payload.openrouter_api_key is not None:
        user.openrouter_api_key = payload.openrouter_api_key.strip()
    if payload.openrouter_model is not None and payload.openrouter_model.strip():
        try:
            user.openrouter_model = normalize_openrouter_free_model(payload.openrouter_model, strict=True)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    if payload.deepseek_api_key is not None:
        user.deepseek_api_key = payload.deepseek_api_key.strip()
    if payload.deepseek_model is not None and payload.deepseek_model.strip():
        user.deepseek_model = payload.deepseek_model.strip()
    if payload.openai_api_key is not None:
        user.openai_api_key = payload.openai_api_key.strip()
    if payload.openai_model is not None and payload.openai_model.strip():
        user.openai_model = payload.openai_model.strip()
    if payload.ai_provider_preference is not None:
        pref = payload.ai_provider_preference.strip().lower()
        if pref in ("auto", "gemini", "openrouter", "deepseek", "openai"):
            user.ai_provider_preference = pref
    if payload.the_odds_api_key is not None:
        user.the_odds_api_key = payload.the_odds_api_key.strip()
    if payload.football_data_api_key is not None:
        user.football_data_api_key = payload.football_data_api_key.strip()
    if payload.api_football_key is not None:
        user.api_football_key = payload.api_football_key.strip()
    db.commit()
    db.refresh(user)
    return {"ok": True, **_serialize_personal_keys(user)}


@router.post("/my-keys/test")
async def test_my_ai_keys(user: User = Depends(get_current_user)):
    results = await verify_ai_keys_live(
        user.gemini_api_key or "",
        user.gemini_model or "gemini-2.5-flash",
        user.openrouter_api_key or "",
        user.openrouter_model or DEFAULT_OPENROUTER_FREE_MODEL,
        user.deepseek_api_key or "",
        user.deepseek_model or "deepseek-chat",
        user.openai_api_key or "",
    )
    live_results = await verify_live_data_keys(
        user.the_odds_api_key or "",
        user.football_data_api_key or "",
        user.api_football_key or "",
    )
    results.update(live_results)
    return {"checked_at": datetime.now(timezone.utc).isoformat(), "results": results}


@router.get("/my-keys/backup")
def export_my_ai_keys_backup(user: User = Depends(get_current_user)):
    return {
        "app": "Calcio Lab",
        "scope": "personal",
        "username": user.username,
        "version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "keys": {
            "gemini_api_key": user.gemini_api_key or "",
            "gemini_model": user.gemini_model or "gemini-2.5-flash",
            "openrouter_api_key": user.openrouter_api_key or "",
            "openrouter_model": normalize_openrouter_free_model(user.openrouter_model, strict=False),
            "deepseek_api_key": user.deepseek_api_key or "",
            "deepseek_model": user.deepseek_model or "deepseek-chat",
            "openai_api_key": user.openai_api_key or "",
            "openai_model": user.openai_model or "gpt-4o-mini",
            "ai_provider_preference": (user.ai_provider_preference or "auto").strip().lower(),
            "the_odds_api_key": user.the_odds_api_key or "",
            "football_data_api_key": user.football_data_api_key or "",
            "api_football_key": user.api_football_key or "",
        },
    }


@router.get("/history")
def ai_history(
    kind: str | None = Query(default=None),
    scope: str = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return list_ai_history(db, user=user, kind=kind, scope=scope, limit=limit)


@router.delete("/history/{item_id}")
def ai_history_delete(
    item_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ok, err = delete_ai_history_item(db, user=user, item_id=item_id)
    if not ok:
        if err == "forbidden":
            raise HTTPException(status_code=403, detail="Puoi eliminare solo le tue richieste AI (o essere Admin).")
        raise HTTPException(status_code=404, detail="Elemento di storico AI non trovato.")
    return {"ok": True, "deleted_id": item_id}


@router.get("/performance")
def ai_performance(
    risk_profile: str | None = Query(default=None),
    market: str | None = Query(default=None),
    days: int | None = Query(default=None, ge=1, le=365),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    return get_ai_performance_summary(db, risk_profile=risk_profile, market=market, days=days)


@router.post("/performance/settle")
async def ai_performance_settle(
    risk_profile: str | None = Query(default=None),
    market: str | None = Query(default=None),
    days: int | None = Query(default=None, ge=1, le=365),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
):
    await settle_pending_ai_picks_with_remote_scores(db)
    return get_ai_performance_summary(db, risk_profile=risk_profile, market=market, days=days)


@router.get("/news/{match_id}")
async def match_news_summary(
    match_id: int,
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    match = db.query(Match).filter(Match.id == match_id).first()
    if not match:
        raise HTTPException(status_code=404, detail="Partita non trovata.")
    try:
        res = await get_or_generate_match_news_summary(db, match, user, force_refresh=force)
        res["quota"] = get_ai_quota_status(db, user=user)
        return res
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/chat")
async def ai_chat(
    payload: AiChatRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        return await chat_with_assistant(
            db,
            user,
            payload.message,
            payload.history,
            provider_override=payload.provider_override,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/recommendations")
async def ai_recommendations(
    payload: AiRecommendationsRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        return await generate_bet_recommendations(
            db=db,
            user=user,
            risk_profile=payload.risk_profile,
            bet_mode=payload.bet_mode,
            max_picks=payload.max_picks,
            bankroll=payload.bankroll,
            league_name=payload.league_name,
            match_ids=payload.match_ids,
            provider_override=payload.provider_override,
            include_btts=payload.include_btts,
            include_multigol=payload.include_multigol or payload.only_multigol,
            only_multigol=payload.only_multigol,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/compare/predictions")
async def ai_compare_predictions(
    payload: AiComparePredictionsRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        return await compare_ai_predictions(
            db=db,
            user=user,
            risk_profile=payload.risk_profile,
            max_picks=payload.max_picks,
            bankroll=payload.bankroll,
            league_name=payload.league_name,
            match_ids=payload.match_ids,
            providers=payload.providers,
            include_btts=payload.include_btts,
            include_multigol=payload.include_multigol or payload.only_multigol,
            only_multigol=payload.only_multigol,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/compare/chat")
async def ai_compare_chat(
    payload: AiCompareChatRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        return await compare_ai_chat(
            db=db,
            user=user,
            message=payload.message,
            providers=payload.providers,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/parse-slip/text")
async def ai_parse_slip_text(
    payload: AiSlipParseTextRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        return await parse_bet_slip_text(db, user, payload.text)
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/parse-slip/image")
async def ai_parse_slip_image(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Carica un file immagine valido (JPG, PNG, WEBP).")
    raw = await file.read()
    if len(raw) > 8 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Immagine troppo grande (massimo 8 MB).")
    try:
        return await parse_bet_slip_image(db, user, raw, file.content_type)
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Impossibile leggere la schedina: {exc}")
