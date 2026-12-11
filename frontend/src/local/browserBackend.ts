import {
  AiCompareChatProviderResult,
  AiCompareChatResponse,
  AiComparePredictionProviderResult,
  AiComparePredictionsResponse,
  AiConfiguredProvider,
  AiConsensusMatchRow,
  AiContextSignals,
  AiHistoryItem,
  AiHistoryKind,
  AiNewsSummary,
  AiPassedMatch,
  AiProviderId,
  AiQuotaStatus,
  AiRecommendationsResponse,
  AiRecommendedPick,
  AutoSettleResponse,
  Bet,
  BoardItem,
  BreakdownRow,
  GroupSettings,
  InviteCode,
  LeaderboardEntry,
  MatchAnalysis,
  NotificationItem,
  OddsMovement,
  SyncStatus,
  User,
  UserStats,
} from '../types';
import {
  computeExpectedGoals,
  computeMarketConsensus,
  createSeededRng,
  evaluateValueBets,
  HistoricalMatchRow,
  poissonMatchProbabilities,
  runPoissonBacktest,
  TeamStatRow,
} from './poisson';

const STORAGE_KEY = 'calciolab_browser_db_v1';
const ALLOWED_EMOJIS = ['🔥', '👏', '👀', '💪', '🎯', '⚽'];
const AVATAR_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#ef4444'];
const BOOKMAKERS_ADM = ['Snai', 'Sisal', 'Bet365', 'Eurobet', 'Lottomatica'];

const LEAGUES = [
  { code: 'SA', name: 'Serie A', odds_sport: 'soccer_italy_serie_a', fd_code: 'SA', apif_id: 135 },
  { code: 'SB', name: 'Serie B', odds_sport: 'soccer_italy_serie_b', fd_code: 'SB', apif_id: 136 },
  { code: 'PL', name: 'Premier League', odds_sport: 'soccer_epl', fd_code: 'PL', apif_id: 39 },
  { code: 'PD', name: 'La Liga', odds_sport: 'soccer_spain_la_liga', fd_code: 'PD', apif_id: 140 },
  { code: 'BL1', name: 'Bundesliga', odds_sport: 'soccer_germany_bundesliga', fd_code: 'BL1', apif_id: 78 },
  { code: 'CL', name: 'Champions League', odds_sport: 'soccer_uefa_champs_league', fd_code: 'CL', apif_id: 2 },
  { code: 'EL', name: 'Europa League', odds_sport: 'soccer_uefa_europa_league', fd_code: 'EL', apif_id: 3 },
];

const SERIE_A_TEAMS: [string, number, number, number, number, number, string][] = [
  ['Inter', 2.25, 0.72, 1.85, 0.85, 34, 'WWWDW'],
  ['Napoli', 2.0, 0.75, 1.65, 0.88, 32, 'WWDWW'],
  ['Atalanta', 2.3, 0.95, 1.9, 1.02, 31, 'WWWLW'],
  ['Juventus', 1.72, 0.68, 1.4, 0.78, 28, 'DWWDD'],
  ['Milan', 1.95, 0.96, 1.55, 1.08, 26, 'WLWDW'],
  ['Lazio', 1.88, 0.92, 1.48, 1.05, 27, 'WWLWW'],
  ['Fiorentina', 1.8, 0.86, 1.42, 0.98, 26, 'WWDWL'],
  ['Bologna', 1.52, 0.94, 1.25, 1.05, 22, 'DWLDW'],
  ['Roma', 1.6, 0.98, 1.2, 1.12, 20, 'LDWWL'],
  ['Torino', 1.28, 1.02, 1.05, 1.18, 18, 'LLDWL'],
  ['Udinese', 1.32, 1.1, 1.08, 1.22, 19, 'WLLDW'],
  ['Genoa', 1.15, 1.15, 0.95, 1.32, 15, 'DLWDL'],
  ['Como', 1.35, 1.26, 1.1, 1.38, 14, 'LDLLW'],
  ['Cagliari', 1.2, 1.28, 0.92, 1.4, 13, 'DLLWL'],
];

const SERIE_B_TEAMS: [string, number, number, number, number, number, string][] = [
  ['Sassuolo', 2.1, 0.8, 1.75, 0.92, 37, 'WWWWW'],
  ['Pisa', 1.88, 0.85, 1.52, 0.96, 34, 'WWDWL'],
  ['Spezia', 1.72, 0.72, 1.35, 0.85, 33, 'DWWWD'],
  ['Cremonese', 1.65, 0.95, 1.42, 1.05, 27, 'WLWDD'],
  ['Palermo', 1.55, 0.98, 1.25, 1.08, 24, 'DLWWL'],
  ['Bari', 1.42, 0.92, 1.18, 1.02, 24, 'DDWWD'],
  ['Cesena', 1.62, 1.12, 1.28, 1.22, 23, 'WLWDL'],
  ['Sampdoria', 1.45, 1.15, 1.22, 1.24, 19, 'DLLDW'],
  ['Juve Stabia', 1.38, 1.04, 1.12, 1.18, 22, 'WDLDD'],
  ['Brescia', 1.35, 1.1, 1.08, 1.22, 20, 'LDWLD'],
];

const PREMIER_TEAMS: [string, number, number, number, number, number, string][] = [
  ['Liverpool', 2.35, 0.76, 1.95, 0.88, 35, 'WWWWD'],
  ['Arsenal', 2.15, 0.78, 1.75, 0.9, 31, 'WWDWW'],
  ['Chelsea', 2.05, 0.98, 1.78, 1.08, 29, 'WDWWW'],
  ['Manchester City', 2.2, 0.92, 1.8, 1.05, 28, 'LLWDW'],
  ['Aston Villa', 1.78, 1.02, 1.42, 1.18, 24, 'DWLLW'],
  ['Tottenham', 2.05, 1.15, 1.62, 1.25, 23, 'WLWLW'],
  ['Newcastle', 1.7, 0.96, 1.35, 1.12, 23, 'WDLWD'],
  ['Brighton', 1.65, 1.12, 1.4, 1.22, 22, 'DWWLD'],
  ['Manchester United', 1.52, 1.08, 1.2, 1.2, 21, 'WDLWW'],
  ['Fulham', 1.48, 1.06, 1.22, 1.18, 20, 'LDWWD'],
];

const LALIGA_TEAMS: [string, number, number, number, number, number, string][] = [
  ['Real Madrid', 2.28, 0.78, 1.82, 0.92, 33, 'WWLWW'],
  ['Barcelona', 2.42, 0.88, 2.05, 1.0, 34, 'WWWDL'],
  ['Atletico Madrid', 1.82, 0.7, 1.45, 0.82, 30, 'WWWWW'],
  ['Athletic Club', 1.68, 0.88, 1.3, 1.02, 25, 'WDDWW'],
  ['Villarreal', 1.85, 1.15, 1.52, 1.22, 24, 'WDWLW'],
  ['Real Sociedad', 1.45, 0.85, 1.15, 0.96, 22, 'WWLDW'],
];

const BUNDESLIGA_TEAMS: [string, number, number, number, number, number, string][] = [
  ['Bayern Monaco', 2.55, 0.82, 2.1, 0.95, 33, 'WWWWD'],
  ['Bayer Leverkusen', 2.18, 0.92, 1.82, 1.04, 28, 'WDWWW'],
  ['Eintracht Francoforte', 2.08, 1.05, 1.72, 1.18, 27, 'WWWWL'],
  ['Borussia Dortmund', 2.15, 1.02, 1.45, 1.32, 24, 'WLWDW'],
  ['RB Lipsia', 1.8, 0.88, 1.48, 1.05, 25, 'LDWLW'],
  ['Stoccarda', 1.92, 1.15, 1.55, 1.26, 22, 'WDLWW'],
];

interface StoredUser extends User {
  password_hash: string;
  security_question?: string;
  security_answer_hash?: string;
  gemini_api_key?: string;
  gemini_model?: string;
  openrouter_api_key?: string;
  openrouter_model?: string;
  deepseek_api_key?: string;
  deepseek_model?: string;
  openai_api_key?: string;
  openai_model?: string;
  ai_provider_preference?: string;
  the_odds_api_key?: string;
  football_data_api_key?: string;
  api_football_key?: string;
}

interface StoredMatch {
  id: number;
  external_id: string;
  league_code: string;
  league_name: string;
  home_team: string;
  away_team: string;
  commence_time: string;
  status: string;
  home_score: number | null;
  away_score: number | null;
  is_demo: boolean;
}

interface StoredSnapshot {
  match_id: number;
  bookmaker: string;
  market: string;
  selection: string;
  odds: number;
  captured_at: string;
}

interface StoredComment {
  id: number;
  bet_id: number;
  user_id: number;
  content: string;
  created_at: string;
}

interface StoredReaction {
  bet_id: number;
  user_id: number;
  emoji: string;
}

interface StoredSettings {
  group_name: string;
  value_bet_min_edge_pct: number;
  telegram_enabled: boolean;
  telegram_bot_token: string;
  telegram_chat_id: string;
  notify_value_bets: boolean;
  gemini_api_key: string;
  gemini_model: string;
  openrouter_api_key?: string;
  openrouter_model?: string;
  openai_api_key: string;
  openai_model: string;
  deepseek_api_key: string;
  deepseek_model: string;
  ai_provider_preference: string;
  the_odds_api_key: string;
  the_odds_api_key_2?: string;
  the_odds_api_key_3?: string;
  the_odds_api_key_4?: string;
  the_odds_api_active_slot?: number;
  football_data_api_key: string;
  api_football_key: string;
  ai_daily_limit: number;
}

interface StoredNews {
  match_id: number;
  summary: string;
  sources: { title: string; source: string; published_at: string; url: string }[];
  provider: string;
  requested_by_username?: string;
  created_at: string;
  expires_at: string;
}

interface StoredResetCode {
  id: number;
  user_id: number;
  code: string;
  created_by_id: number | null;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

interface BrowserDb {
  nextId: number;
  users: StoredUser[];
  invites: InviteCode[];
  resetCodes?: StoredResetCode[];
  teamStats: TeamStatRow[];
  matches: StoredMatch[];
  snapshots: StoredSnapshot[];
  bets: Bet[];
  comments: StoredComment[];
  reactions: StoredReaction[];
  notifications: NotificationItem[];
  settings: StoredSettings;
  aiUsageDates: string[];
  aiHistory: AiHistoryItem[];
  newsCache: Record<number, StoredNews>;
  bttsCache?: Record<number, number>;
  oddsLeagueCache?: Record<string, number>;
  oddsScoresCache?: Record<string, number>;
  syncMeta: {
    odds_last_sync: string | null;
    odds_next_sync: string | null;
    odds_requests_remaining: number | null;
    odds_requests_used: number | null;
    stats_last_sync: string | null;
  };
}

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function round(v: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function maskSecret(value: string): string {
  const clean = (value || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••' + clean.slice(-2);
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

async function hashPassword(pwd: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(`calciolab_salt_v1:${pwd}`);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return btoa(`cl:${pwd}`);
}

function buildInitialTeamStats(): TeamStatRow[] {
  const out: TeamStatRow[] = [];
  const packs: [string, typeof SERIE_A_TEAMS][] = [
    ['SA', SERIE_A_TEAMS],
    ['SB', SERIE_B_TEAMS],
    ['PL', PREMIER_TEAMS],
    ['PD', LALIGA_TEAMS],
    ['BL1', BUNDESLIGA_TEAMS],
  ];
  for (const [lgCode, teams] of packs) {
    for (const [name, ah, dh, aa, da, points, form] of teams) {
      const ph = 8;
      const pa = 8;
      out.push({
        league_code: lgCode,
        team_name: name,
        played_home: ph,
        played_away: pa,
        goals_for_home: Math.max(4, Math.round(ah * ph)),
        goals_against_home: Math.max(3, Math.round(dh * ph)),
        goals_for_away: Math.max(3, Math.round(aa * pa)),
        goals_against_away: Math.max(4, Math.round(da * pa)),
        points,
        form,
      });
    }
  }
  return out;
}

function seedDemoMatches(teamStats: TeamStatRow[], startId: number): {
  matches: StoredMatch[];
  snapshots: StoredSnapshot[];
  nextId: number;
} {
  const now = Date.now();
  const rng = createSeededRng(20261205);
  const fixtures: [string, string, string, string, number, Record<string, number>][] = [
    ['SA', 'Serie A', 'Inter', 'Milan', 6, { '1': -0.14, 'Over 2.5': -0.09 }],
    ['SA', 'Serie A', 'Napoli', 'Atalanta', 10, { 'Over 2.5': -0.12, Gol: -0.08 }],
    ['SA', 'Serie A', 'Juventus', 'Lazio', 26, { '1': 0.1, 'Under 2.5': -0.07 }],
    ['SA', 'Serie A', 'Fiorentina', 'Bologna', 30, { '1': -0.11, Gol: -0.06 }],
    ['SA', 'Serie A', 'Roma', 'Torino', 34, { '1': -0.08, X: 0.12 }],
    ['SA', 'Serie A', 'Udinese', 'Cagliari', 50, { '1': -0.1 }],
    ['SB', 'Serie B', 'Sassuolo', 'Pisa', 7, { '1': -0.11, 'Over 2.5': -0.08 }],
    ['SB', 'Serie B', 'Spezia', 'Cremonese', 25, { '1': -0.09, 'Under 2.5': -0.07 }],
    ['SB', 'Serie B', 'Palermo', 'Sampdoria', 31, { Gol: -0.09, '1': -0.06 }],
    ['PL', 'Premier League', 'Liverpool', 'Chelsea', 8, { '1': -0.09, 'Over 2.5': -0.11 }],
    ['PL', 'Premier League', 'Arsenal', 'Newcastle', 28, { '1': -0.07, NoGol: -0.08 }],
    ['PL', 'Premier League', 'Tottenham', 'Aston Villa', 32, { 'Over 2.5': -0.13, Gol: -0.09 }],
    ['PD', 'La Liga', 'Real Madrid', 'Atletico Madrid', 12, { X: -0.1, 'Under 2.5': -0.08 }],
    ['PD', 'La Liga', 'Barcelona', 'Villarreal', 36, { 'Over 2.5': -0.1, '1': -0.06 }],
    ['BL1', 'Bundesliga', 'Bayern Monaco', 'Bayer Leverkusen', 29, { Gol: -0.09, 'Over 2.5': -0.12 }],
    ['EL', 'Europa League', 'Roma', 'Athletic Club', 14, { '1': -0.08, Gol: -0.07 }],
    ['EL', 'Europa League', 'Lazio', 'Tottenham', 38, { 'Over 2.5': -0.1, Gol: -0.08 }],
  ];

  const statsMap = new Map<string, TeamStatRow>();
  const statsByTeam = new Map<string, TeamStatRow>();
  for (const ts of teamStats) {
    statsMap.set(`${ts.league_code}::${ts.team_name}`, ts);
    statsByTeam.set(ts.team_name, ts);
  }

  const matches: StoredMatch[] = [];
  const snapshots: StoredSnapshot[] = [];
  let nid = startId;

  fixtures.forEach(([lgCode, lgName, home, away, hoursAhead, drifts], i) => {
    const idx = i + 1;
    const matchId = nid++;
    const kickoff = new Date(now + hoursAhead * 3600_000);
    kickoff.setMinutes(0, 0, 0);

    matches.push({
      id: matchId,
      external_id: `demo_${lgCode.toLowerCase()}_${String(idx).padStart(3, '0')}`,
      league_code: lgCode,
      league_name: lgName,
      home_team: home,
      away_team: away,
      commence_time: kickoff.toISOString(),
      status: 'SCHEDULED',
      home_score: null,
      away_score: null,
      is_demo: true,
    });

    const [lamH, lamA] = computeExpectedGoals(
      statsMap.get(`${lgCode}::${home}`) || statsByTeam.get(home),
      statsMap.get(`${lgCode}::${away}`) || statsByTeam.get(away)
    );
    const pois = poissonMatchProbabilities(lamH, lamA);
    const boostIndices = [1, 2, 4, 7, 9, 12];
    const boostSels = ['1', 'Over 2.5', '1', 'Over 2.5', 'Gol', 'Gol'];
    const bi = boostIndices.indexOf(idx);
    const valueBoostSel = bi >= 0 ? boostSels[bi] : null;

    const times = [
      new Date(now - 24 * 3600_000).toISOString(),
      new Date(now - 6 * 3600_000).toISOString(),
      new Date(now - 5 * 60_000).toISOString(),
    ];

    BOOKMAKERS_ADM.forEach((bm, bmIdx) => {
      const bmMargin = 1.045 + bmIdx * 0.005;
      for (const [mktCode, sels] of Object.entries(pois.markets)) {
        for (const [sel, info] of Object.entries(sels)) {
          const baseFair = info.fair_odds;
          const bmVar = -0.04 + rng() * 0.09;
          let boost = 0;
          if (valueBoostSel === sel && (bmIdx === 0 || bmIdx === 2)) {
            boost = 0.1 + rng() * 0.06;
          } else if (valueBoostSel === sel) {
            boost = 0.05 + rng() * 0.04;
          }
          const driftTotal = drifts[sel] ?? (-0.04 + rng() * 0.08);
          const currentOdd = Math.max(1.12, round((baseFair / bmMargin) * (1 + bmVar + boost), 2));
          const openOdd = Math.max(1.12, round(currentOdd * (1 - driftTotal), 2));
          const midOdd = Math.max(1.12, round((openOdd + currentOdd) / 2, 2));
          const vals = [openOdd, midOdd, currentOdd];
          times.forEach((ts, ti) => {
            snapshots.push({
              match_id: matchId,
              bookmaker: bm,
              market: mktCode,
              selection: sel,
              odds: vals[ti],
              captured_at: ts,
            });
          });
        }
      }
    });
  });

  return { matches, snapshots, nextId: nid };
}

let cachedHistorical: HistoricalMatchRow[] | null = null;

function getHistoricalMatches(): HistoricalMatchRow[] {
  if (cachedHistorical) return cachedHistorical;
  const rng = createSeededRng(424242);
  const poissonSample = (lam: number) => {
    const L = Math.exp(-lam);
    let k = 0;
    let p = 1;
    while (p > L) {
      k += 1;
      p *= rng();
    }
    return Math.min(6, k - 1);
  };

  const leagues: [string, string, typeof SERIE_A_TEAMS][] = [
    ['SA', 'Serie A', SERIE_A_TEAMS.slice(0, 12)],
    ['PL', 'Premier League', PREMIER_TEAMS.slice(0, 10)],
  ];
  const seasons: [string, number][] = [
    ['2024/25', Date.UTC(2024, 7, 20, 18, 0)],
    ['2025/26', Date.UTC(2025, 7, 20, 18, 0)],
  ];

  const rows: HistoricalMatchRow[] = [];
  for (const [seasonLabel, startMs] of seasons) {
    for (const [lgCode, lgName, teams] of leagues) {
      const strengths = new Map<string, [number, number, number, number]>();
      for (const [name, ah, dh, aa, da] of teams) {
        strengths.set(name, [
          ah * (0.92 + rng() * 0.16),
          dh * (0.92 + rng() * 0.16),
          aa * (0.92 + rng() * 0.16),
          da * (0.92 + rng() * 0.16),
        ]);
      }
      const names = teams.map((t) => t[0]);
      const pairings: [string, string][] = [];
      for (let i = 0; i < names.length; i++) {
        for (let j = 0; j < names.length; j++) {
          if (i !== j) pairings.push([names[i], names[j]]);
        }
      }
      for (let i = pairings.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [pairings[i], pairings[j]] = [pairings[j], pairings[i]];
      }

      pairings.forEach(([home, away], idx) => {
        const matchDate = new Date(startMs + Math.floor(idx * 2.2) * 86400_000).toISOString();
        const [hAh, hDh] = strengths.get(home)!;
        const [, , aAa, aDa] = strengths.get(away)!;
        const trueLamH = Math.max(0.35, Math.min(3.4, (hAh * aDa) / 1.12));
        const trueLamA = Math.max(0.3, Math.min(3.0, (aAa * hDh) / 1.12));
        const hg = poissonSample(trueLamH);
        const ag = poissonSample(trueLamA);

        const mktLamH = Math.max(0.35, trueLamH * (0.88 + rng() * 0.24));
        const mktLamA = Math.max(0.3, trueLamA * (0.88 + rng() * 0.24));
        const mktPois = poissonMatchProbabilities(mktLamH, mktLamA).markets;
        const margin = 1.045;
        const mkOdd = (p: number) => Math.max(1.08, round(1 / (Math.max(0.03, p) * margin), 2));

        rows.push({
          league_code: lgCode,
          league_name: lgName,
          season: seasonLabel,
          match_date: matchDate,
          home_team: home,
          away_team: away,
          home_goals: hg,
          away_goals: ag,
          odd_1: mkOdd(mktPois['1X2']['1'].prob),
          odd_x: mkOdd(mktPois['1X2'].X.prob),
          odd_2: mkOdd(mktPois['1X2']['2'].prob),
          odd_over25: mkOdd(mktPois.OU25['Over 2.5'].prob),
          odd_under25: mkOdd(mktPois.OU25['Under 2.5'].prob),
          odd_btts_yes: mkOdd(mktPois.BTTS.Gol.prob),
          odd_btts_no: mkOdd(mktPois.BTTS.NoGol.prob),
        });
      });
    }
  }
  cachedHistorical = rows;
  return rows;
}

function loadDb(): BrowserDb {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BrowserDb;
      if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.matches)) {
        if (!Array.isArray(parsed.aiHistory)) {
          parsed.aiHistory = [];
        }
        // Se tutte le partite demo sono scadute nel passato, rigenera date fresche
        const hasFuture = parsed.matches.some((m) => Date.parse(m.commence_time) > Date.now());
        if (!hasFuture && parsed.matches.every((m) => m.is_demo)) {
          const seeded = seedDemoMatches(parsed.teamStats, parsed.nextId);
          parsed.matches = seeded.matches;
          parsed.snapshots = seeded.snapshots;
          parsed.nextId = seeded.nextId;
          saveDb(parsed);
        }
        return parsed;
      }
    }
  } catch {
    // ricrea DB pulito
  }

  const teamStats = buildInitialTeamStats();
  const seeded = seedDemoMatches(teamStats, 100);
  const now = new Date();
  const expires = new Date(now.getTime() + 90 * 86400_000);
  const db: BrowserDb = {
    nextId: seeded.nextId,
    users: [], // Nessun account demo!
    invites: [
      {
        id: 1,
        code: 'CALCIOLAB2026',
        max_uses: 25,
        uses_count: 0,
        is_active: true,
        expires_at: expires.toISOString(),
        created_at: now.toISOString(),
      },
    ],
    teamStats,
    matches: seeded.matches,
    snapshots: seeded.snapshots,
    bets: [],
    comments: [],
    reactions: [],
    notifications: [],
    settings: {
      group_name: 'Calcio Lab — Gruppo Privato',
      value_bet_min_edge_pct: 4.0,
      telegram_enabled: false,
      telegram_bot_token: '',
      telegram_chat_id: '',
      notify_value_bets: true,
      gemini_api_key: '',
      gemini_model: 'gemini-2.5-flash',
      openrouter_api_key: '',
      openrouter_model: 'openrouter/free',
      openai_api_key: '',
      openai_model: 'gpt-4o-mini',
      deepseek_api_key: '',
      deepseek_model: 'deepseek-chat',
      ai_provider_preference: 'auto',
      the_odds_api_key: '',
      the_odds_api_key_2: '',
      the_odds_api_key_3: '',
      the_odds_api_key_4: '',
      the_odds_api_active_slot: 1,
      football_data_api_key: '',
      api_football_key: '',
      ai_daily_limit: 50,
    },
    aiUsageDates: [],
    aiHistory: [],
    newsCache: {},
    syncMeta: {
      odds_last_sync: null,
      odds_next_sync: null,
      odds_requests_remaining: null,
      odds_requests_used: null,
      stats_last_sync: null,
    },
  };
  saveDb(db);
  return db;
}

function saveDb(db: BrowserDb): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

const DEFAULT_OPENROUTER_FREE_MODEL = 'openrouter/free';

function isOpenRouterFreeModel(model?: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return true;
  return m === DEFAULT_OPENROUTER_FREE_MODEL || m.endsWith(':free');
}

function normalizeOpenRouterFreeModel(model?: string, strict = false): string {
  const m = (model || '').trim();
  if (!m) return DEFAULT_OPENROUTER_FREE_MODEL;
  const low = m.toLowerCase();
  if (low === DEFAULT_OPENROUTER_FREE_MODEL) return DEFAULT_OPENROUTER_FREE_MODEL;
  if (low.endsWith(':free')) return m;
  if (strict) {
    throw new ApiError(
      400,
      "OpenRouter è limitato ai soli modelli gratuiti: usa 'openrouter/free' oppure un modello che termina con ':free'."
    );
  }
  return DEFAULT_OPENROUTER_FREE_MODEL;
}

const BROWSER_PROVIDER_LABELS: Record<AiProviderId, string> = {
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter Free',
  deepseek: 'DeepSeek',
  openai: 'OpenAI / ChatGPT',
};

interface BrowserProviderEntry {
  provider: AiProviderId;
  apiKey: string;
  model: string;
  scope: 'personale' | 'gruppo';
  label: string;
}

function getOrderedBrowserProviderEntries(
  db: BrowserDb,
  user?: StoredUser | null,
  requireVision = false
): BrowserProviderEntry[] {
  const base: AiProviderId[] = ['gemini', 'openrouter', 'deepseek', 'openai'];
  const chain: BrowserProviderEntry[] = [];
  const seenKeys = new Set<string>();

  const appendGroup = (
    scope: 'personale' | 'gruppo',
    prefRaw: string,
    gemKey: string,
    gemModel: string,
    orKey: string,
    orModel: string,
    dsKey: string,
    dsModel: string,
    oaiKey: string,
    oaiModel: string
  ) => {
    const pref = (prefRaw || 'auto').trim().toLowerCase() as AiProviderId | 'auto';
    const order: AiProviderId[] =
      pref === 'gemini' || pref === 'openrouter' || pref === 'deepseek' || pref === 'openai'
        ? [pref, ...base.filter((p) => p !== pref)]
        : base;
    for (const p of order) {
      if (requireVision && p === 'deepseek') continue;
      if (p === 'gemini' && gemKey.trim()) {
        const k = gemKey.trim();
        const sig = `gemini::${k}`;
        if (!seenKeys.has(sig)) {
          seenKeys.add(sig);
          chain.push({
            provider: 'gemini',
            apiKey: k,
            model: gemModel.trim() || 'gemini-2.5-flash',
            scope,
            label: BROWSER_PROVIDER_LABELS.gemini,
          });
        }
      } else if (p === 'openrouter' && orKey.trim()) {
        const k = orKey.trim();
        const sig = `openrouter::${k}`;
        if (!seenKeys.has(sig)) {
          seenKeys.add(sig);
          chain.push({
            provider: 'openrouter',
            apiKey: k,
            model: normalizeOpenRouterFreeModel(orModel, false),
            scope,
            label: BROWSER_PROVIDER_LABELS.openrouter,
          });
        }
      } else if (p === 'deepseek' && dsKey.trim()) {
        const k = dsKey.trim();
        const sig = `deepseek::${k}`;
        if (!seenKeys.has(sig)) {
          seenKeys.add(sig);
          chain.push({
            provider: 'deepseek',
            apiKey: k,
            model: dsModel.trim() || 'deepseek-chat',
            scope,
            label: BROWSER_PROVIDER_LABELS.deepseek,
          });
        }
      } else if (p === 'openai' && oaiKey.trim()) {
        const k = oaiKey.trim();
        const sig = `openai::${k}`;
        if (!seenKeys.has(sig)) {
          seenKeys.add(sig);
          chain.push({
            provider: 'openai',
            apiKey: k,
            model: oaiModel.trim() || 'gpt-4o-mini',
            scope,
            label: BROWSER_PROVIDER_LABELS.openai,
          });
        }
      }
    }
  };

  if (user) {
    appendGroup(
      'personale',
      user.ai_provider_preference || 'auto',
      user.gemini_api_key || '',
      user.gemini_model || 'gemini-2.5-flash',
      user.openrouter_api_key || '',
      user.openrouter_model || DEFAULT_OPENROUTER_FREE_MODEL,
      user.deepseek_api_key || '',
      user.deepseek_model || 'deepseek-chat',
      user.openai_api_key || '',
      user.openai_model || 'gpt-4o-mini'
    );
  }

  const s = db.settings;
  appendGroup(
    'gruppo',
    s.ai_provider_preference || 'auto',
    s.gemini_api_key || '',
    s.gemini_model || 'gemini-2.5-flash',
    s.openrouter_api_key || '',
    s.openrouter_model || DEFAULT_OPENROUTER_FREE_MODEL,
    s.deepseek_api_key || '',
    s.deepseek_model || 'deepseek-chat',
    s.openai_api_key || '',
    s.openai_model || 'gpt-4o-mini'
  );

  return chain;
}

function getUniqueBrowserProviders(
  db: BrowserDb,
  user?: StoredUser | null,
  requireVision = false
): BrowserProviderEntry[] {
  const chain = getOrderedBrowserProviderEntries(db, user, requireVision);
  const seen = new Set<AiProviderId>();
  const unique: BrowserProviderEntry[] = [];
  for (const entry of chain) {
    if (seen.has(entry.provider)) continue;
    seen.add(entry.provider);
    unique.push(entry);
  }
  return unique;
}

function activeAiProvider(s: StoredSettings): 'gemini' | 'openrouter' | 'deepseek' | 'openai' | null {
  const pref = (s.ai_provider_preference || 'auto').toLowerCase();
  if (pref === 'gemini' && s.gemini_api_key.trim()) return 'gemini';
  if (pref === 'openrouter' && (s.openrouter_api_key || '').trim()) return 'openrouter';
  if (pref === 'deepseek' && (s.deepseek_api_key || '').trim()) return 'deepseek';
  if (pref === 'openai' && s.openai_api_key.trim()) return 'openai';
  if (s.gemini_api_key.trim()) return 'gemini';
  if ((s.openrouter_api_key || '').trim()) return 'openrouter';
  if ((s.deepseek_api_key || '').trim()) return 'deepseek';
  if (s.openai_api_key.trim()) return 'openai';
  return null;
}

function getAiQuota(db: BrowserDb, user?: StoredUser | null): AiQuotaStatus {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const used = db.aiUsageDates.filter((d) => d.startsWith(todayPrefix)).length;
  const uniqueProviders = getUniqueBrowserProviders(db, user);
  const first = uniqueProviders[0] || null;
  const limit = db.settings.ai_daily_limit || 50;
  const avail: AiConfiguredProvider[] = uniqueProviders.map((p) => ({
    provider: p.provider,
    model: p.model,
    scope: p.scope,
    label: p.label,
  }));
  return {
    ai_enabled: first !== null,
    provider: first ? `${first.provider} (${first.scope})` : 'locale (configura API Key in Impostazioni)',
    model: first ? first.model : 'parser-locale',
    scope: first ? first.scope : 'locale',
    available_providers: avail,
    daily_limit: limit,
    used_today: used,
    remaining_today: Math.max(0, limit - used),
    summary_cache_hours: 6,
  };
}

function consumeAiQuota(db: BrowserDb): void {
  const q = getAiQuota(db);
  if (q.remaining_today <= 0) {
    throw new ApiError(
      429,
      `Limite giornaliero di ${q.daily_limit} chiamate AI raggiunto. Puoi aumentarlo in Impostazioni & API Key.`
    );
  }
  db.aiUsageDates.push(new Date().toISOString());
  if (db.aiUsageDates.length > 500) {
    db.aiUsageDates = db.aiUsageDates.slice(-500);
  }
  saveDb(db);
}

function getGroupOddsSlots(s: StoredSettings): { slot: number; key: string }[] {
  return [
    { slot: 1, key: (s.the_odds_api_key || '').trim() },
    { slot: 2, key: (s.the_odds_api_key_2 || '').trim() },
    { slot: 3, key: (s.the_odds_api_key_3 || '').trim() },
    { slot: 4, key: (s.the_odds_api_key_4 || '').trim() },
  ];
}

function normalizeGroupOddsActiveSlot(s: StoredSettings): number {
  const configured = getGroupOddsSlots(s).filter((x) => x.key).map((x) => x.slot);
  if (!configured.length) return 1;
  const cur = Number(s.the_odds_api_active_slot || 1);
  return configured.includes(cur) ? cur : configured[0];
}

function resolveOddsCandidatesBrowser(
  db: BrowserDb,
  user?: StoredUser | null
): { candidates: { slot: number | null; key: string }[]; isPersonal: boolean } {
  const personal = (user?.the_odds_api_key || '').trim();
  if (personal) {
    return { candidates: [{ slot: null, key: personal }], isPersonal: true };
  }
  const active = normalizeGroupOddsActiveSlot(db.settings);
  const configured = getGroupOddsSlots(db.settings).filter((x) => x.key);
  configured.sort((a, b) => ((a.slot - active + 4) % 4) - ((b.slot - active + 4) % 4));
  return { candidates: configured, isPersonal: false };
}

async function isOddsQuotaOrAuthErrorBrowser(resp: Response): Promise<boolean> {
  if (resp.status === 401 || resp.status === 402 || resp.status === 429) return true;
  if (resp.status === 403) {
    try {
      const cloned = resp.clone();
      const body = await cloned.json();
      const code = String(body?.error_code || '').toUpperCase();
      const msg = String(body?.message || '').toLowerCase();
      if (['OUT_OF_USAGE_CREDITS', 'INVALID_KEY', 'EXCEEDED_FREQ_LIMIT'].includes(code)) return true;
      if (['credit', 'quota', 'usage', 'limit'].some((t) => msg.includes(t))) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

async function fetchOddsApiWithFailoverBrowser(
  db: BrowserDb,
  buildUrl: (apiKey: string) => string,
  candidates: { slot: number | null; key: string }[],
  exhaustedSlots: Set<number>,
  isPersonal: boolean
): Promise<{
  resp: Response | null;
  usedSlot: number | null;
  reqRemaining: number | null;
  reqUsed: number | null;
}> {
  let lastResp: Response | null = null;
  let lastSlot: number | null = null;
  let lastRem: number | null = null;
  let lastUsed: number | null = null;

  for (let idx = 0; idx < candidates.length; idx++) {
    const { slot, key } = candidates[idx];
    if (!isPersonal && slot !== null && exhaustedSlots.has(slot)) continue;
    const resp = await fetch(buildUrl(key));
    const remRaw = resp.headers.get('x-requests-remaining');
    const usedRaw = resp.headers.get('x-requests-used');
    const rem = remRaw !== null && Number.isFinite(Number(remRaw)) ? Math.floor(Number(remRaw)) : null;
    const used = usedRaw !== null && Number.isFinite(Number(usedRaw)) ? Math.floor(Number(usedRaw)) : null;
    lastResp = resp;
    lastSlot = slot;
    lastRem = rem;
    lastUsed = used;

    if (!isPersonal && slot !== null && (await isOddsQuotaOrAuthErrorBrowser(resp))) {
      exhaustedSlots.add(slot);
      continue;
    }

    if (!isPersonal && slot !== null && resp.ok) {
      if (rem !== null && rem <= 0) {
        exhaustedSlots.add(slot);
        const nextAvail = candidates
          .slice(idx + 1)
          .find((c) => c.slot !== null && !exhaustedSlots.has(c.slot));
        db.settings.the_odds_api_active_slot = nextAvail?.slot ?? slot;
      } else {
        db.settings.the_odds_api_active_slot = slot;
      }
    }
    return { resp, usedSlot: slot, reqRemaining: rem, reqUsed: used };
  }

  return { resp: lastResp, usedSlot: lastSlot, reqRemaining: lastRem, reqUsed: lastUsed };
}

function serializeSettings(db: BrowserDb): GroupSettings {
  const s = db.settings;
  const oddsSlots = getGroupOddsSlots(s);
  const configuredOdds = oddsSlots.filter((x) => x.key);
  const activeSlot = configuredOdds.length ? normalizeGroupOddsActiveSlot(s) : null;
  return {
    group_name: s.group_name,
    value_bet_min_edge_pct: s.value_bet_min_edge_pct,
    telegram_enabled: s.telegram_enabled,
    telegram_configured: Boolean(s.telegram_bot_token.trim() && s.telegram_chat_id.trim()),
    telegram_chat_id: s.telegram_chat_id,
    notify_value_bets: s.notify_value_bets,
    active_ai_provider: activeAiProvider(s),
    gemini_configured: Boolean(s.gemini_api_key.trim()),
    gemini_api_key_masked: maskSecret(s.gemini_api_key),
    gemini_model: s.gemini_model || 'gemini-2.5-flash',
    openrouter_configured: Boolean((s.openrouter_api_key || '').trim()),
    openrouter_api_key_masked: maskSecret(s.openrouter_api_key || ''),
    openrouter_model: normalizeOpenRouterFreeModel(s.openrouter_model, false),
    openai_configured: Boolean(s.openai_api_key.trim()),
    openai_api_key_masked: maskSecret(s.openai_api_key),
    openai_model: s.openai_model || 'gpt-4o-mini',
    deepseek_configured: Boolean((s.deepseek_api_key || '').trim()),
    deepseek_api_key_masked: maskSecret(s.deepseek_api_key || ''),
    deepseek_model: s.deepseek_model || 'deepseek-chat',
    ai_provider_preference: ((s.ai_provider_preference || 'auto') as GroupSettings['ai_provider_preference']),
    the_odds_api_configured: configuredOdds.length > 0,
    the_odds_api_key_1_configured: Boolean((s.the_odds_api_key || '').trim()),
    the_odds_api_key_masked: maskSecret(s.the_odds_api_key || ''),
    the_odds_api_key_2_configured: Boolean((s.the_odds_api_key_2 || '').trim()),
    the_odds_api_key_2_masked: maskSecret(s.the_odds_api_key_2 || ''),
    the_odds_api_key_3_configured: Boolean((s.the_odds_api_key_3 || '').trim()),
    the_odds_api_key_3_masked: maskSecret(s.the_odds_api_key_3 || ''),
    the_odds_api_key_4_configured: Boolean((s.the_odds_api_key_4 || '').trim()),
    the_odds_api_key_4_masked: maskSecret(s.the_odds_api_key_4 || ''),
    the_odds_api_active_slot: activeSlot,
    the_odds_api_configured_count: configuredOdds.length,
    football_data_configured: Boolean(s.football_data_api_key.trim()),
    football_data_api_key_masked: maskSecret(s.football_data_api_key),
    api_football_configured: Boolean(s.api_football_key.trim()),
    api_football_key_masked: maskSecret(s.api_football_key),
    ai_daily_limit: s.ai_daily_limit || 50,
  };
}

function getSyncStatus(db: BrowserDb, user?: StoredUser | null): SyncStatus {
  const { candidates, isPersonal } = resolveOddsCandidatesBrowser(db, user);
  const hasOdds = candidates.length > 0;
  const hasStats = Boolean(
    (user?.football_data_api_key || '').trim() ||
      (user?.api_football_key || '').trim() ||
      db.settings.football_data_api_key.trim() ||
      db.settings.api_football_key.trim()
  );
  return {
    sync_interval_minutes: 240,
    odds_prematch_interval_minutes: 60,
    odds_quiet_hours: '00:00-08:00',
    odds_lookahead_days: 5,
    odds_api_configured: hasOdds,
    odds_api_keys_count: candidates.length,
    odds_api_active_slot: !hasOdds || isPersonal ? null : normalizeGroupOddsActiveSlot(db.settings),
    odds_api_scope: hasOdds ? (isPersonal ? 'personale' : 'gruppo') : null,
    stats_api_configured: hasStats,
    ai_provider: activeAiProvider(db.settings),
    is_demo_mode: !hasOdds,
    odds_last_sync: db.syncMeta.odds_last_sync,
    odds_next_sync: db.syncMeta.odds_next_sync,
    odds_requests_remaining: db.syncMeta.odds_requests_remaining,
    odds_requests_used: db.syncMeta.odds_requests_used,
    stats_last_sync: db.syncMeta.stats_last_sync,
  };
}

function findTeamStat(stats: TeamStatRow[], leagueCode: string, teamName: string): TeamStatRow | undefined {
  const target = teamName.toLowerCase().trim();
  const inLg = stats.filter((s) => s.league_code === leagueCode);
  return (
    inLg.find((s) => s.team_name.toLowerCase() === target) ||
    inLg.find((s) => s.team_name.toLowerCase().includes(target) || target.includes(s.team_name.toLowerCase())) ||
    stats.find((s) => s.team_name.toLowerCase() === target)
  );
}

function leagueGoalAvgs(stats: TeamStatRow[], leagueCode: string): [number, number] {
  const rows = stats.filter((s) => s.league_code === leagueCode && s.played_home + s.played_away > 0);
  if (!rows.length) return [1.5, 1.18];
  const ph = rows.reduce((a, b) => a + b.played_home, 0);
  const pa = rows.reduce((a, b) => a + b.played_away, 0);
  const gfh = rows.reduce((a, b) => a + b.goals_for_home, 0);
  const gfa = rows.reduce((a, b) => a + b.goals_for_away, 0);
  return [ph ? gfh / ph : 1.5, pa ? gfa / pa : 1.18];
}

function computeEffectiveMatchStatus(match: StoredMatch, nowMs = Date.now()): 'SCHEDULED' | 'LIVE' | 'FINISHED' {
  if ((match.status || '').toUpperCase() === 'FINISHED') return 'FINISHED';
  const kickoffMs = Date.parse(match.commence_time);
  if (!Number.isFinite(kickoffMs)) return 'SCHEDULED';
  if (kickoffMs <= nowMs - 2 * 3600_000) return 'FINISHED';
  if (kickoffMs <= nowMs) return 'LIVE';
  return 'SCHEDULED';
}

function isMatchPlayedOrStarted(match: StoredMatch, nowMs = Date.now()): boolean {
  return computeEffectiveMatchStatus(match, nowMs) !== 'SCHEDULED';
}

function buildMatchAnalysis(db: BrowserDb, match: StoredMatch, minEdgePct = 2.0): MatchAnalysis {
  const snaps = db.snapshots
    .filter((s) => s.match_id === match.id)
    .sort((a, b) => a.captured_at.localeCompare(b.captured_at));

  const grouped = new Map<string, StoredSnapshot[]>();
  for (const s of snaps) {
    const k = `${s.market}||${s.bookmaker}||${s.selection}`;
    const arr = grouped.get(k) || [];
    arr.push(s);
    grouped.set(k, arr);
  }

  const latestByMkt: Record<string, Record<string, Record<string, number>>> = {};
  const openByMktSel = new Map<string, number[]>();
  const currByMktSel = new Map<string, number[]>();
  const timelineByMktSel = new Map<string, Map<string, number[]>>();

  for (const [key, series] of grouped.entries()) {
    const [mkt, bm, sel] = key.split('||');
    const first = series[0];
    const last = series[series.length - 1];
    if (!latestByMkt[mkt]) latestByMkt[mkt] = {};
    if (!latestByMkt[mkt][bm]) latestByMkt[mkt][bm] = {};
    latestByMkt[mkt][bm][sel] = round(last.odds, 2);

    const msKey = `${mkt}||${sel}`;
    openByMktSel.set(msKey, [...(openByMktSel.get(msKey) || []), first.odds]);
    currByMktSel.set(msKey, [...(currByMktSel.get(msKey) || []), last.odds]);

    let tMap = timelineByMktSel.get(msKey);
    if (!tMap) {
      tMap = new Map();
      timelineByMktSel.set(msKey, tMap);
    }
    for (const snap of series) {
      const dt = new Date(snap.captured_at);
      const bucket = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(
        2,
        '0'
      )} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      tMap.set(bucket, [...(tMap.get(bucket) || []), snap.odds]);
    }
  }

  const marketsOdds = {
    '1X2': computeMarketConsensus(latestByMkt['1X2'] || {}),
    OU25: computeMarketConsensus(latestByMkt.OU25 || {}),
    BTTS: computeMarketConsensus(latestByMkt.BTTS || {}),
  };

  const hStats = findTeamStat(db.teamStats, match.league_code, match.home_team);
  const aStats = findTeamStat(db.teamStats, match.league_code, match.away_team);
  const [avgH, avgA] = leagueGoalAvgs(db.teamStats, match.league_code);
  const [lamH, lamA, minSample] = computeExpectedGoals(hStats, aStats, avgH, avgA);
  const poisson = poissonMatchProbabilities(lamH, lamA);
  const value_bets = evaluateValueBets(poisson, marketsOdds, minSample > 0 ? minSample : 8, minEdgePct);

  const movements: OddsMovement[] = [];
  for (const [msKey, openList] of openByMktSel.entries()) {
    const currList = currByMktSel.get(msKey) || [];
    if (!openList.length || !currList.length) continue;
    const [market, selection] = msKey.split('||');
    const avgOpen = openList.reduce((a, b) => a + b, 0) / openList.length;
    const avgCurr = currList.reduce((a, b) => a + b, 0) / currList.length;
    const diff = avgCurr - avgOpen;
    const pctChange = avgOpen > 0 ? (diff / avgOpen) * 100 : 0;
    const direction: OddsMovement['direction'] =
      pctChange <= -3 ? 'CALO' : pctChange >= 3 ? 'RIALZO' : 'STABILE';

    const tMap = timelineByMktSel.get(msKey) || new Map();
    const history = Array.from(tMap.entries()).map(([time, vals]) => ({
      time,
      avg_odds: round(vals.reduce((a: number, b: number) => a + b, 0) / vals.length, 2),
    }));

    movements.push({
      match_id: match.id,
      match_label: `${match.home_team} - ${match.away_team}`,
      league_name: match.league_name,
      commence_time: match.commence_time,
      market,
      selection,
      opening_avg_odds: round(avgOpen, 2),
      current_avg_odds: round(avgCurr, 2),
      delta: round(diff, 2),
      pct_change: round(pctChange, 2),
      direction,
      history,
    });
  }
  movements.sort((a, b) => Math.abs(b.pct_change) - Math.abs(a.pct_change));

  return {
    id: match.id,
    external_id: match.external_id,
    league_code: match.league_code,
    league_name: match.league_name,
    home_team: match.home_team,
    away_team: match.away_team,
    commence_time: match.commence_time,
    status: computeEffectiveMatchStatus(match),
    home_score: match.home_score,
    away_score: match.away_score,
    is_demo: match.is_demo,
    home_form: hStats?.form || '',
    away_form: aStats?.form || '',
    poisson,
    markets: marketsOdds,
    value_bets,
    movements,
  };
}

function computeBetProfit(status: string, odds: number, stake: number): number {
  const st = status.toUpperCase();
  if (st === 'WON') return round(stake * (odds - 1), 2);
  if (st === 'LOST') return round(-stake, 2);
  return 0;
}

function computeClv(betOdds: number, closingOdds: number | null, closingFair: number | null): [number | null, number | null] {
  if (!closingOdds || closingOdds <= 1) return [null, null];
  const fair = closingFair ?? round(closingOdds * 0.96, 3);
  const clvPct = round((betOdds / fair - 1) * 100, 2);
  return [fair, clvPct];
}

function lookupClosingLine(db: BrowserDb, matchId: number, market: string, selection: string): [number | null, number | null] {
  const m = db.matches.find((x) => x.id === matchId);
  if (!m) return [null, null];
  const analysis = buildMatchAnalysis(db, m);
  const mkt = (analysis.markets as Record<string, any>)[market];
  const cons = mkt?.consensus?.[selection];
  if (!cons) return [null, null];
  return [cons.best_odds, cons.fair_odds];
}

function computeBreakdown(bets: Bet[], keyFn: (b: Bet) => string): BreakdownRow[] {
  const map = new Map<string, Bet[]>();
  for (const b of bets) {
    const k = keyFn(b) || 'Altro';
    map.set(k, [...(map.get(k) || []), b]);
  }
  return Array.from(map.entries())
    .map(([name, list]) => {
      const settled = list.filter((b) => b.status === 'WON' || b.status === 'LOST' || b.status === 'VOID');
      const wins = settled.filter((b) => b.status === 'WON').length;
      const losses = settled.filter((b) => b.status === 'LOST').length;
      const staked = settled.filter((b) => b.status !== 'VOID').reduce((a, b) => a + b.stake, 0);
      const profit = settled.reduce((a, b) => a + b.profit, 0);
      const clvs = list.map((b) => b.clv_pct).filter((c): c is number => c !== null);
      return {
        name,
        bets: list.length,
        wins,
        losses,
        win_rate_pct: wins + losses ? round((wins / (wins + losses)) * 100, 2) : 0,
        staked: round(staked, 2),
        profit: round(profit, 2),
        roi_pct: staked > 0 ? round((profit / staked) * 100, 2) : 0,
        avg_clv_pct: clvs.length ? round(clvs.reduce((a, b) => a + b, 0) / clvs.length, 2) : null,
      };
    })
    .sort((a, b) => b.profit - a.profit);
}

function computeUserStats(bets: Bet[]): UserStats {
  const sorted = [...bets].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const settled = sorted.filter((b) => b.status === 'WON' || b.status === 'LOST' || b.status === 'VOID');
  const pending = sorted.filter((b) => b.status === 'PENDING');
  const wins = settled.filter((b) => b.status === 'WON').length;
  const losses = settled.filter((b) => b.status === 'LOST').length;
  const voids = settled.filter((b) => b.status === 'VOID').length;
  const totalStaked = settled.filter((b) => b.status !== 'VOID').reduce((a, b) => a + b.stake, 0);
  const totalProfit = settled.reduce((a, b) => a + b.profit, 0);
  const roiPct = totalStaked > 0 ? round((totalProfit / totalStaked) * 100, 2) : 0;
  const winRatePct = wins + losses > 0 ? round((wins / (wins + losses)) * 100, 2) : 0;

  let curStreak = 0;
  let bestStreak = 0;
  for (const b of settled) {
    if (b.status === 'WON') {
      curStreak += 1;
      if (curStreak > bestStreak) bestStreak = curStreak;
    } else if (b.status === 'LOST') {
      curStreak = 0;
    }
  }

  const clvs = sorted.map((b) => b.clv_pct).filter((c): c is number => c !== null);
  const beatCount = clvs.filter((c) => c > 0).length;
  const avgClv = clvs.length ? round(clvs.reduce((a, b) => a + b, 0) / clvs.length, 2) : null;
  let verdict = 'Registra quote di chiusura per attivare la diagnosi CLV.';
  if (avgClv !== null) {
    if (avgClv >= 1.5) verdict = 'Eccellente: batti regolarmente la quota di chiusura del mercato.';
    else if (avgClv >= 0) verdict = 'Positivo: stai prendendo quote leggermente migliori della chiusura.';
    else verdict = 'Sotto la linea di chiusura: cerca di anticipare i movimenti di quota.';
  }

  let cumP = 0;
  let cumS = 0;
  const timeline = settled.map((b, idx) => {
    cumP += b.profit;
    if (b.status !== 'VOID') cumS += b.stake;
    const d = new Date(b.created_at);
    return {
      index: idx + 1,
      date: `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`,
      iso_date: b.created_at,
      match_label: b.match_label,
      profit_delta: round(b.profit, 2),
      cumulative_profit: round(cumP, 2),
      cumulative_roi_pct: cumS > 0 ? round((cumP / cumS) * 100, 2) : 0,
    };
  });

  return {
    total_bets: sorted.length,
    settled_bets: settled.length,
    pending_bets: pending.length,
    wins,
    losses,
    voids,
    total_staked: round(totalStaked, 2),
    total_profit: round(totalProfit, 2),
    roi_pct: roiPct,
    win_rate_pct: winRatePct,
    avg_odds: sorted.length ? round(sorted.reduce((a, b) => a + b.odds, 0) / sorted.length, 2) : 0,
    avg_stake: sorted.length ? round(sorted.reduce((a, b) => a + b.stake, 0) / sorted.length, 2) : 0,
    current_win_streak: curStreak,
    best_win_streak: bestStreak,
    clv: {
      tracked_bets: clvs.length,
      avg_clv_pct: avgClv,
      beat_closing_line_count: beatCount,
      beat_closing_line_pct: clvs.length ? round((beatCount / clvs.length) * 100, 1) : null,
      verdict,
    },
    timeline,
    by_league: computeBreakdown(sorted, (b) => b.league_name),
    by_market: computeBreakdown(sorted, (b) => b.market),
    by_bookmaker: computeBreakdown(sorted, (b) => b.bookmaker),
  };
}

async function callSingleBrowserEntry(
  entry: BrowserProviderEntry,
  systemPrompt: string,
  userPrompt: string,
  imageBase64?: string,
  imageMime = 'image/jpeg'
): Promise<string> {
  const { provider, apiKey, model } = entry;
  if (provider === 'gemini') {
    const primary = (model || 'gemini-2.5-flash').trim();
    const fallbacks = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
    const modelsToTry = [primary, ...fallbacks.filter((m) => m.toLowerCase() !== primary.toLowerCase())].slice(0, 3);
    const wantsJson = /Rispondi SOLO con (?:un oggetto )?JSON/i.test(userPrompt);
    let lastErr = 'Gemini temporaneamente sovraccarico (HTTP 503).';

    for (let idx = 0; idx < modelsToTry.length; idx++) {
      const candModel = modelsToTry[idx];
      const isGemma = candModel.toLowerCase().includes('gemma');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candModel)}:generateContent`;
      const parts: any[] = [{ text: isGemma ? `${systemPrompt}\n\n${userPrompt}` : userPrompt }];
      if (imageBase64) {
        parts.push({ inline_data: { mime_type: imageMime, data: imageBase64 } });
      }
      const genConfig: Record<string, any> = { temperature: 0.2, maxOutputTokens: 4096 };
      if (wantsJson && !isGemma) {
        genConfig.responseMimeType = 'application/json';
      }
      const bodyObj: any = {
        contents: [{ role: 'user', parts }],
        generationConfig: genConfig,
      };
      if (!isGemma) {
        bodyObj.system_instruction = { parts: [{ text: systemPrompt }] };
      }

      const maxAttempts = idx === 0 ? 2 : 1;
      let resp: Response | null = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(bodyObj),
        });
        if (resp.status === 400 && genConfig.responseMimeType) {
          const retryCfg = { ...genConfig };
          delete retryCfg.responseMimeType;
          resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({ ...bodyObj, generationConfig: retryCfg }),
          });
        }
        if (resp.ok) break;
        const txt = await resp.text();
        lastErr = `Gemini (${candModel}) HTTP ${resp.status}: ${txt.slice(0, 140)}`;
        if (resp.status === 401 || resp.status === 403) {
          throw new Error(lastErr);
        }
        if ([429, 500, 502, 503, 504].includes(resp.status) && attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        break;
      }
      if (resp && resp.ok) {
        const data = await resp.json();
        const respParts: any[] = data?.candidates?.[0]?.content?.parts || [];
        const nonThought = respParts.filter((p) => p && typeof p.text === 'string' && !p.thought).map((p) => p.text);
        const allTxt = nonThought.length ? nonThought : respParts.filter((p) => p && typeof p.text === 'string').map((p) => p.text);
        const out = allTxt.join('\n').trim();
        if (out) return out;
        lastErr = `Gemini (${candModel}) ha restituito testo vuoto.`;
      }
    }
    throw new Error(lastErr);
  }

  if (provider === 'openrouter') {
    const safeModel = normalizeOpenRouterFreeModel(model, true);
    const userContent: any = imageBase64
      ? [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: `data:${imageMime};base64,${imageBase64}` } },
        ]
      : userPrompt;
    const modelsToTry = [safeModel];
    if (safeModel.toLowerCase() === DEFAULT_OPENROUTER_FREE_MODEL) {
      modelsToTry.push(
        'google/gemma-4-31b-it:free',
        'google/gemma-4-26b-a4b-it:free',
        'nvidia/nemotron-3.5-super-vl:free'
      );
    }
    let lastErr: any = null;
    for (let idx = 0; idx < modelsToTry.length; idx++) {
      const candModel = modelsToTry[idx];
      try {
        const basePayload: Record<string, any> = {
          model: candModel,
          temperature: 0.25,
          max_tokens: 6000,
          reasoning: { enabled: false },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        };
        const reqHeaders = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://enrydp.github.io',
          'X-Title': 'Calcio Lab',
        };
        let resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify(basePayload),
        });
        if (resp.status === 400) {
          const { reasoning: _r, ...noReasonPayload } = basePayload;
          resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: reqHeaders,
            body: JSON.stringify(noReasonPayload),
          });
        }
        if (!resp.ok) {
          const txt = await resp.text();
          throw new Error(`OpenRouter HTTP ${resp.status}: ${txt.slice(0, 160)}`);
        }
        const data = await resp.json();
        const msg = data?.choices?.[0]?.message || {};
        const rawContent = msg.content;
        const text =
          typeof rawContent === 'string'
            ? rawContent.trim()
            : Array.isArray(rawContent)
            ? rawContent.map((p: any) => (typeof p === 'string' ? p : p?.text || '')).join('\n').trim()
            : '';
        if (text) return text;
        const reasoning = String(msg.reasoning || msg.reasoning_content || '').trim();
        if (reasoning && reasoning.includes('{') && reasoning.includes('}')) {
          return reasoning;
        }
        throw new Error(
          `Il modello '${data?.model || candModel}' ha restituito contenuto vuoto (token esauriti nel ragionamento).`
        );
      } catch (err) {
        lastErr = err;
        if (idx + 1 < modelsToTry.length) continue;
        throw err;
      }
    }
    throw lastErr || new Error('OpenRouter ha restituito una risposta vuota.');
  }

  if (provider === 'deepseek') {
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model || 'deepseek-chat',
        temperature: 0.2,
        max_tokens: 4096,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`DeepSeek HTTP ${resp.status}: ${txt.slice(0, 160)}`);
    }
    const data = await resp.json();
    return String(data?.choices?.[0]?.message?.content || '').trim();
  }

  const userContent: any = imageBase64
    ? [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: `data:${imageMime};base64,${imageBase64}` } },
      ]
    : userPrompt;
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      temperature: 0.2,
      max_tokens: 4096,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`OpenAI HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = await resp.json();
  return String(data?.choices?.[0]?.message?.content || '').trim();
}

async function callLlmFromBrowserWithMeta(
  db: BrowserDb,
  systemPrompt: string,
  userPrompt: string,
  opts?: {
    imageBase64?: string;
    imageMime?: string;
    user?: StoredUser | null;
    providerOverride?: string | null;
  }
): Promise<{ text: string; providerLabel: string }> {
  let chain = getOrderedBrowserProviderEntries(db, opts?.user, Boolean(opts?.imageBase64));
  const forced = (opts?.providerOverride || '').trim().toLowerCase();
  if (forced === 'gemini' || forced === 'openrouter' || forced === 'deepseek' || forced === 'openai') {
    chain = chain.filter((e) => e.provider === forced);
    if (!chain.length) {
      throw new ApiError(400, `Il provider '${BROWSER_PROVIDER_LABELS[forced]}' non è configurato nelle Impostazioni.`);
    }
  } else if (!chain.length) {
    throw new Error('Nessuna API Key AI configurata.');
  }

  let lastErr: any = null;
  for (let idx = 0; idx < chain.length; idx++) {
    const entry = chain[idx];
    try {
      const text = await callSingleBrowserEntry(
        entry,
        systemPrompt,
        userPrompt,
        opts?.imageBase64,
        opts?.imageMime || 'image/jpeg'
      );
      const tag =
        forced === 'gemini' || forced === 'openrouter' || forced === 'deepseek' || forced === 'openai'
          ? `${entry.scope} • scelto`
          : idx === 0
          ? entry.scope
          : `${entry.scope} • fallback automatico`;
      return { text, providerLabel: `${entry.provider} / ${entry.model} (${tag})` };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Tutti i provider AI hanno restituito errore.');
}

async function callLlmFromBrowser(
  db: BrowserDb,
  systemPrompt: string,
  userPrompt: string,
  imageBase64?: string,
  imageMime = 'image/jpeg',
  user?: StoredUser | null
): Promise<string> {
  const { text } = await callLlmFromBrowserWithMeta(db, systemPrompt, userPrompt, {
    imageBase64,
    imageMime,
    user,
  });
  return text;
}

function sanitizeJsonCandidateBrowser(rawSlice: string): string {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < rawSlice.length; i++) {
    const ch = rawSlice[i];
    if (inStr) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inStr = false;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (code < 0x20) out += ' ';
      else out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function extractJsonObjectBrowser(raw: string): Record<string, any> {
  const cleaned = (raw || '').trim().replace(/^```(?:json)?|```$/gm, '').trim();
  const candidates: string[] = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const sliced = cleaned.slice(start, end + 1);
    if (sliced !== cleaned) candidates.push(sliced);
  }
  for (const cand of candidates) {
    for (const attempt of [cand, sanitizeJsonCandidateBrowser(cand)]) {
      try {
        const parsed = JSON.parse(attempt);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        // try next
      }
    }
  }
  throw new Error('Risposta AI non in formato JSON valido.');
}

function normalizeMarketSelectionBrowser(
  marketRaw: string,
  selectionRaw: string,
  homeTeam = '',
  awayTeam = ''
): [string, string] {
  let mkt = (marketRaw || '').trim().toUpperCase().replace(/\s+/g, '');
  const sel = (selectionRaw || '').trim();
  const selLow = sel.toLowerCase().replace(',', '.').trim();
  if (['1X2', 'ESITOFINALE', 'H2H', 'FINALE', 'ESITO'].includes(mkt)) mkt = '1X2';
  else if (['OU25', 'O/U2.5', 'OU2.5', 'OVER/UNDER2.5', 'OVER/UNDER', 'TOTALS'].includes(mkt)) mkt = 'OU25';
  else if (['BTTS', 'GOL/NOGOL', 'GG/NG', 'GOAL/NOGOAL'].includes(mkt)) mkt = 'BTTS';

  if (['1', 'casa', 'home', 'home win', 'vittoria casa', 'segno 1'].includes(selLow)) return ['1X2', '1'];
  if (['x', 'pareggio', 'draw', 'segno x'].includes(selLow)) return ['1X2', 'X'];
  if (['2', 'trasferta', 'away', 'away win', 'vittoria trasferta', 'segno 2'].includes(selLow)) return ['1X2', '2'];
  if (selLow.includes('over 2.5') || selLow.includes('over2.5') || selLow.includes('o2.5') || selLow === 'over') {
    return ['OU25', 'Over 2.5'];
  }
  if (selLow.includes('under 2.5') || selLow.includes('under2.5') || selLow.includes('u2.5') || selLow === 'under') {
    return ['OU25', 'Under 2.5'];
  }
  if (['gol', 'goal', 'gg', 'si', 'sì', 'yes', 'btts yes', 'entrambe segnano'].includes(selLow)) return ['BTTS', 'Gol'];
  if (['nogol', 'no gol', 'no goal', 'nogoal', 'ng', 'no', 'btts no'].includes(selLow)) return ['BTTS', 'NoGol'];

  const ht = homeTeam.trim().toLowerCase();
  const at = awayTeam.trim().toLowerCase();
  if (ht.length >= 3 && selLow.includes(ht) && (!at || !selLow.includes(at))) return ['1X2', '1'];
  if (at.length >= 3 && selLow.includes(at) && (!ht || !selLow.includes(ht))) return ['1X2', '2'];
  return [mkt || '1X2', sel];
}

const ADVISORY_SYSTEM_PROMPT = `Sei l'Assistente AI di "Calcio Lab", una web app italiana di analisi statistica e registro personale per scommesse responsabili presso bookmaker con licenza ADM (18+).
REGOLE:
1. Calcio Lab NON accetta denaro e NON piazza scommesse; fornisci analisi e consigli ragionati basati solo sui dati reali nel contesto JSON.
2. Puoi consigliare giocate (singole o multiple) e stake prudente in unità/% bankroll (Kelly frazionario), senza mai inventare partite o quote assenti dal contesto.
3. Rispondi sempre in italiano chiaro, conciso e trasparente sui rischi.`;

async function syncBttsForMatchesBrowser(
  db: BrowserDb,
  matches: StoredMatch[],
  user?: StoredUser | null,
  force = false,
  cacheMinutes = 360
): Promise<any> {
  const { candidates, isPersonal } = resolveOddsCandidatesBrowser(db, user);
  if (!candidates.length) {
    return { status: 'no_api_key', fetched_matches: 0, cached_matches: 0, snapshots_added: 0 };
  }
  if (!db.bttsCache) db.bttsCache = {};
  const sportByCode = new Map(LEAGUES.map((l) => [l.code, l.odds_sport]));
  const now = Date.now();
  let fetchedMatches = 0;
  let cachedMatches = 0;
  let snapshotsAdded = 0;
  let reqRemaining: number | null = null;
  let reqUsed: number | null = null;
  const exhaustedSlots = new Set<number>();

  for (const m of matches) {
    if (m.is_demo || !m.external_id.startsWith('oddsapi_')) continue;
    const commenceMs = Date.parse(m.commence_time);
    if (m.status === 'FINISHED' || commenceMs <= now) continue;
    const sport = sportByCode.get(m.league_code);
    if (!sport) continue;
    const eventId = m.external_id.slice('oddsapi_'.length);
    if (!eventId) continue;

    // Cache adattiva: 90 min se la partita inizia entro 2 ore, altrimenti 6 ore
    const isImminent = commenceMs - now <= 2 * 3600_000;
    const effTtlMs = Math.min(cacheMinutes, isImminent ? 90 : cacheMinutes) * 60_000;

    const cachedUntil = db.bttsCache[m.id] || 0;
    if (!force && cachedUntil > now) {
      cachedMatches += 1;
      continue;
    }

    if (!isPersonal && candidates.every((c) => c.slot !== null && exhaustedSlots.has(c.slot))) {
      break;
    }

    try {
      const { resp, reqRemaining: rem, reqUsed: used } = await fetchOddsApiWithFailoverBrowser(
        db,
        (key) =>
          `https://api.the-odds-api.com/v4/sports/${sport}/events/${encodeURIComponent(
            eventId
          )}/odds?apiKey=${encodeURIComponent(key)}&regions=eu&markets=btts&oddsFormat=decimal`,
        candidates,
        exhaustedSlots,
        isPersonal
      );
      if (rem !== null) reqRemaining = rem;
      if (used !== null) reqUsed = used;
      if (!resp || !resp.ok) {
        if (resp && (resp.status === 404 || resp.status === 422)) {
          db.bttsCache[m.id] = now + 60 * 60_000;
        }
        continue;
      }
      const data = await resp.json();
      let addedForMatch = 0;
      const nowIso = new Date().toISOString();
      for (const bm of (data.bookmakers || []).slice(0, 8)) {
        const bmTitle = bm.title || bm.key || 'Bookmaker';
        for (const mkt of bm.markets || []) {
          if (mkt.key !== 'btts') continue;
          for (const out of mkt.outcomes || []) {
            const oname = String(out.name || '').trim().toLowerCase();
            const price = Number(out.price || 0);
            if (price <= 1) continue;
            const sel =
              oname === 'yes' || oname === 'gol' || oname === 'si' || oname === 'sì'
                ? 'Gol'
                : oname === 'no' || oname === 'nogol' || oname === 'no gol'
                ? 'NoGol'
                : null;
            if (!sel) continue;
            db.snapshots.push({
              match_id: m.id,
              bookmaker: bmTitle,
              market: 'BTTS',
              selection: sel,
              odds: round(price, 2),
              captured_at: nowIso,
            });
            addedForMatch += 1;
            snapshotsAdded += 1;
          }
        }
      }
      if (addedForMatch > 0) fetchedMatches += 1;
      db.bttsCache[m.id] = now + (addedForMatch > 0 ? effTtlMs : 60 * 60_000);
    } catch {
      // ignore network error
    }
  }

  if (reqRemaining !== null) db.syncMeta.odds_requests_remaining = reqRemaining;
  if (reqUsed !== null) db.syncMeta.odds_requests_used = reqUsed;
  if (snapshotsAdded > 0 || fetchedMatches > 0 || exhaustedSlots.size > 0) saveDb(db);

  return {
    status: fetchedMatches > 0 ? 'synced' : cachedMatches > 0 ? 'cached' : 'empty',
    fetched_matches: fetchedMatches,
    cached_matches: cachedMatches,
    snapshots_added: snapshotsAdded,
    requests_remaining: reqRemaining,
    requests_used: reqUsed,
  };
}

async function syncOddsFromBrowser(
  db: BrowserDb,
  user?: StoredUser | null,
  options?: { force?: boolean; leagueCode?: string | null }
): Promise<any> {
  const { candidates, isPersonal } = resolveOddsCandidatesBrowser(db, user);
  if (!candidates.length) {
    return {
      source: 'demo',
      status: 'no_api_key',
      message: 'Inserisci The Odds API Key in Impostazioni & API Key per scaricare quote reali.',
      matches_updated: 0,
    };
  }

  const force = Boolean(options?.force);
  const reqLeague = (options?.leagueCode || '').trim().toUpperCase();
  const targetLeagues =
    reqLeague && reqLeague !== 'ALL' ? LEAGUES.filter((l) => l.code === reqLeague) : [...LEAGUES];
  const activeLeagues = targetLeagues.length ? targetLeagues : [...LEAGUES];

  if (!db.oddsLeagueCache) db.oddsLeagueCache = {};
  const now = new Date();
  const nowMs = now.getTime();
  const leagueEffectiveTtlMs = (code: string): number => {
    const hasImminent = db.matches.some((m) => {
      if (m.is_demo || m.status === 'FINISHED' || m.league_code !== code) return false;
      const diff = Date.parse(m.commence_time) - nowMs;
      return diff >= -15 * 60_000 && diff <= 3 * 3600_000;
    });
    return (hasImminent ? 60 : 240) * 60_000;
  };

  const leaguesToFetch = activeLeagues.filter((lg) => {
    if (force) return true;
    const cachedAt = db.oddsLeagueCache?.[lg.code] || 0;
    return cachedAt + leagueEffectiveTtlMs(lg.code) <= nowMs;
  });

  if (!leaguesToFetch.length) {
    return {
      source: 'the_odds_api',
      status: 'cached',
      matches_updated: 0,
      requests_remaining: db.syncMeta.odds_requests_remaining,
      requests_used: db.syncMeta.odds_requests_used,
      message: 'Quote servite dalla cache (refresh ogni 4h, 60 min nel pre-match).',
    };
  }

  const commenceTimeTo = new Date(nowMs + 5 * 24 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  let matchesUpdated = 0;
  let snapshotsAdded = 0;
  let reqRemaining: number | null = null;
  let reqUsed: number | null = null;
  const errors: string[] = [];
  const exhaustedSlots = new Set<number>();

  for (const lg of leaguesToFetch) {
    if (!isPersonal && candidates.every((c) => c.slot !== null && exhaustedSlots.has(c.slot))) {
      errors.push(`${lg.name}: tutte le chiavi The Odds API del gruppo hanno esaurito i crediti`);
      continue;
    }
    try {
      const { resp, reqRemaining: rem, reqUsed: used } = await fetchOddsApiWithFailoverBrowser(
        db,
        (key) =>
          `https://api.the-odds-api.com/v4/sports/${lg.odds_sport}/odds/?apiKey=${encodeURIComponent(
            key
          )}&regions=eu&markets=h2h,totals&oddsFormat=decimal&commenceTimeTo=${encodeURIComponent(commenceTimeTo)}`,
        candidates,
        exhaustedSlots,
        isPersonal
      );
      if (rem !== null) reqRemaining = rem;
      if (used !== null) reqUsed = used;
      if (!resp || !resp.ok) {
        errors.push(`${lg.name}: HTTP ${resp ? resp.status : 'N/A'}`);
        continue;
      }
      db.oddsLeagueCache[lg.code] = nowMs;
      const events: any[] = await resp.json();
      for (const ev of events.slice(0, 10)) {
        const extId = `oddsapi_${ev.id}`;
        let match = db.matches.find((m) => m.external_id === extId);
        if (!match) {
          match = {
            id: db.nextId++,
            external_id: extId,
            league_code: lg.code,
            league_name: lg.name,
            home_team: ev.home_team || '',
            away_team: ev.away_team || '',
            commence_time: ev.commence_time,
            status: Date.parse(ev.commence_time) > now.getTime() ? 'SCHEDULED' : 'LIVE',
            home_score: null,
            away_score: null,
            is_demo: false,
          };
          db.matches.push(match);
        } else {
          match.commence_time = ev.commence_time;
          match.is_demo = false;
        }
        matchesUpdated += 1;

        for (const bm of (ev.bookmakers || []).slice(0, 8)) {
          const bmTitle = bm.title || bm.key || 'Bookmaker';
          for (const mkt of bm.markets || []) {
            if (mkt.key === 'h2h') {
              for (const out of mkt.outcomes || []) {
                const sel =
                  out.name === match.home_team
                    ? '1'
                    : out.name === match.away_team
                    ? '2'
                    : 'X';
                if (out.price > 1) {
                  db.snapshots.push({
                    match_id: match.id,
                    bookmaker: bmTitle,
                    market: '1X2',
                    selection: sel,
                    odds: round(Number(out.price), 2),
                    captured_at: now.toISOString(),
                  });
                  snapshotsAdded += 1;
                }
              }
            } else if (mkt.key === 'totals') {
              for (const out of mkt.outcomes || []) {
                if (Math.abs(Number(out.point || 0) - 2.5) < 0.01 && out.price > 1) {
                  const sel = String(out.name || '').toLowerCase().startsWith('over')
                    ? 'Over 2.5'
                    : 'Under 2.5';
                  db.snapshots.push({
                    match_id: match.id,
                    bookmaker: bmTitle,
                    market: 'OU25',
                    selection: sel,
                    odds: round(Number(out.price), 2),
                    captured_at: now.toISOString(),
                  });
                  snapshotsAdded += 1;
                }
              }
            }
          }
        }
      }
    } catch (err: any) {
      errors.push(`${lg.name}: ${err.message || 'errore rete'}`);
    }
  }

  // Rimuovi partite demo se ora abbiamo partite reali
  if (matchesUpdated > 0) {
    const liveIds = new Set(db.matches.filter((m) => !m.is_demo).map((m) => m.id));
    db.matches = db.matches.filter((m) => !m.is_demo);
    db.snapshots = db.snapshots.filter((s) => liveIds.has(s.match_id));
  }

  db.syncMeta.odds_last_sync = now.toISOString();
  db.syncMeta.odds_next_sync = new Date(now.getTime() + 240 * 60_000).toISOString();
  db.syncMeta.odds_requests_remaining = reqRemaining;
  db.syncMeta.odds_requests_used = reqUsed;
  saveDb(db);

  return {
    source: 'the_odds_api',
    status: 'synced',
    matches_updated: matchesUpdated,
    snapshots_added: snapshotsAdded,
    requests_remaining: reqRemaining,
    requests_used: reqUsed,
    errors,
  };
}

async function syncStatsFromBrowser(db: BrowserDb): Promise<any> {
  const fdKey = db.settings.football_data_api_key.trim();
  const apifKey = db.settings.api_football_key.trim();
  if (!fdKey && !apifKey) {
    return {
      source: 'demo',
      status: 'no_api_key',
      message: 'Nessuna chiave statistiche configurata.',
    };
  }
  const now = new Date();
  let teamsUpdated = 0;
  const errors: string[] = [];

  if (apifKey) {
    const seasonYear = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    for (const lg of LEAGUES) {
      if (lg.code === 'CL' || lg.code === 'EL') continue;
      try {
        const resp = await fetch(
          `https://v3.football.api-sports.io/standings?league=${lg.apif_id}&season=${seasonYear}`,
          { headers: { 'x-apisports-key': apifKey } }
        );
        if (!resp.ok) {
          errors.push(`${lg.name}: HTTP ${resp.status}`);
          continue;
        }
        const data = await resp.json();
        const entries: any[] = data?.response?.[0]?.league?.standings?.[0] || [];
        for (const row of entries) {
          const tname = row?.team?.name;
          if (!tname) continue;
          const idx = db.teamStats.findIndex(
            (t) => t.league_code === lg.code && t.team_name.toLowerCase() === tname.toLowerCase()
          );
          const statObj: TeamStatRow = {
            league_code: lg.code,
            team_name: tname,
            played_home: Number(row?.home?.played || 0),
            played_away: Number(row?.away?.played || 0),
            goals_for_home: Number(row?.home?.goals?.for || 0),
            goals_against_home: Number(row?.home?.goals?.against || 0),
            goals_for_away: Number(row?.away?.goals?.for || 0),
            goals_against_away: Number(row?.away?.goals?.against || 0),
            points: Number(row?.points || 0),
            form: String(row?.form || '').slice(0, 5),
          };
          if (idx >= 0) db.teamStats[idx] = statObj;
          else db.teamStats.push(statObj);
          teamsUpdated += 1;
        }
      } catch (err: any) {
        errors.push(`${lg.name}: ${err.message}`);
      }
    }
  } else if (fdKey) {
    for (const lg of LEAGUES) {
      if (lg.code === 'CL' || lg.code === 'EL') continue;
      try {
        const resp = await fetch(`https://api.football-data.org/v4/competitions/${lg.fd_code}/standings`, {
          headers: { 'X-Auth-Token': fdKey },
        });
        if (!resp.ok) {
          errors.push(`${lg.name}: HTTP ${resp.status}`);
          continue;
        }
        const data = await resp.json();
        const standings: any[] = data?.standings || [];
        const total = standings.find((s) => s.type === 'TOTAL')?.table || [];
        const home = new Map<string, any>(
          (standings.find((s) => s.type === 'HOME')?.table || []).map((r: any) => [
            r.team?.shortName || r.team?.name,
            r,
          ])
        );
        const away = new Map<string, any>(
          (standings.find((s) => s.type === 'AWAY')?.table || []).map((r: any) => [
            r.team?.shortName || r.team?.name,
            r,
          ])
        );
        for (const tot of total) {
          const tname = tot.team?.shortName || tot.team?.name;
          if (!tname) continue;
          const h = home.get(tname) || {};
          const a = away.get(tname) || {};
          const ph = Number(h.playedGames ?? Math.max(1, Math.floor((tot.playedGames || 0) / 2)));
          const pa = Number(a.playedGames ?? Math.max(0, (tot.playedGames || 0) - ph));
          const gfh = Number(h.goalsFor ?? Math.floor((tot.goalsFor || 0) / 2));
          const gah = Number(h.goalsAgainst ?? Math.floor((tot.goalsAgainst || 0) / 2));
          const statObj: TeamStatRow = {
            league_code: lg.code,
            team_name: tname,
            played_home: ph,
            played_away: pa,
            goals_for_home: gfh,
            goals_against_home: gah,
            goals_for_away: Number(a.goalsFor ?? Math.max(0, (tot.goalsFor || 0) - gfh)),
            goals_against_away: Number(a.goalsAgainst ?? Math.max(0, (tot.goalsAgainst || 0) - gah)),
            points: Number(tot.points || 0),
            form: String(tot.form || '').replace(/,/g, '').slice(0, 5),
          };
          const idx = db.teamStats.findIndex(
            (t) => t.league_code === lg.code && t.team_name.toLowerCase() === tname.toLowerCase()
          );
          if (idx >= 0) db.teamStats[idx] = statObj;
          else db.teamStats.push(statObj);
          teamsUpdated += 1;
        }
      } catch {
        errors.push(
          `${lg.name}: Football-Data.org blocca le richieste dirette da browser (CORS); in modalità GitHub Pages usa API-Football Key.`
        );
        break;
      }
    }
  }

  db.syncMeta.stats_last_sync = now.toISOString();
  saveDb(db);
  return { source: apifKey ? 'api-football' : 'football-data.org', teams_updated: teamsUpdated, errors };
}

function regexParseSlipText(text: string) {
  const raw = text.trim();
  const matchRe = raw.match(/([A-Za-zÀ-ÿ0-9.\s]{2,30})\s*(?:-|vs\.?|v\.?)\s*([A-Za-zÀ-ÿ0-9.\s]{2,30})/i);
  let match_label = raw.split('\n')[0].slice(0, 80);
  if (matchRe) {
    const h = matchRe[1].trim().replace(/^[,;:\-\s]+|[,;:\-\s]+$/g, '');
    let a = matchRe[2].split(/[,;\n|@]/)[0].trim();
    a = a
      .split(/\b(over|under|gol|nogol|quota|stake|su|snai|sisal|bet365|eurobet|lottomatica|1x2)\b/i)[0]
      .trim();
    match_label = `${h} - ${a}`;
  }

  let bookmaker = 'Snai';
  for (const bm of ['Snai', 'Sisal', 'Bet365', 'Eurobet', 'Lottomatica', 'GoldBet', 'Betflag', 'Planetwin365']) {
    if (new RegExp(`\\b${bm}\\b`, 'i').test(raw)) {
      bookmaker = bm;
      break;
    }
  }

  const low = raw.toLowerCase();
  let market = '1X2';
  let selection = '1';
  if (low.includes('over 2.5') || low.includes('over 2,5') || low.includes('o2.5')) {
    market = 'OU25';
    selection = 'Over 2.5';
  } else if (low.includes('under 2.5') || low.includes('under 2,5') || low.includes('u2.5')) {
    market = 'OU25';
    selection = 'Under 2.5';
  } else if (low.includes('nogol') || low.includes('no gol') || /\bng\b/.test(low)) {
    market = 'BTTS';
    selection = 'NoGol';
  } else if (/\b(gol|gg|btts)\b/.test(low)) {
    market = 'BTTS';
    selection = 'Gol';
  } else if (/\b(1x|x2|12)\b/.test(low)) {
    market = 'Doppia Chance';
    selection = low.match(/\b(1x|x2|12)\b/)![1].toUpperCase();
  } else {
    const m1 = raw.match(/(?:esito|segno|giocata|,)\s*(1|X|2)\b/i);
    if (m1) selection = m1[1].toUpperCase();
  }

  let odds = 1.9;
  const mOdds = raw.match(/(?:quota|@|a)\s*(\d+[.,]\d+)/i);
  if (mOdds) {
    odds = parseFloat(mOdds[1].replace(',', '.'));
  } else {
    const decs = raw.match(/\b(\d+[.,]\d{2})\b/g) || [];
    for (const dStr of decs) {
      const d = parseFloat(dStr.replace(',', '.'));
      if (d >= 1.05 && d <= 30 && Math.abs(d - 2.5) > 0.001) {
        odds = d;
        break;
      }
    }
  }

  let stake = 10;
  const mStake =
    raw.match(/(?:stake|puntata|importo|euro|€|unita|unità)\s*[:=]?\s*(\d+(?:[.,]\d+)?)/i) ||
    raw.match(/(\d+(?:[.,]\d+)?)\s*(?:€|euro|u\b|unità)/i);
  if (mStake) stake = parseFloat(mStake[1].replace(',', '.'));

  let league_name = 'Serie A';
  for (const lg of ['Serie A', 'Premier League', 'La Liga', 'Bundesliga', 'Champions League', 'Europa League', 'Serie B']) {
    if (low.includes(lg.toLowerCase())) {
      league_name = lg;
      break;
    }
  }

  return {
    match_label,
    league_name,
    market,
    selection,
    odds: round(odds, 2),
    stake: round(stake, 2),
    bookmaker,
    notes: 'Estratto da testo (verifica e conferma prima di salvare)',
  };
}

function getAuthUser(db: BrowserDb, token: string | null): StoredUser {
  if (!token) throw new ApiError(401, 'Autenticazione richiesta. Effettua il login.');
  const match = token.match(/^local_user_(\d+)$/);
  if (!match) throw new ApiError(401, 'Sessione non valida. Effettua nuovamente il login.');
  const user = db.users.find((u) => u.id === Number(match[1]));
  if (!user) throw new ApiError(401, 'Utente non trovato.');
  return user;
}

function stripUser(u: StoredUser): User {
  return {
    id: u.id,
    username: u.username,
    is_admin: u.is_admin,
    avatar_color: u.avatar_color,
    favorite_bookmaker: u.favorite_bookmaker,
    has_security_question: Boolean((u.security_question || '').trim() && (u.security_answer_hash || '').trim()),
    created_at: u.created_at,
  };
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Errore lettura file immagine.'));
    reader.readAsDataURL(file);
  });
}

export async function handleLocalApi<T = any>(
  rawPath: string,
  options: RequestInit = {},
  token: string | null
): Promise<T> {
  const db = loadDb();
  const method = (options.method || 'GET').toUpperCase();
  const url = new URL(rawPath, 'https://calciolab.local');
  const path = url.pathname;
  const qp = url.searchParams;

  const readBody = (): any => {
    if (!options.body || options.body instanceof FormData) return {};
    return JSON.parse(String(options.body));
  };

  // ==================== AUTH ====================
  if (path === '/api/auth/bootstrap-status' && method === 'GET') {
    const has_users = db.users.length > 0;
    return { has_users, requires_invite: has_users } as T;
  }

  if (path === '/api/auth/register' && method === 'POST') {
    const body = readBody();
    const uname = String(body.username || '').trim();
    const pwd = String(body.password || '');
    if (uname.length < 2) throw new ApiError(400, 'Il nome utente deve contenere almeno 2 caratteri.');
    if (pwd.length < 6) throw new ApiError(400, 'La password deve contenere almeno 6 caratteri.');
    if (db.users.some((u) => u.username.toLowerCase() === uname.toLowerCase())) {
      throw new ApiError(400, 'Esiste già un account con questo nome utente.');
    }

    const isFirst = db.users.length === 0;
    let invite: InviteCode | undefined;
    if (!isFirst) {
      const code = String(body.invite_code || '').trim().toUpperCase();
      if (!code) throw new ApiError(400, 'Codice invito obbligatorio.');
      invite = db.invites.find((i) => i.code === code);
      if (!invite || !invite.is_active) {
        throw new ApiError(400, 'Codice invito non valido o disattivato.');
      }
      if (invite.uses_count >= invite.max_uses) {
        throw new ApiError(400, 'Questo codice invito ha raggiunto il numero massimo di utilizzi.');
      }
      if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
        throw new ApiError(400, 'Codice invito scaduto.');
      }
    }

    const secQ = String(body.security_question || '').trim();
    const secA = String(body.security_answer || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (secQ && secA.length < 2) {
      throw new ApiError(400, 'Se imposti una domanda di recupero, inserisci una risposta di almeno 2 caratteri.');
    }
    if (secA && secQ.length < 3) {
      throw new ApiError(400, 'Inserisci una domanda di recupero valida (almeno 3 caratteri).');
    }

    const newUser: StoredUser = {
      id: db.nextId++,
      username: uname,
      password_hash: await hashPassword(pwd),
      is_admin: isFirst,
      avatar_color: AVATAR_COLORS[db.users.length % AVATAR_COLORS.length],
      favorite_bookmaker: String(body.favorite_bookmaker || 'Snai').trim() || 'Snai',
      security_question: secQ && secA ? secQ : '',
      security_answer_hash: secQ && secA ? await hashPassword(secA) : '',
      created_at: new Date().toISOString(),
    };
    db.users.push(newUser);
    if (invite) invite.uses_count += 1;
    saveDb(db);
    return { access_token: `local_user_${newUser.id}`, token_type: 'bearer', user: stripUser(newUser) } as T;
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const body = readBody();
    const uname = String(body.username || '').trim().toLowerCase();
    const pwd = String(body.password || '');
    const user = db.users.find((u) => u.username.toLowerCase() === uname);
    const pwdHash = await hashPassword(pwd);
    if (!user || user.password_hash !== pwdHash) {
      throw new ApiError(401, 'Nome utente o password non corretti.');
    }
    return { access_token: `local_user_${user.id}`, token_type: 'bearer', user: stripUser(user) } as T;
  }

  if (path === '/api/auth/recovery-question' && method === 'GET') {
    const uname = String(qp.get('username') || '').trim().toLowerCase();
    const user = db.users.find((u) => u.username.toLowerCase() === uname);
    if (!user) {
      return { found: false, has_security_question: false, question: null } as T;
    }
    const hasQ = Boolean((user.security_question || '').trim() && (user.security_answer_hash || '').trim());
    return {
      found: true,
      has_security_question: hasQ,
      question: hasQ ? user.security_question || null : null,
    } as T;
  }

  if (path === '/api/auth/password-reset' && method === 'POST') {
    const body = readBody();
    const uname = String(body.username || '').trim().toLowerCase();
    const newPwd = String(body.new_password || '');
    const resetCode = String(body.reset_code || '').trim().toUpperCase();
    const secAnswer = String(body.security_answer || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (newPwd.length < 6) {
      throw new ApiError(400, 'La nuova password deve contenere almeno 6 caratteri.');
    }
    if (!resetCode && !secAnswer) {
      throw new ApiError(
        400,
        "Inserisci il codice di reset fornito dall'amministratore oppure la risposta alla domanda di recupero."
      );
    }
    const user = db.users.find((u) => u.username.toLowerCase() === uname);
    if (!user) {
      throw new ApiError(400, 'Account non trovato o credenziali di recupero non valide.');
    }
    if (!db.resetCodes) db.resetCodes = [];
    if (resetCode) {
      const row = db.resetCodes.find((r) => r.user_id === user.id && r.code === resetCode && !r.used_at);
      if (!row) {
        throw new ApiError(400, 'Codice di reset non valido o già utilizzato.');
      }
      if (Date.parse(row.expires_at) < Date.now()) {
        throw new ApiError(400, "Codice di reset scaduto. Chiedi un nuovo codice all'amministratore.");
      }
      const nowIso = new Date().toISOString();
      for (const r of db.resetCodes) {
        if (r.user_id === user.id && !r.used_at) r.used_at = nowIso;
      }
    } else {
      if (!user.security_question || !user.security_answer_hash) {
        throw new ApiError(
          400,
          "Questo account non ha una domanda di recupero impostata. Chiedi un codice di reset all'amministratore."
        );
      }
      const ansHash = await hashPassword(secAnswer);
      if (user.security_answer_hash !== ansHash) {
        throw new ApiError(400, 'Risposta alla domanda di recupero non corretta.');
      }
    }
    user.password_hash = await hashPassword(newPwd);
    saveDb(db);
    return { access_token: `local_user_${user.id}`, token_type: 'bearer', user: stripUser(user) } as T;
  }

  // Tutti gli altri endpoint richiedono autenticazione
  const currentUser = getAuthUser(db, token);

  if (path === '/api/auth/change-password' && method === 'POST') {
    const body = readBody();
    const curPwd = String(body.current_password || '');
    const newPwd = String(body.new_password || '');
    if (newPwd.length < 6) {
      throw new ApiError(400, 'La nuova password deve contenere almeno 6 caratteri.');
    }
    if (currentUser.password_hash !== (await hashPassword(curPwd))) {
      throw new ApiError(400, 'La password attuale non è corretta.');
    }
    if (curPwd === newPwd) {
      throw new ApiError(400, 'La nuova password deve essere diversa da quella attuale.');
    }
    currentUser.password_hash = await hashPassword(newPwd);
    saveDb(db);
    return { ok: true, message: 'Password aggiornata con successo.' } as T;
  }

  if (path === '/api/auth/security-question' && method === 'PUT') {
    const body = readBody();
    const curPwd = String(body.current_password || '');
    const secQ = String(body.security_question || '').trim();
    const secA = String(body.security_answer || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (currentUser.password_hash !== (await hashPassword(curPwd))) {
      throw new ApiError(400, 'La password attuale non è corretta.');
    }
    if (secQ.length < 3 || secA.length < 2) {
      throw new ApiError(400, 'Inserisci una domanda (min. 3 caratteri) e una risposta (min. 2 caratteri) valide.');
    }
    currentUser.security_question = secQ;
    currentUser.security_answer_hash = await hashPassword(secA);
    saveDb(db);
    return stripUser(currentUser) as T;
  }

  if (path === '/api/auth/me' && method === 'GET') {
    return stripUser(currentUser) as T;
  }

  if (path === '/api/auth/members' && method === 'GET') {
    return db.users.map(stripUser) as T;
  }

  const resetCodeMatch = path.match(/^\/api\/auth\/members\/(\d+)\/reset-code$/);
  if (resetCodeMatch && method === 'POST') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const targetId = Number(resetCodeMatch[1]);
    const target = db.users.find((u) => u.id === targetId);
    if (!target) throw new ApiError(404, 'Utente non trovato.');
    if (!db.resetCodes) db.resetCodes = [];
    const nowIso = new Date().toISOString();
    for (const r of db.resetCodes) {
      if (r.user_id === target.id && !r.used_at) r.used_at = nowIso;
    }
    const rand = Math.random().toString(16).slice(2, 8).toUpperCase().padEnd(6, '0');
    const row: StoredResetCode = {
      id: db.nextId++,
      user_id: target.id,
      code: `RST-${rand}`,
      created_by_id: currentUser.id,
      expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
      used_at: null,
      created_at: nowIso,
    };
    db.resetCodes.push(row);
    saveDb(db);
    return {
      id: row.id,
      user_id: target.id,
      username: target.username,
      code: row.code,
      expires_at: row.expires_at,
      created_at: row.created_at,
    } as T;
  }

  const deleteMemberMatch = path.match(/^\/api\/auth\/members\/(\d+)$/);
  if (deleteMemberMatch && method === 'DELETE') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const targetId = Number(deleteMemberMatch[1]);
    const target = db.users.find((u) => u.id === targetId);
    if (!target) throw new ApiError(404, 'Utente non trovato.');
    if (target.id === currentUser.id) {
      throw new ApiError(400, 'Non puoi eliminare il tuo stesso account amministratore.');
    }
    if (target.is_admin && db.users.filter((u) => u.is_admin).length <= 1) {
      throw new ApiError(400, "Impossibile eliminare l'unico amministratore del gruppo.");
    }
    const deletedUsername = target.username;
    const deletedBetIds = new Set(db.bets.filter((b) => b.user_id === targetId).map((b) => b.id));
    db.bets = db.bets.filter((b) => b.user_id !== targetId);
    db.comments = db.comments.filter((c) => c.user_id !== targetId && !deletedBetIds.has(c.bet_id));
    db.reactions = db.reactions.filter((r) => r.user_id !== targetId && !deletedBetIds.has(r.bet_id));
    if (db.resetCodes) {
      db.resetCodes = db.resetCodes.filter((r) => r.user_id !== targetId);
    }
    db.users = db.users.filter((u) => u.id !== targetId);
    saveDb(db);
    return { ok: true, deleted_user_id: targetId, deleted_username: deletedUsername } as T;
  }

  if (path === '/api/auth/invites' && method === 'GET') {
    return [...db.invites].reverse() as T;
  }

  if (path === '/api/auth/invites' && method === 'POST') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const body = readBody();
    const rand = Math.random().toString(16).slice(2, 8).toUpperCase();
    const inv: InviteCode = {
      id: db.nextId++,
      code: `CLAB-${rand}`,
      max_uses: Number(body.max_uses || 5),
      uses_count: 0,
      is_active: true,
      expires_at: body.expires_days
        ? new Date(Date.now() + Number(body.expires_days) * 86400_000).toISOString()
        : null,
      created_at: new Date().toISOString(),
    };
    db.invites.push(inv);
    saveDb(db);
    return inv as T;
  }

  // ==================== MATCHES & BACKTEST ====================
  if (path === '/api/matches' && method === 'GET') {
    const league = qp.get('league');
    const onlyVb = qp.get('only_value_bets') === 'true';
    const includePlayed = qp.get('include_played') === 'true';
    const minEdge = Number(qp.get('min_edge_pct') || 2.0);

    let list = [...db.matches];
    if (league && league !== 'ALL') list = list.filter((m) => m.league_code === league);

    const nowMs = Date.now();
    const upcoming = list
      .filter((m) => !isMatchPlayedOrStarted(m, nowMs))
      .sort((a, b) => a.commence_time.localeCompare(b.commence_time));
    const played = list
      .filter((m) => isMatchPlayedOrStarted(m, nowMs))
      .sort((a, b) => b.commence_time.localeCompare(a.commence_time));

    const selected = includePlayed ? [...upcoming, ...played] : upcoming;
    let results = selected.map((m) => buildMatchAnalysis(db, m, minEdge));
    if (onlyVb) results = results.filter((a) => a.value_bets.length > 0);
    return {
      matches: results,
      played_count: played.length,
      upcoming_count: upcoming.length,
      sync_status: getSyncStatus(db, currentUser),
    } as T;
  }

  if (path === '/api/matches/sync' && method === 'POST') {
    const force = qp.get('force') === 'true';
    const leagueCode = qp.get('league');
    const odds = await syncOddsFromBrowser(db, currentUser, { force, leagueCode });
    const stats = await syncStatsFromBrowser(db);
    return { odds, stats, new_value_bet_alerts: 0, sync_status: getSyncStatus(db, currentUser) } as T;
  }

  if (path === '/api/matches/movements/all' && method === 'GET') {
    const minAbs = Number(qp.get('min_abs_pct') || 3.0);
    const dir = qp.get('direction');
    const includePlayed = qp.get('include_played') === 'true';
    const nowMs = Date.now();
    const playedCount = db.matches.filter((m) => isMatchPlayedOrStarted(m, nowMs)).length;
    const pool = includePlayed ? db.matches : db.matches.filter((m) => !isMatchPlayedOrStarted(m, nowMs));
    const allMoves: OddsMovement[] = [];
    for (const m of pool) {
      const a = buildMatchAnalysis(db, m);
      for (const mv of a.movements) {
        if (Math.abs(mv.pct_change) < minAbs) continue;
        if (dir && mv.direction !== dir) continue;
        allMoves.push({ ...mv, status: a.status });
      }
    }
    allMoves.sort((a, b) => Math.abs(b.pct_change) - Math.abs(a.pct_change));
    return { movements: allMoves, played_count: playedCount } as T;
  }

  if (path === '/api/matches/backtest/options' && method === 'GET') {
    const hist = getHistoricalMatches();
    const seasons = Array.from(new Set(hist.map((h) => h.season))).sort();
    const lgMap = new Map<string, string>();
    for (const h of hist) lgMap.set(h.league_code, h.league_name);
    return {
      total_historical_matches: hist.length,
      seasons,
      leagues: Array.from(lgMap.entries()).map(([code, name]) => ({ code, name })),
    } as T;
  }

  if (path === '/api/matches/backtest' && method === 'POST') {
    const body = readBody();
    let rows = getHistoricalMatches();
    if (body.league_code && body.league_code !== 'ALL') {
      rows = rows.filter((r) => r.league_code === body.league_code);
    }
    if (body.season && body.season !== 'ALL') {
      rows = rows.filter((r) => r.season === body.season);
    }
    return runPoissonBacktest(
      rows,
      Number(body.min_edge_pct ?? 3.0),
      String(body.market || 'ALL'),
      Number(body.min_history_matches ?? 4)
    ) as T;
  }

  const bttsSyncMatch = path.match(/^\/api\/matches\/(\d+)\/sync-btts$/);
  if (bttsSyncMatch && method === 'POST') {
    const matchId = Number(bttsSyncMatch[1]);
    const force = qp.get('force') === 'true';
    const match = db.matches.find((m) => m.id === matchId);
    if (!match) throw new ApiError(404, 'Partita non trovata.');
    const bttsSync = await syncBttsForMatchesBrowser(db, [match], currentUser, force, 360);
    return {
      btts_sync: bttsSync,
      match: buildMatchAnalysis(db, match, 1.0),
      sync_status: getSyncStatus(db, currentUser),
    } as T;
  }

  // ==================== BETS ====================
  if (path === '/api/bets' && method === 'GET') {
    const st = qp.get('status');
    let list = db.bets.filter((b) => b.user_id === currentUser.id);
    if (st && st !== 'ALL') list = list.filter((b) => b.status === st.toUpperCase());
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { bets: list } as T;
  }

  if (path === '/api/bets/stats/me' && method === 'GET') {
    const myBets = db.bets.filter((b) => b.user_id === currentUser.id);
    return computeUserStats(myBets) as T;
  }

  if (path === '/api/bets/auto-settle' && method === 'POST') {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const pendingBets = db.bets.filter((b) => b.user_id === currentUser.id && b.status === 'PENDING');
    if (!pendingBets.length) {
      return {
        checked_count: 0,
        settled_count: 0,
        pending_remaining: 0,
        sources_used: [],
        settled_bets: [],
        unmatched: [],
        message: 'Non ci sono giocate in attesa (PENDING) da verificare.',
      } as AutoSettleResponse as T;
    }

    const normTeam = (name: string): string => {
      const aliases: Record<string, string> = {
        'inter milan': 'inter',
        'fc internazionale': 'inter',
        internazionale: 'inter',
        'ac milan': 'milan',
        'as roma': 'roma',
        'ss lazio': 'lazio',
        'ssc napoli': 'napoli',
        'bayern monaco': 'bayern munich',
        'fc bayern munchen': 'bayern munich',
        'bayer 04 leverkusen': 'bayer leverkusen',
        'eintracht francoforte': 'eintracht frankfurt',
        'rb lipsia': 'rb leipzig',
        stoccarda: 'stuttgart',
        'borussia dortmund': 'dortmund',
        'man city': 'manchester city',
        'man utd': 'manchester united',
        'man united': 'manchester united',
        'tottenham hotspur': 'tottenham',
        'newcastle united': 'newcastle',
        barcellona: 'barcelona',
        'atletico de madrid': 'atletico madrid',
      };
      const clean = (name || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (aliases[clean]) return aliases[clean];
      const noise = new Set(['fc', 'cf', 'ac', 'as', 'ss', 'sc', 'us', 'uc', 'bc', 'cfc', 'ssc', 'acf', 'calcio', 'club']);
      const reduced = clean
        .split(' ')
        .filter((t) => t && !noise.has(t))
        .join(' ') || clean;
      return aliases[reduced] || reduced;
    };

    const teamsMatchBrowser = (a: string, b: string): boolean => {
      const na = normTeam(a);
      const nb = normTeam(b);
      if (!na || !nb) return false;
      if (na === nb) return true;
      if ((na.length >= 4 && nb.includes(na)) || (nb.length >= 4 && na.includes(nb))) return true;
      const ta = new Set(na.split(' '));
      const tb = new Set(nb.split(' '));
      const inter = [...ta].filter((x) => tb.has(x));
      if (!inter.length) return false;
      if (ta.size >= 2 && tb.size >= 2 && inter.length === 1 && ['manchester', 'real', 'atletico', 'borussia'].includes(inter[0])) {
        return false;
      }
      return inter.length / Math.min(ta.size, tb.size) >= 0.75 && inter.some((x) => x.length >= 4);
    };

    const evalSingle = (marketRaw: string, selRaw: string, hg: number, ag: number): 'WON' | 'LOST' | 'VOID' | null => {
      const mkt = (marketRaw || '').trim().toLowerCase();
      const sel = (selRaw || '').trim().toLowerCase().replace(',', '.').replace(/\s+/g, ' ');
      const total = hg + ag;
      const exactM = sel.match(/^(\d+)\s*[-:]\s*(\d+)$/);
      if (exactM) return hg === Number(exactM[1]) && ag === Number(exactM[2]) ? 'WON' : 'LOST';
      if (mkt.includes('dnb') || mkt.includes('draw no bet') || sel.startsWith('dnb')) {
        const tok = sel.replace('dnb', '').trim();
        if (['1', 'casa', 'home'].includes(tok)) return hg > ag ? 'WON' : hg === ag ? 'VOID' : 'LOST';
        if (['2', 'trasferta', 'away'].includes(tok)) return ag > hg ? 'WON' : hg === ag ? 'VOID' : 'LOST';
      }
      const ouM = sel.match(/\b(over|under|o|u)\s*(\d+(?:\.\d+)?)\b/);
      if (ouM && (ouM[1] === 'over' || ouM[1] === 'under' || mkt.includes('ou') || mkt.includes('over') || mkt.includes('under'))) {
        const line = Number(ouM[2]);
        if (ouM[1] === 'over' || ouM[1] === 'o') return total > line ? 'WON' : total === line ? 'VOID' : 'LOST';
        return total < line ? 'WON' : total === line ? 'VOID' : 'LOST';
      }
      if (['gol', 'goal', 'gg', 'btts yes', 'si', 'sì', 'yes'].includes(sel)) return hg > 0 && ag > 0 ? 'WON' : 'LOST';
      if (['nogol', 'no gol', 'no goal', 'nogoal', 'ng', 'btts no', 'no'].includes(sel)) return hg === 0 || ag === 0 ? 'WON' : 'LOST';
      const dc = sel.replace(/\s+/g, '').toUpperCase();
      if (dc === '1X' || dc === 'X1') return hg >= ag ? 'WON' : 'LOST';
      if (dc === 'X2' || dc === '2X') return ag >= hg ? 'WON' : 'LOST';
      if (dc === '12' || dc === '21') return hg !== ag ? 'WON' : 'LOST';
      if (dc === '1' || sel === 'casa' || sel === 'home') return hg > ag ? 'WON' : 'LOST';
      if (dc === 'X' || sel === 'pareggio' || sel === 'draw') return hg === ag ? 'WON' : 'LOST';
      if (dc === '2' || sel === 'trasferta' || sel === 'away') return ag > hg ? 'WON' : 'LOST';
      return null;
    };

    const evalOutcome = (market: string, selection: string, hg: number, ag: number): 'WON' | 'LOST' | 'VOID' | null => {
      const s = (selection || '').trim();
      if (!s) return null;
      if (s.includes('+') || s.includes('&')) {
        const parts = s.split(/[+&]/).map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          const subs = parts.map((p) => evalSingle(market, p, hg, ag));
          if (subs.some((x) => x === null)) return null;
          if (subs.some((x) => x === 'LOST')) return 'LOST';
          if (subs.every((x) => x === 'WON')) return 'WON';
          return 'VOID';
        }
      }
      return evalSingle(market, s, hg, ag);
    };

    const cutoffMs = now - 95 * 60_000;
    const eligible: Bet[] = [];
    const unmatched: AutoSettleResponse['unmatched'] = [];
    const leaguesNeeded = new Set<string>();
    let earliestMs = now - 7 * 86400_000;

    const leagueNameToCode: Record<string, string> = {
      'serie a': 'SA',
      'serie b': 'SB',
      'premier league': 'PL',
      'la liga': 'PD',
      bundesliga: 'BL1',
      'ligue 1': 'FL1',
      'champions league': 'CL',
      'europa league': 'EL',
      'conference league': 'ECL',
    };

    for (const b of pendingBets) {
      const m = b.match_id ? db.matches.find((x) => x.id === b.match_id) : undefined;
      const effCommence = b.commence_time || m?.commence_time || null;
      const alreadyScored = Boolean(m && m.home_score !== null && m.away_score !== null && m.status === 'FINISHED');
      if (effCommence && !alreadyScored && Date.parse(effCommence) > cutoffMs) {
        unmatched.push({ bet_id: b.id, match_label: b.match_label, reason: 'Partita non ancora terminata' });
        continue;
      }
      if (effCommence) {
        const ms = Date.parse(effCommence);
        if (Number.isFinite(ms) && ms < earliestMs) {
          earliestMs = Math.max(now - 21 * 86400_000, ms - 86400_000);
        }
      }
      eligible.push(b);
      const code = m?.league_code || leagueNameToCode[(b.league_name || '').trim().toLowerCase()];
      if (code) leaguesNeeded.add(code);
    }

    if (!eligible.length) {
      return {
        checked_count: 0,
        settled_count: 0,
        pending_remaining: pendingBets.length,
        sources_used: [],
        settled_bets: [],
        unmatched,
        message: `Tutte le ${pendingBets.length} giocate in attesa riguardano partite non ancora concluse.`,
      } as AutoSettleResponse as T;
    }

    if (!leaguesNeeded.size) {
      ['SA', 'SB', 'PL', 'PD', 'BL1', 'CL', 'EL'].forEach((c) => leaguesNeeded.add(c));
    }

    type RemoteScore = {
      external_id?: string;
      home_team: string;
      home_short: string;
      away_team: string;
      away_short: string;
      home_score: number;
      away_score: number;
      commence_ms: number | null;
      source: string;
    };
    const remoteResults: RemoteScore[] = [];
    const sourcesUsed: string[] = [];

    const espnMap: Record<string, string> = {
      SA: 'ita.1',
      SB: 'ita.2',
      PL: 'eng.1',
      PD: 'esp.1',
      BL1: 'ger.1',
      FL1: 'fra.1',
      CL: 'uefa.champions',
      EL: 'uefa.europa',
      ECL: 'uefa.europa.conf',
    };
    const fmtYmd = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
    const dateRange = `${fmtYmd(earliestMs)}-${fmtYmd(now + 86400_000)}`;

    // 1. ESPN Public Scoreboard (gratis, CORS-friendly)
    let espnFoundAny = false;
    for (const code of leaguesNeeded) {
      const slug = espnMap[code];
      if (!slug) continue;
      try {
        const resp = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard?dates=${dateRange}&limit=100`
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        for (const ev of data.events || []) {
          const comp = ev.competitions?.[0];
          const stType = comp?.status?.type;
          if (!stType?.completed) continue;
          const stName = String(stType.name || '').toUpperCase();
          if (stName.includes('POSTPONED') || stName.includes('CANCEL')) continue;
          const hc = (comp.competitors || []).find((c: any) => c.homeAway === 'home');
          const ac = (comp.competitors || []).find((c: any) => c.homeAway === 'away');
          if (!hc || !ac) continue;
          const hg = Number(hc.score);
          const ag = Number(ac.score);
          if (!Number.isFinite(hg) || !Number.isFinite(ag)) continue;
          remoteResults.push({
            home_team: hc.team?.displayName || '',
            home_short: hc.team?.shortDisplayName || hc.team?.displayName || '',
            away_team: ac.team?.displayName || '',
            away_short: ac.team?.shortDisplayName || ac.team?.displayName || '',
            home_score: hg,
            away_score: ag,
            commence_ms: ev.date ? Date.parse(ev.date) : null,
            source: 'ESPN',
          });
          espnFoundAny = true;
        }
      } catch {
        // ignore network/CORS error
      }
    }
    if (espnFoundAny) sourcesUsed.push('ESPN');

    // 2. The Odds API /scores se configurata e utile (con cooldown 60 min per lega)
    const { candidates: oddsCandidates, isPersonal: oddsIsPersonal } = resolveOddsCandidatesBrowser(db, currentUser);
    if (oddsCandidates.length && !remoteResults.length) {
      if (!db.oddsScoresCache) db.oddsScoresCache = {};
      const scoresNowMs = Date.now();
      let odFoundAny = false;
      const exhaustedSlots = new Set<number>();
      for (const lg of LEAGUES) {
        if (!leaguesNeeded.has(lg.code)) continue;
        if ((db.oddsScoresCache[lg.code] || 0) > scoresNowMs) continue;
        if (!oddsIsPersonal && oddsCandidates.every((c) => c.slot !== null && exhaustedSlots.has(c.slot))) break;
        try {
          const { resp } = await fetchOddsApiWithFailoverBrowser(
            db,
            (key) =>
              `https://api.the-odds-api.com/v4/sports/${lg.odds_sport}/scores/?apiKey=${encodeURIComponent(
                key
              )}&daysFrom=3`,
            oddsCandidates,
            exhaustedSlots,
            oddsIsPersonal
          );
          db.oddsScoresCache[lg.code] = scoresNowMs + 60 * 60_000;
          if (!resp || !resp.ok) continue;
          const events: any[] = await resp.json();
          for (const ev of events) {
            if (!ev.completed || !Array.isArray(ev.scores)) continue;
            let hg: number | null = null;
            let ag: number | null = null;
            for (const sc of ev.scores) {
              const v = Number(sc.score);
              if (!Number.isFinite(v)) continue;
              if (sc.name === ev.home_team) hg = v;
              else if (sc.name === ev.away_team) ag = v;
            }
            if (hg === null || ag === null) continue;
            remoteResults.push({
              external_id: `oddsapi_${ev.id}`,
              home_team: ev.home_team || '',
              home_short: ev.home_team || '',
              away_team: ev.away_team || '',
              away_short: ev.away_team || '',
              home_score: hg,
              away_score: ag,
              commence_ms: ev.commence_time ? Date.parse(ev.commence_time) : null,
              source: 'The Odds API',
            });
            odFoundAny = true;
          }
        } catch {
          // ignore
        }
      }
      if (exhaustedSlots.size > 0) saveDb(db);
      if (odFoundAny) sourcesUsed.push('The Odds API');
    }

    const findScore = (hName: string, aName: string, cIso: string | null, extId?: string): RemoteScore | null => {
      if (extId) {
        const exact = remoteResults.find((r) => r.external_id === extId);
        if (exact) return exact;
      }
      const cMs = cIso ? Date.parse(cIso) : null;
      let best: RemoteScore | null = null;
      let bestDiff = Infinity;
      for (const r of remoteResults) {
        const hOk = teamsMatchBrowser(hName, r.home_team) || teamsMatchBrowser(hName, r.home_short);
        const aOk = teamsMatchBrowser(aName, r.away_team) || teamsMatchBrowser(aName, r.away_short);
        if (!hOk || !aOk) continue;
        if (cMs && Number.isFinite(cMs) && r.commence_ms && Number.isFinite(r.commence_ms)) {
          const diffH = Math.abs(r.commence_ms - cMs) / 3600_000;
          if (diffH > 72) continue;
          if (diffH < bestDiff) {
            bestDiff = diffH;
            best = r;
          }
        } else if (!best) {
          best = r;
        }
      }
      return best;
    };

    const settledBets: AutoSettleResponse['settled_bets'] = [];
    for (const b of eligible) {
      const m = b.match_id ? db.matches.find((x) => x.id === b.match_id) : undefined;
      let hg: number | null = null;
      let ag: number | null = null;
      let src = '';

      if (m && m.home_score !== null && m.away_score !== null && m.status === 'FINISHED') {
        hg = m.home_score;
        ag = m.away_score;
        src = 'DB Calcio Lab';
      } else {
        let hName = m?.home_team || '';
        let aName = m?.away_team || '';
        if (!hName || !aName) {
          const parts = (b.match_label || '').split(/\s+(?:-|–|—|vs\.?)\s+/i);
          if (parts.length < 2) {
            unmatched.push({ bet_id: b.id, match_label: b.match_label, reason: 'Formato nome partita non riconoscibile' });
            continue;
          }
          hName = parts[0].trim();
          aName = parts[1].trim();
        }
        const found = findScore(hName, aName, b.commence_time || m?.commence_time || null, m?.external_id);
        if (!found) {
          unmatched.push({ bet_id: b.id, match_label: b.match_label, reason: 'Risultato finale non ancora disponibile' });
          continue;
        }
        hg = found.home_score;
        ag = found.away_score;
        src = found.source;
        if (m) {
          m.home_score = hg;
          m.away_score = ag;
          m.status = 'FINISHED';
        }
      }

      const outcome = evalOutcome(b.market, b.selection, hg, ag);
      if (!outcome) {
        unmatched.push({
          bet_id: b.id,
          match_label: b.match_label,
          reason: `Risultato ${hg}-${ag} trovato, ma '${b.market} ${b.selection}' richiede conferma manuale`,
        });
        continue;
      }

      b.status = outcome;
      b.profit = computeBetProfit(outcome, b.odds, b.stake);
      b.settled_at = nowIso;
      const tag = `[Esito auto: ${hg}-${ag} • ${src}]`;
      if (!b.notes) b.notes = tag;
      else if (!b.notes.includes('[Esito auto:')) b.notes = `${b.notes} ${tag}`.slice(0, 500);

      settledBets.push({
        bet_id: b.id,
        match_label: b.match_label,
        score: `${hg}-${ag}`,
        market: b.market,
        selection: b.selection,
        status: outcome,
        profit: b.profit,
        source: src,
      });
    }

    if (settledBets.length) saveDb(db);

    const wonC = settledBets.filter((s) => s.status === 'WON').length;
    const lostC = settledBets.filter((s) => s.status === 'LOST').length;
    const voidC = settledBets.filter((s) => s.status === 'VOID').length;
    const msg = settledBets.length
      ? `Aggiornate automaticamente ${settledBets.length} giocate (${[
          wonC ? `${wonC} ${wonC === 1 ? 'vinta' : 'vinte'}` : '',
          lostC ? `${lostC} ${lostC === 1 ? 'persa' : 'perse'}` : '',
          voidC ? `${voidC} ${voidC === 1 ? 'rimborsata' : 'rimborsate'}` : '',
        ]
          .filter(Boolean)
          .join(', ')})${sourcesUsed.length ? ` • Fonti: ${sourcesUsed.join(', ')}` : ''}.`
      : `Verificate ${eligible.length} giocate: nessun nuovo risultato finale disponibile al momento.`;

    return {
      checked_count: eligible.length,
      settled_count: settledBets.length,
      pending_remaining: pendingBets.length - settledBets.length,
      sources_used: sourcesUsed,
      settled_bets: settledBets,
      unmatched,
      message: msg,
    } as AutoSettleResponse as T;
  }

  if (path === '/api/bets' && method === 'POST') {
    const body = readBody();
    const st = String(body.status || 'PENDING').toUpperCase() as Bet['status'];
    const nowIso = new Date().toISOString();
    let commence = body.commence_time || null;
    let leagueName = String(body.league_name || 'Serie A');
    let matchLabel = String(body.match_label || '').trim();
    let closingOdds: number | null = body.closing_odds ? Number(body.closing_odds) : null;
    let closingFair: number | null = null;

    if (body.match_id) {
      const m = db.matches.find((x) => x.id === Number(body.match_id));
      if (m) {
        commence = m.commence_time;
        leagueName = m.league_name;
        if (!matchLabel) matchLabel = `${m.home_team} - ${m.away_team}`;
        const [mc, mf] = lookupClosingLine(db, m.id, body.market, body.selection);
        if (closingOdds === null && mc !== null) {
          closingOdds = mc;
          closingFair = mf;
        }
      }
    }

    if (body.is_shared) {
      if (commence && Date.parse(commence) <= Date.now()) {
        throw new ApiError(400, "Puoi condividere in bacheca solo giocate prima del calcio d'inizio.");
      }
      if (st !== 'PENDING') {
        throw new ApiError(400, 'Solo le giocate in attesa (pre-match) possono essere condivise in bacheca.');
      }
    }

    const odds = round(Number(body.odds), 2);
    const stake = round(Number(body.stake), 2);
    const [fair, clv] = computeClv(odds, closingOdds, closingFair);
    const bet: Bet = {
      id: db.nextId++,
      user_id: currentUser.id,
      match_id: body.match_id ? Number(body.match_id) : null,
      league_name: leagueName,
      match_label: matchLabel,
      commence_time: commence,
      market: String(body.market || '1X2'),
      selection: String(body.selection || '1').trim(),
      odds,
      stake,
      bookmaker: String(body.bookmaker || currentUser.favorite_bookmaker).trim(),
      status: st,
      profit: computeBetProfit(st, odds, stake),
      closing_odds: closingOdds,
      closing_fair_odds: fair,
      clv_pct: clv,
      notes: body.notes ? String(body.notes).trim() : null,
      is_shared: Boolean(body.is_shared),
      shared_at: body.is_shared ? nowIso : null,
      created_at: nowIso,
      settled_at: st !== 'PENDING' ? nowIso : null,
    };
    db.bets.push(bet);
    saveDb(db);
    return bet as T;
  }

  const betMatch = path.match(/^\/api\/bets\/(\d+)$/);
  if (betMatch) {
    const betId = Number(betMatch[1]);
    const idx = db.bets.findIndex((b) => b.id === betId && b.user_id === currentUser.id);
    if (idx < 0) throw new ApiError(404, 'Giocata non trovata.');
    if (method === 'DELETE') {
      db.bets.splice(idx, 1);
      saveDb(db);
      return { ok: true } as T;
    }
    if (method === 'PATCH') {
      const body = readBody();
      const bet = db.bets[idx];
      const nowIso = new Date().toISOString();
      if (body.odds != null) bet.odds = round(Number(body.odds), 2);
      if (body.stake != null) bet.stake = round(Number(body.stake), 2);
      if (body.notes !== undefined) bet.notes = body.notes ? String(body.notes).trim() : null;
      if (body.closing_odds != null) {
        bet.closing_odds = round(Number(body.closing_odds), 2);
        bet.closing_fair_odds = null;
      }
      if (body.status) {
        bet.status = String(body.status).toUpperCase() as Bet['status'];
        bet.settled_at = bet.status !== 'PENDING' ? nowIso : null;
      }
      if (body.is_shared !== undefined) {
        if (body.is_shared && !bet.is_shared) {
          if (bet.commence_time && Date.parse(bet.commence_time) <= Date.now()) {
            throw new ApiError(400, "La partita è già iniziata: non puoi più condividerla in bacheca.");
          }
          if (bet.status !== 'PENDING') {
            throw new ApiError(400, 'Puoi condividere solo giocate pre-match in attesa.');
          }
          bet.is_shared = true;
          bet.shared_at = nowIso;
        } else if (!body.is_shared) {
          bet.is_shared = false;
        }
      }
      const [fair, clv] = computeClv(bet.odds, bet.closing_odds, bet.closing_fair_odds);
      bet.closing_fair_odds = fair;
      bet.clv_pct = clv;
      bet.profit = computeBetProfit(bet.status, bet.odds, bet.stake);
      saveDb(db);
      return bet as T;
    }
  }

  // ==================== GROUP, BOARD, SETTINGS ====================
  if (path === '/api/group/leaderboard' && method === 'GET') {
    const period = qp.get('period') || 'all';
    const sortBy = qp.get('sort_by') || 'roi';
    const cutoff =
      period === 'week'
        ? Date.now() - 7 * 86400_000
        : period === 'month'
        ? Date.now() - 30 * 86400_000
        : 0;

    const entries: LeaderboardEntry[] = db.users.map((u) => {
      const ub = db.bets.filter(
        (b) => b.user_id === u.id && (!cutoff || Date.parse(b.created_at) >= cutoff)
      );
      const st = computeUserStats(ub);
      return {
        rank: 1,
        user_id: u.id,
        username: u.username,
        avatar_color: u.avatar_color,
        favorite_bookmaker: u.favorite_bookmaker,
        total_bets: st.total_bets,
        settled_bets: st.settled_bets,
        wins: st.wins,
        losses: st.losses,
        win_rate_pct: st.win_rate_pct,
        total_profit: st.total_profit,
        roi_pct: st.roi_pct,
        current_win_streak: st.current_win_streak,
        best_win_streak: st.best_win_streak,
        avg_clv_pct: st.clv.avg_clv_pct,
        beat_closing_line_pct: st.clv.beat_closing_line_pct,
      };
    });

    entries.sort((a, b) => {
      if (sortBy === 'profit') return b.total_profit - a.total_profit;
      if (sortBy === 'streak') return b.current_win_streak - a.current_win_streak;
      if (sortBy === 'clv') return (b.avg_clv_pct ?? -999) - (a.avg_clv_pct ?? -999);
      return b.roi_pct - a.roi_pct;
    });
    entries.forEach((e, i) => (e.rank = i + 1));
    return { period, sort_by: sortBy, leaderboard: entries } as T;
  }

  if (path === '/api/group/board' && method === 'GET') {
    const shared = db.bets
      .filter((b) => b.is_shared)
      .sort((a, b) => (b.shared_at || b.created_at).localeCompare(a.shared_at || a.created_at));
    const items: BoardItem[] = shared.map((b) => {
      const author = db.users.find((u) => u.id === b.user_id);
      const comments = db.comments
        .filter((c) => c.bet_id === b.id)
        .map((c) => {
          const cu = db.users.find((u) => u.id === c.user_id);
          return {
            id: c.id,
            user_id: c.user_id,
            username: cu?.username || 'Utente',
            avatar_color: cu?.avatar_color || '#10b981',
            content: c.content,
            created_at: c.created_at,
          };
        });
      const rxList = db.reactions.filter((r) => r.bet_id === b.id);
      return {
        id: b.id,
        author: {
          id: author?.id || b.user_id,
          username: author?.username || 'Utente',
          avatar_color: author?.avatar_color || '#10b981',
        },
        match_id: b.match_id,
        league_name: b.league_name,
        match_label: b.match_label,
        commence_time: b.commence_time,
        market: b.market,
        selection: b.selection,
        odds: b.odds,
        stake: b.stake,
        bookmaker: b.bookmaker,
        status: b.status,
        profit: b.profit,
        clv_pct: b.clv_pct,
        notes: b.notes,
        shared_at: b.shared_at || b.created_at,
        is_prematch_verified: Boolean(
          b.shared_at && b.commence_time && Date.parse(b.shared_at) < Date.parse(b.commence_time)
        ),
        kickoff_passed: Boolean(b.commence_time && Date.parse(b.commence_time) <= Date.now()),
        comments,
        reactions: ALLOWED_EMOJIS.map((emoji) => ({
          emoji,
          count: rxList.filter((r) => r.emoji === emoji).length,
          reacted_by_me: rxList.some((r) => r.emoji === emoji && r.user_id === currentUser.id),
        })),
      };
    });
    return { items, allowed_emojis: ALLOWED_EMOJIS } as T;
  }

  const commentMatch = path.match(/^\/api\/group\/board\/(\d+)\/comments$/);
  if (commentMatch && method === 'POST') {
    const betId = Number(commentMatch[1]);
    const body = readBody();
    const c: StoredComment = {
      id: db.nextId++,
      bet_id: betId,
      user_id: currentUser.id,
      content: String(body.content || '').trim(),
      created_at: new Date().toISOString(),
    };
    db.comments.push(c);
    saveDb(db);
    return {
      ...c,
      username: currentUser.username,
      avatar_color: currentUser.avatar_color,
    } as T;
  }

  const rxMatch = path.match(/^\/api\/group\/board\/(\d+)\/reactions$/);
  if (rxMatch && method === 'POST') {
    const betId = Number(rxMatch[1]);
    const emoji = String(readBody().emoji || '').trim();
    const idx = db.reactions.findIndex(
      (r) => r.bet_id === betId && r.user_id === currentUser.id && r.emoji === emoji
    );
    let reacted = false;
    if (idx >= 0) {
      db.reactions.splice(idx, 1);
    } else {
      db.reactions.push({ bet_id: betId, user_id: currentUser.id, emoji });
      reacted = true;
    }
    saveDb(db);
    return { emoji, reacted } as T;
  }

  if (path === '/api/group/notifications' && method === 'GET') {
    const unread = db.notifications.filter((n) => !n.is_read).length;
    return { unread_count: unread, notifications: db.notifications } as T;
  }

  if (path === '/api/group/notifications/read-all' && method === 'POST') {
    db.notifications.forEach((n) => (n.is_read = true));
    saveDb(db);
    return { ok: true } as T;
  }

  if (path === '/api/group/settings' && method === 'GET') {
    return serializeSettings(db) as T;
  }

  if (path === '/api/group/settings/keybackup' && method === 'GET') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const s = db.settings;
    return {
      app: 'Calcio Lab',
      version: 1,
      exported_at: new Date().toISOString(),
      keys: {
        gemini_api_key: s.gemini_api_key || '',
        gemini_model: s.gemini_model || 'gemini-2.5-flash',
        openrouter_api_key: s.openrouter_api_key || '',
        openrouter_model: normalizeOpenRouterFreeModel(s.openrouter_model, false),
        openai_api_key: s.openai_api_key || '',
        openai_model: s.openai_model || 'gpt-4o-mini',
        deepseek_api_key: s.deepseek_api_key || '',
        deepseek_model: s.deepseek_model || 'deepseek-chat',
        ai_provider_preference: s.ai_provider_preference || 'auto',
        the_odds_api_key: s.the_odds_api_key || '',
        the_odds_api_key_2: s.the_odds_api_key_2 || '',
        the_odds_api_key_3: s.the_odds_api_key_3 || '',
        the_odds_api_key_4: s.the_odds_api_key_4 || '',
        football_data_api_key: s.football_data_api_key || '',
        api_football_key: s.api_football_key || '',
        ai_daily_limit: s.ai_daily_limit || 50,
        telegram_bot_token: s.telegram_bot_token || '',
        telegram_chat_id: s.telegram_chat_id || '',
      },
    } as T;
  }

  if (path === '/api/group/settings/test-keys' && method === 'POST') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const s = db.settings;
    const results: Record<string, { status: 'ok' | 'error' | 'warning' | 'missing'; ok: boolean; message: string }> = {};

    // 1. Gemini (0 token)
    const gemKey = s.gemini_api_key.trim();
    const gemModel = (s.gemini_model || 'gemini-2.5-flash').trim();
    if (!gemKey) {
      results.gemini = { status: 'missing', ok: false, message: 'Non configurata' };
    } else {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(gemModel)}?key=${encodeURIComponent(gemKey)}`
        );
        if (r.ok) {
          results.gemini = { status: 'ok', ok: true, message: `Valida (${gemModel})` };
        } else {
          let errDetail = '';
          try {
            const j = await r.json();
            errDetail = j?.error?.message || '';
          } catch {
            // ignore
          }
          const lr = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(gemKey)}&pageSize=50`
          );
          if (lr.ok) {
            const ld = await lr.json();
            const validIds: string[] = (ld?.models || [])
              .filter((m: any) => (m?.supportedGenerationMethods || []).includes('generateContent'))
              .map((m: any) => String(m?.name || '').replace(/^models\//, ''));
            const picks = validIds.filter((m) => m.includes('flash') || m.includes('gemma-3')).slice(0, 4);
            const sugg = picks.length ? ` Prova: ${picks.join(', ')}` : '';
            results.gemini = {
              status: 'error',
              ok: false,
              message: `Chiave valida, ma modello '${gemModel}' non riconosciuto.${sugg}`,
            };
          } else {
            results.gemini = {
              status: 'error',
              ok: false,
              message: `Chiave Gemini non valida (HTTP ${r.status})${errDetail ? `: ${errDetail.slice(0, 90)}` : ''}`,
            };
          }
        }
      } catch (e: any) {
        results.gemini = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }

    // 1b. OpenRouter (solo modelli free, 0 token)
    const orKey = (s.openrouter_api_key || '').trim();
    const orModel = (s.openrouter_model || DEFAULT_OPENROUTER_FREE_MODEL).trim() || DEFAULT_OPENROUTER_FREE_MODEL;
    if (!orKey) {
      results.openrouter = { status: 'missing', ok: false, message: 'Non configurata' };
    } else if (!isOpenRouterFreeModel(orModel)) {
      results.openrouter = {
        status: 'error',
        ok: false,
        message: `Modello '${orModel}' non gratuito: usa 'openrouter/free' o un modello ':free'.`,
      };
    } else {
      try {
        const r = await fetch('https://openrouter.ai/api/v1/auth/key', {
          headers: { Authorization: `Bearer ${orKey}` },
        });
        if (r.ok) {
          const j = await r.json();
          if (j?.data?.disabled) {
            results.openrouter = { status: 'error', ok: false, message: 'Chiave OpenRouter disabilitata' };
          } else {
            results.openrouter = { status: 'ok', ok: true, message: `Valida (${orModel} • solo free)` };
          }
        } else {
          results.openrouter = { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
        }
      } catch (e: any) {
        results.openrouter = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }

    // 2. OpenAI (0 token)
    const oaiKey = s.openai_api_key.trim();
    if (!oaiKey) {
      results.openai = { status: 'missing', ok: false, message: 'Non configurata' };
    } else {
      try {
        const r = await fetch('https://api.openai.com/v1/models', {
          headers: { Authorization: `Bearer ${oaiKey}` },
        });
        results.openai = r.ok
          ? { status: 'ok', ok: true, message: 'Valida' }
          : { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.openai = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }

    // 2b. DeepSeek
    const dsKey = (s.deepseek_api_key || '').trim();
    const dsModel = (s.deepseek_model || 'deepseek-chat').trim();
    if (!dsKey) {
      results.deepseek = { status: 'missing', ok: false, message: 'Non configurata' };
    } else {
      try {
        const r = await fetch('https://api.deepseek.com/models', {
          headers: { Authorization: `Bearer ${dsKey}` },
        });
        results.deepseek = r.ok
          ? { status: 'ok', ok: true, message: `Valida (${dsModel})` }
          : { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.deepseek = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }

    // 3. The Odds API (/v4/sports: 0 crediti) — fino a 4 chiavi del gruppo
    const oddsSlotDefs: { slot: number; resKey: string; key: string }[] = [
      { slot: 1, resKey: 'the_odds_api', key: (s.the_odds_api_key || '').trim() },
      { slot: 2, resKey: 'the_odds_api_2', key: (s.the_odds_api_key_2 || '').trim() },
      { slot: 3, resKey: 'the_odds_api_3', key: (s.the_odds_api_key_3 || '').trim() },
      { slot: 4, resKey: 'the_odds_api_4', key: (s.the_odds_api_key_4 || '').trim() },
    ];
    const validOddsSlots: number[] = [];
    for (const def of oddsSlotDefs) {
      if (!def.key) {
        results[def.resKey] = { status: 'missing', ok: false, message: 'Non configurata' };
        continue;
      }
      try {
        const r = await fetch(`https://api.the-odds-api.com/v4/sports/?apiKey=${encodeURIComponent(def.key)}`);
        if (r.ok) {
          const remRaw = r.headers.get('x-requests-remaining');
          const remInt = remRaw !== null && Number.isFinite(Number(remRaw)) ? Math.floor(Number(remRaw)) : null;
          if (remInt !== null && remInt <= 0) {
            results[def.resKey] = {
              status: 'warning',
              ok: false,
              message: "Crediti esauriti (0 residui) — verrà usata un'altra chiave",
            };
          } else {
            results[def.resKey] = {
              status: 'ok',
              ok: true,
              message: remInt !== null ? `Valida (${remInt} crediti residui)` : 'Valida',
            };
            validOddsSlots.push(def.slot);
          }
        } else {
          let errCode = '';
          try {
            const j = await r.json();
            errCode = String(j?.error_code || '').toUpperCase();
          } catch {
            // ignore
          }
          if (errCode === 'OUT_OF_USAGE_CREDITS' || r.status === 402 || r.status === 429) {
            results[def.resKey] = {
              status: 'warning',
              ok: false,
              message: `Crediti esauriti (HTTP ${r.status}) — passerà alla chiave successiva`,
            };
          } else {
            results[def.resKey] = { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
          }
        }
      } catch (e: any) {
        results[def.resKey] = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }
    if (validOddsSlots.length) {
      const curSlot = normalizeGroupOddsActiveSlot(s);
      if (!validOddsSlots.includes(curSlot)) {
        s.the_odds_api_active_slot = validOddsSlots[0];
        saveDb(db);
      }
    }

    // 4. Football-Data.org
    const fdKey = s.football_data_api_key.trim();
    if (!fdKey) {
      results.football_data = { status: 'missing', ok: false, message: 'Non configurata' };
    } else {
      try {
        const r = await fetch('https://api.football-data.org/v4/competitions/SA', {
          headers: { 'X-Auth-Token': fdKey },
        });
        results.football_data = r.ok
          ? { status: 'ok', ok: true, message: 'Valida (Serie A accessibile)' }
          : { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
      } catch {
        results.football_data = {
          status: 'warning',
          ok: false,
          message: 'Bloccata da CORS su GitHub Pages (usa API-Football su web, o avvia in locale con start.bat)',
        };
      }
    }

    // 5. API-Football (/status: 0 richieste)
    const apifKey = s.api_football_key.trim();
    if (!apifKey) {
      results.api_football = { status: 'missing', ok: false, message: 'Non configurata' };
    } else {
      try {
        const r = await fetch('https://v3.football.api-sports.io/status', {
          headers: { 'x-apisports-key': apifKey },
        });
        if (r.ok) {
          const payload = await r.json();
          const errs = payload?.errors;
          const hasErr =
            errs && ((Array.isArray(errs) && errs.length > 0) || (!Array.isArray(errs) && Object.keys(errs).length > 0));
          if (hasErr) {
            results.api_football = {
              status: 'error',
              ok: false,
              message: `Chiave rifiutata: ${JSON.stringify(errs).slice(0, 80)}`,
            };
          } else {
            const reqInfo = payload?.response?.requests;
            const msg =
              reqInfo?.current != null && reqInfo?.limit_day != null
                ? `Valida (${reqInfo.current}/${reqInfo.limit_day} oggi)`
                : 'Valida';
            results.api_football = { status: 'ok', ok: true, message: msg };
          }
        } else {
          results.api_football = { status: 'error', ok: false, message: `Chiave non valida (HTTP ${r.status})` };
        }
      } catch (e: any) {
        results.api_football = { status: 'error', ok: false, message: `Errore rete: ${e?.message || 'impossibile verificare'}` };
      }
    }

    return { checked_at: new Date().toISOString(), results } as T;
  }

  if (path === '/api/group/settings' && method === 'PATCH') {
    if (!currentUser.is_admin) throw new ApiError(403, 'Permessi amministratore richiesti.');
    const body = readBody();
    const s = db.settings;
    if (body.group_name !== undefined) s.group_name = String(body.group_name).trim();
    if (body.value_bet_min_edge_pct !== undefined) s.value_bet_min_edge_pct = Number(body.value_bet_min_edge_pct);
    if (body.telegram_enabled !== undefined) s.telegram_enabled = Boolean(body.telegram_enabled);
    if (body.telegram_bot_token !== undefined) s.telegram_bot_token = String(body.telegram_bot_token).trim();
    if (body.telegram_chat_id !== undefined) s.telegram_chat_id = String(body.telegram_chat_id).trim();
    if (body.notify_value_bets !== undefined) s.notify_value_bets = Boolean(body.notify_value_bets);
    if (body.gemini_api_key !== undefined) s.gemini_api_key = String(body.gemini_api_key).trim();
    if (body.gemini_model !== undefined && String(body.gemini_model).trim()) {
      s.gemini_model = String(body.gemini_model).trim();
    }
    if (body.openrouter_api_key !== undefined) s.openrouter_api_key = String(body.openrouter_api_key).trim();
    if (body.openrouter_model !== undefined && String(body.openrouter_model).trim()) {
      s.openrouter_model = normalizeOpenRouterFreeModel(String(body.openrouter_model), true);
    }
    if (body.openai_api_key !== undefined) s.openai_api_key = String(body.openai_api_key).trim();
    if (body.openai_model !== undefined && String(body.openai_model).trim()) {
      s.openai_model = String(body.openai_model).trim();
    }
    if (body.deepseek_api_key !== undefined) s.deepseek_api_key = String(body.deepseek_api_key).trim();
    if (body.deepseek_model !== undefined && String(body.deepseek_model).trim()) {
      s.deepseek_model = String(body.deepseek_model).trim();
    }
    if (body.ai_provider_preference !== undefined) {
      s.ai_provider_preference = String(body.ai_provider_preference).trim().toLowerCase() || 'auto';
    }
    if (body.the_odds_api_key !== undefined) s.the_odds_api_key = String(body.the_odds_api_key).trim();
    if (body.the_odds_api_key_2 !== undefined) s.the_odds_api_key_2 = String(body.the_odds_api_key_2).trim();
    if (body.the_odds_api_key_3 !== undefined) s.the_odds_api_key_3 = String(body.the_odds_api_key_3).trim();
    if (body.the_odds_api_key_4 !== undefined) s.the_odds_api_key_4 = String(body.the_odds_api_key_4).trim();
    s.the_odds_api_active_slot = normalizeGroupOddsActiveSlot(s);
    if (body.football_data_api_key !== undefined) s.football_data_api_key = String(body.football_data_api_key).trim();
    if (body.api_football_key !== undefined) s.api_football_key = String(body.api_football_key).trim();
    if (body.ai_daily_limit !== undefined) s.ai_daily_limit = Math.max(1, Number(body.ai_daily_limit));
    saveDb(db);
    return { ok: true, ...serializeSettings(db) } as T;
  }

  if (path === '/api/group/telegram/test' && method === 'POST') {
    const tokenTg = db.settings.telegram_bot_token.trim();
    const chatId = db.settings.telegram_chat_id.trim();
    if (!tokenTg || !chatId) {
      return { sent: false, reason: 'Inserisci Bot Token e Chat ID nelle impostazioni.' } as T;
    }
    try {
      const resp = await fetch(`https://api.telegram.org/bot${encodeURIComponent(tokenTg)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: `✅ <b>Calcio Lab</b> — Test notifiche riuscito (da ${currentUser.username}).`,
          parse_mode: 'HTML',
        }),
      });
      if (resp.ok) return { sent: true, status_code: 200 } as T;
      return { sent: false, reason: (await resp.text()).slice(0, 160) } as T;
    } catch (err: any) {
      return { sent: false, reason: err.message || 'Errore di rete' } as T;
    }
  }

  // ==================== AI ASSISTANT ====================
  const recordAiHistory = (
    kind: AiHistoryKind,
    title: string,
    requestData: Record<string, any>,
    responseData: Record<string, any>,
    provider: string
  ): AiHistoryItem => {
    const entry: AiHistoryItem = {
      id: db.nextId++,
      kind,
      title: (title || kind).slice(0, 250),
      provider: (provider || 'locale').slice(0, 120),
      created_at: new Date().toISOString(),
      user: {
        id: currentUser.id,
        username: currentUser.username,
        avatar_color: currentUser.avatar_color || '#10b981',
      },
      request: requestData,
      response: responseData,
    };
    if (!Array.isArray(db.aiHistory)) db.aiHistory = [];
    db.aiHistory.unshift(entry);
    if (db.aiHistory.length > 200) {
      db.aiHistory = db.aiHistory.slice(0, 200);
    }
    saveDb(db);
    return entry;
  };

  if (path === '/api/ai/status' && method === 'GET') {
    return getAiQuota(db, currentUser) as T;
  }

  if ((path === '/api/ai/performance' && method === 'GET') || (path === '/api/ai/performance/settle' && method === 'POST')) {
    const emptyBucket = {
      total_picks: 0,
      settled_picks: 0,
      pending_picks: 0,
      won: 0,
      lost: 0,
      void: 0,
      hit_rate_pct: 0,
      avg_odds: 0,
      profit_units_flat: 0,
      roi_flat_pct: 0,
      profit_units_staked: 0,
      roi_staked_pct: 0,
      brier_ai: null,
      brier_poisson: null,
      avg_clv_pct: null,
      beat_clv_pct: null,
      clv_tracked: 0,
    };
    return {
      overall: emptyBucket,
      newly_settled: 0,
      by_provider: [],
      by_market: [],
      recent_picks: [],
    } as T;
  }

  if (path === '/api/ai/history' && method === 'GET') {
    const kindParam = (qp.get('kind') || '').trim().toUpperCase();
    const scopeParam = (qp.get('scope') || 'all').trim().toLowerCase();
    const limitParam = Math.max(1, Math.min(200, Number(qp.get('limit') || 50)));
    let items = Array.isArray(db.aiHistory) ? [...db.aiHistory] : [];
    if (kindParam && kindParam !== 'ALL') {
      items = items.filter((it) => it.kind === kindParam);
    }
    if (scopeParam === 'mine') {
      items = items.filter((it) => it.user?.id === currentUser.id);
    }
    items.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
    return { total: items.length, items: items.slice(0, limitParam) } as T;
  }

  const histDelMatch = path.match(/^\/api\/ai\/history\/(\d+)$/);
  if (histDelMatch && method === 'DELETE') {
    const itemId = Number(histDelMatch[1]);
    if (!Array.isArray(db.aiHistory)) db.aiHistory = [];
    const idx = db.aiHistory.findIndex((it) => it.id === itemId);
    if (idx < 0) throw new ApiError(404, 'Elemento di storico AI non trovato.');
    const target = db.aiHistory[idx];
    if (!currentUser.is_admin && target.user?.id !== currentUser.id) {
      throw new ApiError(403, 'Puoi eliminare solo le tue richieste AI (o essere Admin).');
    }
    db.aiHistory.splice(idx, 1);
    saveDb(db);
    return { ok: true, deleted_id: itemId } as T;
  }

  const serializeMyKeys = (u: StoredUser) => {
    const hasAiPersonal = Boolean(
      (u.gemini_api_key || '').trim() ||
        (u.openrouter_api_key || '').trim() ||
        (u.deepseek_api_key || '').trim() ||
        (u.openai_api_key || '').trim()
    );
    const hasLivePersonal = Boolean(
      (u.the_odds_api_key || '').trim() ||
        (u.football_data_api_key || '').trim() ||
        (u.api_football_key || '').trim()
    );
    const hasPersonal = hasAiPersonal || hasLivePersonal;
    const grp = activeAiProvider(db.settings);
    let effScope: 'personale' | 'gruppo' | 'locale' = 'locale';
    let effProv = 'locale';
    if (hasAiPersonal) {
      effScope = 'personale';
      const p = (u.gemini_api_key || '').trim()
        ? `gemini / ${u.gemini_model || 'gemini-2.5-flash'}`
        : (u.openrouter_api_key || '').trim()
        ? `openrouter / ${normalizeOpenRouterFreeModel(u.openrouter_model, false)}`
        : (u.deepseek_api_key || '').trim()
        ? `deepseek / ${u.deepseek_model || 'deepseek-chat'}`
        : `openai / ${u.openai_model || 'gpt-4o-mini'}`;
      effProv = `${p} (personale)`;
    } else if (grp) {
      effScope = 'gruppo';
      effProv = `${grp} (gruppo)`;
    }
    return {
      has_personal_keys: hasPersonal,
      effective_provider: effProv,
      effective_scope: effScope,
      gemini_configured: Boolean((u.gemini_api_key || '').trim()),
      gemini_api_key_masked: maskSecret(u.gemini_api_key || ''),
      gemini_model: u.gemini_model || 'gemini-2.5-flash',
      openrouter_configured: Boolean((u.openrouter_api_key || '').trim()),
      openrouter_api_key_masked: maskSecret(u.openrouter_api_key || ''),
      openrouter_model: normalizeOpenRouterFreeModel(u.openrouter_model, false),
      deepseek_configured: Boolean((u.deepseek_api_key || '').trim()),
      deepseek_api_key_masked: maskSecret(u.deepseek_api_key || ''),
      deepseek_model: u.deepseek_model || 'deepseek-chat',
      openai_configured: Boolean((u.openai_api_key || '').trim()),
      openai_api_key_masked: maskSecret(u.openai_api_key || ''),
      openai_model: u.openai_model || 'gpt-4o-mini',
      ai_provider_preference: ((u.ai_provider_preference || 'auto') as any),
      the_odds_api_configured: Boolean((u.the_odds_api_key || '').trim()),
      the_odds_api_key_masked: maskSecret(u.the_odds_api_key || ''),
      football_data_configured: Boolean((u.football_data_api_key || '').trim()),
      football_data_api_key_masked: maskSecret(u.football_data_api_key || ''),
      api_football_configured: Boolean((u.api_football_key || '').trim()),
      api_football_key_masked: maskSecret(u.api_football_key || ''),
    };
  };

  if (path === '/api/ai/my-keys' && method === 'GET') {
    return serializeMyKeys(currentUser) as T;
  }

  if (path === '/api/ai/my-keys' && method === 'PATCH') {
    const body = readBody();
    if (body.gemini_api_key !== undefined) currentUser.gemini_api_key = String(body.gemini_api_key).trim();
    if (body.gemini_model !== undefined && String(body.gemini_model).trim()) {
      currentUser.gemini_model = String(body.gemini_model).trim();
    }
    if (body.openrouter_api_key !== undefined) currentUser.openrouter_api_key = String(body.openrouter_api_key).trim();
    if (body.openrouter_model !== undefined && String(body.openrouter_model).trim()) {
      currentUser.openrouter_model = normalizeOpenRouterFreeModel(String(body.openrouter_model), true);
    }
    if (body.deepseek_api_key !== undefined) currentUser.deepseek_api_key = String(body.deepseek_api_key).trim();
    if (body.deepseek_model !== undefined && String(body.deepseek_model).trim()) {
      currentUser.deepseek_model = String(body.deepseek_model).trim();
    }
    if (body.openai_api_key !== undefined) currentUser.openai_api_key = String(body.openai_api_key).trim();
    if (body.openai_model !== undefined && String(body.openai_model).trim()) {
      currentUser.openai_model = String(body.openai_model).trim();
    }
    if (body.ai_provider_preference !== undefined) {
      currentUser.ai_provider_preference = String(body.ai_provider_preference).trim().toLowerCase() || 'auto';
    }
    if (body.the_odds_api_key !== undefined) currentUser.the_odds_api_key = String(body.the_odds_api_key).trim();
    if (body.football_data_api_key !== undefined) {
      currentUser.football_data_api_key = String(body.football_data_api_key).trim();
    }
    if (body.api_football_key !== undefined) currentUser.api_football_key = String(body.api_football_key).trim();
    saveDb(db);
    return { ok: true, ...serializeMyKeys(currentUser) } as T;
  }

  if (path === '/api/ai/my-keys/backup' && method === 'GET') {
    return {
      app: 'Calcio Lab',
      scope: 'personal',
      username: currentUser.username,
      version: 1,
      exported_at: new Date().toISOString(),
      keys: {
        gemini_api_key: currentUser.gemini_api_key || '',
        gemini_model: currentUser.gemini_model || 'gemini-2.5-flash',
        openrouter_api_key: currentUser.openrouter_api_key || '',
        openrouter_model: normalizeOpenRouterFreeModel(currentUser.openrouter_model, false),
        deepseek_api_key: currentUser.deepseek_api_key || '',
        deepseek_model: currentUser.deepseek_model || 'deepseek-chat',
        openai_api_key: currentUser.openai_api_key || '',
        openai_model: currentUser.openai_model || 'gpt-4o-mini',
        ai_provider_preference: currentUser.ai_provider_preference || 'auto',
        the_odds_api_key: currentUser.the_odds_api_key || '',
        football_data_api_key: currentUser.football_data_api_key || '',
        api_football_key: currentUser.api_football_key || '',
      },
    } as T;
  }

  if (path === '/api/ai/my-keys/test' && method === 'POST') {
    const results: Record<string, { status: 'ok' | 'error' | 'warning' | 'missing'; ok: boolean; message: string }> = {};
    const gk = (currentUser.gemini_api_key || '').trim();
    const gm = (currentUser.gemini_model || 'gemini-2.5-flash').trim();
    if (!gk) results.gemini = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(gm)}?key=${encodeURIComponent(gk)}`);
        results.gemini = r.ok ? { status: 'ok', ok: true, message: `Valida (${gm})` } : { status: 'error', ok: false, message: `Non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.gemini = { status: 'error', ok: false, message: e?.message || 'Errore rete' };
      }
    }
    const ork = (currentUser.openrouter_api_key || '').trim();
    const orm = (currentUser.openrouter_model || DEFAULT_OPENROUTER_FREE_MODEL).trim() || DEFAULT_OPENROUTER_FREE_MODEL;
    if (!ork) results.openrouter = { status: 'missing', ok: false, message: 'Non configurata' };
    else if (!isOpenRouterFreeModel(orm)) {
      results.openrouter = {
        status: 'error',
        ok: false,
        message: `Modello '${orm}' non gratuito: usa 'openrouter/free' o un modello ':free'.`,
      };
    } else {
      try {
        const r = await fetch('https://openrouter.ai/api/v1/auth/key', {
          headers: { Authorization: `Bearer ${ork}` },
        });
        if (r.ok) {
          const j = await r.json();
          results.openrouter = j?.data?.disabled
            ? { status: 'error', ok: false, message: 'Chiave OpenRouter disabilitata' }
            : { status: 'ok', ok: true, message: `Valida (${orm} • solo free)` };
        } else {
          results.openrouter = { status: 'error', ok: false, message: `Non valida (HTTP ${r.status})` };
        }
      } catch (e: any) {
        results.openrouter = { status: 'error', ok: false, message: e?.message || 'Errore rete' };
      }
    }
    const dk = (currentUser.deepseek_api_key || '').trim();
    const dm = (currentUser.deepseek_model || 'deepseek-chat').trim();
    if (!dk) results.deepseek = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      try {
        const r = await fetch('https://api.deepseek.com/models', { headers: { Authorization: `Bearer ${dk}` } });
        results.deepseek = r.ok ? { status: 'ok', ok: true, message: `Valida (${dm})` } : { status: 'error', ok: false, message: `Non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.deepseek = { status: 'error', ok: false, message: e?.message || 'Errore rete' };
      }
    }
    const okk = (currentUser.openai_api_key || '').trim();
    if (!okk) results.openai = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      try {
        const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${okk}` } });
        results.openai = r.ok ? { status: 'ok', ok: true, message: 'Valida' } : { status: 'error', ok: false, message: `Non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.openai = { status: 'error', ok: false, message: e?.message || 'Errore rete' };
      }
    }
    const od = (currentUser.the_odds_api_key || '').trim();
    if (!od) results.the_odds_api = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      try {
        const r = await fetch(`https://api.the-odds-api.com/v4/sports/?apiKey=${encodeURIComponent(od)}`);
        const rem = r.headers.get('x-requests-remaining');
        results.the_odds_api = r.ok
          ? { status: 'ok', ok: true, message: rem ? `Valida (${rem} crediti residui)` : 'Valida' }
          : { status: 'error', ok: false, message: `Non valida (HTTP ${r.status})` };
      } catch (e: any) {
        results.the_odds_api = { status: 'error', ok: false, message: e?.message || 'Errore rete' };
      }
    }
    const fd = (currentUser.football_data_api_key || '').trim();
    if (!fd) results.football_data = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      results.football_data = { status: 'warning', ok: true, message: 'Salvata (verifica lato server)' };
    }
    const af = (currentUser.api_football_key || '').trim();
    if (!af) results.api_football = { status: 'missing', ok: false, message: 'Non configurata' };
    else {
      results.api_football = { status: 'warning', ok: true, message: 'Salvata (verifica lato server)' };
    }
    return { checked_at: new Date().toISOString(), results } as T;
  }

  const newsMatch = path.match(/^\/api\/ai\/news\/(\d+)$/);
  if (newsMatch && method === 'GET') {
    const matchId = Number(newsMatch[1]);
    const force = qp.get('force') === 'true';
    const match = db.matches.find((m) => m.id === matchId);
    if (!match) throw new ApiError(404, 'Partita non trovata.');
    const cached = db.newsCache[matchId];
    if (cached && !force && Date.parse(cached.expires_at) > Date.now()) {
      return { ...cached, cached: true, quota: getAiQuota(db) } as T;
    }

    const analysis = buildMatchAnalysis(db, match);
    const p = analysis.poisson;
    const m1 = p.markets['1X2'];
    let summary = [
      `• Analisi Poisson: gol attesi ${match.home_team} ${p.lambda_home} vs ${match.away_team} ${p.lambda_away} (1: ${m1['1'].prob_pct}%, X: ${m1.X.prob_pct}%, 2: ${m1['2'].prob_pct}%).`,
      analysis.value_bets.length
        ? `• Miglior valore rilevato: ${analysis.value_bets[0].market} ${analysis.value_bets[0].selection} @ ${analysis.value_bets[0].best_odds} (${analysis.value_bets[0].best_bookmaker}, edge +${analysis.value_bets[0].edge_pct}%).`
        : '• Nessun disallineamento netto sopra soglia sulle quote attuali.',
      '• Modalità GitHub Pages (browser): i feed RSS diretti sono limitati dal CORS; configura Gemini/OpenAI in Impostazioni per sintesi AI estese.',
    ].join('\n');
    let provider = 'locale';

    if (activeAiProvider(db.settings)) {
      consumeAiQuota(db);
      try {
        const prompt = `Partita: ${match.home_team} vs ${match.away_team} (${match.league_name}).
Gol attesi Poisson: ${p.lambda_home} vs ${p.lambda_away}. 1X2: 1=${m1['1'].prob_pct}%, X=${m1.X.prob_pct}%, 2=${m1['2'].prob_pct}%.
Value bet trovate: ${JSON.stringify(analysis.value_bets.slice(0, 3))}.
Scrivi una sintesi pre-partita in italiano di MASSIMO 5 righe con i punti chiave tattici/statistici e i rischi principali.`;
        const raw = await callLlmFromBrowser(db, ADVISORY_SYSTEM_PROMPT, prompt);
        summary = raw
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 5)
          .join('\n');
        provider = activeAiProvider(db.settings)!;
      } catch {
        provider = 'locale-fallback';
      }
    }

    const now = new Date();
    const entry: StoredNews = {
      match_id: matchId,
      summary,
      sources: [],
      provider,
      requested_by_username: currentUser.username,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + 6 * 3600_000).toISOString(),
    };
    db.newsCache[matchId] = entry;
    saveDb(db);
    const matchLabel = `${match.home_team} - ${match.away_team}`;
    const hist = recordAiHistory(
      'NEWS_SUMMARY',
      `Notizie AI: ${matchLabel} (${match.league_name})`,
      { match_id: matchId, match_label: matchLabel, league_name: match.league_name },
      { match_id: matchId, match_label: matchLabel, league_name: match.league_name, summary, sources: [], provider },
      provider
    );
    return { ...entry, cached: false, history_id: hist.id, quota: getAiQuota(db) } as AiNewsSummary as T;
  }

  const BROWSER_DERBY_PAIRS: [string, string][] = [
    ['inter', 'milan'],
    ['roma', 'lazio'],
    ['juventus', 'torino'],
    ['genoa', 'sampdoria'],
    ['fiorentina', 'bologna'],
    ['napoli', 'roma'],
    ['inter', 'juventus'],
    ['milan', 'juventus'],
    ['liverpool', 'everton'],
    ['arsenal', 'tottenham'],
    ['manchester city', 'manchester united'],
    ['chelsea', 'arsenal'],
    ['real madrid', 'atletico'],
    ['real madrid', 'barcelona'],
    ['sevilla', 'betis'],
    ['bayern', 'dortmund'],
    ['psg', 'marseille'],
  ];

  const isDerbyBrowser = (home: string, away: string) => {
    const h = home.toLowerCase();
    const a = away.toLowerCase();
    return BROWSER_DERBY_PAIRS.some(([t1, t2]) => (h.includes(t1) && a.includes(t2)) || (h.includes(t2) && a.includes(t1)));
  };

  const buildRichBrowserDossier = (
    targetMatches: StoredMatch[],
    profile: 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO',
    bankroll: number,
    explicitIds: number[],
    effectiveMax: number
  ) => {
    const cfgMap = {
      PRUDENTE: { mult: 0.55, minPct: 0.5, maxPct: 2.5 },
      BILANCIATO: { mult: 1.0, minPct: 1.0, maxPct: 4.5 },
      AGGRESSIVO: { mult: 1.35, minPct: 1.5, maxPct: 7.0 },
    };
    const cfg = cfgMap[profile];

    // Classifica per lega da db.teamStats
    const standingsByLeague = new Map<string, (TeamStatRow & { rank: number; total: number; gd: number; obiettivo: string })[]>();
    const groupedStats = new Map<string, TeamStatRow[]>();
    for (const ts of db.teamStats) {
      const arr = groupedStats.get(ts.league_code) || [];
      arr.push(ts);
      groupedStats.set(ts.league_code, arr);
    }
    for (const [lcode, list] of groupedStats.entries()) {
      const sorted = [...list].sort((a, b) => {
        const gdA = a.goals_for_home + a.goals_for_away - (a.goals_against_home + a.goals_against_away);
        const gdB = b.goals_for_home + b.goals_for_away - (b.goals_against_home + b.goals_against_away);
        return b.points - a.points || gdB - gdA;
      });
      const total = sorted.length;
      const top4Pts = sorted[Math.min(3, total - 1)]?.points || 0;
      const bot3Pts = sorted[Math.max(0, total - 3)]?.points || 0;
      standingsByLeague.set(
        lcode,
        sorted.map((s, idx) => {
          const rank = idx + 1;
          const gd = s.goals_for_home + s.goals_for_away - (s.goals_against_home + s.goals_against_away);
          const obiettivo =
            total >= 8
              ? rank <= 4 || top4Pts - s.points <= 3
                ? 'vertice/Champions'
                : rank <= 7
                ? 'zona Europa'
                : rank >= total - 3 || s.points - bot3Pts <= 3
                ? 'lotta salvezza'
                : 'metà classifica'
              : rank <= Math.max(1, Math.floor(total / 2))
              ? 'alta classifica'
              : 'bassa classifica';
          return { ...s, rank, total, gd, obiettivo };
        })
      );
    }

    const findStand = (lcode: string, team: string) => {
      const rows = standingsByLeague.get(lcode) || [];
      const low = team.toLowerCase();
      const found = rows.find((r) => r.team_name.toLowerCase() === low || r.team_name.toLowerCase().includes(low) || low.includes(r.team_name.toLowerCase()));
      if (!found) return null;
      return {
        pos: `${found.rank}/${found.total}`,
        punti: found.points,
        diff_reti: found.gd,
        obiettivo: found.obiettivo,
        gare_casa: found.played_home,
        gare_trasferta: found.played_away,
        media_gf_casa: found.played_home > 0 ? round(found.goals_for_home / found.played_home, 2) : null,
        media_gs_casa: found.played_home > 0 ? round(found.goals_against_home / found.played_home, 2) : null,
        media_gf_trasferta: found.played_away > 0 ? round(found.goals_for_away / found.played_away, 2) : null,
        media_gs_trasferta: found.played_away > 0 ? round(found.goals_against_away / found.played_away, 2) : null,
      };
    };

    const matchById = new Map<number, MatchAnalysis>();
    const optionLookup = new Map<string, AiRecommendedPick>();
    const dossier: any[] = [];
    interface PCand extends AiRecommendedPick {
      _score: number;
      _inBand: boolean;
    }
    const poissonCands: PCand[] = [];
    let standingsHits = 0;
    let rssHits = 0;
    let derbyHits = 0;

    for (const m of targetMatches) {
      const a = buildMatchAnalysis(db, m);
      matchById.set(a.id, a);
      const matchLabel = `${a.home_team} - ${a.away_team}`;
      const mvMap = new Map(a.movements.map((mv) => [`${mv.market}||${mv.selection}`, mv]));
      const vbMap = new Map(a.value_bets.map((vb) => [`${vb.market}||${vb.selection}`, vb]));
      const marketsDossier: Record<string, any[]> = {};

      for (const mktCode of ['1X2', 'OU25', 'BTTS'] as const) {
        const pSels = a.poisson.markets[mktCode] || {};
        const mktData = a.markets[mktCode];
        const consMap = mktData?.consensus || {};
        const rows: any[] = [];
        for (const [sel, pInfo] of Object.entries(pSels)) {
          const c = consMap[sel];
          if (!c) continue;
          const prob = pInfo.prob;
          const probPct = round(prob * 100, 2);
          const bestOdd = round(c.best_odds, 2);
          const avgOdd = round(c.avg_odds ?? bestOdd, 2);
          const spreadPct = round(c.odds_spread_pct ?? 0, 2);
          const edgePct = round((prob * bestOdd - 1) * 100, 2);
          const kf = ((bestOdd - 1) * prob - (1 - prob)) / Math.max(bestOdd - 1, 0.01);
          const kellyQ = round(Math.max(0, kf * 0.25) * 100, 2);
          const mv = mvMap.get(`${mktCode}||${sel}`);
          const vb = vbMap.get(`${mktCode}||${sel}`);
          const confScore = vb
            ? vb.confidence_score
            : Math.min(95, Math.max(30, Math.round(probPct * 0.7 + Math.max(0, edgePct) * 3.5 + 15)));
          const confLabel: 'Alto' | 'Medio' | 'Basso' = vb
            ? vb.confidence
            : edgePct >= 5 && probPct >= 45
            ? 'Alto'
            : edgePct >= 1.5 || (prob >= 0.55 && edgePct >= -1.5)
            ? 'Medio'
            : 'Basso';
          const baseK = kellyQ > 0 ? kellyQ : cfg.minPct;
          const stakePct = round(Math.max(cfg.minPct, Math.min(cfg.maxPct, baseK * cfg.mult)), 2);
          const stakeUnits = round(Math.max(0.5, Math.min(5.0, Math.round(stakePct * 2) / 2)), 1);
          const stakeAmount = round(Math.max(bankroll >= 10 ? 1 : 0.5, (bankroll * stakePct) / 100), 2);

          const opt: AiRecommendedPick = {
            match_id: a.id,
            league_name: a.league_name,
            match_label: matchLabel,
            commence_time: a.commence_time,
            market: mktCode,
            selection: sel,
            best_odds: bestOdd,
            best_bookmaker: c.best_bookmaker,
            model_prob_pct: probPct,
            model_fair_odds: pInfo.fair_odds,
            market_fair_prob_pct: c.fair_prob_pct,
            edge_pct: edgePct,
            confidence: confLabel,
            confidence_score: confScore,
            kelly_quarter_pct: kellyQ,
            suggested_stake_pct: stakePct,
            suggested_stake_units: stakeUnits,
            suggested_stake_amount: stakeAmount,
            movement: mv
              ? {
                  opening_avg_odds: mv.opening_avg_odds,
                  current_avg_odds: mv.current_avg_odds,
                  pct_change: mv.pct_change,
                  direction: mv.direction,
                }
              : null,
            rationale: `Il modello Poisson stima ${probPct}% (fair ${pInfo.fair_odds}) vs mercato ${c.fair_prob_pct}%; miglior quota ${bestOdd.toFixed(2)} su ${c.best_bookmaker} (edge ${edgePct >= 0 ? '+' : ''}${edgePct}%).`,
          };
          optionLookup.set(`${a.id}||${mktCode}||${sel}`, opt);
          rows.push({
            esito: sel,
            prob_poisson_pct: probPct,
            prob_mercato_fair_pct: c.fair_prob_pct,
            miglior_quota: bestOdd,
            quota_media: avgOdd,
            spread_vs_media_pct: spreadPct,
            bookmaker: c.best_bookmaker,
            num_bookmaker: c.bookmaker_count,
            aggio_medio_pct: mktData?.avg_margin_pct ?? 0,
            edge_pct: edgePct,
          });

          let inBand = false;
          let score = 0;
          if (profile === 'PRUDENTE') {
            inBand = bestOdd >= 1.25 && bestOdd <= 2.25 && probPct >= 44 && edgePct >= 0;
            score = probPct * 1.15 + confScore * 0.85 + edgePct * 2.2 - Math.max(0, bestOdd - 2.2) * 18;
          } else if (profile === 'AGGRESSIVO') {
            inBand = bestOdd >= 1.95 && edgePct >= 3;
            score = edgePct * 3.8 + bestOdd * 11 + confScore * 0.4;
          } else {
            inBand = bestOdd >= 1.45 && bestOdd <= 3.15 && edgePct >= 2;
            score = edgePct * 2.8 + confScore * 0.85 + probPct * 0.55;
          }
          if (inBand) score += 25;
          if (mv?.direction === 'CALO') score += 6;
          if (vb || explicitIds.length > 0 || (prob >= 0.45 && edgePct >= -2.5)) {
            poissonCands.push({ ...opt, _score: score, _inBand: inBand });
          }
        }
        if (rows.length) marketsDossier[mktCode] = rows;
      }

      const hStand = findStand(a.league_code, a.home_team);
      const aStand = findStand(a.league_code, a.away_team);
      if (hStand || aStand) standingsHits += 1;
      const isDerby = isDerbyBrowser(a.home_team, a.away_team);
      if (isDerby) derbyHits += 1;
      const cachedNews = db.newsCache[a.id]?.summary;
      if (cachedNews) rssHits += 1;
      const derived = a.poisson.derived_markets;
      const coverage = derived
        ? {
            '1X_pct': derived.DC?.['1X']?.prob_pct,
            X2_pct: derived.DC?.X2?.prob_pct,
            Over15_pct: derived.OU15?.['Over 1.5']?.prob_pct,
            Under35_pct: derived.OU35?.['Under 3.5']?.prob_pct,
          }
        : undefined;

      dossier.push({
        match_id: a.id,
        partita: matchLabel,
        campionato: a.league_name,
        orario: a.commence_time.slice(0, 16),
        is_derby: isDerby,
        forma: { casa: a.home_form, trasferta: a.away_form },
        classifica: hStand || aStand ? { casa: hStand, trasferta: aStand } : undefined,
        gol_attesi_poisson: { casa: a.poisson.lambda_home, trasferta: a.poisson.lambda_away },
        top_risultati_esatti: (a.poisson.top_scores || []).slice(0, 4).map((t) => `${t.score} (${t.probability}%)`),
        mercati_copertura_poisson: coverage,
        mercati: marketsDossier,
        movimenti_quote: a.movements.slice(0, 4).map((mv) => ({
          mercato: mv.market,
          esito: mv.selection,
          apertura: mv.opening_avg_odds,
          attuale: mv.current_avg_odds,
          variazione_pct: mv.pct_change,
          direzione: mv.direction,
        })),
        notizie_rss: cachedNews ? cachedNews.slice(0, 300) : undefined,
      });
    }

    poissonCands.sort((a, b) => Number(b._inBand) - Number(a._inBand) || b._score - a._score);
    const poissonBaseline: AiRecommendedPick[] = [];
    const usedP = new Set<number>();
    for (const c of poissonCands) {
      if (usedP.has(c.match_id)) continue;
      usedP.add(c.match_id);
      const { _score, _inBand, ...clean } = c;
      poissonBaseline.push(clean);
      if (poissonBaseline.length >= effectiveMax) break;
    }

    const context_signals: AiContextSignals = {
      matches_in_dossier: dossier.length,
      standings_used: standingsHits > 0,
      rss_matches: rssHits,
      derbies_detected: derbyHits,
      injuries_api_used: false,
    };

    return { dossier, matchById, optionLookup, poissonBaseline, context_signals };
  };

  const buildActiveBrowserPrompt = (
    profile: 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO',
    bankroll: number,
    dossier: any[],
    effectiveMax: number,
    explicitIds: number[],
    betMode: 'SINGOLE' | 'MULTIPLA',
    includeRiskWarning: boolean
  ) => {
    const profileRules =
      profile === 'PRUDENTE'
        ? 'privilegia alta probabilità reale (stima AI >= 48%), quote contenute (~1.25–2.25) e bassa varianza; evita trap_risk Alto e preferisci PASSA in passed_matches sulle partite incerte'
        : profile === 'AGGRESSIVO'
        ? 'punta su quote >= 1.90 ed edge interessanti supportati da almeno 2 segnali concreti (forma, classifica, spread bookmaker, movimenti o news)'
        : 'cerca equilibrio tra stima AI, edge %, classifica/motivazioni, forma, spread bookmaker e movimenti quote (~1.45–3.15), scartando in passed_matches le value bet trappola';
    const selectionRule =
      betMode === 'MULTIPLA'
        ? `Modalità MULTIPLA: scegli da 2 a ${effectiveMax} gambe coerenti (max 1 per partita, evita trap_risk Alto) e segnala in passed_matches eventuali trappole scartate.`
        : explicitIds.length > 0
        ? `Analizza ESATTAMENTE le ${dossier.length} partite selezionate: per ciascuna scegli il miglior mercato/esito in picks OPPURE inseriscila in passed_matches (NO BET) se troppo rischiosa.`
        : `Scegli autonomamente fino a ${effectiveMax} giocate migliori dal dossier (max 1 per partita) e segnala in passed_matches eventuali partite trappola/incerte da evitare.`;
    const availMkts = Array.from(new Set(dossier.flatMap((d) => Object.keys(d.mercati || {})))).sort();
    const mktsHint = availMkts.length ? availMkts.join(' | ') : '1X2 | OU25';
    const summaryKey = includeRiskWarning ? 'strategy_summary' : 'overall_view';
    const riskField = includeRiskWarning ? '"risk_warning":"1 frase gestione rischio",' : '';
    return `Agisci come analista calcistico senior e selettore attivo per Calcio Lab.
Profilo: ${profile} (${profileRules}). Modalità: ${betMode}. Bankroll: ${bankroll}€.
${selectionRule}
Integra TUTTI i segnali del dossier (classifica, casa/trasferta, forma, derby, top risultati esatti, coperture Poisson, spread bookmaker, movimenti quote e news) e NON copiare ciecamente l'edge più alto.
Usa ESCLUSIVAMENTE match_id, mercati (${mktsHint}) ed esiti esatti presenti dentro "mercati" nel dossier JSON.
DOSSIER PARTITE ARRICCHITO (JSON):
${JSON.stringify(dossier)}
Rispondi SOLO con JSON valido:
{"${summaryKey}":"2-3 frasi in italiano",${riskField}"picks":[{"match_id":123,"market":"${mktsHint}","selection":"1","ai_prob_pct":58.0,"delta_vs_poisson":"motivo correzione vs Poisson","trap_risk":"Basso|Medio|Alto","key_factors_pro":["pro 1","pro 2"],"key_factors_contra":["rischio 1"],"confidence":"Alto|Medio|Basso","stake_units":1.5,"rationale":"2 frasi"}],"passed_matches":[{"match_id":456,"trap_risk":"Alto","reason":"motivo NO BET"}]}`;
  };

  const parseActiveBrowserDecision = (
    raw: string,
    matchById: Map<number, MatchAnalysis>,
    optionLookup: Map<string, AiRecommendedPick>,
    profile: 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO',
    bankroll: number,
    effectiveMax: number
  ) => {
    const parsed = extractJsonObjectBrowser(raw);
    const summary = String(parsed.strategy_summary || parsed.overall_view || parsed.sintesi || '').trim();
    const riskWarning = String(parsed.risk_warning || '').trim();
    const bounds =
      profile === 'PRUDENTE'
        ? { minPct: 0.5, maxPct: 2.5 }
        : profile === 'AGGRESSIVO'
        ? { minPct: 1.5, maxPct: 7.0 }
        : { minPct: 1.0, maxPct: 4.5 };

    const resolveMid = (item: any): number | null => {
      let mid = Number(item?.match_id ?? item?.id);
      if (!Number.isFinite(mid) || !matchById.has(mid)) {
        const numM = String(item?.match_id ?? item?.id ?? '').match(/\d+/);
        if (numM) mid = Number(numM[0]);
      }
      if (!Number.isFinite(mid) || !matchById.has(mid)) {
        const pLbl = String(item?.partita || item?.match_label || item?.match || '').toLowerCase();
        if (pLbl) {
          for (const [cid, cm] of matchById.entries()) {
            if (pLbl.includes(cm.home_team.toLowerCase()) && pLbl.includes(cm.away_team.toLowerCase())) {
              mid = cid;
              break;
            }
          }
        }
      }
      if ((!Number.isFinite(mid) || !matchById.has(mid)) && matchById.size === 1) {
        mid = Array.from(matchById.keys())[0];
      }
      return Number.isFinite(mid) && matchById.has(mid) ? mid : null;
    };

    const cleanTrap = (v: any): 'Basso' | 'Medio' | 'Alto' | null => {
      const s = String(v || '').trim();
      const cap = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
      return cap === 'Basso' || cap === 'Medio' || cap === 'Alto' ? cap : null;
    };

    const rawPicks =
      (Array.isArray(parsed.picks) && parsed.picks) ||
      (Array.isArray(parsed.pronostici) && parsed.pronostici) ||
      (Array.isArray(parsed.recommendations) && parsed.recommendations) ||
      (Array.isArray(parsed.giocate) && parsed.giocate) ||
      (parsed.market || parsed.mercato || parsed.selection || parsed.esito ? [parsed] : []);

    const passTokens = new Set(['passa', 'pass', 'no bet', 'nobet', 'no_bet', 'skip', 'salta', 'nessuna', 'evita']);
    const picks: AiRecommendedPick[] = [];
    const passed_matches: AiPassedMatch[] = [];
    const seenPick = new Set<number>();
    const seenPass = new Set<number>();

    for (const rp of rawPicks) {
      if (!rp || typeof rp !== 'object') continue;
      const mid = resolveMid(rp);
      if (mid == null || seenPick.has(mid)) continue;
      const mObj = matchById.get(mid)!;
      const rawMkt = String(rp.market || rp.mercato || '');
      const rawSel = String(rp.selection || rp.esito || rp.pick || rp.segno || '');
      if (passTokens.has(rawSel.trim().toLowerCase()) || passTokens.has(rawMkt.trim().toLowerCase())) {
        if (!seenPass.has(mid)) {
          seenPass.add(mid);
          passed_matches.push({
            match_id: mid,
            match_label: `${mObj.home_team} - ${mObj.away_team}`,
            league_name: mObj.league_name,
            trap_risk: cleanTrap(rp.trap_risk) || 'Alto',
            reason: String(rp.rationale || rp.reason || 'Partita troppo incerta per il profilo scelto.').slice(0, 260),
          });
        }
        continue;
      }

      const [mktNorm, selNorm] = normalizeMarketSelectionBrowser(rawMkt, rawSel, mObj.home_team, mObj.away_team);
      let opt = optionLookup.get(`${mid}||${mktNorm}||${selNorm}`);
      if (!opt) {
        for (const [k, v] of optionLookup.entries()) {
          if (k.startsWith(`${mid}||`) && v.selection.toLowerCase() === selNorm.toLowerCase()) {
            opt = v;
            break;
          }
        }
      }
      if (!opt) continue;
      seenPick.add(mid);

      const trapRisk = cleanTrap(rp.trap_risk);
      const confRaw = String(rp.confidence || rp.fiducia || '').trim();
      const confCap = confRaw.charAt(0).toUpperCase() + confRaw.slice(1).toLowerCase();
      const conf: 'Alto' | 'Medio' | 'Basso' =
        confCap === 'Alto' || confCap === 'Medio' || confCap === 'Basso' ? confCap : opt.confidence;

      let aiProb: number | null = null;
      let aiEdge: number | null = null;
      const rawP = rp.ai_prob_pct ?? rp.prob_ai_pct;
      if (rawP != null) {
        let pVal = Number(String(rawP).replace('%', '').replace(',', '.').trim());
        if (Number.isFinite(pVal)) {
          if (pVal > 0 && pVal <= 1) pVal *= 100;
          if (pVal >= 3 && pVal <= 97) {
            aiProb = round(pVal, 1);
            aiEdge = round(((aiProb / 100) * opt.best_odds - 1) * 100, 2);
          }
        }
      }

      const suRaw = Number(rp.stake_units ?? rp.stake);
      let suBase = Number.isFinite(suRaw) ? suRaw : opt.suggested_stake_units;
      if (trapRisk === 'Alto') suBase = Math.min(suBase, profile === 'PRUDENTE' ? 1.0 : 1.5);
      const stakePct = round(Math.max(bounds.minPct, Math.min(bounds.maxPct, suBase)), 2);
      const stakeUnits = round(Math.max(0.5, Math.min(5.0, Math.round(stakePct * 2) / 2)), 1);
      const stakeAmt = round(Math.max(bankroll >= 10 ? 1 : 0.5, (bankroll * stakePct) / 100), 2);

      const keyPro = Array.isArray(rp.key_factors_pro)
        ? rp.key_factors_pro.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 3)
        : [];
      const keyContra = Array.isArray(rp.key_factors_contra)
        ? rp.key_factors_contra.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 3)
        : [];

      picks.push({
        ...opt,
        confidence: conf,
        suggested_stake_units: stakeUnits,
        suggested_stake_pct: stakePct,
        suggested_stake_amount: stakeAmt,
        ai_prob_pct: aiProb,
        ai_edge_pct: aiEdge,
        delta_vs_poisson: String(rp.delta_vs_poisson || '').trim().slice(0, 200) || null,
        trap_risk: trapRisk,
        key_factors_pro: keyPro,
        key_factors_contra: keyContra,
        rationale: String(rp.rationale || rp.motivazione || rp.spiegazione || '').trim() || opt.rationale,
      });
      if (picks.length >= effectiveMax) break;
    }

    const rawPassed = parsed.passed_matches || parsed.scartate || parsed.no_bet || [];
    if (Array.isArray(rawPassed)) {
      for (const pm of rawPassed) {
        if (!pm || typeof pm !== 'object') continue;
        const mid = resolveMid(pm);
        if (mid == null || seenPick.has(mid) || seenPass.has(mid)) continue;
        const mObj = matchById.get(mid)!;
        seenPass.add(mid);
        passed_matches.push({
          match_id: mid,
          match_label: `${mObj.home_team} - ${mObj.away_team}`,
          league_name: mObj.league_name,
          trap_risk: cleanTrap(pm.trap_risk) || 'Medio',
          reason: String(pm.reason || pm.motivazione || 'Partita scartata per rischio elevato.').slice(0, 260),
        });
      }
    }

    return { summary, riskWarning, picks, passed_matches };
  };

  if (path === '/api/ai/recommendations' && method === 'POST') {
    const body = readBody();
    const profile = (['PRUDENTE', 'BILANCIATO', 'AGGRESSIVO'].includes(
      String(body.risk_profile || '').toUpperCase()
    )
      ? String(body.risk_profile).toUpperCase()
      : 'BILANCIATO') as 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
    const mode = (String(body.bet_mode || '').toUpperCase() === 'MULTIPLA'
      ? 'MULTIPLA'
      : 'SINGOLE') as 'SINGOLE' | 'MULTIPLA';
    const maxPicks = Math.max(1, Math.min(10, Number(body.max_picks || 3)));
    const bankroll = Math.max(5, Number(body.bankroll || 100));
    const leagueFilter = body.league_name ? String(body.league_name).trim() : null;
    const explicitIds: number[] = Array.isArray(body.match_ids)
      ? body.match_ids.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n)).slice(0, 10)
      : [];
    const effectiveMax = explicitIds.length > 0 ? explicitIds.length : maxPicks;

    const forcedProv = String(body.provider_override || '').trim().toLowerCase();
    const availEntries = getOrderedBrowserProviderEntries(db, currentUser);
    const hasConfigured = forcedProv && ['gemini', 'openrouter', 'deepseek', 'openai'].includes(forcedProv)
      ? availEntries.some((e) => e.provider === forcedProv)
      : availEntries.length > 0;
    if (forcedProv && ['gemini', 'openrouter', 'deepseek', 'openai'].includes(forcedProv) && !hasConfigured) {
      throw new ApiError(400, `Il provider '${BROWSER_PROVIDER_LABELS[forcedProv as AiProviderId]}' non è configurato nelle Impostazioni.`);
    }

    const nowMs = Date.now();
    let poolMatches = db.matches.filter((m) => m.status !== 'FINISHED' && Date.parse(m.commence_time) > nowMs);
    if (!poolMatches.length) poolMatches = db.matches.filter((m) => m.status !== 'FINISHED');
    if (!poolMatches.length) poolMatches = [...db.matches];

    const available_leagues = Array.from(new Set(poolMatches.map((m) => m.league_name))).sort();
    if (explicitIds.length > 0) {
      const wanted = new Set(explicitIds);
      poolMatches = db.matches.filter((m) => wanted.has(m.id));
    } else if (leagueFilter && leagueFilter.toUpperCase() !== 'ALL') {
      poolMatches = poolMatches.filter((m) => m.league_name.toLowerCase() === leagueFilter.toLowerCase());
    }
    poolMatches = poolMatches.slice(0, hasConfigured ? 14 : 30);

    if (body.include_btts !== false && poolMatches.length > 0) {
      const nearPool = poolMatches.filter((m) => Date.parse(m.commence_time) <= nowMs + 72 * 3600_000);
      const bttsAutoBase = nearPool.length ? nearPool : poolMatches;
      const bttsScope = explicitIds.length > 0 ? poolMatches : bttsAutoBase.slice(0, Math.min(4, Math.max(effectiveMax, 3)));
      await syncBttsForMatchesBrowser(db, bttsScope, currentUser, false, 360);
    }

    const { dossier, matchById, optionLookup, poissonBaseline, context_signals } = buildRichBrowserDossier(
      poolMatches,
      profile,
      bankroll,
      explicitIds,
      effectiveMax
    );

    let cleanPicks: AiRecommendedPick[] = poissonBaseline;
    let passedMatches: AiPassedMatch[] = [];
    let selectionMode: 'ai_active' | 'local_fallback' = 'local_fallback';
    let strategySummary = '';
    let riskWarning =
      'Gioca responsabilmente (18+, bookmaker ADM): la varianza sul singolo evento resta alta; rispetta sempre il budget.';
    let provider = 'motore-statistico-locale';

    if (hasConfigured && dossier.length > 0) {
      consumeAiQuota(db);
      try {
        const llmPrompt = buildActiveBrowserPrompt(profile, bankroll, dossier, effectiveMax, explicitIds, mode, true);
        const { text: raw, providerLabel } = await callLlmFromBrowserWithMeta(db, ADVISORY_SYSTEM_PROMPT, llmPrompt, {
          user: currentUser,
          providerOverride: forcedProv || null,
        });
        const decision = parseActiveBrowserDecision(raw, matchById, optionLookup, profile, bankroll, effectiveMax);
        if (decision.picks.length > 0 || decision.passed_matches.length > 0) {
          cleanPicks = decision.picks;
          passedMatches = decision.passed_matches;
          if (decision.summary) strategySummary = decision.summary;
          if (decision.riskWarning) riskWarning = decision.riskWarning;
          provider = providerLabel;
          selectionMode = 'ai_active';
        } else {
          provider = 'motore-statistico-locale-fallback';
        }
      } catch {
        provider = 'motore-statistico-locale-fallback';
      }
    }

    let accumulator: AiRecommendationsResponse['accumulator'] = null;
    if (mode === 'MULTIPLA' && cleanPicks.length >= 2) {
      let combOdds = 1;
      let combProb = 1;
      let combAiProb = 1;
      const hasAiProbs = cleanPicks.every((p) => p.ai_prob_pct != null);
      for (const p of cleanPicks) {
        combOdds *= p.best_odds;
        combProb *= p.model_prob_pct / 100;
        if (hasAiProbs) combAiProb *= (p.ai_prob_pct as number) / 100;
      }
      const effProb = hasAiProbs ? combAiProb : combProb;
      const combEdge = (effProb * combOdds - 1) * 100;
      const kellyAcc = ((combOdds - 1) * effProb - (1 - effProb)) / Math.max(combOdds - 1, 0.01);
      const accPct = round(Math.max(0.5, Math.min(2.5, Math.max(0, kellyAcc * 0.25) * 100)), 2);
      const accUnits = round(Math.max(0.5, Math.min(2.5, Math.round(accPct * 2) / 2)), 1);
      const accAmount = round(Math.max(bankroll >= 10 ? 1 : 0.5, (bankroll * accPct) / 100), 2);
      accumulator = {
        legs_count: cleanPicks.length,
        combined_odds: round(combOdds, 2),
        combined_model_prob_pct: round(combProb * 100, 2),
        combined_ai_prob_pct: hasAiProbs ? round(combAiProb * 100, 2) : undefined,
        combined_edge_pct: round(combEdge, 2),
        suggested_stake_pct: accPct,
        suggested_stake_units: accUnits,
        suggested_stake_amount: accAmount,
        potential_return: round(accAmount * combOdds, 2),
      };
    }

    if (!strategySummary) {
      strategySummary =
        !cleanPicks.length && passedMatches.length
          ? `Con profilo ${profile} l'AI ha scelto di non forzare giocate (${passedMatches.length} partite scartate come NO BET).`
          : !cleanPicks.length
          ? 'Nessuna partita disponibile per i filtri selezionati.'
          : accumulator
          ? `Multipla da ${accumulator.legs_count} selezioni (${profile}): quota totale ${accumulator.combined_odds}, probabilità Poisson ${accumulator.combined_model_prob_pct}%, stake suggerito ${accumulator.suggested_stake_amount}€ (${accumulator.suggested_stake_units}u).`
          : `Selezionate ${cleanPicks.length} giocate singole (${profile}) con edge medio ${round(
              cleanPicks.reduce((a, b) => a + b.edge_pct, 0) / cleanPicks.length,
              2
            )}% e gestione stake tramite Kelly frazionario.`;
    }

    const resultPayload = {
      risk_profile: profile,
      bet_mode: mode,
      bankroll,
      league_filter: leagueFilter || 'ALL',
      strategy_summary: strategySummary,
      risk_warning: riskWarning,
      picks: cleanPicks,
      passed_matches: passedMatches,
      selection_mode: selectionMode,
      context_signals,
      accumulator,
      available_leagues,
      provider,
    };
    const picksWord = cleanPicks.length === 1 ? 'giocata' : 'giocate';
    const lgSuffix = leagueFilter && leagueFilter.toUpperCase() !== 'ALL' ? ` • ${leagueFilter}` : '';
    const hist = recordAiHistory(
      'RECOMMENDATIONS',
      `Consigli ${profile} • ${mode} (${cleanPicks.length} ${picksWord})${lgSuffix}`,
      {
        risk_profile: profile,
        bet_mode: mode,
        max_picks: effectiveMax,
        bankroll,
        league_name: leagueFilter || 'ALL',
        match_ids: explicitIds,
      },
      resultPayload,
      provider
    );
    return {
      ...resultPayload,
      history_id: hist.id,
      created_at: hist.created_at,
      requested_by: hist.user,
      quota: getAiQuota(db, currentUser),
    } as AiRecommendationsResponse as T;
  }

  if (path === '/api/ai/compare/predictions' && method === 'POST') {
    const body = readBody();
    const profile = (['PRUDENTE', 'BILANCIATO', 'AGGRESSIVO'].includes(
      String(body.risk_profile || '').toUpperCase()
    )
      ? String(body.risk_profile).toUpperCase()
      : 'BILANCIATO') as 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
    const maxPicks = Math.max(1, Math.min(6, Number(body.max_picks || 3)));
    const bankroll = Math.max(5, Number(body.bankroll || 100));
    const leagueFilter = body.league_name ? String(body.league_name).trim() : null;
    const explicitIds: number[] = Array.isArray(body.match_ids)
      ? body.match_ids.map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n)).slice(0, 6)
      : [];
    const effectiveMax = explicitIds.length > 0 ? explicitIds.length : maxPicks;
    const reqProviders: string[] = Array.isArray(body.providers)
      ? body.providers.map((p: any) => String(p || '').trim().toLowerCase()).filter(Boolean)
      : [];

    const allUnique = getUniqueBrowserProviders(db, currentUser);
    const targets = reqProviders.length
      ? reqProviders
          .map((p) => allUnique.find((u) => u.provider === p))
          .filter((x): x is BrowserProviderEntry => Boolean(x))
      : allUnique;

    if (!targets.length) {
      throw new ApiError(
        400,
        'Nessuna chiave AI configurata per il confronto. Inserisci almeno una chiave (Gemini, OpenRouter Free, DeepSeek o OpenAI) in Impostazioni.'
      );
    }

    const qStatus = getAiQuota(db, currentUser);
    if (qStatus.remaining_today < targets.length) {
      throw new ApiError(
        429,
        `Quota giornaliera insufficiente: servono ${targets.length} chiamate per il confronto ma ne restano ${qStatus.remaining_today}.`
      );
    }
    for (let i = 0; i < targets.length; i++) consumeAiQuota(db);

    const nowMs = Date.now();
    let poolMatches = db.matches.filter((m) => m.status !== 'FINISHED' && Date.parse(m.commence_time) > nowMs);
    if (!poolMatches.length) poolMatches = db.matches.filter((m) => m.status !== 'FINISHED');
    if (!poolMatches.length) poolMatches = [...db.matches];
    const available_leagues = Array.from(new Set(poolMatches.map((m) => m.league_name))).sort();

    if (explicitIds.length > 0) {
      const wanted = new Set(explicitIds);
      poolMatches = db.matches.filter((m) => wanted.has(m.id));
    } else if (leagueFilter && leagueFilter.toUpperCase() !== 'ALL') {
      poolMatches = poolMatches.filter((m) => m.league_name.toLowerCase() === leagueFilter.toLowerCase());
    }
    poolMatches = poolMatches.slice(0, 12);

    if (body.include_btts !== false && poolMatches.length > 0) {
      const nearPool = poolMatches.filter((m) => Date.parse(m.commence_time) <= nowMs + 72 * 3600_000);
      const bttsAutoBase = nearPool.length ? nearPool : poolMatches;
      const bttsScope = explicitIds.length > 0 ? poolMatches : bttsAutoBase.slice(0, Math.min(4, Math.max(effectiveMax, 3)));
      await syncBttsForMatchesBrowser(db, bttsScope, currentUser, false, 360);
    }

    const { dossier, matchById, optionLookup, poissonBaseline, context_signals } = buildRichBrowserDossier(
      poolMatches,
      profile,
      bankroll,
      explicitIds,
      effectiveMax
    );

    const comparePrompt = buildActiveBrowserPrompt(
      profile,
      bankroll,
      dossier,
      effectiveMax,
      explicitIds,
      'SINGOLE',
      false
    );

    const results: AiComparePredictionProviderResult[] = await Promise.all(
      targets.map(async (entry): Promise<AiComparePredictionProviderResult> => {
        const t0 = performance.now();
        try {
          const raw = await callSingleBrowserEntry(entry, ADVISORY_SYSTEM_PROMPT, comparePrompt);
          const latency_ms = Math.round(performance.now() - t0);
          const decision = parseActiveBrowserDecision(raw, matchById, optionLookup, profile, bankroll, effectiveMax);

          if (!decision.picks.length && !decision.passed_matches.length) {
            return {
              provider: entry.provider,
              label: entry.label,
              model: entry.model,
              scope: entry.scope,
              status: 'error',
              latency_ms,
              overall_view: decision.summary,
              picks: [],
              passed_matches: [],
              error: "L'AI ha proposto un mercato/esito non presente tra le quote reali del dossier (es. BTTS o Doppia Chance non quotati). Riprova.",
            };
          }
          return {
            provider: entry.provider,
            label: entry.label,
            model: entry.model,
            scope: entry.scope,
            status: 'ok',
            latency_ms,
            overall_view: decision.summary || `Analisi generata da ${entry.label} (${entry.model}).`,
            picks: decision.picks,
            passed_matches: decision.passed_matches,
            error: null,
          };
        } catch (err: any) {
          return {
            provider: entry.provider,
            label: entry.label,
            model: entry.model,
            scope: entry.scope,
            status: 'error',
            latency_ms: Math.round(performance.now() - t0),
            overall_view: '',
            picks: [],
            passed_matches: [],
            error: String(err?.message || err).slice(0, 220),
          };
        }
      })
    );

    const poissonByMid = new Map(poissonBaseline.map((p) => [p.match_id, p]));
    const involvedMids: number[] = [];
    const seenInv = new Set<number>();
    for (const mid of explicitIds) {
      if (matchById.has(mid) && !seenInv.has(mid)) {
        seenInv.add(mid);
        involvedMids.push(mid);
      }
    }
    for (const r of results) {
      for (const pk of r.picks) {
        if (!seenInv.has(pk.match_id)) {
          seenInv.add(pk.match_id);
          involvedMids.push(pk.match_id);
        }
      }
      for (const pm of r.passed_matches || []) {
        if (!seenInv.has(pm.match_id)) {
          seenInv.add(pm.match_id);
          involvedMids.push(pm.match_id);
        }
      }
    }
    for (const pk of poissonBaseline) {
      if (!seenInv.has(pk.match_id)) {
        seenInv.add(pk.match_id);
        involvedMids.push(pk.match_id);
      }
    }

    const okAiCount = results.filter((r) => r.status === 'ok').length;
    const consensus_by_match: AiConsensusMatchRow[] = involvedMids.map((mid) => {
      const m = matchById.get(mid)!;
      const aiPicks: AiConsensusMatchRow['ai_picks'] = [];
      const passedByProvider: Record<string, string> = {};
      const votes = new Map<string, { market: string; selection: string; count: number }>();
      for (const r of results) {
        if (r.status !== 'ok') continue;
        const found = r.picks.find((p) => p.match_id === mid);
        if (found) {
          const k = `${found.market}||${found.selection}`;
          const prev = votes.get(k);
          votes.set(k, { market: found.market, selection: found.selection, count: (prev?.count || 0) + 1 });
          aiPicks.push({
            provider: r.provider,
            label: r.label,
            model: r.model,
            market: found.market,
            selection: found.selection,
            best_odds: found.best_odds,
            edge_pct: found.edge_pct,
            confidence: found.confidence,
            ai_prob_pct: found.ai_prob_pct ?? null,
            trap_risk: found.trap_risk ?? null,
          });
        } else {
          const fp = (r.passed_matches || []).find((pm) => pm.match_id === mid);
          if (fp) passedByProvider[r.provider] = fp.reason;
        }
      }

      let top_choice: AiConsensusMatchRow['top_choice'] = null;
      let agreement_level: AiConsensusMatchRow['agreement_level'] = 'SINGOLA';
      if (votes.size > 0) {
        const best = Array.from(votes.values()).sort((a, b) => b.count - a.count)[0];
        top_choice = {
          market: best.market,
          selection: best.selection,
          votes: best.count,
          total_ais: aiPicks.length,
        };
        if (aiPicks.length >= 2) {
          if (votes.size === 1) agreement_level = 'UNANIME';
          else if (best.count >= 2) agreement_level = 'MAGGIORANZA';
          else agreement_level = 'DIVERGENTE';
        }
      } else {
        agreement_level = 'SOLO_POISSON';
      }

      const pb = poissonByMid.get(mid);
      return {
        match_id: mid,
        match_label: `${m.home_team} - ${m.away_team}`,
        league_name: m.league_name,
        commence_time: m.commence_time,
        poisson_pick: pb
          ? {
              market: pb.market,
              selection: pb.selection,
              best_odds: pb.best_odds,
              edge_pct: pb.edge_pct,
              model_prob_pct: pb.model_prob_pct,
            }
          : null,
        ai_picks: aiPicks,
        passed_by_provider: passedByProvider,
        agreement_level,
        top_choice,
        responded_ais: okAiCount,
      };
    });

    consensus_by_match.sort(
      (a, b) => b.ai_picks.length - a.ai_picks.length || (b.top_choice?.votes || 0) - (a.top_choice?.votes || 0)
    );

    const payloadOut = {
      risk_profile: profile,
      bankroll,
      league_filter: leagueFilter || 'ALL',
      available_leagues,
      matches_analyzed: poolMatches.length,
      context_signals,
      poisson_baseline: poissonBaseline,
      results,
      consensus_by_match,
    };
    const provSummary = results.map((r) => r.provider).join(', ');
    const lgSuffix = leagueFilter && leagueFilter.toUpperCase() !== 'ALL' ? ` • ${leagueFilter}` : '';
    const scopeLabel =
      explicitIds.length > 0 && poolMatches.length <= 2
        ? ` • ${poolMatches.map((m) => `${m.home_team} - ${m.away_team}`).join(', ')}`
        : ` (${poolMatches.length} ${poolMatches.length === 1 ? 'partita' : 'partite'})${lgSuffix}`;
    let hist: AiHistoryItem | null = null;
    if (results.some((r) => r.status === 'ok')) {
      hist = recordAiHistory(
        'COMPARE_PREDICTIONS',
        `Confronto ${results.length} AI • ${profile}${scopeLabel}`,
        {
          risk_profile: profile,
          max_picks: effectiveMax,
          bankroll,
          league_name: leagueFilter || 'ALL',
          match_ids: explicitIds,
          providers: results.map((r) => r.provider),
        },
        payloadOut,
        `multi-ai: ${provSummary}`
      );
    }

    return {
      ...payloadOut,
      history_id: hist?.id,
      created_at: hist?.created_at || new Date().toISOString(),
      requested_by: hist?.user || {
        id: currentUser.id,
        username: currentUser.username,
        avatar_color: currentUser.avatar_color || '#10b981',
      },
      quota: getAiQuota(db, currentUser),
    } as AiComparePredictionsResponse as T;
  }

  if (path === '/api/ai/compare/chat' && method === 'POST') {
    const body = readBody();
    const msg = String(body.message || '').trim();
    if (!msg) throw new ApiError(400, 'Scrivi una domanda da inviare alle AI.');
    const reqProviders: string[] = Array.isArray(body.providers)
      ? body.providers.map((p: any) => String(p || '').trim().toLowerCase()).filter(Boolean)
      : [];

    const allUnique = getUniqueBrowserProviders(db, currentUser);
    const targets = reqProviders.length
      ? reqProviders
          .map((p) => allUnique.find((u) => u.provider === p))
          .filter((x): x is BrowserProviderEntry => Boolean(x))
      : allUnique;

    if (!targets.length) {
      throw new ApiError(
        400,
        'Nessuna chiave AI configurata per il confronto. Inserisci almeno una chiave (Gemini, OpenRouter Free, DeepSeek o OpenAI) in Impostazioni.'
      );
    }

    const qStatus = getAiQuota(db, currentUser);
    if (qStatus.remaining_today < targets.length) {
      throw new ApiError(
        429,
        `Quota giornaliera insufficiente: servono ${targets.length} chiamate ma ne restano ${qStatus.remaining_today}.`
      );
    }
    for (let i = 0; i < targets.length; i++) consumeAiQuota(db);

    const analyses = db.matches.slice(0, 15).map((m) => buildMatchAnalysis(db, m));
    const userStats = computeUserStats(db.bets.filter((b) => b.user_id === currentUser.id));
    const ctx = {
      utente: {
        nome: currentUser.username,
        giocate: userStats.total_bets,
        roi_pct: userStats.roi_pct,
        profitto: userStats.total_profit,
        win_rate_pct: userStats.win_rate_pct,
        clv_medio_pct: userStats.clv.avg_clv_pct,
      },
      partite: analyses.map((a) => ({
        partita: `${a.home_team} - ${a.away_team}`,
        campionato: a.league_name,
        poisson_1x2: {
          '1': a.poisson.markets['1X2']['1'].prob_pct,
          X: a.poisson.markets['1X2'].X.prob_pct,
          '2': a.poisson.markets['1X2']['2'].prob_pct,
        },
        migliori_quote_1x2: a.markets['1X2'].best_odds,
        value_bet: a.value_bets.slice(0, 3),
      })),
    };

    const prompt = `DATI ATTUALI CALCIO LAB (JSON):
${JSON.stringify(ctx)}
DOMANDA (${currentUser.username}): ${msg}
Rispondi in italiano in modo chiaro e conciso basandoti solo sui dati forniti.`;

    const results: AiCompareChatProviderResult[] = await Promise.all(
      targets.map(async (entry): Promise<AiCompareChatProviderResult> => {
        const t0 = performance.now();
        try {
          const reply = await callSingleBrowserEntry(entry, ADVISORY_SYSTEM_PROMPT, prompt);
          return {
            provider: entry.provider,
            label: entry.label,
            model: entry.model,
            scope: entry.scope,
            status: 'ok',
            latency_ms: Math.round(performance.now() - t0),
            reply,
            error: null,
          };
        } catch (err: any) {
          return {
            provider: entry.provider,
            label: entry.label,
            model: entry.model,
            scope: entry.scope,
            status: 'error',
            latency_ms: Math.round(performance.now() - t0),
            reply: '',
            error: String(err?.message || err).slice(0, 220),
          };
        }
      })
    );

    const payloadOut = { message: msg, results };
    const provSummary = results.map((r) => r.provider).join(', ');
    let hist: AiHistoryItem | null = null;
    if (results.some((r) => r.status === 'ok')) {
      hist = recordAiHistory(
        'COMPARE_CHAT',
        `Confronto ${results.length} AI: ${msg.slice(0, 110)}`,
        { message: msg, providers: results.map((r) => r.provider) },
        payloadOut,
        `multi-ai: ${provSummary}`
      );
    }

    return {
      ...payloadOut,
      history_id: hist?.id,
      created_at: hist?.created_at || new Date().toISOString(),
      requested_by: hist?.user || {
        id: currentUser.id,
        username: currentUser.username,
        avatar_color: currentUser.avatar_color || '#10b981',
      },
      quota: getAiQuota(db, currentUser),
    } as AiCompareChatResponse as T;
  }

  if (path === '/api/ai/chat' && method === 'POST') {
    const body = readBody();
    const msg = String(body.message || '').trim();
    const history: { role: string; content: string }[] = body.history || [];
    const analyses = db.matches.slice(0, 15).map((m) => buildMatchAnalysis(db, m));
    const userStats = computeUserStats(db.bets.filter((b) => b.user_id === currentUser.id));

    const ctx = {
      utente: {
        nome: currentUser.username,
        giocate: userStats.total_bets,
        roi_pct: userStats.roi_pct,
        profitto: userStats.total_profit,
        win_rate_pct: userStats.win_rate_pct,
        clv_medio_pct: userStats.clv.avg_clv_pct,
      },
      partite: analyses.map((a) => ({
        partita: `${a.home_team} - ${a.away_team}`,
        campionato: a.league_name,
        poisson_1x2: {
          '1': a.poisson.markets['1X2']['1'].prob_pct,
          X: a.poisson.markets['1X2'].X.prob_pct,
          '2': a.poisson.markets['1X2']['2'].prob_pct,
        },
        migliori_quote_1x2: a.markets['1X2'].best_odds,
        value_bet: a.value_bets.slice(0, 3),
      })),
    };

    const forcedProv = String(body.provider_override || '').trim().toLowerCase();
    const availEntries = getOrderedBrowserProviderEntries(db, currentUser);
    const hasConfigured = forcedProv && ['gemini', 'openrouter', 'deepseek', 'openai'].includes(forcedProv)
      ? availEntries.some((e) => e.provider === forcedProv)
      : availEntries.length > 0;
    if (forcedProv && ['gemini', 'openrouter', 'deepseek', 'openai'].includes(forcedProv) && !hasConfigured) {
      throw new ApiError(400, `Il provider '${BROWSER_PROVIDER_LABELS[forcedProv as AiProviderId]}' non è configurato nelle Impostazioni.`);
    }

    if (hasConfigured) {
      consumeAiQuota(db);
      try {
        const histTxt = history
          .slice(-6)
          .map((h) => `${h.role}: ${h.content}`)
          .join('\n');
        const prompt = `DATI ATTUALI CALCIO LAB (JSON):
${JSON.stringify(ctx)}
${histTxt ? `\nCRONOLOGIA:\n${histTxt}` : ''}
DOMANDA (${currentUser.username}): ${msg}
Rispondi in italiano basandoti solo sui dati forniti.`;
        const { text: reply, providerLabel: prov } = await callLlmFromBrowserWithMeta(db, ADVISORY_SYSTEM_PROMPT, prompt, {
          user: currentUser,
          providerOverride: forcedProv || null,
        });
        const hist = recordAiHistory(
          'CHAT',
          msg.slice(0, 140),
          { message: msg },
          { message: msg, reply, provider: prov },
          prov
        );
        return {
          reply,
          provider: prov,
          history_id: hist.id,
          created_at: hist.created_at,
          requested_by: hist.user,
          quota: getAiQuota(db, currentUser),
        } as T;
      } catch (err: any) {
        if (forcedProv && ['gemini', 'openrouter', 'deepseek', 'openai'].includes(forcedProv)) {
          throw new ApiError(400, `Errore dal provider ${BROWSER_PROVIDER_LABELS[forcedProv as AiProviderId]}: ${String(err?.message || err).slice(0, 180)}`);
        }
        // fallback locale sotto
      }
    }

    const q = msg.toLowerCase();
    let reply = '';
    if (/multipl|schedin|bollett|tripl/.test(q)) {
      const legs = analyses
        .filter((a) => a.value_bets.length)
        .map((a) => ({ label: `${a.home_team} - ${a.away_team}`, vb: a.value_bets[0] }))
        .slice(0, 3);
      if (legs.length < 2) {
        reply = 'Non ci sono abbastanza value bet per una multipla al momento.';
      } else {
        const comb = legs.reduce((acc, x) => acc * x.vb.best_odds, 1);
        reply = [
          'Proposta Multipla (3 selezioni):',
          ...legs.map(
            (x) =>
              `• ${x.label}: ${x.vb.market} ${x.vb.selection} @ ${x.vb.best_odds} (${x.vb.best_bookmaker}) — edge +${x.vb.edge_pct}%`
          ),
          `\nQuota totale: ${comb.toFixed(2)} | Stake prudente: 0.5–1.5% bankroll.`,
        ].join('\n');
      }
    } else if (/roi|clv|statistich|mie|mio|profitto/.test(q)) {
      reply = `Riepilogo personale (${currentUser.username}):\n• Giocate: ${userStats.total_bets} | Win Rate: ${userStats.win_rate_pct}%\n• Profitto: ${userStats.total_profit.toFixed(2)} | ROI: ${userStats.roi_pct}%\n• CLV medio: ${userStats.clv.avg_clv_pct ?? 'n/d'}%`;
    } else if (/consigl|giocar|oggi|value|edge|miglior|scommess/.test(q)) {
      const top = analyses
        .flatMap((a) => a.value_bets.map((vb) => ({ label: `${a.home_team} - ${a.away_team}`, vb })))
        .sort((a, b) => b.vb.edge_pct - a.vb.edge_pct)
        .slice(0, 4);
      reply = top.length
        ? [
            'Migliori giocate consigliate oggi (modello Poisson + confronto quote):',
            ...top.map(
              (x) =>
                `• ${x.label}: ${x.vb.market} ${x.vb.selection} @ ${x.vb.best_odds} (${x.vb.best_bookmaker}) — Poisson ${x.vb.model_prob_pct}%, edge +${x.vb.edge_pct}% [Fiducia ${x.vb.confidence}]`
            ),
            '\nUsa il generatore "Consigli Giocate AI" per scegliere profilo e salvare nel Registro.',
          ].join('\n')
        : 'Nessuna value bet attiva al momento.';
    } else {
      reply =
        'Posso aiutarti su:\n• Consigli di giornata ("Cosa mi consigli di giocare oggi?")\n• Proposte di multipla ("Fammi una multipla")\n• Statistiche personali ("Analizza il mio ROI e CLV")\nPer risposte LLM complete inserisci una chiave Gemini o OpenAI in Impostazioni & API Key.';
    }
    const hist = recordAiHistory(
      'CHAT',
      msg.slice(0, 140),
      { message: msg },
      { message: msg, reply, provider: 'locale' },
      'locale'
    );
    return {
      reply,
      provider: 'locale',
      history_id: hist.id,
      created_at: hist.created_at,
      requested_by: hist.user,
      quota: getAiQuota(db),
    } as T;
  }

  if (path === '/api/ai/parse-slip/text' && method === 'POST') {
    const text = String(readBody().text || '');
    let parsed: any = null;
    let prov = 'locale';
    if (activeAiProvider(db.settings)) {
      consumeAiQuota(db);
      try {
        const raw = await callLlmFromBrowser(
          db,
          ADVISORY_SYSTEM_PROMPT,
          `Estrai i dettagli della giocata da questo testo e rispondi SOLO con JSON valido con chiavi match_label, league_name, market, selection, odds, stake, bookmaker, notes:\n"""${text}"""`
        );
        parsed = JSON.parse(raw.replace(/^```(?:json)?|```$/gm, '').trim());
        prov = activeAiProvider(db.settings) || 'locale';
      } catch {
        // fallback regex
      }
    }
    if (!parsed) {
      parsed = regexParseSlipText(text);
      prov = 'locale';
    }
    const hist = recordAiHistory(
      'PARSE_SLIP',
      `Schedina da testo: ${parsed.match_label || text.slice(0, 60)}`,
      { source: 'text', text: text.slice(0, 400) },
      { parsed, provider: prov },
      prov
    );
    return {
      parsed,
      provider: prov,
      requires_confirmation: true,
      history_id: hist.id,
      created_at: hist.created_at,
      requested_by: hist.user,
      quota: getAiQuota(db),
    } as T;
  }

  if (path === '/api/ai/parse-slip/image' && method === 'POST') {
    if (!activeAiProvider(db.settings)) {
      return {
        parsed: null,
        provider: 'none',
        requires_confirmation: true,
        message: 'Inserisci una Gemini o OpenAI API Key in Impostazioni & API Key per leggere le foto delle schedine.',
        quota: getAiQuota(db),
      } as T;
    }
    const fd = options.body as FormData;
    const file = fd?.get('file') as File | null;
    if (!file) throw new ApiError(400, 'Nessuna immagine caricata.');
    consumeAiQuota(db);
    const b64 = await fileToBase64(file);
    const raw = await callLlmFromBrowser(
      db,
      ADVISORY_SYSTEM_PROMPT,
      'Leggi questa foto di una schedina calcistica italiana ed estrai SOLO un JSON valido con chiavi: match_label, league_name, market, selection, odds, stake, bookmaker, notes.',
      b64,
      file.type || 'image/jpeg'
    );
    const parsed = JSON.parse(raw.replace(/^```(?:json)?|```$/gm, '').trim());
    const prov = activeAiProvider(db.settings) || 'locale';
    const hist = recordAiHistory(
      'PARSE_SLIP',
      `Schedina da foto: ${parsed.match_label || 'Immagine'}`,
      { source: 'image', content_type: file.type || 'image/jpeg' },
      { parsed, provider: prov },
      prov
    );
    return {
      parsed,
      provider: prov,
      requires_confirmation: true,
      history_id: hist.id,
      created_at: hist.created_at,
      requested_by: hist.user,
      quota: getAiQuota(db),
    } as T;
  }

  throw new ApiError(404, `Endpoint non trovato: ${method} ${path}`);
}
