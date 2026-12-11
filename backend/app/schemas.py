from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field


# --- Auth & Users ---
class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=60)
    password: str = Field(min_length=6, max_length=128)
    invite_code: str = Field(default="", max_length=64)
    favorite_bookmaker: str = Field(default="Snai", max_length=60)
    security_question: str = Field(default="", max_length=200)
    security_answer: str = Field(default="", max_length=120)


class LoginRequest(BaseModel):
    username: str = Field(min_length=2, max_length=60)
    password: str


class UserOut(BaseModel):
    id: int
    username: str
    is_admin: bool
    avatar_color: str
    favorite_bookmaker: str
    has_security_question: bool = False
    created_at: datetime

    class Config:
        from_attributes = True


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class RecoveryQuestionResponse(BaseModel):
    found: bool
    has_security_question: bool
    question: str | None = None


class PasswordResetRequest(BaseModel):
    username: str = Field(min_length=2, max_length=60)
    new_password: str = Field(min_length=6, max_length=128)
    reset_code: str = Field(default="", max_length=64)
    security_answer: str = Field(default="", max_length=120)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=6, max_length=128)


class SecurityQuestionUpdateRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    security_question: str = Field(min_length=3, max_length=200)
    security_answer: str = Field(min_length=2, max_length=120)


class PasswordResetCodeOut(BaseModel):
    id: int
    user_id: int
    username: str
    code: str
    expires_at: datetime
    created_at: datetime


class InviteCreateRequest(BaseModel):
    max_uses: int = Field(default=5, ge=1, le=100)
    expires_days: int | None = Field(default=14, ge=1, le=365)


class InviteOut(BaseModel):
    id: int
    code: str
    max_uses: int
    uses_count: int
    is_active: bool
    expires_at: datetime | None
    created_at: datetime

    class Config:
        from_attributes = True


# --- Bets & Personal Register ---
class BetCreateRequest(BaseModel):
    match_id: int | None = None
    league_name: str = Field(default="Serie A", max_length=80)
    match_label: str = Field(min_length=3, max_length=200)
    commence_time: datetime | None = None
    market: str = Field(min_length=2, max_length=40)
    selection: str = Field(min_length=1, max_length=60)
    odds: float = Field(gt=1.0, le=1000.0)
    stake: float = Field(gt=0.0, le=100000.0)
    bookmaker: str = Field(default="Snai", max_length=60)
    status: str = Field(default="PENDING")  # PENDING, WON, LOST, VOID
    closing_odds: float | None = Field(default=None, gt=1.0, le=1000.0)
    notes: str | None = Field(default=None, max_length=500)
    is_shared: bool = False


class BetUpdateRequest(BaseModel):
    status: str | None = None
    odds: float | None = Field(default=None, gt=1.0, le=1000.0)
    stake: float | None = Field(default=None, gt=0.0, le=100000.0)
    closing_odds: float | None = Field(default=None, gt=1.0, le=1000.0)
    notes: str | None = Field(default=None, max_length=500)
    is_shared: bool | None = None


class CommentCreateRequest(BaseModel):
    content: str = Field(min_length=1, max_length=500)


class ReactionToggleRequest(BaseModel):
    emoji: str = Field(min_length=1, max_length=16)


# --- Group Settings ---
class GroupSettingsUpdateRequest(BaseModel):
    group_name: str | None = Field(default=None, min_length=2, max_length=100)
    value_bet_min_edge_pct: float | None = Field(default=None, ge=1.0, le=30.0)
    telegram_enabled: bool | None = None
    telegram_bot_token: str | None = None
    telegram_chat_id: str | None = None
    notify_value_bets: bool | None = None
    gemini_api_key: str | None = None
    gemini_model: str | None = Field(default=None, max_length=80)
    openrouter_api_key: str | None = None
    openrouter_model: str | None = Field(default=None, max_length=120)
    openai_api_key: str | None = None
    openai_model: str | None = Field(default=None, max_length=80)
    deepseek_api_key: str | None = None
    deepseek_model: str | None = Field(default=None, max_length=80)
    ai_provider_preference: str | None = Field(default=None, max_length=30)
    the_odds_api_key: str | None = None
    the_odds_api_key_2: str | None = None
    the_odds_api_key_3: str | None = None
    the_odds_api_key_4: str | None = None
    football_data_api_key: str | None = None
    api_football_key: str | None = None
    ai_daily_limit: int | None = Field(default=None, ge=1, le=5000)


# --- AI ---
class PersonalAiKeysUpdateRequest(BaseModel):
    gemini_api_key: str | None = None
    gemini_model: str | None = Field(default=None, max_length=80)
    openrouter_api_key: str | None = None
    openrouter_model: str | None = Field(default=None, max_length=120)
    deepseek_api_key: str | None = None
    deepseek_model: str | None = Field(default=None, max_length=80)
    openai_api_key: str | None = None
    openai_model: str | None = Field(default=None, max_length=80)
    ai_provider_preference: str | None = Field(default=None, max_length=30)
    the_odds_api_key: str | None = None
    football_data_api_key: str | None = None
    api_football_key: str | None = None


class AiChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    history: list[dict[str, str]] = Field(default_factory=list)
    provider_override: str | None = Field(default=None, max_length=30)


class AiRecommendationsRequest(BaseModel):
    risk_profile: str = Field(default="BILANCIATO")  # PRUDENTE, BILANCIATO, AGGRESSIVO
    bet_mode: str = Field(default="SINGOLE")  # SINGOLE, MULTIPLA
    max_picks: int = Field(default=3, ge=1, le=10)
    bankroll: float = Field(default=100.0, gt=0.0, le=1000000.0)
    league_name: str | None = Field(default=None, max_length=80)
    match_ids: list[int] | None = Field(default=None, max_length=10)
    provider_override: str | None = Field(default=None, max_length=30)
    include_btts: bool = Field(default=True)
    include_multigol: bool = Field(default=False)
    only_multigol: bool = Field(default=False)


class AiComparePredictionsRequest(BaseModel):
    risk_profile: str = Field(default="BILANCIATO")  # PRUDENTE, BILANCIATO, AGGRESSIVO
    max_picks: int = Field(default=3, ge=1, le=6)
    bankroll: float = Field(default=100.0, gt=0.0, le=1000000.0)
    league_name: str | None = Field(default=None, max_length=80)
    match_ids: list[int] | None = Field(default=None, max_length=6)
    providers: list[str] | None = Field(default=None, max_length=6)
    include_btts: bool = Field(default=True)
    include_multigol: bool = Field(default=False)
    only_multigol: bool = Field(default=False)


class AiCompareChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    providers: list[str] | None = Field(default=None, max_length=6)


class AiSlipParseTextRequest(BaseModel):
    text: str = Field(min_length=3, max_length=2000)


class BacktestRequest(BaseModel):
    league_code: str | None = None
    season: str | None = None
    min_edge_pct: float = Field(default=3.0, ge=0.0, le=25.0)
    market: str = Field(default="ALL")  # ALL, 1X2, OU25, BTTS
    min_history_matches: int = Field(default=4, ge=1, le=15)
