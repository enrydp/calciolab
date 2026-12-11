from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker
from app.config import settings

connect_args = {}
engine_kwargs = {"future": True}
if settings.DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False}
else:
    engine_kwargs["pool_pre_ping"] = True
    engine_kwargs["pool_recycle"] = 300

engine = create_engine(
    settings.DATABASE_URL,
    connect_args=connect_args,
    **engine_kwargs,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)
Base = declarative_base()


def ensure_schema_columns() -> None:
    """Migrazione leggera per database SQLite e PostgreSQL già esistenti."""
    group_cols = [
        ("gemini_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("gemini_model", "VARCHAR(80) NOT NULL DEFAULT 'gemini-2.5-flash'"),
        ("openrouter_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("openrouter_model", "VARCHAR(120) NOT NULL DEFAULT 'openrouter/free'"),
        ("openai_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("openai_model", "VARCHAR(80) NOT NULL DEFAULT 'gpt-4o-mini'"),
        ("deepseek_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("deepseek_model", "VARCHAR(80) NOT NULL DEFAULT 'deepseek-chat'"),
        ("ai_provider_preference", "VARCHAR(30) NOT NULL DEFAULT 'auto'"),
        ("the_odds_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("the_odds_api_key_2", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("the_odds_api_key_3", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("the_odds_api_key_4", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("the_odds_api_active_slot", "INTEGER NOT NULL DEFAULT 1"),
        ("football_data_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("api_football_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("ai_daily_limit", "INTEGER NOT NULL DEFAULT 50"),
    ]
    user_cols = [
        ("gemini_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("gemini_model", "VARCHAR(80) NOT NULL DEFAULT 'gemini-2.5-flash'"),
        ("openrouter_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("openrouter_model", "VARCHAR(120) NOT NULL DEFAULT 'openrouter/free'"),
        ("deepseek_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("deepseek_model", "VARCHAR(80) NOT NULL DEFAULT 'deepseek-chat'"),
        ("openai_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("openai_model", "VARCHAR(80) NOT NULL DEFAULT 'gpt-4o-mini'"),
        ("ai_provider_preference", "VARCHAR(30) NOT NULL DEFAULT 'auto'"),
        ("the_odds_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("football_data_api_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("api_football_key", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ("security_question", "VARCHAR(200) NOT NULL DEFAULT ''"),
        ("security_answer_hash", "VARCHAR(255) NOT NULL DEFAULT ''"),
    ]
    news_cols = [
        ("requested_by_username", "VARCHAR(100) NOT NULL DEFAULT ''"),
    ]
    table_migrations = [
        ("group_settings", group_cols),
        ("users", user_cols),
        ("ai_news_summaries", news_cols),
    ]

    if settings.DATABASE_URL.startswith("sqlite"):
        with engine.begin() as conn:
            for table_name, cols in table_migrations:
                rows = conn.execute(text(f"PRAGMA table_info({table_name})")).fetchall()
                existing = {row[1] for row in rows}
                if not existing:
                    continue
                for col_name, col_def in cols:
                    if col_name not in existing:
                        conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_def}"))
    else:
        with engine.begin() as conn:
            for table_name, cols in table_migrations:
                for col_name, col_def in cols:
                    conn.execute(
                        text(f"ALTER TABLE {table_name} ADD COLUMN IF NOT EXISTS {col_name} {col_def}")
                    )


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
