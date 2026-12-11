from datetime import datetime, timezone
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Index,
)
from sqlalchemy.orm import relationship
from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(255), nullable=True)
    username = Column(String(100), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    is_admin = Column(Boolean, default=False, nullable=False)
    avatar_color = Column(String(20), default="#10b981", nullable=False)
    favorite_bookmaker = Column(String(60), default="Snai", nullable=False)
    gemini_api_key = Column(String(255), default="", nullable=False)
    gemini_model = Column(String(80), default="gemini-2.5-flash", nullable=False)
    openrouter_api_key = Column(String(255), default="", nullable=False)
    openrouter_model = Column(String(120), default="openrouter/free", nullable=False)
    deepseek_api_key = Column(String(255), default="", nullable=False)
    deepseek_model = Column(String(80), default="deepseek-chat", nullable=False)
    openai_api_key = Column(String(255), default="", nullable=False)
    openai_model = Column(String(80), default="gpt-4o-mini", nullable=False)
    ai_provider_preference = Column(String(30), default="auto", nullable=False)
    the_odds_api_key = Column(String(255), default="", nullable=False)
    football_data_api_key = Column(String(255), default="", nullable=False)
    api_football_key = Column(String(255), default="", nullable=False)
    security_question = Column(String(200), default="", nullable=False)
    security_answer_hash = Column(String(255), default="", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    bets = relationship("Bet", back_populates="user", cascade="all, delete-orphan")
    comments = relationship("BetComment", back_populates="user", cascade="all, delete-orphan")
    reactions = relationship("BetReaction", back_populates="user", cascade="all, delete-orphan")

    @property
    def has_security_question(self) -> bool:
        return bool((self.security_question or "").strip() and (self.security_answer_hash or "").strip())


class PasswordResetCode(Base):
    __tablename__ = "password_reset_codes"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    code = Column(String(32), unique=True, index=True, nullable=False)
    created_by_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class InviteCode(Base):
    __tablename__ = "invite_codes"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(64), unique=True, index=True, nullable=False)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    max_uses = Column(Integer, default=10, nullable=False)
    uses_count = Column(Integer, default=0, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class TeamStats(Base):
    __tablename__ = "team_stats"

    id = Column(Integer, primary_key=True, index=True)
    league_code = Column(String(20), index=True, nullable=False)
    team_name = Column(String(120), index=True, nullable=False)
    season = Column(String(20), default="2026/27", nullable=False)
    played_home = Column(Integer, default=0, nullable=False)
    played_away = Column(Integer, default=0, nullable=False)
    goals_for_home = Column(Integer, default=0, nullable=False)
    goals_against_home = Column(Integer, default=0, nullable=False)
    goals_for_away = Column(Integer, default=0, nullable=False)
    goals_against_away = Column(Integer, default=0, nullable=False)
    points = Column(Integer, default=0, nullable=False)
    form = Column(String(10), default="", nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("league_code", "team_name", "season", name="uq_team_league_season"),
    )


class Match(Base):
    __tablename__ = "matches"

    id = Column(Integer, primary_key=True, index=True)
    external_id = Column(String(120), unique=True, index=True, nullable=False)
    league_code = Column(String(20), index=True, nullable=False)
    league_name = Column(String(80), nullable=False)
    home_team = Column(String(120), nullable=False)
    away_team = Column(String(120), nullable=False)
    commence_time = Column(DateTime(timezone=True), index=True, nullable=False)
    status = Column(String(20), default="SCHEDULED", nullable=False)  # SCHEDULED, LIVE, FINISHED
    home_score = Column(Integer, nullable=True)
    away_score = Column(Integer, nullable=True)
    is_demo = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    odds_snapshots = relationship("OddsSnapshot", back_populates="match", cascade="all, delete-orphan")


class OddsSnapshot(Base):
    __tablename__ = "odds_snapshots"

    id = Column(Integer, primary_key=True, index=True)
    match_id = Column(Integer, ForeignKey("matches.id", ondelete="CASCADE"), nullable=False)
    bookmaker = Column(String(60), nullable=False)
    market = Column(String(20), nullable=False)      # 1X2, OU25, BTTS
    selection = Column(String(30), nullable=False)   # 1, X, 2, Over 2.5, Under 2.5, Gol, NoGol
    odds = Column(Float, nullable=False)
    captured_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    is_opening = Column(Boolean, default=False, nullable=False)
    is_closing = Column(Boolean, default=False, nullable=False)

    match = relationship("Match", back_populates="odds_snapshots")

    __table_args__ = (
        Index("ix_odds_match_market_sel_time", "match_id", "market", "selection", "captured_at"),
    )


class HistoricalMatch(Base):
    __tablename__ = "historical_matches"

    id = Column(Integer, primary_key=True, index=True)
    league_code = Column(String(20), index=True, nullable=False)
    league_name = Column(String(80), nullable=False)
    season = Column(String(20), index=True, nullable=False)
    match_date = Column(DateTime(timezone=True), index=True, nullable=False)
    home_team = Column(String(120), nullable=False)
    away_team = Column(String(120), nullable=False)
    home_goals = Column(Integer, nullable=False)
    away_goals = Column(Integer, nullable=False)
    odd_1 = Column(Float, nullable=False)
    odd_x = Column(Float, nullable=False)
    odd_2 = Column(Float, nullable=False)
    odd_over25 = Column(Float, nullable=False)
    odd_under25 = Column(Float, nullable=False)
    odd_btts_yes = Column(Float, nullable=False)
    odd_btts_no = Column(Float, nullable=False)


class Bet(Base):
    __tablename__ = "bets"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    match_id = Column(Integer, ForeignKey("matches.id", ondelete="SET NULL"), nullable=True, index=True)
    league_name = Column(String(80), default="Serie A", nullable=False)
    match_label = Column(String(200), nullable=False)
    commence_time = Column(DateTime(timezone=True), nullable=True)
    market = Column(String(40), nullable=False)      # 1X2, OU25, BTTS, Doppia Chance, Altro
    selection = Column(String(60), nullable=False)
    odds = Column(Float, nullable=False)
    stake = Column(Float, nullable=False)
    bookmaker = Column(String(60), default="Snai", nullable=False)
    status = Column(String(20), default="PENDING", nullable=False)  # PENDING, WON, LOST, VOID
    profit = Column(Float, default=0.0, nullable=False)
    closing_odds = Column(Float, nullable=True)
    closing_fair_odds = Column(Float, nullable=True)
    clv_pct = Column(Float, nullable=True)
    notes = Column(Text, nullable=True)
    is_shared = Column(Boolean, default=False, nullable=False)
    shared_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    settled_at = Column(DateTime(timezone=True), nullable=True)

    user = relationship("User", back_populates="bets")
    comments = relationship("BetComment", back_populates="bet", cascade="all, delete-orphan")
    reactions = relationship("BetReaction", back_populates="bet", cascade="all, delete-orphan")


class BetComment(Base):
    __tablename__ = "bet_comments"

    id = Column(Integer, primary_key=True, index=True)
    bet_id = Column(Integer, ForeignKey("bets.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    content = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    bet = relationship("Bet", back_populates="comments")
    user = relationship("User", back_populates="comments")


class BetReaction(Base):
    __tablename__ = "bet_reactions"

    id = Column(Integer, primary_key=True, index=True)
    bet_id = Column(Integer, ForeignKey("bets.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    emoji = Column(String(16), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    bet = relationship("Bet", back_populates="reactions")
    user = relationship("User", back_populates="reactions")

    __table_args__ = (
        UniqueConstraint("bet_id", "user_id", "emoji", name="uq_bet_user_emoji"),
    )


class Notification(Base):
    __tablename__ = "notifications"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    kind = Column(String(30), default="VALUE_BET", nullable=False)
    title = Column(String(200), nullable=False)
    message = Column(Text, nullable=False)
    match_id = Column(Integer, nullable=True)
    is_read = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class ApiCache(Base):
    __tablename__ = "api_cache"

    id = Column(Integer, primary_key=True, index=True)
    cache_key = Column(String(120), unique=True, index=True, nullable=False)
    source = Column(String(60), nullable=False)
    payload_json = Column(Text, nullable=False)
    fetched_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    requests_remaining = Column(Integer, nullable=True)
    requests_used = Column(Integer, nullable=True)


class AiNewsSummary(Base):
    __tablename__ = "ai_news_summaries"

    id = Column(Integer, primary_key=True, index=True)
    match_id = Column(Integer, ForeignKey("matches.id", ondelete="CASCADE"), unique=True, nullable=False)
    summary_text = Column(Text, nullable=False)
    sources_json = Column(Text, default="[]", nullable=False)
    provider = Column(String(40), default="fallback", nullable=False)
    requested_by_username = Column(String(100), default="", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)


class AiRequestHistory(Base):
    __tablename__ = "ai_request_history"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    username = Column(String(100), nullable=False)
    avatar_color = Column(String(20), default="#10b981", nullable=False)
    kind = Column(String(30), nullable=False, index=True)  # RECOMMENDATIONS, CHAT, NEWS_SUMMARY, PARSE_SLIP
    title = Column(String(255), nullable=False)
    request_json = Column(Text, default="{}", nullable=False)
    response_json = Column(Text, default="{}", nullable=False)
    provider = Column(String(120), default="locale", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True, nullable=False)

    __table_args__ = (
        Index("ix_ai_history_kind_created", "kind", "created_at"),
    )


class AiUsageLog(Base):
    __tablename__ = "ai_usage_logs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    feature = Column(String(40), nullable=False)  # NEWS_SUMMARY, CHAT, PARSE_SLIP
    provider = Column(String(40), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True, nullable=False)


class AiPickEvaluation(Base):
    __tablename__ = "ai_pick_evaluations"

    id = Column(Integer, primary_key=True, index=True)
    history_id = Column(Integer, ForeignKey("ai_request_history.id", ondelete="SET NULL"), nullable=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    match_id = Column(Integer, ForeignKey("matches.id", ondelete="SET NULL"), nullable=True, index=True)
    match_label = Column(String(200), nullable=False)
    league_name = Column(String(80), default="", nullable=False)
    commence_time = Column(DateTime(timezone=True), nullable=True)
    source_kind = Column(String(30), default="RECOMMENDATIONS", nullable=False)
    provider = Column(String(40), index=True, nullable=False)  # gemini, openrouter, deepseek, openai, poisson
    model_name = Column(String(120), default="", nullable=False)
    risk_profile = Column(String(20), default="BILANCIATO", nullable=False)
    market = Column(String(30), nullable=False)
    selection = Column(String(60), nullable=False)
    odds = Column(Float, nullable=False)
    stake_units = Column(Float, default=1.0, nullable=False)
    ai_prob_pct = Column(Float, nullable=True)
    model_prob_pct = Column(Float, nullable=True)
    market_fair_prob_pct = Column(Float, nullable=True)
    sharp_fair_prob_pct = Column(Float, nullable=True)
    trap_risk = Column(String(20), nullable=True)
    status = Column(String(20), default="PENDING", nullable=False, index=True)  # PENDING, WON, LOST, VOID
    profit_units_flat = Column(Float, default=0.0, nullable=False)
    profit_units_staked = Column(Float, default=0.0, nullable=False)
    closing_odds = Column(Float, nullable=True)
    closing_fair_odds = Column(Float, nullable=True)
    clv_pct = Column(Float, nullable=True)
    home_score = Column(Integer, nullable=True)
    away_score = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, index=True, nullable=False)
    settled_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("ix_ai_pick_eval_provider_status", "provider", "status"),
    )


class GroupSettings(Base):
    __tablename__ = "group_settings"

    id = Column(Integer, primary_key=True, index=True)
    group_name = Column(String(100), default="Calcio Lab — Gruppo Privato", nullable=False)
    value_bet_min_edge_pct = Column(Float, default=4.0, nullable=False)
    telegram_enabled = Column(Boolean, default=False, nullable=False)
    telegram_bot_token = Column(String(200), default="", nullable=False)
    telegram_chat_id = Column(String(100), default="", nullable=False)
    notify_value_bets = Column(Boolean, default=True, nullable=False)
    gemini_api_key = Column(String(255), default="", nullable=False)
    gemini_model = Column(String(80), default="gemini-2.5-flash", nullable=False)
    openrouter_api_key = Column(String(255), default="", nullable=False)
    openrouter_model = Column(String(120), default="openrouter/free", nullable=False)
    openai_api_key = Column(String(255), default="", nullable=False)
    openai_model = Column(String(80), default="gpt-4o-mini", nullable=False)
    deepseek_api_key = Column(String(255), default="", nullable=False)
    deepseek_model = Column(String(80), default="deepseek-chat", nullable=False)
    ai_provider_preference = Column(String(30), default="auto", nullable=False)
    the_odds_api_key = Column(String(255), default="", nullable=False)
    the_odds_api_key_2 = Column(String(255), default="", nullable=False)
    the_odds_api_key_3 = Column(String(255), default="", nullable=False)
    the_odds_api_key_4 = Column(String(255), default="", nullable=False)
    the_odds_api_active_slot = Column(Integer, default=1, nullable=False)
    football_data_api_key = Column(String(255), default="", nullable=False)
    api_football_key = Column(String(255), default="", nullable=False)
    ai_daily_limit = Column(Integer, default=50, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)
