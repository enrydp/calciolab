from datetime import datetime, timedelta, timezone
import secrets
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.auth import create_access_token, get_current_user, hash_password, require_admin, verify_password
from app.database import get_db
from app.models import InviteCode, User
from app.schemas import (
    AuthResponse,
    InviteCreateRequest,
    InviteOut,
    LoginRequest,
    RegisterRequest,
    UserOut,
)

router = APIRouter(prefix="/api/auth", tags=["Autenticazione"])

AVATAR_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4", "#ef4444"]


@router.get("/bootstrap-status")
def bootstrap_status(db: Session = Depends(get_db)):
    has_users = db.query(User).count() > 0
    return {
        "has_users": has_users,
        "requires_invite": has_users,
    }


@router.post("/login", response_model=AuthResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    username_clean = payload.username.strip()
    user = db.query(User).filter(func.lower(User.username) == username_clean.lower()).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Nome utente o password non corretti.",
        )
    token = create_access_token(user.id, user.username)
    return AuthResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/register", response_model=AuthResponse)
def register(payload: RegisterRequest, db: Session = Depends(get_db)):
    username_clean = payload.username.strip()
    if len(username_clean) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Il nome utente deve contenere almeno 2 caratteri.",
        )
    if db.query(User).filter(func.lower(User.username) == username_clean.lower()).first():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Esiste già un account con questo nome utente.",
        )

    existing_count = db.query(User).count()
    is_first_user = existing_count == 0
    invite: InviteCode | None = None

    if not is_first_user:
        code_str = payload.invite_code.strip().upper()
        if not code_str:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Codice invito obbligatorio. Calcio Lab è un gruppo privato su invito.",
            )
        invite = db.query(InviteCode).filter(InviteCode.code == code_str).first()
        now = datetime.now(timezone.utc)
        if not invite or not invite.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Codice invito non valido o disattivato. Calcio Lab è un gruppo privato su invito.",
            )
        if invite.uses_count >= invite.max_uses:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Questo codice invito ha raggiunto il numero massimo di utilizzi.",
            )
        if invite.expires_at:
            exp = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=timezone.utc)
            if exp < now:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Codice invito scaduto.",
                )

    color = AVATAR_COLORS[existing_count % len(AVATAR_COLORS)]
    user = User(
        email=None,
        username=username_clean,
        password_hash=hash_password(payload.password),
        is_admin=is_first_user,
        avatar_color=color,
        favorite_bookmaker=payload.favorite_bookmaker.strip() or "Snai",
    )
    db.add(user)
    db.flush()

    if invite is not None:
        invite.uses_count += 1
    elif is_first_user:
        # Collega eventuali codici invito iniziali al primo amministratore
        db.query(InviteCode).filter(InviteCode.created_by_id.is_(None)).update(
            {"created_by_id": user.id}, synchronize_session=False
        )

    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.username)
    return AuthResponse(access_token=token, user=UserOut.model_validate(user))


@router.get("/me", response_model=UserOut)
def get_me(user: User = Depends(get_current_user)):
    return UserOut.model_validate(user)


@router.get("/members", response_model=list[UserOut])
def list_members(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    users = db.query(User).order_by(User.created_at.asc()).all()
    return [UserOut.model_validate(u) for u in users]


@router.get("/invites", response_model=list[InviteOut])
def list_invites(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    invites = db.query(InviteCode).order_by(InviteCode.created_at.desc()).all()
    return [InviteOut.model_validate(i) for i in invites]


@router.post("/invites", response_model=InviteOut)
def create_invite(
    payload: InviteCreateRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    code = "CLAB-" + secrets.token_hex(3).upper()
    expires = (
        datetime.now(timezone.utc) + timedelta(days=payload.expires_days)
        if payload.expires_days
        else None
    )
    invite = InviteCode(
        code=code,
        created_by_id=admin.id,
        max_uses=payload.max_uses,
        uses_count=0,
        is_active=True,
        expires_at=expires,
    )
    db.add(invite)
    db.commit()
    db.refresh(invite)
    return InviteOut.model_validate(invite)


@router.delete("/invites/{invite_id}")
def revoke_invite(
    invite_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    invite = db.query(InviteCode).filter(InviteCode.id == invite_id).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Codice invito non trovato.")
    invite.is_active = False
    db.commit()
    return {"ok": True}
