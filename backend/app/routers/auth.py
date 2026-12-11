from collections import defaultdict
from datetime import datetime, timedelta, timezone
import secrets
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.auth import create_access_token, get_current_user, hash_password, require_admin, verify_password
from app.database import get_db
from app.models import (
    AiPickEvaluation,
    AiRequestHistory,
    AiUsageLog,
    InviteCode,
    Notification,
    PasswordResetCode,
    User,
)
from app.schemas import (
    AuthResponse,
    ChangePasswordRequest,
    InviteCreateRequest,
    InviteOut,
    LoginRequest,
    PasswordResetCodeOut,
    PasswordResetRequest,
    RecoveryQuestionResponse,
    RegisterRequest,
    SecurityQuestionUpdateRequest,
    UserOut,
)

router = APIRouter(prefix="/api/auth", tags=["Autenticazione"])

AVATAR_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4", "#ef4444"]

# Rate limit leggero in memoria per i tentativi falliti di recupero password (max 10 in 15 minuti)
_RESET_FAILED_ATTEMPTS: dict[str, list[datetime]] = defaultdict(list)
_RESET_MAX_ATTEMPTS = 10
_RESET_WINDOW_MINUTES = 15


def _check_reset_rate_limit(key: str) -> None:
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=_RESET_WINDOW_MINUTES)
    recent = [ts for ts in _RESET_FAILED_ATTEMPTS[key] if ts > cutoff]
    _RESET_FAILED_ATTEMPTS[key] = recent
    if len(recent) >= _RESET_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Troppi tentativi di recupero password falliti. Riprova tra 15 minuti.",
        )


def _record_reset_failure(key: str) -> None:
    _RESET_FAILED_ATTEMPTS[key].append(datetime.now(timezone.utc))


def _clear_reset_failures(key: str) -> None:
    _RESET_FAILED_ATTEMPTS.pop(key, None)


def _normalize_answer(answer: str) -> str:
    return " ".join(answer.strip().lower().split())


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

    sec_q = (payload.security_question or "").strip()
    sec_a = _normalize_answer(payload.security_answer or "")
    if sec_q and len(sec_a) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Se imposti una domanda di recupero, inserisci una risposta di almeno 2 caratteri.",
        )
    if sec_a and len(sec_q) < 3:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inserisci una domanda di recupero valida (almeno 3 caratteri).",
        )

    color = AVATAR_COLORS[existing_count % len(AVATAR_COLORS)]
    user = User(
        email=None,
        username=username_clean,
        password_hash=hash_password(payload.password),
        is_admin=is_first_user,
        avatar_color=color,
        favorite_bookmaker=payload.favorite_bookmaker.strip() or "Snai",
        security_question=sec_q if (sec_q and sec_a) else "",
        security_answer_hash=hash_password(sec_a) if (sec_q and sec_a) else "",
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


@router.get("/recovery-question", response_model=RecoveryQuestionResponse)
def get_recovery_question(
    username: str = Query(..., min_length=2, max_length=60),
    db: Session = Depends(get_db),
):
    username_clean = username.strip()
    user = db.query(User).filter(func.lower(User.username) == username_clean.lower()).first()
    if not user:
        return RecoveryQuestionResponse(found=False, has_security_question=False, question=None)
    if user.has_security_question:
        return RecoveryQuestionResponse(
            found=True,
            has_security_question=True,
            question=user.security_question,
        )
    return RecoveryQuestionResponse(found=True, has_security_question=False, question=None)


@router.post("/password-reset", response_model=AuthResponse)
def reset_password(payload: PasswordResetRequest, db: Session = Depends(get_db)):
    username_clean = payload.username.strip()
    rate_key = username_clean.lower()
    _check_reset_rate_limit(rate_key)

    reset_code_clean = (payload.reset_code or "").strip().upper()
    answer_clean = _normalize_answer(payload.security_answer or "")

    if not reset_code_clean and not answer_clean:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inserisci il codice di reset fornito dall'amministratore oppure la risposta alla domanda di recupero.",
        )

    user = db.query(User).filter(func.lower(User.username) == rate_key).first()
    if not user:
        _record_reset_failure(rate_key)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Account non trovato o credenziali di recupero non valide.",
        )

    now = datetime.now(timezone.utc)
    verified = False

    if reset_code_clean:
        token_row = (
            db.query(PasswordResetCode)
            .filter(
                PasswordResetCode.user_id == user.id,
                PasswordResetCode.code == reset_code_clean,
                PasswordResetCode.used_at.is_(None),
            )
            .first()
        )
        if not token_row:
            _record_reset_failure(rate_key)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Codice di reset non valido o già utilizzato.",
            )
        exp = token_row.expires_at if token_row.expires_at.tzinfo else token_row.expires_at.replace(tzinfo=timezone.utc)
        if exp < now:
            _record_reset_failure(rate_key)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Codice di reset scaduto. Chiedi un nuovo codice all'amministratore.",
            )
        # Invalida il codice usato e altri eventuali codici aperti per l'utente
        db.query(PasswordResetCode).filter(
            PasswordResetCode.user_id == user.id,
            PasswordResetCode.used_at.is_(None),
        ).update({"used_at": now}, synchronize_session=False)
        verified = True
    elif answer_clean:
        if not user.has_security_question:
            _record_reset_failure(rate_key)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Questo account non ha una domanda di recupero impostata. Chiedi un codice di reset all'amministratore.",
            )
        if not verify_password(answer_clean, user.security_answer_hash):
            _record_reset_failure(rate_key)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Risposta alla domanda di recupero non corretta.",
            )
        verified = True

    if not verified:
        _record_reset_failure(rate_key)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Impossibile verificare la richiesta di recupero password.",
        )

    user.password_hash = hash_password(payload.new_password)
    db.commit()
    db.refresh(user)
    _clear_reset_failures(rate_key)

    token = create_access_token(user.id, user.username)
    return AuthResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/change-password")
def change_password(
    payload: ChangePasswordRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La password attuale non è corretta.",
        )
    if payload.current_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La nuova password deve essere diversa da quella attuale.",
        )
    user.password_hash = hash_password(payload.new_password)
    db.commit()
    return {"ok": True, "message": "Password aggiornata con successo."}


@router.put("/security-question", response_model=UserOut)
def update_security_question(
    payload: SecurityQuestionUpdateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La password attuale non è corretta.",
        )
    sec_q = payload.security_question.strip()
    sec_a = _normalize_answer(payload.security_answer)
    if len(sec_q) < 3 or len(sec_a) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inserisci una domanda (min. 3 caratteri) e una risposta (min. 2 caratteri) valide.",
        )
    user.security_question = sec_q
    user.security_answer_hash = hash_password(sec_a)
    db.commit()
    db.refresh(user)
    return UserOut.model_validate(user)


@router.get("/me", response_model=UserOut)
def get_me(user: User = Depends(get_current_user)):
    return UserOut.model_validate(user)


@router.get("/members", response_model=list[UserOut])
def list_members(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    users = db.query(User).order_by(User.created_at.asc()).all()
    return [UserOut.model_validate(u) for u in users]


@router.post("/members/{user_id}/reset-code", response_model=PasswordResetCodeOut)
def generate_member_reset_code(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utente non trovato.")

    now = datetime.now(timezone.utc)
    # Invalida eventuali codici reset precedenti ancora attivi per questo utente
    db.query(PasswordResetCode).filter(
        PasswordResetCode.user_id == target.id,
        PasswordResetCode.used_at.is_(None),
    ).update({"used_at": now}, synchronize_session=False)

    code = "RST-" + secrets.token_hex(3).upper()
    row = PasswordResetCode(
        user_id=target.id,
        code=code,
        created_by_id=admin.id,
        expires_at=now + timedelta(hours=24),
        used_at=None,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return PasswordResetCodeOut(
        id=row.id,
        user_id=target.id,
        username=target.username,
        code=row.code,
        expires_at=row.expires_at,
        created_at=row.created_at,
    )


@router.delete("/members/{user_id}")
def delete_member(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utente non trovato.")
    if target.id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Non puoi eliminare il tuo stesso account amministratore.",
        )
    if target.is_admin:
        admins_count = db.query(User).filter(User.is_admin.is_(True)).count()
        if admins_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Impossibile eliminare l'unico amministratore del gruppo.",
            )

    deleted_id = target.id
    deleted_username = target.username

    # Pulizia esplicita dei riferimenti FK (compatibile sia con PostgreSQL che SQLite)
    db.query(InviteCode).filter(InviteCode.created_by_id == deleted_id).update(
        {"created_by_id": None}, synchronize_session=False
    )
    db.query(PasswordResetCode).filter(PasswordResetCode.created_by_id == deleted_id).update(
        {"created_by_id": None}, synchronize_session=False
    )
    db.query(PasswordResetCode).filter(PasswordResetCode.user_id == deleted_id).delete(
        synchronize_session=False
    )
    db.query(Notification).filter(Notification.user_id == deleted_id).delete(
        synchronize_session=False
    )
    db.query(AiRequestHistory).filter(AiRequestHistory.user_id == deleted_id).update(
        {"user_id": None}, synchronize_session=False
    )
    db.query(AiUsageLog).filter(AiUsageLog.user_id == deleted_id).update(
        {"user_id": None}, synchronize_session=False
    )
    db.query(AiPickEvaluation).filter(AiPickEvaluation.user_id == deleted_id).update(
        {"user_id": None}, synchronize_session=False
    )

    db.delete(target)
    db.commit()
    return {
        "ok": True,
        "deleted_user_id": deleted_id,
        "deleted_username": deleted_username,
    }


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
