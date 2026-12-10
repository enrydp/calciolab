import asyncio
from contextlib import asynccontextmanager
import logging
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.database import Base, SessionLocal, engine, ensure_schema_columns
from app.models import Match, OddsSnapshot, TeamStats
from app.routers import ai, auth, bets, group, matches
from app.services.ai_performance import settle_pending_ai_picks
from app.services.bet_settlement import auto_settle_pending_bets
from app.services.data_sync import (
    build_match_analysis,
    is_match_played_or_started,
    sync_odds_from_the_odds_api,
    sync_stats_from_football_api,
)
from app.services.notifications import apply_group_settings_to_runtime, notify_new_value_bets
from app.services.seed_data import seed_initial_data

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("calciolab")


async def _background_sync_loop():
    """
    Job periodico leggero (tick ogni 30 min) con cache adattiva su DB per rimanere
    entro ~2.000 crediti/mese su The Odds API senza perdere affidabilità:
    - pausa notturna 00:00–08:00 (0 crediti se nessuna partita inizia entro 2h)
    - refresh ogni 4h di base, ogni 60 min solo sui campionati con partita entro 3h
    - finestra 5 giorni (0 crediti sui campionati senza turno imminente)
    """
    tick_sec = min(30 * 60, max(60, settings.SYNC_INTERVAL_MINUTES * 60))
    while True:
        try:
            db = SessionLocal()
            try:
                if settings.has_odds_api:
                    await sync_odds_from_the_odds_api(db, force=False, respect_quiet_hours=True)
                if settings.has_stats_api:
                    await sync_stats_from_football_api(db, force=False)
                # Notifiche automatiche value bet (solo partite ancora da giocare)
                all_matches = [
                    m for m in db.query(Match).all() if not is_match_played_or_started(m)
                ]
                all_stats = db.query(TeamStats).all()
                analyzed = [
                    build_match_analysis(
                        m,
                        db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all(),
                        all_stats,
                    )
                    for m in all_matches
                ]
                await notify_new_value_bets(db, analyzed)
                # Verifica automatica esiti giocate PENDING e pronostici AI su partite terminate
                try:
                    settle_res = await auto_settle_pending_bets(db, scope="all")
                    if settle_res.get("settled_count", 0) > 0:
                        logger.info(
                            "Auto-settlement completato: %s giocate aggiornate (%s)",
                            settle_res["settled_count"],
                            ", ".join(settle_res.get("sources_used", [])),
                        )
                    ai_settle = settle_pending_ai_picks(db)
                    if ai_settle.get("settled", 0) > 0:
                        logger.info("Auto-settlement pronostici AI: %s pick valutati.", ai_settle["settled"])
                except Exception as settle_exc:
                    logger.warning("Errore nella verifica automatica esiti giocate: %s", settle_exc)
            finally:
                db.close()
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.warning("Errore nel ciclo di aggiornamento automatico: %s", exc)
        await asyncio.sleep(tick_sec)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema_columns()
    db = SessionLocal()
    try:
        seed_initial_data(db)
        apply_group_settings_to_runtime(db)
    finally:
        db.close()

    sync_task = asyncio.create_task(_background_sync_loop())
    logger.info("Calcio Lab avviato — aggiornamento automatico ogni %s min.", settings.SYNC_INTERVAL_MINUTES)
    try:
        yield
    finally:
        sync_task.cancel()
        try:
            await sync_task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="Calcio Lab API",
    description=(
        "Strumento privato di analisi statistica calcistica (modello Poisson, value bet, "
        "movimento quote, backtest), registro personale e classifica di gruppo. "
        "NON accetta, gestisce o trasferisce denaro e NON piazza scommesse."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

_base_origins = [
    "https://enrydp.github.io",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]
_extra_origins = [o.strip().rstrip("/") for o in settings.CORS_ORIGINS.split(",") if o.strip()]
_allowed_origins = list(dict.fromkeys(_base_origins + _extra_origins))

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(matches.router)
app.include_router(bets.router)
app.include_router(group.router)
app.include_router(ai.router)


@app.get("/api/health")
def health():
    db_engine = "postgresql" if "postgresql" in settings.DATABASE_URL else "sqlite"
    return {
        "status": "ok",
        "app": settings.APP_NAME,
        "database": db_engine,
        "disclaimer": "Calcio Lab non accetta, gestisce o trasferisce denaro e non piazza scommesse.",
    }
