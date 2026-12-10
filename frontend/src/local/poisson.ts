import {
  BacktestResult,
  BookmakerDevig,
  MarketConsensusItem,
  MarketOddsData,
  MultigolBandItem,
  PoissonSelection,
  ValueBet,
} from '../types';

const MAX_GOALS = 7;
const DIXON_COLES_RHO = -0.06;
const FACTORIALS = [1, 1, 2, 6, 24, 120, 720, 5040];

export interface TeamStatRow {
  league_code: string;
  team_name: string;
  played_home: number;
  played_away: number;
  goals_for_home: number;
  goals_against_home: number;
  goals_for_away: number;
  goals_against_away: number;
  points: number;
  form: string;
}

export interface HistoricalMatchRow {
  league_code: string;
  league_name: string;
  season: string;
  match_date: string;
  home_team: string;
  away_team: string;
  home_goals: number;
  away_goals: number;
  odd_1: number;
  odd_x: number;
  odd_2: number;
  odd_over25: number;
  odd_under25: number;
  odd_btts_yes: number;
  odd_btts_no: number;
}

function round(v: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function poissonPmf(k: number, lam: number): number {
  if (lam <= 0) return k === 0 ? 1 : 0;
  return (Math.exp(-lam) * Math.pow(lam, k)) / FACTORIALS[k];
}

function dixonColesTau(x: number, y: number, lamH: number, lamA: number): number {
  if (x === 0 && y === 0) return Math.max(0.05, 1.0 - lamH * lamA * DIXON_COLES_RHO);
  if (x === 0 && y === 1) return Math.max(0.05, 1.0 + lamH * DIXON_COLES_RHO);
  if (x === 1 && y === 0) return Math.max(0.05, 1.0 + lamA * DIXON_COLES_RHO);
  if (x === 1 && y === 1) return Math.max(0.05, 1.0 - DIXON_COLES_RHO);
  return 1.0;
}

export function computeExpectedGoals(
  homeStats: TeamStatRow | null | undefined,
  awayStats: TeamStatRow | null | undefined,
  leagueAvgHome = 1.5,
  leagueAvgAway = 1.18
): [number, number, number] {
  const priorGames = 5.0;
  const avgH = Math.max(0.8, leagueAvgHome);
  const avgA = Math.max(0.7, leagueAvgAway);

  const smoothed = (goals: number, played: number, priorMean: number) =>
    (goals + priorGames * priorMean) / (played + priorGames);

  let ph = 0;
  let hGf = avgH;
  let hGa = avgA;
  if (homeStats) {
    ph = homeStats.played_home;
    hGf = smoothed(homeStats.goals_for_home, ph, avgH);
    hGa = smoothed(homeStats.goals_against_home, ph, avgA);
  }

  let pa = 0;
  let aGf = avgA;
  let aGa = avgH;
  if (awayStats) {
    pa = awayStats.played_away;
    aGf = smoothed(awayStats.goals_for_away, pa, avgA);
    aGa = smoothed(awayStats.goals_against_away, pa, avgH);
  }

  const lamH = Math.max(0.25, Math.min(4.2, (hGf / avgH) * (aGa / avgH) * avgH));
  const lamA = Math.max(0.2, Math.min(3.8, (aGf / avgA) * (hGa / avgA) * avgA));
  return [round(lamH, 3), round(lamA, 3), Math.min(ph, pa)];
}

export interface PoissonResult {
  lambda_home: number;
  lambda_away: number;
  markets: {
    '1X2': Record<string, PoissonSelection>;
    OU25: Record<string, PoissonSelection>;
    BTTS: Record<string, PoissonSelection>;
  };
  derived_markets?: {
    DC: Record<string, PoissonSelection>;
    OU15: Record<string, PoissonSelection>;
    OU35: Record<string, PoissonSelection>;
    DNB: Record<string, PoissonSelection>;
    MULTIGOL?: Record<string, MultigolBandItem>;
  };
  multigol?: {
    total: Record<string, MultigolBandItem>;
    home: Record<string, MultigolBandItem>;
    away: Record<string, MultigolBandItem>;
  };
  top_scores: { score: string; probability: number; fair_odds: number }[];
}

const MULTIGOL_TOTAL_BANDS: [string, number, number][] = [
  ['MG 1-2', 1, 2],
  ['MG 1-3', 1, 3],
  ['MG 1-4', 1, 4],
  ['MG 1-5', 1, 5],
  ['MG 2-3', 2, 3],
  ['MG 2-4', 2, 4],
  ['MG 2-5', 2, 5],
  ['MG 2-6', 2, 6],
  ['MG 3-5', 3, 5],
  ['MG 3-6', 3, 6],
];

const MULTIGOL_HOME_BANDS: [string, number, number][] = [
  ['MG Casa 1-2', 1, 2],
  ['MG Casa 1-3', 1, 3],
  ['MG Casa 1-4', 1, 4],
  ['MG Casa 2-4', 2, 4],
];

const MULTIGOL_AWAY_BANDS: [string, number, number][] = [
  ['MG Ospite 1-2', 1, 2],
  ['MG Ospite 1-3', 1, 3],
  ['MG Ospite 1-4', 1, 4],
  ['MG Ospite 2-4', 2, 4],
];

export function poissonMatchProbabilities(lamH: number, lamA: number): PoissonResult {
  const matrix: number[][] = [];
  let total = 0;
  for (let h = 0; h <= MAX_GOALS; h++) {
    const row: number[] = [];
    const ph = poissonPmf(h, lamH);
    for (let a = 0; a <= MAX_GOALS; a++) {
      const p = ph * poissonPmf(a, lamA) * dixonColesTau(h, a, lamH, lamA);
      row.push(p);
      total += p;
    }
    matrix.push(row);
  }

  if (total <= 0) total = 1;
  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  let pOver15 = 0;
  let pOver25 = 0;
  let pOver35 = 0;
  let pBttsYes = 0;
  const mgTotalProbs: Record<string, number> = Object.fromEntries(MULTIGOL_TOTAL_BANDS.map(([l]) => [l, 0]));
  const mgHomeProbs: Record<string, number> = Object.fromEntries(MULTIGOL_HOME_BANDS.map(([l]) => [l, 0]));
  const mgAwayProbs: Record<string, number> = Object.fromEntries(MULTIGOL_AWAY_BANDS.map(([l]) => [l, 0]));
  const exactScores: [string, number][] = [];

  for (let h = 0; h <= MAX_GOALS; h++) {
    for (let a = 0; a <= MAX_GOALS; a++) {
      const p = matrix[h][a] / total;
      const totG = h + a;
      if (h > a) pHome += p;
      else if (h === a) pDraw += p;
      else pAway += p;
      if (totG >= 2) pOver15 += p;
      if (totG >= 3) pOver25 += p;
      if (totG >= 4) pOver35 += p;
      if (h >= 1 && a >= 1) pBttsYes += p;
      for (const [lbl, lo, hi] of MULTIGOL_TOTAL_BANDS) {
        if (totG >= lo && totG <= hi) mgTotalProbs[lbl] += p;
      }
      for (const [lbl, lo, hi] of MULTIGOL_HOME_BANDS) {
        if (h >= lo && h <= hi) mgHomeProbs[lbl] += p;
      }
      for (const [lbl, lo, hi] of MULTIGOL_AWAY_BANDS) {
        if (a >= lo && a <= hi) mgAwayProbs[lbl] += p;
      }
      exactScores.push([`${h}-${a}`, p]);
    }
  }

  exactScores.sort((a, b) => b[1] - a[1]);
  const top_scores = exactScores.slice(0, 6).map(([score, p]) => ({
    score,
    probability: round(p * 100, 2),
    fair_odds: p > 0 ? round(1 / p, 2) : 99,
  }));

  const pUnder15 = Math.max(0, 1 - pOver15);
  const pUnder25 = Math.max(0, 1 - pOver25);
  const pUnder35 = Math.max(0, 1 - pOver35);
  const pBttsNo = Math.max(0, 1 - pBttsYes);
  const p1X = Math.min(1, pHome + pDraw);
  const pX2 = Math.min(1, pDraw + pAway);
  const p12 = Math.min(1, pHome + pAway);
  const pHa = Math.max(1e-6, pHome + pAway);
  const pDnb1 = pHome / pHa;
  const pDnb2 = pAway / pHa;
  const safeFair = (p: number) => round(1 / Math.max(p, 0.005), 2);
  const mkMg = (p: number, scope: 'total' | 'home' | 'away', lo: number, hi: number): MultigolBandItem => {
    const fair = safeFair(p);
    return {
      prob: round(p, 4),
      prob_pct: round(p * 100, 2),
      fair_odds: fair,
      est_adm_odds: round(Math.max(1.04, fair / 1.055), 2),
      scope,
      min_goals: lo,
      max_goals: hi,
    };
  };
  const mgTotal = Object.fromEntries(MULTIGOL_TOTAL_BANDS.map(([l, lo, hi]) => [l, mkMg(mgTotalProbs[l], 'total', lo, hi)]));
  const mgHome = Object.fromEntries(MULTIGOL_HOME_BANDS.map(([l, lo, hi]) => [l, mkMg(mgHomeProbs[l], 'home', lo, hi)]));
  const mgAway = Object.fromEntries(MULTIGOL_AWAY_BANDS.map(([l, lo, hi]) => [l, mkMg(mgAwayProbs[l], 'away', lo, hi)]));
  const mgAll = { ...mgTotal, ...mgHome, ...mgAway };

  return {
    lambda_home: round(lamH, 3),
    lambda_away: round(lamA, 3),
    markets: {
      '1X2': {
        '1': { prob: round(pHome, 4), prob_pct: round(pHome * 100, 2), fair_odds: safeFair(pHome) },
        X: { prob: round(pDraw, 4), prob_pct: round(pDraw * 100, 2), fair_odds: safeFair(pDraw) },
        '2': { prob: round(pAway, 4), prob_pct: round(pAway * 100, 2), fair_odds: safeFair(pAway) },
      },
      OU25: {
        'Over 2.5': { prob: round(pOver25, 4), prob_pct: round(pOver25 * 100, 2), fair_odds: safeFair(pOver25) },
        'Under 2.5': { prob: round(pUnder25, 4), prob_pct: round(pUnder25 * 100, 2), fair_odds: safeFair(pUnder25) },
      },
      BTTS: {
        Gol: { prob: round(pBttsYes, 4), prob_pct: round(pBttsYes * 100, 2), fair_odds: safeFair(pBttsYes) },
        NoGol: { prob: round(pBttsNo, 4), prob_pct: round(pBttsNo * 100, 2), fair_odds: safeFair(pBttsNo) },
      },
    },
    derived_markets: {
      DC: {
        '1X': { prob: round(p1X, 4), prob_pct: round(p1X * 100, 2), fair_odds: safeFair(p1X) },
        X2: { prob: round(pX2, 4), prob_pct: round(pX2 * 100, 2), fair_odds: safeFair(pX2) },
        '12': { prob: round(p12, 4), prob_pct: round(p12 * 100, 2), fair_odds: safeFair(p12) },
      },
      OU15: {
        'Over 1.5': { prob: round(pOver15, 4), prob_pct: round(pOver15 * 100, 2), fair_odds: safeFair(pOver15) },
        'Under 1.5': { prob: round(pUnder15, 4), prob_pct: round(pUnder15 * 100, 2), fair_odds: safeFair(pUnder15) },
      },
      OU35: {
        'Over 3.5': { prob: round(pOver35, 4), prob_pct: round(pOver35 * 100, 2), fair_odds: safeFair(pOver35) },
        'Under 3.5': { prob: round(pUnder35, 4), prob_pct: round(pUnder35 * 100, 2), fair_odds: safeFair(pUnder35) },
      },
      DNB: {
        '1 DNB': { prob: round(pDnb1, 4), prob_pct: round(pDnb1 * 100, 2), fair_odds: safeFair(pDnb1) },
        '2 DNB': { prob: round(pDnb2, 4), prob_pct: round(pDnb2 * 100, 2), fair_odds: safeFair(pDnb2) },
      },
      MULTIGOL: mgAll,
    },
    multigol: {
      total: mgTotal,
      home: mgHome,
      away: mgAway,
    },
    top_scores,
  };
}

export function removeBookmakerMargin(oddsBySel: Record<string, number>): BookmakerDevig {
  const valid: Record<string, number> = {};
  for (const [k, v] of Object.entries(oddsBySel)) {
    if (v && v > 1.0) valid[k] = Number(v);
  }
  const keys = Object.keys(valid);
  if (!keys.length) {
    return { margin_pct: 0, overround: 1, selections: {} };
  }
  const rawImplied: Record<string, number> = {};
  let overround = 0;
  for (const k of keys) {
    rawImplied[k] = 1 / valid[k];
    overround += rawImplied[k];
  }
  const selections: BookmakerDevig['selections'] = {};
  for (const k of keys) {
    const fairP = rawImplied[k] / overround;
    selections[k] = {
      odds: round(valid[k], 2),
      implied_prob_pct: round(rawImplied[k] * 100, 2),
      fair_prob: round(fairP, 4),
      fair_prob_pct: round(fairP * 100, 2),
      fair_odds: fairP > 0 ? round(1 / fairP, 3) : 99,
    };
  }
  return {
    margin_pct: round((overround - 1) * 100, 2),
    overround: round(overround, 4),
    selections,
  };
}

export function computeMarketConsensus(
  bookmakerOdds: Record<string, Record<string, number>>
): MarketOddsData {
  const per_bookmaker: Record<string, BookmakerDevig> = {};
  const fairProbLists: Record<string, number[]> = {};
  const rawOddsLists: Record<string, number[]> = {};
  const best_odds: Record<string, { odds: number; bookmaker: string }> = {};
  const margins: number[] = [];

  for (const [bm, selOdds] of Object.entries(bookmakerOdds)) {
    if (!selOdds || !Object.keys(selOdds).length) continue;
    const devig = removeBookmakerMargin(selOdds);
    per_bookmaker[bm] = devig;
    if (devig.margin_pct > 0) margins.push(devig.margin_pct);

    for (const [sel, odd] of Object.entries(selOdds)) {
      if (odd && Number(odd) > 1.0) {
        if (!rawOddsLists[sel]) rawOddsLists[sel] = [];
        rawOddsLists[sel].push(Number(odd));
      }
      if (devig.selections[sel]) {
        if (!fairProbLists[sel]) fairProbLists[sel] = [];
        fairProbLists[sel].push(devig.selections[sel].fair_prob);
      }
      if (!best_odds[sel] || odd > best_odds[sel].odds) {
        best_odds[sel] = { odds: round(Number(odd), 2), bookmaker: bm };
      }
    }
  }

  const consensus: Record<string, MarketConsensusItem> = {};
  for (const [sel, probs] of Object.entries(fairProbLists)) {
    const avgP = probs.reduce((a, b) => a + b, 0) / probs.length;
    const rawList = rawOddsLists[sel] || [];
    const avgOdd = rawList.length
      ? round(rawList.reduce((a, b) => a + b, 0) / rawList.length, 2)
      : best_odds[sel].odds;
    const bestO = best_odds[sel].odds;
    const spreadPct = avgOdd > 0 ? round(((bestO - avgOdd) / avgOdd) * 100, 2) : 0;
    consensus[sel] = {
      fair_prob: round(avgP, 4),
      fair_prob_pct: round(avgP * 100, 2),
      fair_odds: avgP > 0 ? round(1 / avgP, 3) : 99,
      avg_odds: avgOdd,
      odds_spread_pct: spreadPct,
      best_odds: bestO,
      best_bookmaker: best_odds[sel].bookmaker,
      bookmaker_count: probs.length,
    };
  }

  return {
    avg_margin_pct: margins.length ? round(margins.reduce((a, b) => a + b, 0) / margins.length, 2) : 0,
    consensus,
    per_bookmaker,
    best_odds,
  };
}

export function evaluateValueBets(
  poissonResult: PoissonResult,
  marketConsensusMap: Record<string, MarketOddsData>,
  sampleGames = 10,
  minEdgePct = 2.0
): ValueBet[] {
  const valueBets: ValueBet[] = [];
  for (const [marketCode, selections] of Object.entries(poissonResult.markets)) {
    const mktCons = marketConsensusMap[marketCode]?.consensus || {};
    for (const [sel, modInfo] of Object.entries(selections)) {
      const cons = mktCons[sel];
      if (!cons) continue;
      const bestOdd = cons.best_odds;
      const modelProb = modInfo.prob;
      const marketFairProb = cons.fair_prob;
      const bmCount = cons.bookmaker_count;

      const evProduct = modelProb * bestOdd;
      const edgePct = (evProduct - 1) * 100;

      if (evProduct > 1.0 && edgePct >= minEdgePct) {
        let score = 0;
        if (edgePct >= 4 && edgePct <= 18) score += 35;
        else if (edgePct >= 2 && edgePct < 4) score += 22;
        else if (edgePct > 18 && edgePct <= 28) score += 25;
        else score += 12;

        if (sampleGames >= 8) score += 30;
        else if (sampleGames >= 4) score += 20;
        else score += 10;

        const marketEv = marketFairProb * bestOdd;
        if (marketEv >= 1.0) score += 25;
        else if (marketEv >= 0.97) score += 15;
        else score += 5;

        if (bmCount >= 4) score += 10;
        else if (bmCount >= 2) score += 6;

        const confidence: ValueBet['confidence'] = score >= 75 ? 'Alto' : score >= 50 ? 'Medio' : 'Basso';
        const kellyFull = ((bestOdd - 1) * modelProb - (1 - modelProb)) / Math.max(bestOdd - 1, 0.01);
        const kellyQuarterPct = round(Math.max(0, kellyFull * 0.25) * 100, 2);

        valueBets.push({
          market: marketCode,
          selection: sel,
          model_prob_pct: round(modelProb * 100, 2),
          model_fair_odds: modInfo.fair_odds,
          market_fair_prob_pct: round(marketFairProb * 100, 2),
          market_fair_odds: cons.fair_odds,
          best_odds: bestOdd,
          best_bookmaker: cons.best_bookmaker,
          ev_product: round(evProduct, 4),
          edge_pct: round(edgePct, 2),
          confidence,
          confidence_score: score,
          kelly_quarter_pct: kellyQuarterPct,
        });
      }
    }
  }
  valueBets.sort((a, b) => b.edge_pct - a.edge_pct);
  return valueBets;
}

export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runPoissonBacktest(
  matches: HistoricalMatchRow[],
  minEdgePct = 3.0,
  marketFilter = 'ALL',
  minHistoryMatches = 4
): BacktestResult {
  const sorted = [...matches].sort((a, b) => a.match_date.localeCompare(b.match_date));

  const teamRec = new Map<
    string,
    { ph: number; pa: number; gfh: number; gah: number; gfa: number; gaa: number }
  >();
  const lgRec = new Map<string, { games: number; hg: number; ag: number }>();

  let evaluated = 0;
  let correct1x2 = 0;
  let correctOu25 = 0;
  let correctBtts = 0;
  let brierSum = 0;
  let logLossSum = 0;

  let vbCount = 0;
  let vbWins = 0;
  let cumProfit = 0;
  let peakProfit = 0;
  let maxDrawdown = 0;

  const equity_curve: BacktestResult['equity_curve'] = [];
  const byMkt: Record<string, { bets: number; wins: number; profit: number }> = {};
  const bySeason: Record<string, { matches: number; c1x2: number; bets: number; wins: number; profit: number }> = {};
  const byLeague: Record<string, { name: string; matches: number; c1x2: number; bets: number; wins: number; profit: number }> = {};

  const getTeam = (key: string) => {
    let r = teamRec.get(key);
    if (!r) {
      r = { ph: 0, pa: 0, gfh: 0, gah: 0, gfa: 0, gaa: 0 };
      teamRec.set(key, r);
    }
    return r;
  };

  for (const m of sorted) {
    const lk = `${m.season}::${m.league_code}`;
    const hk = `${lk}::${m.home_team}`;
    const ak = `${lk}::${m.away_team}`;
    const hRec = getTeam(hk);
    const aRec = getTeam(ak);
    let lg = lgRec.get(lk);
    if (!lg) {
      lg = { games: 0, hg: 0, ag: 0 };
      lgRec.set(lk, lg);
    }

    const hGames = hRec.ph + hRec.pa;
    const aGames = aRec.ph + aRec.pa;

    if (hGames >= minHistoryMatches && aGames >= minHistoryMatches) {
      evaluated += 1;
      const avgH = lg.games > 0 ? lg.hg / lg.games : 1.5;
      const avgA = lg.games > 0 ? lg.ag / lg.games : 1.18;

      const [lamH, lamA] = computeExpectedGoals(
        {
          league_code: m.league_code,
          team_name: m.home_team,
          played_home: hRec.ph,
          played_away: hRec.pa,
          goals_for_home: hRec.gfh,
          goals_against_home: hRec.gah,
          goals_for_away: hRec.gfa,
          goals_against_away: hRec.gaa,
          points: 0,
          form: '',
        },
        {
          league_code: m.league_code,
          team_name: m.away_team,
          played_home: aRec.ph,
          played_away: aRec.pa,
          goals_for_home: aRec.gfh,
          goals_against_home: aRec.gah,
          goals_for_away: aRec.gfa,
          goals_against_away: aRec.gaa,
          points: 0,
          form: '',
        },
        avgH,
        avgA
      );

      const pois = poissonMatchProbabilities(lamH, lamA);
      const actual1x2 = m.home_goals > m.away_goals ? '1' : m.home_goals === m.away_goals ? 'X' : '2';
      const actualOu25 = m.home_goals + m.away_goals >= 3 ? 'Over 2.5' : 'Under 2.5';
      const actualBtts = m.home_goals >= 1 && m.away_goals >= 1 ? 'Gol' : 'NoGol';

      const m1 = pois.markets['1X2'];
      const pred1x2 = (['1', 'X', '2'] as const).reduce((best, k) =>
        m1[k].prob > m1[best].prob ? k : best
      );
      const predOu = pois.markets.OU25['Over 2.5'].prob >= 0.5 ? 'Over 2.5' : 'Under 2.5';
      const predBtts = pois.markets.BTTS.Gol.prob >= 0.5 ? 'Gol' : 'NoGol';

      const hit1x2 = pred1x2 === actual1x2;
      if (hit1x2) correct1x2 += 1;
      if (predOu === actualOu25) correctOu25 += 1;
      if (predBtts === actualBtts) correctBtts += 1;

      const y1 = actual1x2 === '1' ? 1 : 0;
      const yx = actual1x2 === 'X' ? 1 : 0;
      const y2 = actual1x2 === '2' ? 1 : 0;
      brierSum +=
        Math.pow(m1['1'].prob - y1, 2) +
        Math.pow(m1.X.prob - yx, 2) +
        Math.pow(m1['2'].prob - y2, 2);
      logLossSum += -Math.log(Math.max(1e-6, m1[actual1x2].prob));

      if (!bySeason[m.season]) bySeason[m.season] = { matches: 0, c1x2: 0, bets: 0, wins: 0, profit: 0 };
      bySeason[m.season].matches += 1;
      if (hit1x2) bySeason[m.season].c1x2 += 1;

      if (!byLeague[m.league_code]) {
        byLeague[m.league_code] = { name: m.league_name, matches: 0, c1x2: 0, bets: 0, wins: 0, profit: 0 };
      }
      byLeague[m.league_code].matches += 1;
      if (hit1x2) byLeague[m.league_code].c1x2 += 1;

      const checks: [string, string, number, number, boolean][] = [
        ['1X2', '1', m1['1'].prob, m.odd_1, actual1x2 === '1'],
        ['1X2', 'X', m1.X.prob, m.odd_x, actual1x2 === 'X'],
        ['1X2', '2', m1['2'].prob, m.odd_2, actual1x2 === '2'],
        ['OU25', 'Over 2.5', pois.markets.OU25['Over 2.5'].prob, m.odd_over25, actualOu25 === 'Over 2.5'],
        ['OU25', 'Under 2.5', pois.markets.OU25['Under 2.5'].prob, m.odd_under25, actualOu25 === 'Under 2.5'],
        ['BTTS', 'Gol', pois.markets.BTTS.Gol.prob, m.odd_btts_yes, actualBtts === 'Gol'],
        ['BTTS', 'NoGol', pois.markets.BTTS.NoGol.prob, m.odd_btts_no, actualBtts === 'NoGol'],
      ];

      for (const [mk, , prob, odd, won] of checks) {
        if (marketFilter !== 'ALL' && marketFilter !== mk) continue;
        const edge = (prob * odd - 1) * 100;
        if (edge >= minEdgePct) {
          vbCount += 1;
          const delta = won ? odd - 1 : -1;
          if (won) vbWins += 1;
          cumProfit += delta;
          if (cumProfit > peakProfit) peakProfit = cumProfit;
          const dd = peakProfit - cumProfit;
          if (dd > maxDrawdown) maxDrawdown = dd;

          if (!byMkt[mk]) byMkt[mk] = { bets: 0, wins: 0, profit: 0 };
          byMkt[mk].bets += 1;
          if (won) byMkt[mk].wins += 1;
          byMkt[mk].profit += delta;

          bySeason[m.season].bets += 1;
          if (won) bySeason[m.season].wins += 1;
          bySeason[m.season].profit += delta;

          byLeague[m.league_code].bets += 1;
          if (won) byLeague[m.league_code].wins += 1;
          byLeague[m.league_code].profit += delta;

          if (vbCount % 2 === 0 || vbCount <= 40) {
            equity_curve.push({
              bet_num: vbCount,
              date: m.match_date.slice(0, 10),
              profit: round(cumProfit, 2),
            });
          }
        }
      }
    }

    // Aggiorna storico SOLO dopo la partita (no data leakage)
    hRec.ph += 1;
    hRec.gfh += m.home_goals;
    hRec.gah += m.away_goals;
    aRec.pa += 1;
    aRec.gfa += m.away_goals;
    aRec.gaa += m.home_goals;
    lg.games += 1;
    lg.hg += m.home_goals;
    lg.ag += m.away_goals;
  }

  return {
    summary: {
      total_historical_matches: sorted.length,
      evaluated_matches: evaluated,
      min_edge_pct: minEdgePct,
      market_filter: marketFilter,
      accuracy_1x2_pct: evaluated ? round((correct1x2 / evaluated) * 100, 2) : 0,
      accuracy_ou25_pct: evaluated ? round((correctOu25 / evaluated) * 100, 2) : 0,
      accuracy_btts_pct: evaluated ? round((correctBtts / evaluated) * 100, 2) : 0,
      brier_score_1x2: evaluated ? round(brierSum / evaluated, 4) : 0,
      log_loss_1x2: evaluated ? round(logLossSum / evaluated, 4) : 0,
      value_bets_count: vbCount,
      value_bets_wins: vbWins,
      value_bets_win_rate_pct: vbCount ? round((vbWins / vbCount) * 100, 2) : 0,
      simulated_profit_units: round(cumProfit, 2),
      simulated_roi_pct: vbCount ? round((cumProfit / vbCount) * 100, 2) : 0,
      max_drawdown_units: round(maxDrawdown, 2),
    },
    by_market: Object.entries(byMkt).map(([market, v]) => ({
      market,
      bets: v.bets,
      wins: v.wins,
      win_rate_pct: v.bets ? round((v.wins / v.bets) * 100, 2) : 0,
      profit_units: round(v.profit, 2),
      roi_pct: v.bets ? round((v.profit / v.bets) * 100, 2) : 0,
    })),
    by_season: Object.entries(bySeason).map(([season, v]) => ({
      season,
      matches: v.matches,
      accuracy_1x2_pct: v.matches ? round((v.c1x2 / v.matches) * 100, 2) : 0,
      bets: v.bets,
      wins: v.wins,
      profit_units: round(v.profit, 2),
      roi_pct: v.bets ? round((v.profit / v.bets) * 100, 2) : 0,
    })),
    by_league: Object.entries(byLeague).map(([league_code, v]) => ({
      league_code,
      league_name: v.name,
      matches: v.matches,
      accuracy_1x2_pct: v.matches ? round((v.c1x2 / v.matches) * 100, 2) : 0,
      bets: v.bets,
      wins: v.wins,
      profit_units: round(v.profit, 2),
      roi_pct: v.bets ? round((v.profit / v.bets) * 100, 2) : 0,
    })),
    equity_curve: equity_curve.slice(-180),
  };
}
