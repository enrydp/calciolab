from __future__ import annotations
from datetime import datetime, timedelta, timezone
import math
import random
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    GroupSettings,
    HistoricalMatch,
    InviteCode,
    Match,
    OddsSnapshot,
    TeamStats,
    User,
)
from app.services.poisson import compute_expected_goals, poisson_match_probabilities


SERIE_A_TEAMS = [
    # (name, attack_h, defense_h, attack_a, defense_a, points, form)
    ("Inter", 2.25, 0.72, 1.85, 0.85, 34, "WWWDW"),
    ("Napoli", 2.00, 0.75, 1.65, 0.88, 32, "WWDWW"),
    ("Atalanta", 2.30, 0.95, 1.90, 1.02, 31, "WWWLW"),
    ("Juventus", 1.72, 0.68, 1.40, 0.78, 28, "DWWDD"),
    ("Milan", 1.95, 0.96, 1.55, 1.08, 26, "WLWDW"),
    ("Lazio", 1.88, 0.92, 1.48, 1.05, 27, "WWLWW"),
    ("Fiorentina", 1.80, 0.86, 1.42, 0.98, 26, "WWDWL"),
    ("Bologna", 1.52, 0.94, 1.25, 1.05, 22, "DWLDW"),
    ("Roma", 1.60, 0.98, 1.20, 1.12, 20, "LDWWL"),
    ("Torino", 1.28, 1.02, 1.05, 1.18, 18, "LLDWL"),
    ("Udinese", 1.32, 1.10, 1.08, 1.22, 19, "WLLDW"),
    ("Genoa", 1.15, 1.15, 0.95, 1.32, 15, "DLWDL"),
    ("Como", 1.35, 1.26, 1.10, 1.38, 14, "LDLLW"),
    ("Cagliari", 1.20, 1.28, 0.92, 1.40, 13, "DLLWL"),
]

SERIE_B_TEAMS = [
    ("Sassuolo", 2.10, 0.80, 1.75, 0.92, 37, "WWWWW"),
    ("Pisa", 1.88, 0.85, 1.52, 0.96, 34, "WWDWL"),
    ("Spezia", 1.72, 0.72, 1.35, 0.85, 33, "DWWWD"),
    ("Cremonese", 1.65, 0.95, 1.42, 1.05, 27, "WLWDD"),
    ("Palermo", 1.55, 0.98, 1.25, 1.08, 24, "DLWWL"),
    ("Bari", 1.42, 0.92, 1.18, 1.02, 24, "DDWWD"),
    ("Cesena", 1.62, 1.12, 1.28, 1.22, 23, "WLWDL"),
    ("Sampdoria", 1.45, 1.15, 1.22, 1.24, 19, "DLLDW"),
    ("Juve Stabia", 1.38, 1.04, 1.12, 1.18, 22, "WDLDD"),
    ("Brescia", 1.35, 1.10, 1.08, 1.22, 20, "LDWLD"),
]

PREMIER_TEAMS = [
    ("Liverpool", 2.35, 0.76, 1.95, 0.88, 35, "WWWWD"),
    ("Arsenal", 2.15, 0.78, 1.75, 0.90, 31, "WWDWW"),
    ("Chelsea", 2.05, 0.98, 1.78, 1.08, 29, "WDWWW"),
    ("Manchester City", 2.20, 0.92, 1.80, 1.05, 28, "LLWDW"),
    ("Aston Villa", 1.78, 1.02, 1.42, 1.18, 24, "DWLLW"),
    ("Tottenham", 2.05, 1.15, 1.62, 1.25, 23, "WLWLW"),
    ("Newcastle", 1.70, 0.96, 1.35, 1.12, 23, "WDLWD"),
    ("Brighton", 1.65, 1.12, 1.40, 1.22, 22, "DWWLD"),
    ("Manchester United", 1.52, 1.08, 1.20, 1.20, 21, "WDLWW"),
    ("Fulham", 1.48, 1.06, 1.22, 1.18, 20, "LDWWD"),
]

LALIGA_TEAMS = [
    ("Real Madrid", 2.28, 0.78, 1.82, 0.92, 33, "WWLWW"),
    ("Barcelona", 2.42, 0.88, 2.05, 1.00, 34, "WWWDL"),
    ("Atletico Madrid", 1.82, 0.70, 1.45, 0.82, 30, "WWWWW"),
    ("Athletic Club", 1.68, 0.88, 1.30, 1.02, 25, "WDDWW"),
    ("Villarreal", 1.85, 1.15, 1.52, 1.22, 24, "WDWLW"),
    ("Real Sociedad", 1.45, 0.85, 1.15, 0.96, 22, "WWLDW"),
]

BUNDESLIGA_TEAMS = [
    ("Bayern Monaco", 2.55, 0.82, 2.10, 0.95, 33, "WWWWD"),
    ("Bayer Leverkusen", 2.18, 0.92, 1.82, 1.04, 28, "WDWWW"),
    ("Eintracht Francoforte", 2.08, 1.05, 1.72, 1.18, 27, "WWWWL"),
    ("Borussia Dortmund", 2.15, 1.02, 1.45, 1.32, 24, "WLWDW"),
    ("RB Lipsia", 1.80, 0.88, 1.48, 1.05, 25, "LDWLW"),
    ("Stoccarda", 1.92, 1.15, 1.55, 1.26, 22, "WDLWW"),
]

BOOKMAKERS_ADM = ["Pinnacle", "Snai", "Sisal", "Bet365", "Eurobet", "Lottomatica"]


def _poisson_sample(rng: random.Random, lam: float) -> int:
    L = math.exp(-lam)
    k = 0
    p = 1.0
    while p > L:
        k += 1
        p *= rng.random()
    return min(6, k - 1)


def seed_initial_data(db: Session) -> None:
    now = datetime.now(timezone.utc)

    # 1. Group Settings
    if not db.query(GroupSettings).first():
        db.add(
            GroupSettings(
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
                football_data_api_key=settings.FOOTBALL_DATA_API_KEY,
                api_football_key=settings.API_FOOTBALL_KEY,
                ai_daily_limit=settings.AI_DAILY_LIMIT,
            )
        )
        db.commit()

    # 2. Codice invito iniziale (nessun account demo: il primo utente registrato diventa Admin)
    admin = db.query(User).filter(User.is_admin.is_(True)).first()
    if not db.query(InviteCode).filter(InviteCode.code == settings.INITIAL_INVITE_CODE).first():
        db.add(
            InviteCode(
                code=settings.INITIAL_INVITE_CODE,
                created_by_id=admin.id if admin else None,
                max_uses=25,
                uses_count=0,
                is_active=True,
                expires_at=now + timedelta(days=90),
            )
        )
        db.commit()

    # 3. Team Stats (per Poisson)
    league_packs = [
        ("SA", SERIE_A_TEAMS),
        ("SB", SERIE_B_TEAMS),
        ("PL", PREMIER_TEAMS),
        ("PD", LALIGA_TEAMS),
        ("BL1", BUNDESLIGA_TEAMS),
    ]
    existing_leagues = {r[0] for r in db.query(TeamStats.league_code).distinct().all()}
    added_stats = False
    for lg_code, teams in league_packs:
        if lg_code in existing_leagues:
            continue
        for name, ah, dh, aa, da, pts, form in teams:
            ph, pa = 8, 8
            db.add(
                TeamStats(
                    league_code=lg_code,
                    team_name=name,
                    season="2026/27",
                    played_home=ph,
                    played_away=pa,
                    goals_for_home=max(4, round(ah * ph)),
                    goals_against_home=max(3, round(dh * ph)),
                    goals_for_away=max(3, round(aa * pa)),
                    goals_against_away=max(4, round(da * pa)),
                    points=pts,
                    form=form,
                )
            )
            added_stats = True
    if added_stats:
        db.commit()

    # 4. Upcoming Demo Matches + Multi-Bookmaker Odds + Historical Snapshots (for Movements)
    existing_matches = db.query(Match).all()
    if not existing_matches:
        seed_demo_matches(db)
    elif all(m.is_demo for m in existing_matches):
        # Se tutte le partite demo salvate sono ormai nel passato, sposta le date nel futuro
        has_future = any(
            (m.commence_time.replace(tzinfo=timezone.utc) if m.commence_time.tzinfo is None else m.commence_time) > now
            for m in existing_matches
        )
        if not has_future:
            for idx, m in enumerate(sorted(existing_matches, key=lambda x: x.id), start=1):
                m.commence_time = (now + timedelta(hours=6 + idx * 4)).replace(minute=0, second=0, microsecond=0)
                m.status = "SCHEDULED"
                m.updated_at = now
            db.commit()

    # 5. Historical Matches (2 stagioni per backtest autentico)
    if db.query(HistoricalMatch).count() == 0:
        _seed_historical_matches(db)


def seed_demo_matches(db: Session) -> list[Match]:
    now = datetime.now(timezone.utc)
    rng = random.Random(20261205)

    fixtures = [
        ("SA", "Serie A", "Inter", "Milan", 6, {"1": -0.14, "Over 2.5": -0.09}),
        ("SA", "Serie A", "Napoli", "Atalanta", 10, {"Over 2.5": -0.12, "Gol": -0.08}),
        ("SA", "Serie A", "Juventus", "Lazio", 26, {"1": +0.10, "Under 2.5": -0.07}),
        ("SA", "Serie A", "Fiorentina", "Bologna", 30, {"1": -0.11, "Gol": -0.06}),
        ("SA", "Serie A", "Roma", "Torino", 34, {"1": -0.08, "X": +0.12}),
        ("SA", "Serie A", "Udinese", "Cagliari", 50, {"1": -0.10}),
        ("SB", "Serie B", "Sassuolo", "Pisa", 7, {"1": -0.11, "Over 2.5": -0.08}),
        ("SB", "Serie B", "Spezia", "Cremonese", 25, {"1": -0.09, "Under 2.5": -0.07}),
        ("SB", "Serie B", "Palermo", "Sampdoria", 31, {"Gol": -0.09, "1": -0.06}),
        ("PL", "Premier League", "Liverpool", "Chelsea", 8, {"1": -0.09, "Over 2.5": -0.11}),
        ("PL", "Premier League", "Arsenal", "Newcastle", 28, {"1": -0.07, "NoGol": -0.08}),
        ("PL", "Premier League", "Tottenham", "Aston Villa", 32, {"Over 2.5": -0.13, "Gol": -0.09}),
        ("PD", "La Liga", "Real Madrid", "Atletico Madrid", 12, {"X": -0.10, "Under 2.5": -0.08}),
        ("PD", "La Liga", "Barcelona", "Villarreal", 36, {"Over 2.5": -0.10, "1": -0.06}),
        ("BL1", "Bundesliga", "Bayern Monaco", "Bayer Leverkusen", 29, {"Gol": -0.09, "Over 2.5": -0.12}),
        ("EL", "Europa League", "Roma", "Athletic Club", 14, {"1": -0.08, "Gol": -0.07}),
        ("EL", "Europa League", "Lazio", "Tottenham", 38, {"Over 2.5": -0.10, "Gol": -0.08}),
    ]

    all_ts = db.query(TeamStats).all()
    team_lookup = {
        (t.league_code, t.team_name): {
            "played_home": t.played_home,
            "played_away": t.played_away,
            "goals_for_home": t.goals_for_home,
            "goals_against_home": t.goals_against_home,
            "goals_for_away": t.goals_for_away,
            "goals_against_away": t.goals_against_away,
        }
        for t in all_ts
    }
    team_lookup_any = {t.team_name: team_lookup[(t.league_code, t.team_name)] for t in all_ts}

    created_matches: list[Match] = []
    for idx, (lg_code, lg_name, home, away, hours_ahead, drifts) in enumerate(fixtures, start=1):
        ext_id = f"demo_{lg_code.lower()}_{idx:03d}"
        existing = db.query(Match).filter(Match.external_id == ext_id).first()
        if existing:
            created_matches.append(existing)
            continue

        kickoff = (now + timedelta(hours=hours_ahead)).replace(minute=0, second=0, microsecond=0)
        m = Match(
            external_id=ext_id,
            league_code=lg_code,
            league_name=lg_name,
            home_team=home,
            away_team=away,
            commence_time=kickoff,
            status="SCHEDULED",
            is_demo=True,
        )
        db.add(m)
        db.flush()

        # Calcola quote fair Poisson di base, aggiungi margine ADM (~4.5-6%) e variazioni realistiche tra bookmaker
        lam_h, lam_a, _ = compute_expected_goals(
            team_lookup.get((lg_code, home)) or team_lookup_any.get(home),
            team_lookup.get((lg_code, away)) or team_lookup_any.get(away),
        )
        pois = poisson_match_probabilities(lam_h, lam_a)
        mkts = {**pois["markets"], **pois["derived_markets"]}

        # Piccolo bias di mercato intenzionale su alcune partite per generare value bet realistiche (4%-11% edge)
        value_boost_sel = None
        if idx in (1, 2, 4, 7, 9, 12):
            value_boost_sel = ["1", "Over 2.5", "1", "Over 2.5", "Gol", "Gol"][[1, 2, 4, 7, 9, 12].index(idx)]

        # 3 momenti temporali: apertura (-24h), intermedio (-6h), attuale (ora)
        timestamps = [
            (now - timedelta(hours=24), True),
            (now - timedelta(hours=6), False),
            (now - timedelta(minutes=5), False),
        ]

        for bm_idx, bm in enumerate(BOOKMAKERS_ADM):
            # Pinnacle ha aggio sharp (~2.2%), i bookmaker ADM ~4.5% - 6.5%
            bm_margin = 1.022 if bm == "Pinnacle" else (1.045 + bm_idx * 0.004)
            for mkt_code, sels in mkts.items():
                for sel, info in sels.items():
                    base_fair = float(info["fair_odds"])
                    # Rumore bookmaker-specifico (più contenuto su Pinnacle)
                    bm_var = rng.uniform(-0.015, 0.015) if bm == "Pinnacle" else rng.uniform(-0.04, 0.05)
                    # Su 1-2 bookmaker soft crea un'inefficienza di mercato realistica (value bet)
                    boost = 0.0
                    if bm != "Pinnacle":
                        if value_boost_sel == sel and bm_idx in (1, 3):
                            boost = rng.uniform(0.10, 0.16)
                        elif value_boost_sel == sel:
                            boost = rng.uniform(0.05, 0.09)

                    # Calcola quota di apertura e drift fino ad ora
                    drift_total = drifts.get(sel, rng.uniform(-0.04, 0.04))
                    current_odd = max(1.06, round((base_fair / bm_margin) * (1.0 + bm_var + boost), 2))
                    open_odd = max(1.06, round(current_odd * (1.0 - drift_total), 2))
                    mid_odd = max(1.06, round((open_odd + current_odd) / 2.0, 2))

                    for (ts, is_open), odd_val in zip(timestamps, [open_odd, mid_odd, current_odd]):
                        db.add(
                            OddsSnapshot(
                                match_id=m.id,
                                bookmaker=bm,
                                market=mkt_code,
                                selection=sel,
                                odds=odd_val,
                                captured_at=ts,
                                is_opening=is_open,
                                is_closing=False,
                            )
                        )
        created_matches.append(m)

    db.commit()
    return created_matches


def _seed_historical_matches(db: Session) -> None:
    """
    Genera 2 stagioni storiche realistiche (Serie A e Premier League, 2024/25 e 2025/26)
    coerenti con i profili di forza delle squadre per eseguire un backtest
    walk-forward completo e veloce.
    """
    rng = random.Random(424242)
    leagues = [
        ("SA", "Serie A", SERIE_A_TEAMS[:12]),
        ("PL", "Premier League", PREMIER_TEAMS[:10]),
    ]
    seasons = [
        ("2024/25", datetime(2024, 8, 20, 18, 0, tzinfo=timezone.utc)),
        ("2025/26", datetime(2025, 8, 20, 18, 0, tzinfo=timezone.utc)),
    ]

    rows: list[HistoricalMatch] = []
    for season_label, start_dt in seasons:
        for lg_code, lg_name, teams in leagues:
            # Leggera variazione di forza tra una stagione e l'altra
            strengths = {}
            for name, ah, dh, aa, da, _, _ in teams:
                strengths[name] = (
                    ah * rng.uniform(0.92, 1.08),
                    dh * rng.uniform(0.92, 1.08),
                    aa * rng.uniform(0.92, 1.08),
                    da * rng.uniform(0.92, 1.08),
                )

            team_names = [t[0] for t in teams]
            # Girone andata + ritorno
            pairings = []
            for i in range(len(team_names)):
                for j in range(len(team_names)):
                    if i != j:
                        pairings.append((team_names[i], team_names[j]))
            rng.shuffle(pairings)

            for idx, (home, away) in enumerate(pairings):
                match_dt = start_dt + timedelta(days=int(idx * 2.2))
                h_ah, h_dh, _, _ = strengths[home]
                _, _, a_aa, a_da = strengths[away]

                true_lam_h = max(0.35, min(3.4, (h_ah * a_da) / 1.12))
                true_lam_a = max(0.30, min(3.0, (a_aa * h_dh) / 1.12))

                hg = _poisson_sample(rng, true_lam_h)
                ag = _poisson_sample(rng, true_lam_a)

                # Quote storiche di mercato con leggero errore di stima (~6%) + margine bookmaker (4.5%)
                mkt_lam_h = max(0.35, true_lam_h * rng.uniform(0.88, 1.12))
                mkt_lam_a = max(0.30, true_lam_a * rng.uniform(0.88, 1.12))
                mkt_pois = poisson_match_probabilities(mkt_lam_h, mkt_lam_a)["markets"]
                margin = 1.045

                def mk_odd(p: float) -> float:
                    return max(1.08, round(1.0 / (max(0.03, p) * margin), 2))

                rows.append(
                    HistoricalMatch(
                        league_code=lg_code,
                        league_name=lg_name,
                        season=season_label,
                        match_date=match_dt,
                        home_team=home,
                        away_team=away,
                        home_goals=hg,
                        away_goals=ag,
                        odd_1=mk_odd(mkt_pois["1X2"]["1"]["prob"]),
                        odd_x=mk_odd(mkt_pois["1X2"]["X"]["prob"]),
                        odd_2=mk_odd(mkt_pois["1X2"]["2"]["prob"]),
                        odd_over25=mk_odd(mkt_pois["OU25"]["Over 2.5"]["prob"]),
                        odd_under25=mk_odd(mkt_pois["OU25"]["Under 2.5"]["prob"]),
                        odd_btts_yes=mk_odd(mkt_pois["BTTS"]["Gol"]["prob"]),
                        odd_btts_no=mk_odd(mkt_pois["BTTS"]["NoGol"]["prob"]),
                    )
                )

    db.bulk_save_objects(rows)
    db.commit()
