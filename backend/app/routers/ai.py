from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import Match, User
from app.schemas import AiChatRequest, AiRecommendationsRequest, AiSlipParseTextRequest
from app.services.ai_assistant import (
    chat_with_assistant,
    generate_bet_recommendations,
    get_ai_quota_status,
    get_or_generate_match_news_summary,
    parse_bet_slip_image,
    parse_bet_slip_text,
)

router = APIRouter(prefix="/api/ai", tags=["Assistente AI"])


@router.get("/status")
def ai_status(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return get_ai_quota_status(db)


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
        res["quota"] = get_ai_quota_status(db)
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
        return await chat_with_assistant(db, user, payload.message, payload.history)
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
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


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
