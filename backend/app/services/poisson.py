from __future__ import annotations
import math
from collections import defaultdict
from typing import Any


MAX_GOALS = 7
DIXON_COLES_RHO = -0.06

# Fasce Multigol complete (Partita, Casa, Ospite) calcolate dalla matrice Dixon-Coles
MULTIGOL_TOTAL_BANDS: tuple[tuple[str, int, int], ...] = (
    ("MG 1-2", 1, 2),
    ("MG 1-3", 1, 3),
    ("MG 1-4", 1, 4),
    ("MG 1-5", 1, 5),
    ("MG 2-3", 2, 3),
    ("MG 2-4", 2, 4),
    ("MG 2-5", 2, 5),
    ("MG 2-6", 2, 6),
    ("MG 3-5", 3, 5),
    ("MG 3-6", 3, 6),
)

MULTIGOL_HOME_BANDS: tuple[tuple[str, int, int], ...] = (
    ("MG Casa 1-2", 1, 2),
    ("MG Casa 1-3", 1, 3),
    ("MG Casa 1-4", 1, 4),
    ("MG Casa 2-4", 2, 4),
)

MULTIGOL_AWAY_BANDS: tuple[tuple[str, int, int], ...] = (
    ("MG Ospite 1-2", 1, 2),
    ("MG Ospite 1-3", 1, 3),
    ("MG Ospite 1-4", 1, 4),
    ("MG Ospite 2-4", 2, 4),
)

DEFAULT_ADM_MULTIGOL_MARGIN = 1.055  # ~5.5% aggio indicativo ADM per stima quota di riferimento

# Parametro rho Dixon-Coles calibrato per campionato (campionati più chiusi hanno correlazione 0-0/1-1 più forte)
LEAGUE_DIXON_COLES_RHO: dict[str, float] = {
    "SA": -0.075,
    "SB": -0.085,
    "PL": -0.050,
    "PD": -0.070,
    "BL1": -0.040,
    "FL1": -0.070,
    "CL": -0.055,
    "EL": -0.055,
    "ECL": -0.055,
}

# Bookmaker "sharp" (alta liquidità / basso aggio): usati come riferimento di mercato reale
SHARP_BOOKMAKER_WEIGHTS: dict[str, float] = {
    "pinnacle": 3.5,
    "betfair": 2.8,
    "betfair exchange": 2.8,
    "betfair_ex_eu": 2.8,
    "matchbook": 2.5,
    "marathonbet": 2.0,
    "1xbet": 1.6,
    "bet365": 1.4,
}


def get_league_dixon_coles_rho(league_code: str | None) -> float:
    if not league_code:
        return DIXON_COLES_RHO
    return LEAGUE_DIXON_COLES_RHO.get(league_code.strip().upper(), DIXON_COLES_RHO)


def _bookmaker_weight_and_sharp(name: str) -> tuple[float, bool]:
    low = (name or "").strip().lower()
    if not low:
        return 1.0, False
    for key, w in SHARP_BOOKMAKER_WEIGHTS.items():
        if key in low:
            is_sharp = key in ("pinnacle", "betfair", "betfair exchange", "betfair_ex_eu", "matchbook", "marathonbet")
            return w, is_sharp
    return 1.0, False


def compute_hybrid_probability(
    poisson_prob: float,
    market_fair_prob: float,
    sharp_fair_prob: float | None = None,
    sample_games: int = 8,
) -> float:
    """
    Combina in modo bayesiano la probabilità del modello Poisson con l'ancora di mercato
    (Pinnacle/sharp se disponibile, altrimenti consenso no-vig).
    Quando il campione partite è piccolo, pesa di più il mercato; con Pinnacle presente
    riduce i falsi edge dovuti a variazioni di rosa/forma non catturate dai soli gol.
    """
    p_mod = max(0.01, min(0.99, float(poisson_prob)))
    anchor = float(sharp_fair_prob) if sharp_fair_prob is not None else float(market_fair_prob)
    anchor = max(0.01, min(0.99, anchor))

    has_sharp = sharp_fair_prob is not None
    if sample_games <= 4:
        w_market = 0.74 if has_sharp else 0.64
    elif sample_games <= 8:
        w_market = 0.62 if has_sharp else 0.52
    else:
        w_market = 0.55 if has_sharp else 0.45

    return round(w_market * anchor + (1.0 - w_market) * p_mod, 4)


def _poisson_pmf(k: int, lam: float) -> float:
    if lam <= 0:
        return 1.0 if k == 0 else 0.0
    return (math.exp(-lam) * (lam ** k)) / math.factorial(k)


def _dixon_coles_tau(x: int, y: int, lam_h: float, lam_a: float, rho: float = DIXON_COLES_RHO) -> float:
    if x == 0 and y == 0:
        return max(0.05, 1.0 - lam_h * lam_a * rho)
    if x == 0 and y == 1:
        return max(0.05, 1.0 + lam_h * rho)
    if x == 1 and y == 0:
        return max(0.05, 1.0 + lam_a * rho)
    if x == 1 and y == 1:
        return max(0.05, 1.0 - rho)
    return 1.0


def _compute_decayed_rates(
    recent_games: list[dict[str, Any]] | None,
    prefer_home: bool,
    prior_gf: float,
    prior_ga: float,
    half_life_days: float = 45.0,
) -> tuple[float, float, float]:
    """
    Calcola media gol fatti/subiti pesata con decadimento esponenziale Dixon-Coles
    sulle partite recenti (più peso alle gare degli ultimi 30-45 giorni e allo stesso fattore campo).
    Ritorna (decayed_gf, decayed_ga, effective_weight).
    """
    if not recent_games:
        return prior_gf, prior_ga, 0.0
    decay_k = math.log(2.0) / max(10.0, half_life_days)
    w_sum = 0.0
    gf_sum = 0.0
    ga_sum = 0.0
    for g in recent_games[:12]:
        days_ago = max(0.0, float(g.get("days_ago", 14.0)))
        same_venue = bool(g.get("is_home")) == prefer_home
        w = math.exp(-decay_k * days_ago) * (1.25 if same_venue else 0.85)
        w_sum += w
        gf_sum += w * float(g.get("gf", 0.0))
        ga_sum += w * float(g.get("ga", 0.0))
    if w_sum <= 0.1:
        return prior_gf, prior_ga, 0.0
    # Leggero shrinkage bayesiano sui dati recenti
    prior_w = 1.5
    d_gf = (gf_sum + prior_w * prior_gf) / (w_sum + prior_w)
    d_ga = (ga_sum + prior_w * prior_ga) / (w_sum + prior_w)
    return d_gf, d_ga, w_sum


def compute_expected_goals(
    home_stats: dict[str, Any] | None,
    away_stats: dict[str, Any] | None,
    league_avg_home: float = 1.50,
    league_avg_away: float = 1.18,
    home_recent_games: list[dict[str, Any]] | None = None,
    away_recent_games: list[dict[str, Any]] | None = None,
    half_life_days: float = 45.0,
) -> tuple[float, float, int]:
    """
    Calcola i gol attesi (lambda casa e trasferta) combinando:
    - medie stagionali casa/trasferta con smoothing bayesiano;
    - decadimento temporale esponenziale (time-decay Dixon-Coles) sulle gare recenti,
      se disponibili, così la forma attuale pesa di più rispetto a inizio stagione.
    Ritorna (lambda_home, lambda_away, min_sample_games).
    """
    prior_games = 5.0
    avg_h = max(0.8, league_avg_home)
    avg_a = max(0.7, league_avg_away)

    def smoothed_rate(goals: float, played: int, prior_mean: float) -> float:
        return (goals + prior_games * prior_mean) / (played + prior_games)

    if home_stats:
        ph = int(home_stats.get("played_home", 0))
        h_gf = smoothed_rate(float(home_stats.get("goals_for_home", 0)), ph, avg_h)
        h_ga = smoothed_rate(float(home_stats.get("goals_against_home", 0)), ph, avg_a)
    else:
        ph = 0
        h_gf, h_ga = avg_h, avg_a

    if away_stats:
        pa = int(away_stats.get("played_away", 0))
        a_gf = smoothed_rate(float(away_stats.get("goals_for_away", 0)), pa, avg_a)
        a_ga = smoothed_rate(float(away_stats.get("goals_against_away", 0)), pa, avg_h)
    else:
        pa = 0
        a_gf, a_ga = avg_a, avg_h

    # Integra decadimento temporale sulle gare recenti (fino al 38% di peso quando ci sono dati freschi)
    if home_recent_games:
        dh_gf, dh_ga, hw = _compute_decayed_rates(home_recent_games, True, h_gf, h_ga, half_life_days=half_life_days)
        alpha_h = min(0.38, hw / (hw + 4.5))
        h_gf = (1.0 - alpha_h) * h_gf + alpha_h * dh_gf
        h_ga = (1.0 - alpha_h) * h_ga + alpha_h * dh_ga

    if away_recent_games:
        da_gf, da_ga, aw = _compute_decayed_rates(away_recent_games, False, a_gf, a_ga, half_life_days=half_life_days)
        alpha_a = min(0.38, aw / (aw + 4.5))
        a_gf = (1.0 - alpha_a) * a_gf + alpha_a * da_gf
        a_ga = (1.0 - alpha_a) * a_ga + alpha_a * da_ga

    home_attack = h_gf / avg_h
    away_defense = a_ga / avg_h
    away_attack = a_gf / avg_a
    home_defense = h_ga / avg_a

    lam_h = max(0.25, min(4.20, home_attack * away_defense * avg_h))
    lam_a = max(0.20, min(3.80, away_attack * home_defense * avg_a))
    return round(lam_h, 3), round(lam_a, 3), min(ph, pa)


def poisson_match_probabilities(
    lam_h: float,
    lam_a: float,
    rho: float = DIXON_COLES_RHO,
) -> dict[str, Any]:
    """
    Calcola la matrice dei punteggi esatti (0..7 x 0..7) con correzione
    Dixon-Coles e deriva probabilità per 1X2, Over/Under 2.5, Gol/NoGol e mercati derivati.
    """
    matrix: list[list[float]] = []
    total = 0.0
    for h in range(MAX_GOALS + 1):
        row = []
        p_h = _poisson_pmf(h, lam_h)
        for a in range(MAX_GOALS + 1):
            p = p_h * _poisson_pmf(a, lam_a) * _dixon_coles_tau(h, a, lam_h, lam_a, rho=rho)
            row.append(p)
            total += p
        matrix.append(row)

    # Rinormalizzazione esatta
    if total <= 0:
        total = 1.0
    p_home = 0.0
    p_draw = 0.0
    p_away = 0.0
    p_over15 = 0.0
    p_over25 = 0.0
    p_over35 = 0.0
    p_btts_yes = 0.0
    mg_total_probs: dict[str, float] = {lbl: 0.0 for lbl, _, _ in MULTIGOL_TOTAL_BANDS}
    mg_home_probs: dict[str, float] = {lbl: 0.0 for lbl, _, _ in MULTIGOL_HOME_BANDS}
    mg_away_probs: dict[str, float] = {lbl: 0.0 for lbl, _, _ in MULTIGOL_AWAY_BANDS}
    exact_scores: list[tuple[str, float]] = []

    for h in range(MAX_GOALS + 1):
        for a in range(MAX_GOALS + 1):
            p = matrix[h][a] / total
            tot_g = h + a
            if h > a:
                p_home += p
            elif h == a:
                p_draw += p
            else:
                p_away += p

            if tot_g >= 2:
                p_over15 += p
            if tot_g >= 3:
                p_over25 += p
            if tot_g >= 4:
                p_over35 += p
            if h >= 1 and a >= 1:
                p_btts_yes += p

            for lbl, lo, hi in MULTIGOL_TOTAL_BANDS:
                if lo <= tot_g <= hi:
                    mg_total_probs[lbl] += p
            for lbl, lo, hi in MULTIGOL_HOME_BANDS:
                if lo <= h <= hi:
                    mg_home_probs[lbl] += p
            for lbl, lo, hi in MULTIGOL_AWAY_BANDS:
                if lo <= a <= hi:
                    mg_away_probs[lbl] += p

            exact_scores.append((f"{h}-{a}", p))

    exact_scores.sort(key=lambda x: x[1], reverse=True)
    top_scores = [
        {"score": s, "probability": round(p * 100, 2), "fair_odds": round(1.0 / p, 2) if p > 0 else 99.0}
        for s, p in exact_scores[:6]
    ]

    p_under15 = max(0.0, 1.0 - p_over15)
    p_under25 = max(0.0, 1.0 - p_over25)
    p_under35 = max(0.0, 1.0 - p_over35)
    p_btts_no = max(0.0, 1.0 - p_btts_yes)
    p_1x = min(1.0, p_home + p_draw)
    p_x2 = min(1.0, p_draw + p_away)
    p_12 = min(1.0, p_home + p_away)
    p_ha_sum = max(1e-6, p_home + p_away)
    p_dnb_1 = p_home / p_ha_sum
    p_dnb_2 = p_away / p_ha_sum

    def safe_fair(p: float) -> float:
        return round(1.0 / max(p, 0.005), 2)

    def _mg_entry(p: float, scope: str, lo: int, hi: int) -> dict[str, Any]:
        fair_o = safe_fair(p)
        est_adm = round(max(1.04, fair_o / DEFAULT_ADM_MULTIGOL_MARGIN), 2)
        return {
            "prob": round(p, 4),
            "prob_pct": round(p * 100.0, 2),
            "fair_odds": fair_o,
            "est_adm_odds": est_adm,
            "scope": scope,
            "min_goals": lo,
            "max_goals": hi,
        }

    mg_total_dict = {
        lbl: _mg_entry(mg_total_probs[lbl], "total", lo, hi)
        for lbl, lo, hi in MULTIGOL_TOTAL_BANDS
    }
    mg_home_dict = {
        lbl: _mg_entry(mg_home_probs[lbl], "home", lo, hi)
        for lbl, lo, hi in MULTIGOL_HOME_BANDS
    }
    mg_away_dict = {
        lbl: _mg_entry(mg_away_probs[lbl], "away", lo, hi)
        for lbl, lo, hi in MULTIGOL_AWAY_BANDS
    }
    mg_all_dict = {**mg_total_dict, **mg_home_dict, **mg_away_dict}

    return {
        "lambda_home": round(lam_h, 3),
        "lambda_away": round(lam_a, 3),
        "markets": {
            "1X2": {
                "1": {"prob": round(p_home, 4), "prob_pct": round(p_home * 100, 2), "fair_odds": safe_fair(p_home)},
                "X": {"prob": round(p_draw, 4), "prob_pct": round(p_draw * 100, 2), "fair_odds": safe_fair(p_draw)},
                "2": {"prob": round(p_away, 4), "prob_pct": round(p_away * 100, 2), "fair_odds": safe_fair(p_away)},
            },
            "OU25": {
                "Over 2.5": {"prob": round(p_over25, 4), "prob_pct": round(p_over25 * 100, 2), "fair_odds": safe_fair(p_over25)},
                "Under 2.5": {"prob": round(p_under25, 4), "prob_pct": round(p_under25 * 100, 2), "fair_odds": safe_fair(p_under25)},
            },
            "BTTS": {
                "Gol": {"prob": round(p_btts_yes, 4), "prob_pct": round(p_btts_yes * 100, 2), "fair_odds": safe_fair(p_btts_yes)},
                "NoGol": {"prob": round(p_btts_no, 4), "prob_pct": round(p_btts_no * 100, 2), "fair_odds": safe_fair(p_btts_no)},
            },
        },
        "derived_markets": {
            "DC": {
                "1X": {"prob": round(p_1x, 4), "prob_pct": round(p_1x * 100, 2), "fair_odds": safe_fair(p_1x)},
                "X2": {"prob": round(p_x2, 4), "prob_pct": round(p_x2 * 100, 2), "fair_odds": safe_fair(p_x2)},
                "12": {"prob": round(p_12, 4), "prob_pct": round(p_12 * 100, 2), "fair_odds": safe_fair(p_12)},
            },
            "OU15": {
                "Over 1.5": {"prob": round(p_over15, 4), "prob_pct": round(p_over15 * 100, 2), "fair_odds": safe_fair(p_over15)},
                "Under 1.5": {"prob": round(p_under15, 4), "prob_pct": round(p_under15 * 100, 2), "fair_odds": safe_fair(p_under15)},
            },
            "OU35": {
                "Over 3.5": {"prob": round(p_over35, 4), "prob_pct": round(p_over35 * 100, 2), "fair_odds": safe_fair(p_over35)},
                "Under 3.5": {"prob": round(p_under35, 4), "prob_pct": round(p_under35 * 100, 2), "fair_odds": safe_fair(p_under35)},
            },
            "DNB": {
                "1 DNB": {"prob": round(p_dnb_1, 4), "prob_pct": round(p_dnb_1 * 100, 2), "fair_odds": safe_fair(p_dnb_1)},
                "2 DNB": {"prob": round(p_dnb_2, 4), "prob_pct": round(p_dnb_2 * 100, 2), "fair_odds": safe_fair(p_dnb_2)},
            },
            "MULTIGOL": mg_all_dict,
        },
        "multigol": {
            "total": mg_total_dict,
            "home": mg_home_dict,
            "away": mg_away_dict,
        },
        "top_scores": top_scores,
    }


def derive_multigol_market_from_totals(
    over_line_probs: dict[float, float],
    margin: float = DEFAULT_ADM_MULTIGOL_MARGIN,
) -> dict[str, dict[str, Any]]:
    """
    Deriva la probabilità fair di mercato per le fasce Multigol partita a partire dalle linee
    Over/Under reali (es. Over 0.5, 1.5, 2.5, 3.5, 4.5, 5.5) usando l'identità esatta:
        P(MG a-b) = P(Over (a - 0.5)) - P(Over (b + 0.5))
    Restituisce solo le fasce per cui entrambe le linee di bordo esistono realmente.
    """
    out: dict[str, dict[str, Any]] = {}
    for lbl, lo, hi in MULTIGOL_TOTAL_BANDS:
        low_line = lo - 0.5
        high_line = hi + 0.5
        if low_line in over_line_probs and high_line in over_line_probs:
            p_band = max(0.01, min(0.98, float(over_line_probs[low_line]) - float(over_line_probs[high_line])))
            fair_o = round(1.0 / p_band, 2)
            est_adm = round(max(1.04, fair_o / margin), 2)
            out[lbl] = {
                "market_fair_prob": round(p_band, 4),
                "market_fair_prob_pct": round(p_band * 100.0, 2),
                "market_fair_odds": fair_o,
                "est_adm_odds": est_adm,
                "source": "derived_from_totals",
            }
    return out


def remove_bookmaker_margin(odds_by_selection: dict[str, float]) -> dict[str, Any]:
    """
    Rimozione del margine (overround / aggio) del bookmaker tramite
    normalizzazione proporzionale delle probabilità implicite.
    """
    valid = {k: float(v) for k, v in odds_by_selection.items() if v and float(v) > 1.0}
    if not valid:
        return {"margin_pct": 0.0, "overround": 1.0, "selections": {}}

    raw_implied = {k: 1.0 / v for k, v in valid.items()}
    overround = sum(raw_implied.values())
    margin_pct = round((overround - 1.0) * 100.0, 2)

    selections = {}
    for k, odd in valid.items():
        fair_p = raw_implied[k] / overround
        selections[k] = {
            "odds": round(odd, 2),
            "implied_prob_pct": round(raw_implied[k] * 100.0, 2),
            "fair_prob": round(fair_p, 4),
            "fair_prob_pct": round(fair_p * 100.0, 2),
            "fair_odds": round(1.0 / fair_p, 3) if fair_p > 0 else 99.0,
        }

    return {
        "margin_pct": margin_pct,
        "overround": round(overround, 4),
        "selections": selections,
    }


def compute_market_consensus(bookmaker_odds: dict[str, dict[str, float]]) -> dict[str, Any]:
    """
    Dato un dict {bookmaker: {selection: odds}}, rimuove il margine di ciascun
    bookmaker e calcola:
    - consenso fair di mercato pesato (più peso ai bookmaker sharp come Pinnacle/Betfair);
    - riferimento sharp dedicato (Pinnacle prioritario, altrimenti media sharp) + edge_vs_sharp_pct;
    - miglior quota per selezione.
    """
    per_bookmaker: dict[str, Any] = {}
    fair_prob_weighted: dict[str, list[tuple[float, float]]] = defaultdict(list)
    sharp_prob_lists: dict[str, list[tuple[int, str, float]]] = defaultdict(list)
    raw_odds_lists: dict[str, list[float]] = defaultdict(list)
    best_odds: dict[str, dict[str, Any]] = {}
    margins: list[float] = []
    sharp_names_seen: list[str] = []

    for bm, sel_odds in bookmaker_odds.items():
        if not sel_odds:
            continue
        devig = remove_bookmaker_margin(sel_odds)
        weight, is_sharp = _bookmaker_weight_and_sharp(bm)
        devig["is_sharp"] = is_sharp
        per_bookmaker[bm] = devig
        if devig["margin_pct"] > 0:
            margins.append(devig["margin_pct"])
        if is_sharp and bm not in sharp_names_seen:
            sharp_names_seen.append(bm)

        # Priorità Pinnacle > Betfair > altri sharp
        bm_low = (bm or "").lower()
        sharp_prio = 0 if "pinnacle" in bm_low else (1 if "betfair" in bm_low else 2)

        for sel, odd in sel_odds.items():
            if odd and float(odd) > 1.0:
                raw_odds_lists[sel].append(float(odd))
            if sel in devig["selections"]:
                fp = float(devig["selections"][sel]["fair_prob"])
                fair_prob_weighted[sel].append((fp, weight))
                if is_sharp:
                    sharp_prob_lists[sel].append((sharp_prio, bm, fp))
            if sel not in best_odds or odd > best_odds[sel]["odds"]:
                best_odds[sel] = {"odds": round(float(odd), 2), "bookmaker": bm}

    consensus: dict[str, Any] = {}
    primary_sharp_bm: str | None = None
    if sharp_names_seen:
        sharp_names_seen.sort(key=lambda n: (0 if "pinnacle" in n.lower() else (1 if "betfair" in n.lower() else 2), n))
        primary_sharp_bm = sharp_names_seen[0]

    for sel, weighted_probs in fair_prob_weighted.items():
        w_tot = sum(w for _, w in weighted_probs) or 1.0
        avg_p = sum(p * w for p, w in weighted_probs) / w_tot
        raw_list = raw_odds_lists.get(sel, [])
        avg_odd = round(sum(raw_list) / len(raw_list), 2) if raw_list else best_odds[sel]["odds"]
        best_o = best_odds[sel]["odds"]
        spread_pct = round(((best_o - avg_odd) / avg_odd) * 100.0, 2) if avg_odd > 0 else 0.0

        sharp_entries = sharp_prob_lists.get(sel, [])
        sharp_p: float | None = None
        sharp_bm: str | None = None
        if sharp_entries:
            sharp_entries.sort(key=lambda x: x[0])
            best_prio = sharp_entries[0][0]
            top_sharps = [x for x in sharp_entries if x[0] == best_prio]
            sharp_p = sum(x[2] for x in top_sharps) / len(top_sharps)
            sharp_bm = top_sharps[0][1]

        edge_vs_sharp = (
            round((sharp_p * best_o - 1.0) * 100.0, 2) if sharp_p is not None else None
        )

        consensus[sel] = {
            "fair_prob": round(avg_p, 4),
            "fair_prob_pct": round(avg_p * 100.0, 2),
            "fair_odds": round(1.0 / avg_p, 3) if avg_p > 0 else 99.0,
            "sharp_fair_prob": round(sharp_p, 4) if sharp_p is not None else None,
            "sharp_fair_prob_pct": round(sharp_p * 100.0, 2) if sharp_p is not None else None,
            "sharp_fair_odds": (round(1.0 / sharp_p, 3) if sharp_p and sharp_p > 0 else None),
            "sharp_bookmaker": sharp_bm,
            "edge_vs_sharp_pct": edge_vs_sharp,
            "has_sharp": sharp_p is not None,
            "avg_odds": avg_odd,
            "odds_spread_pct": spread_pct,
            "best_odds": best_o,
            "best_bookmaker": best_odds[sel]["bookmaker"],
            "bookmaker_count": len(weighted_probs),
        }

    return {
        "avg_margin_pct": round(sum(margins) / len(margins), 2) if margins else 0.0,
        "has_sharp": bool(sharp_names_seen),
        "sharp_bookmaker": primary_sharp_bm,
        "consensus": consensus,
        "per_bookmaker": per_bookmaker,
        "best_odds": best_odds,
    }


def evaluate_value_bets(
    poisson_result: dict[str, Any],
    market_consensus_map: dict[str, dict[str, Any]],
    sample_games: int = 10,
    min_edge_pct: float = 2.0,
) -> list[dict[str, Any]]:
    """
    Identifica le value bet su tutti i mercati quotati (1X2, OU25, BTTS, DC, OU15, OU35, DNB):
    probabilità_modello × miglior_quota > 1.
    Calcola anche probabilità/edge ibridi (Poisson + Mercato Sharp) e livello di fiducia trasparente.
    """
    value_bets: list[dict[str, Any]] = []
    all_model_markets: dict[str, dict[str, Any]] = {}
    all_model_markets.update(poisson_result.get("markets", {}))
    all_model_markets.update(poisson_result.get("derived_markets", {}))

    for market_code, selections in all_model_markets.items():
        mkt_cons = market_consensus_map.get(market_code, {}).get("consensus", {})
        if not mkt_cons:
            continue
        for sel, mod_info in selections.items():
            if sel not in mkt_cons:
                continue
            cons = mkt_cons[sel]
            best_odd = float(cons["best_odds"])
            best_bm = cons["best_bookmaker"]
            model_prob = float(mod_info["prob"])
            market_fair_prob = float(cons["fair_prob"])
            sharp_fair_prob = cons.get("sharp_fair_prob")
            edge_vs_sharp = cons.get("edge_vs_sharp_pct")
            bm_count = int(cons["bookmaker_count"])

            hybrid_prob = compute_hybrid_probability(
                model_prob,
                market_fair_prob,
                sharp_fair_prob=sharp_fair_prob,
                sample_games=sample_games,
            )
            hybrid_edge_pct = round((hybrid_prob * best_odd - 1.0) * 100.0, 2)

            ev_product = model_prob * best_odd
            edge_pct = (ev_product - 1.0) * 100.0

            if ev_product > 1.0 and edge_pct >= min_edge_pct:
                # Calcolo punteggio fiducia (0 - 100)
                score = 0
                # 1) Ampiezza dell'edge (idealmente 3% - 18%; edge estremi possono nascondere assenze)
                if 4.0 <= edge_pct <= 18.0:
                    score += 35
                elif 2.0 <= edge_pct < 4.0:
                    score += 22
                elif 18.0 < edge_pct <= 28.0:
                    score += 25
                else:
                    score += 12

                # 2) Campione partite delle squadre
                if sample_games >= 8:
                    score += 30
                elif sample_games >= 4:
                    score += 20
                else:
                    score += 10

                # 3) Allineamento con il consenso no-vig / sharp di mercato
                ref_prob = float(sharp_fair_prob) if sharp_fair_prob is not None else market_fair_prob
                market_ev = ref_prob * best_odd
                if market_ev >= 1.0:
                    score += 25
                elif market_ev >= 0.97:
                    score += 15
                else:
                    score += 5

                if edge_vs_sharp is not None:
                    if edge_vs_sharp >= 0.5:
                        score += 8
                    elif edge_vs_sharp <= -5.0:
                        score -= 10

                # 4) Profondità confronto bookmaker
                if bm_count >= 4:
                    score += 10
                elif bm_count >= 2:
                    score += 6

                score = max(10, min(100, score))

                if score >= 75:
                    confidence = "Alto"
                elif score >= 50:
                    confidence = "Medio"
                else:
                    confidence = "Basso"

                # Kelly frazionario 1/4 basato sulla probabilità ibrida più prudente
                kelly_prob = min(model_prob, hybrid_prob) if sharp_fair_prob is not None else model_prob
                kelly_full = ((best_odd - 1.0) * kelly_prob - (1.0 - kelly_prob)) / max(best_odd - 1.0, 0.01)
                kelly_quarter_pct = round(max(0.0, kelly_full * 0.25) * 100.0, 2)

                value_bets.append({
                    "market": market_code,
                    "selection": sel,
                    "model_prob_pct": round(model_prob * 100.0, 2),
                    "model_fair_odds": mod_info["fair_odds"],
                    "market_fair_prob_pct": round(market_fair_prob * 100.0, 2),
                    "market_fair_odds": cons["fair_odds"],
                    "sharp_fair_prob_pct": cons.get("sharp_fair_prob_pct"),
                    "edge_vs_sharp_pct": edge_vs_sharp,
                    "hybrid_prob_pct": round(hybrid_prob * 100.0, 2),
                    "hybrid_edge_pct": hybrid_edge_pct,
                    "best_odds": best_odd,
                    "best_bookmaker": best_bm,
                    "ev_product": round(ev_product, 4),
                    "edge_pct": round(edge_pct, 2),
                    "confidence": confidence,
                    "confidence_score": score,
                    "kelly_quarter_pct": kelly_quarter_pct,
                })

    value_bets.sort(key=lambda x: x["edge_pct"], reverse=True)
    return value_bets


def run_poisson_backtest(
    historical_matches: list[dict[str, Any]],
    min_edge_pct: float = 3.0,
    market_filter: str = "ALL",
    min_history_matches: int = 4,
) -> dict[str, Any]:
    """
    Esegue un backtest cronologico (walk-forward senza data leakage) su partite
    storiche. Per ogni stagione e campionato aggiorna le statistiche delle squadre
    solo DOPO aver valutato la partita.
    """
    ordered = sorted(historical_matches, key=lambda m: (m["season"], m["match_date"]))

    # Stato cumulativo per (league_code, season)
    team_state: dict[tuple[str, str, str], dict[str, int]] = defaultdict(
        lambda: {
            "played_home": 0,
            "played_away": 0,
            "goals_for_home": 0,
            "goals_against_home": 0,
            "goals_for_away": 0,
            "goals_against_away": 0,
        }
    )
    league_totals: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: {"games": 0, "home_goals": 0, "away_goals": 0}
    )

    evaluated_matches = 0
    correct_1x2 = 0
    correct_ou25 = 0
    correct_btts = 0
    brier_sum_1x2 = 0.0
    logloss_sum_1x2 = 0.0

    # Simulazione value bet (stake fisso 1 unità)
    vb_bets = 0
    vb_wins = 0
    vb_profit = 0.0
    peak_equity = 0.0
    max_drawdown = 0.0
    equity_curve: list[dict[str, Any]] = []

    by_market: dict[str, dict[str, Any]] = {
        "1X2": {"bets": 0, "wins": 0, "profit": 0.0},
        "OU25": {"bets": 0, "wins": 0, "profit": 0.0},
        "BTTS": {"bets": 0, "wins": 0, "profit": 0.0},
    }
    by_season: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"matches": 0, "correct_1x2": 0, "bets": 0, "wins": 0, "profit": 0.0}
    )
    by_league: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"league_name": "", "matches": 0, "correct_1x2": 0, "bets": 0, "wins": 0, "profit": 0.0}
    )

    for m in ordered:
        lg = m["league_code"]
        lg_name = m["league_name"]
        season = m["season"]
        home = m["home_team"]
        away = m["away_team"]
        hg = int(m["home_goals"])
        ag = int(m["away_goals"])

        h_st = team_state[(lg, season, home)]
        a_st = team_state[(lg, season, away)]
        lt = league_totals[(lg, season)]

        home_total_played = h_st["played_home"] + h_st["played_away"]
        away_total_played = a_st["played_home"] + a_st["played_away"]

        if home_total_played >= min_history_matches and away_total_played >= min_history_matches and lt["games"] >= 15:
            avg_h = lt["home_goals"] / lt["games"]
            avg_a = lt["away_goals"] / lt["games"]
            lam_h, lam_a, _ = compute_expected_goals(h_st, a_st, avg_h, avg_a)
            pois = poisson_match_probabilities(lam_h, lam_a)
            mkts = pois["markets"]

            evaluated_matches += 1
            by_season[season]["matches"] += 1
            by_league[lg]["league_name"] = lg_name
            by_league[lg]["matches"] += 1

            # Esiti reali
            actual_1x2 = "1" if hg > ag else ("X" if hg == ag else "2")
            actual_ou25 = "Over 2.5" if (hg + ag) >= 3 else "Under 2.5"
            actual_btts = "Gol" if (hg >= 1 and ag >= 1) else "NoGol"

            # Predizioni top
            p1, px, p2 = mkts["1X2"]["1"]["prob"], mkts["1X2"]["X"]["prob"], mkts["1X2"]["2"]["prob"]
            pred_1x2 = max([("1", p1), ("X", px), ("2", p2)], key=lambda x: x[1])[0]
            if pred_1x2 == actual_1x2:
                correct_1x2 += 1
                by_season[season]["correct_1x2"] += 1
                by_league[lg]["correct_1x2"] += 1

            if (mkts["OU25"]["Over 2.5"]["prob"] >= 0.5 and actual_ou25 == "Over 2.5") or (
                mkts["OU25"]["Under 2.5"]["prob"] > 0.5 and actual_ou25 == "Under 2.5"
            ):
                correct_ou25 += 1

            if (mkts["BTTS"]["Gol"]["prob"] >= 0.5 and actual_btts == "Gol") or (
                mkts["BTTS"]["NoGol"]["prob"] > 0.5 and actual_btts == "NoGol"
            ):
                correct_btts += 1

            # Brier score & Log-Loss 1X2
            y1, yx, y2 = (1.0 if actual_1x2 == "1" else 0.0), (1.0 if actual_1x2 == "X" else 0.0), (1.0 if actual_1x2 == "2" else 0.0)
            brier_sum_1x2 += (p1 - y1) ** 2 + (px - yx) ** 2 + (p2 - y2) ** 2
            p_actual = max(1e-6, {"1": p1, "X": px, "2": p2}[actual_1x2])
            logloss_sum_1x2 += -math.log(p_actual)

            # Verifica Value Bets storiche
            candidates = [
                ("1X2", "1", p1, float(m["odd_1"]), actual_1x2 == "1"),
                ("1X2", "X", px, float(m["odd_x"]), actual_1x2 == "X"),
                ("1X2", "2", p2, float(m["odd_2"]), actual_1x2 == "2"),
                ("OU25", "Over 2.5", mkts["OU25"]["Over 2.5"]["prob"], float(m["odd_over25"]), actual_ou25 == "Over 2.5"),
                ("OU25", "Under 2.5", mkts["OU25"]["Under 2.5"]["prob"], float(m["odd_under25"]), actual_ou25 == "Under 2.5"),
                ("BTTS", "Gol", mkts["BTTS"]["Gol"]["prob"], float(m["odd_btts_yes"]), actual_btts == "Gol"),
                ("BTTS", "NoGol", mkts["BTTS"]["NoGol"]["prob"], float(m["odd_btts_no"]), actual_btts == "NoGol"),
            ]

            for mkt_name, _sel, prob, odd, is_win in candidates:
                if market_filter != "ALL" and mkt_name != market_filter:
                    continue
                edge = (prob * odd - 1.0) * 100.0
                if edge >= min_edge_pct and edge <= 35.0:
                    profit = (odd - 1.0) if is_win else -1.0
                    vb_bets += 1
                    if is_win:
                        vb_wins += 1
                    vb_profit += profit
                    if vb_profit > peak_equity:
                        peak_equity = vb_profit
                    dd = peak_equity - vb_profit
                    if dd > max_drawdown:
                        max_drawdown = dd

                    by_market[mkt_name]["bets"] += 1
                    by_market[mkt_name]["wins"] += 1 if is_win else 0
                    by_market[mkt_name]["profit"] += profit

                    by_season[season]["bets"] += 1
                    by_season[season]["wins"] += 1 if is_win else 0
                    by_season[season]["profit"] += profit

                    by_league[lg]["bets"] += 1
                    by_league[lg]["wins"] += 1 if is_win else 0
                    by_league[lg]["profit"] += profit

                    # Campiona la curva equity per mantenerla leggibile
                    if vb_bets <= 250 or vb_bets % max(1, len(ordered) // 120) == 0:
                        date_str = m["match_date"].strftime("%Y-%m-%d") if hasattr(m["match_date"], "strftime") else str(m["match_date"])[:10]
                        equity_curve.append({
                            "bet_num": vb_bets,
                            "date": date_str,
                            "profit": round(vb_profit, 2),
                        })

        # Aggiorna statistiche DOPO la partita (nessun leakage)
        h_st["played_home"] += 1
        h_st["goals_for_home"] += hg
        h_st["goals_against_home"] += ag
        a_st["played_away"] += 1
        a_st["goals_for_away"] += ag
        a_st["goals_against_away"] += hg
        lt["games"] += 1
        lt["home_goals"] += hg
        lt["away_goals"] += ag

    # Ultimo punto della curva equity
    if vb_bets > 0 and (not equity_curve or equity_curve[-1]["bet_num"] != vb_bets):
        equity_curve.append({"bet_num": vb_bets, "date": "Fine", "profit": round(vb_profit, 2)})

    roi_pct = round((vb_profit / vb_bets) * 100.0, 2) if vb_bets > 0 else 0.0
    win_rate_pct = round((vb_wins / vb_bets) * 100.0, 2) if vb_bets > 0 else 0.0

    market_breakdown = []
    for mkt_name, d in by_market.items():
        b = d["bets"]
        market_breakdown.append({
            "market": mkt_name,
            "bets": b,
            "wins": d["wins"],
            "win_rate_pct": round((d["wins"] / b) * 100.0, 2) if b else 0.0,
            "profit_units": round(d["profit"], 2),
            "roi_pct": round((d["profit"] / b) * 100.0, 2) if b else 0.0,
        })

    season_breakdown = []
    for s_name, d in sorted(by_season.items()):
        b = d["bets"]
        m_cnt = d["matches"]
        season_breakdown.append({
            "season": s_name,
            "matches": m_cnt,
            "accuracy_1x2_pct": round((d["correct_1x2"] / m_cnt) * 100.0, 2) if m_cnt else 0.0,
            "bets": b,
            "wins": d["wins"],
            "profit_units": round(d["profit"], 2),
            "roi_pct": round((d["profit"] / b) * 100.0, 2) if b else 0.0,
        })

    league_breakdown = []
    for lg_code, d in sorted(by_league.items()):
        b = d["bets"]
        m_cnt = d["matches"]
        league_breakdown.append({
            "league_code": lg_code,
            "league_name": d["league_name"] or lg_code,
            "matches": m_cnt,
            "accuracy_1x2_pct": round((d["correct_1x2"] / m_cnt) * 100.0, 2) if m_cnt else 0.0,
            "bets": b,
            "wins": d["wins"],
            "profit_units": round(d["profit"], 2),
            "roi_pct": round((d["profit"] / b) * 100.0, 2) if b else 0.0,
        })

    return {
        "summary": {
            "total_historical_matches": len(ordered),
            "evaluated_matches": evaluated_matches,
            "min_edge_pct": min_edge_pct,
            "market_filter": market_filter,
            "accuracy_1x2_pct": round((correct_1x2 / evaluated_matches) * 100.0, 2) if evaluated_matches else 0.0,
            "accuracy_ou25_pct": round((correct_ou25 / evaluated_matches) * 100.0, 2) if evaluated_matches else 0.0,
            "accuracy_btts_pct": round((correct_btts / evaluated_matches) * 100.0, 2) if evaluated_matches else 0.0,
            "brier_score_1x2": round(brier_sum_1x2 / evaluated_matches, 4) if evaluated_matches else 0.0,
            "log_loss_1x2": round(logloss_sum_1x2 / evaluated_matches, 4) if evaluated_matches else 0.0,
            "value_bets_count": vb_bets,
            "value_bets_wins": vb_wins,
            "value_bets_win_rate_pct": win_rate_pct,
            "simulated_profit_units": round(vb_profit, 2),
            "simulated_roi_pct": roi_pct,
            "max_drawdown_units": round(max_drawdown, 2),
        },
        "by_market": market_breakdown,
        "by_season": season_breakdown,
        "by_league": league_breakdown,
        "equity_curve": equity_curve,
    }
