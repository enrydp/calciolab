from functools import lru_cache
from pathlib import Path
import os
from dotenv import load_dotenv

# Carica .env dalla root del progetto o dalla cartella backend
ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_PATH = ROOT_DIR / ".env"
if ENV_PATH.exists():
    load_dotenv(ENV_PATH)
else:
    load_dotenv()


class Settings:
    APP_NAME: str = "Calcio Lab"
    SECRET_KEY: str = os.getenv("SECRET_KEY", "calciolab-dev-secret-key-change-me")
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_HOURS: int = 24 * 7

    # Database (SQLite di default nella cartella backend o PostgreSQL via DATABASE_URL)
    _default_db = f"sqlite:///{(ROOT_DIR / 'backend' / 'calciolab.db').as_posix()}"
    DATABASE_URL: str = os.getenv("DATABASE_URL", "").strip() or _default_db
    if DATABASE_URL.startswith("sqlite:///./"):
        rel = DATABASE_URL.replace("sqlite:///./", "")
        DATABASE_URL = f"sqlite:///{(ROOT_DIR / 'backend' / rel).as_posix()}"
    elif DATABASE_URL.startswith("postgres://"):
        DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len("postgres://"):]
    elif DATABASE_URL.startswith("postgresql://"):
        DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len("postgresql://"):]

    CORS_ORIGINS: str = os.getenv("CORS_ORIGINS", "https://enrydp.github.io").strip()

    INITIAL_INVITE_CODE: str = os.getenv("INITIAL_INVITE_CODE", "CALCIOLAB2026")

    # API Dati Reali
    THE_ODDS_API_KEY: str = os.getenv("THE_ODDS_API_KEY", "").strip()
    THE_ODDS_API_KEY_2: str = os.getenv("THE_ODDS_API_KEY_2", "").strip()
    THE_ODDS_API_KEY_3: str = os.getenv("THE_ODDS_API_KEY_3", "").strip()
    THE_ODDS_API_KEY_4: str = os.getenv("THE_ODDS_API_KEY_4", "").strip()
    THE_ODDS_API_ACTIVE_SLOT: int = 1
    FOOTBALL_DATA_API_KEY: str = os.getenv("FOOTBALL_DATA_API_KEY", "").strip()
    API_FOOTBALL_KEY: str = os.getenv("API_FOOTBALL_KEY", "").strip()
    SYNC_INTERVAL_MINUTES: int = int(os.getenv("SYNC_INTERVAL_MINUTES", "240"))
    ODDS_PREMATCH_INTERVAL_MINUTES: int = int(os.getenv("ODDS_PREMATCH_INTERVAL_MINUTES", "60"))
    ODDS_PREMATCH_WINDOW_HOURS: int = int(os.getenv("ODDS_PREMATCH_WINDOW_HOURS", "3"))
    ODDS_QUIET_START_HOUR: int = int(os.getenv("ODDS_QUIET_START_HOUR", "0"))
    ODDS_QUIET_END_HOUR: int = int(os.getenv("ODDS_QUIET_END_HOUR", "8"))
    ODDS_LOOKAHEAD_DAYS: int = int(os.getenv("ODDS_LOOKAHEAD_DAYS", "5"))
    BTTS_CACHE_MINUTES: int = int(os.getenv("BTTS_CACHE_MINUTES", "360"))
    ODDS_SCORES_COOLDOWN_MINUTES: int = int(os.getenv("ODDS_SCORES_COOLDOWN_MINUTES", "60"))

    # Telegram
    TELEGRAM_BOT_TOKEN: str = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    TELEGRAM_CHAT_ID: str = os.getenv("TELEGRAM_CHAT_ID", "").strip()

    # Assistente AI (opzionale)
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "").strip()
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
    OPENROUTER_API_KEY: str = os.getenv("OPENROUTER_API_KEY", "").strip()
    OPENROUTER_MODEL: str = os.getenv("OPENROUTER_MODEL", "openrouter/free").strip() or "openrouter/free"
    DEEPSEEK_API_KEY: str = os.getenv("DEEPSEEK_API_KEY", "").strip()
    DEEPSEEK_MODEL: str = os.getenv("DEEPSEEK_MODEL", "deepseek-chat").strip()
    OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "").strip()
    OPENAI_MODEL: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip()
    AI_PROVIDER_PREFERENCE: str = os.getenv("AI_PROVIDER_PREFERENCE", "auto").strip().lower()
    AI_DAILY_LIMIT: int = int(os.getenv("AI_DAILY_LIMIT", "50"))
    AI_SUMMARY_CACHE_HOURS: int = int(os.getenv("AI_SUMMARY_CACHE_HOURS", "6"))

    def get_group_odds_api_slots(self) -> list[tuple[int, str]]:
        """Restituisce le chiavi The Odds API del gruppo configurate [(slot, key)] ordinate a partire dallo slot attivo."""
        raw = [
            (1, (self.THE_ODDS_API_KEY or "").strip()),
            (2, (self.THE_ODDS_API_KEY_2 or "").strip()),
            (3, (self.THE_ODDS_API_KEY_3 or "").strip()),
            (4, (self.THE_ODDS_API_KEY_4 or "").strip()),
        ]
        configured = [(slot, key) for slot, key in raw if key]
        if not configured:
            return []
        active = int(self.THE_ODDS_API_ACTIVE_SLOT or 1)
        if active not in (1, 2, 3, 4):
            active = 1
        # Ordina partendo dallo slot attivo e proseguendo circolarmente (es. 2 -> 3 -> 4 -> 1)
        return sorted(configured, key=lambda item: (item[0] - active) % 4)

    @property
    def has_odds_api(self) -> bool:
        return bool(self.get_group_odds_api_slots())

    @property
    def has_stats_api(self) -> bool:
        return bool(self.FOOTBALL_DATA_API_KEY or self.API_FOOTBALL_KEY)

    @property
    def ai_provider(self) -> str | None:
        pref = (self.AI_PROVIDER_PREFERENCE or "auto").strip().lower()
        if pref == "gemini" and self.GEMINI_API_KEY:
            return "gemini"
        if pref == "openrouter" and self.OPENROUTER_API_KEY:
            return "openrouter"
        if pref == "deepseek" and self.DEEPSEEK_API_KEY:
            return "deepseek"
        if pref == "openai" and self.OPENAI_API_KEY:
            return "openai"
        if self.GEMINI_API_KEY:
            return "gemini"
        if self.OPENROUTER_API_KEY:
            return "openrouter"
        if self.DEEPSEEK_API_KEY:
            return "deepseek"
        if self.OPENAI_API_KEY:
            return "openai"
        return None


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
