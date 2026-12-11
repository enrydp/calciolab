export interface User {
  id: number;
  username: string;
  is_admin: boolean;
  avatar_color: string;
  favorite_bookmaker: string;
  has_security_question?: boolean;
  created_at: string;
}

export interface RecoveryQuestionResponse {
  found: boolean;
  has_security_question: boolean;
  question: string | null;
}

export interface PasswordResetCodeInfo {
  id: number;
  user_id: number;
  username: string;
  code: string;
  expires_at: string;
  created_at: string;
}

export interface InviteCode {
  id: number;
  code: string;
  max_uses: number;
  uses_count: number;
  is_active: boolean;
  expires_at: string | null;
  created_at: string;
}

export interface SyncStatus {
  sync_interval_minutes: number;
  odds_prematch_interval_minutes?: number;
  odds_quiet_hours?: string;
  odds_lookahead_days?: number;
  odds_api_configured: boolean;
  odds_api_keys_count?: number;
  odds_api_active_slot?: number | null;
  odds_api_scope?: 'personale' | 'gruppo' | null;
  stats_api_configured: boolean;
  ai_provider: string | null;
  is_demo_mode: boolean;
  odds_last_sync: string | null;
  odds_next_sync: string | null;
  odds_requests_remaining: number | null;
  odds_requests_used: number | null;
  stats_last_sync: string | null;
}

export interface PoissonSelection {
  prob: number;
  prob_pct: number;
  fair_odds: number;
}

export interface MultigolBandItem extends PoissonSelection {
  est_adm_odds: number;
  scope: 'total' | 'home' | 'away';
  min_goals: number;
  max_goals: number;
}

export interface MultigolMarketItem {
  market_fair_prob: number;
  market_fair_prob_pct: number;
  market_fair_odds: number;
  est_adm_odds: number;
  source: string;
}

export interface MarketConsensusItem {
  fair_prob: number;
  fair_prob_pct: number;
  fair_odds: number;
  sharp_fair_prob?: number | null;
  sharp_fair_prob_pct?: number | null;
  sharp_fair_odds?: number | null;
  sharp_bookmaker?: string | null;
  edge_vs_sharp_pct?: number | null;
  has_sharp?: boolean;
  avg_odds?: number;
  odds_spread_pct?: number;
  best_odds: number;
  best_bookmaker: string;
  bookmaker_count: number;
}

export interface BookmakerDevig {
  margin_pct: number;
  overround: number;
  selections: Record<
    string,
    {
      odds: number;
      implied_prob_pct: number;
      fair_prob: number;
      fair_prob_pct: number;
      fair_odds: number;
    }
  >;
}

export interface MarketOddsData {
  avg_margin_pct: number;
  has_sharp?: boolean;
  sharp_bookmaker?: string | null;
  consensus: Record<string, MarketConsensusItem>;
  per_bookmaker: Record<string, BookmakerDevig>;
  best_odds: Record<string, { odds: number; bookmaker: string }>;
}

export interface ValueBet {
  market: string;
  selection: string;
  model_prob_pct: number;
  model_fair_odds: number;
  market_fair_prob_pct: number;
  market_fair_odds: number;
  sharp_fair_prob_pct?: number | null;
  edge_vs_sharp_pct?: number | null;
  hybrid_prob_pct?: number | null;
  hybrid_edge_pct?: number | null;
  best_odds: number;
  best_bookmaker: string;
  ev_product: number;
  edge_pct: number;
  confidence: 'Alto' | 'Medio' | 'Basso';
  confidence_score: number;
  kelly_quarter_pct: number;
}

export interface OddsMovement {
  match_id: number;
  match_label: string;
  league_name: string;
  commence_time: string;
  market: string;
  selection: string;
  opening_avg_odds: number;
  current_avg_odds: number;
  delta: number;
  pct_change: number;
  direction: 'CALO' | 'RIALZO' | 'STABILE';
  status?: string;
  history: { time: string; avg_odds: number }[];
}

export interface MatchAnalysis {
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
  home_form: string;
  away_form: string;
  poisson: {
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
  };
  markets: {
    '1X2': MarketOddsData;
    OU25: MarketOddsData;
    BTTS: MarketOddsData;
    DC?: MarketOddsData;
    OU15?: MarketOddsData;
    OU35?: MarketOddsData;
    DNB?: MarketOddsData;
  };
  multigol_market?: Record<string, MultigolMarketItem>;
  value_bets: ValueBet[];
  movements: OddsMovement[];
}

export interface Bet {
  id: number;
  user_id: number;
  match_id: number | null;
  league_name: string;
  match_label: string;
  commence_time: string | null;
  market: string;
  selection: string;
  odds: number;
  stake: number;
  bookmaker: string;
  status: 'PENDING' | 'WON' | 'LOST' | 'VOID';
  profit: number;
  closing_odds: number | null;
  closing_fair_odds: number | null;
  clv_pct: number | null;
  notes: string | null;
  is_shared: boolean;
  shared_at: string | null;
  created_at: string;
  settled_at: string | null;
}

export interface AutoSettleResponse {
  checked_count: number;
  settled_count: number;
  pending_remaining: number;
  sources_used: string[];
  settled_bets: {
    bet_id: number;
    match_label: string;
    score: string;
    market: string;
    selection: string;
    status: 'WON' | 'LOST' | 'VOID';
    profit: number;
    source: string;
  }[];
  unmatched: {
    bet_id: number;
    match_label: string;
    reason: string;
  }[];
  message: string;
}

export interface BreakdownRow {
  name: string;
  bets: number;
  wins: number;
  losses: number;
  win_rate_pct: number;
  staked: number;
  profit: number;
  roi_pct: number;
  avg_clv_pct: number | null;
}

export interface UserStats {
  total_bets: number;
  settled_bets: number;
  pending_bets: number;
  wins: number;
  losses: number;
  voids: number;
  total_staked: number;
  total_profit: number;
  roi_pct: number;
  win_rate_pct: number;
  avg_odds: number;
  avg_stake: number;
  current_win_streak: number;
  best_win_streak: number;
  clv: {
    tracked_bets: number;
    avg_clv_pct: number | null;
    beat_closing_line_count: number;
    beat_closing_line_pct: number | null;
    verdict: string;
  };
  timeline: {
    index: number;
    date: string;
    iso_date: string;
    match_label: string;
    profit_delta: number;
    cumulative_profit: number;
    cumulative_roi_pct: number;
  }[];
  by_league: BreakdownRow[];
  by_market: BreakdownRow[];
  by_bookmaker: BreakdownRow[];
}

export interface LeaderboardEntry {
  rank: number;
  user_id: number;
  username: string;
  avatar_color: string;
  favorite_bookmaker: string;
  total_bets: number;
  settled_bets: number;
  wins: number;
  losses: number;
  win_rate_pct: number;
  total_profit: number;
  roi_pct: number;
  current_win_streak: number;
  best_win_streak: number;
  avg_clv_pct: number | null;
  beat_closing_line_pct: number | null;
}

export interface BoardItem {
  id: number;
  author: { id: number; username: string; avatar_color: string };
  match_id: number | null;
  league_name: string;
  match_label: string;
  commence_time: string | null;
  market: string;
  selection: string;
  odds: number;
  stake: number;
  bookmaker: string;
  status: string;
  profit: number;
  clv_pct: number | null;
  notes: string | null;
  shared_at: string;
  is_prematch_verified: boolean;
  kickoff_passed: boolean;
  comments: {
    id: number;
    user_id: number;
    username: string;
    avatar_color: string;
    content: string;
    created_at: string;
  }[];
  reactions: { emoji: string; count: number; reacted_by_me: boolean }[];
}

export interface NotificationItem {
  id: number;
  kind: string;
  title: string;
  message: string;
  match_id: number | null;
  is_read: boolean;
  created_at: string;
}

export type AiProviderId = 'gemini' | 'openrouter' | 'deepseek' | 'openai';

export interface AiConfiguredProvider {
  provider: AiProviderId;
  model: string;
  scope: 'personale' | 'gruppo';
  label: string;
}

export interface AiQuotaStatus {
  ai_enabled: boolean;
  provider: string;
  model: string;
  scope?: 'personale' | 'gruppo' | 'locale';
  available_providers?: AiConfiguredProvider[];
  daily_limit: number;
  used_today: number;
  remaining_today: number;
  summary_cache_hours: number;
}

export interface PersonalAiKeys {
  has_personal_keys: boolean;
  effective_provider: string;
  effective_scope: 'personale' | 'gruppo' | 'locale';
  gemini_configured: boolean;
  gemini_api_key_masked: string;
  gemini_model: string;
  openrouter_configured: boolean;
  openrouter_api_key_masked: string;
  openrouter_model: string;
  deepseek_configured: boolean;
  deepseek_api_key_masked: string;
  deepseek_model: string;
  openai_configured: boolean;
  openai_api_key_masked: string;
  openai_model: string;
  ai_provider_preference: 'auto' | 'gemini' | 'openrouter' | 'deepseek' | 'openai';
  the_odds_api_configured: boolean;
  the_odds_api_key_masked: string;
  football_data_configured: boolean;
  football_data_api_key_masked: string;
  api_football_configured: boolean;
  api_football_key_masked: string;
}

export interface AiNewsSummary {
  match_id: number;
  summary: string;
  sources: { title: string; source: string; published_at: string; url: string }[];
  provider: string;
  cached: boolean;
  requested_by_username?: string;
  history_id?: number;
  created_at: string;
  expires_at: string;
  quota?: AiQuotaStatus;
}

export interface AiRequestAuthor {
  id: number | null;
  username: string;
  avatar_color: string;
}

export type AiHistoryKind =
  | 'RECOMMENDATIONS'
  | 'CHAT'
  | 'NEWS_SUMMARY'
  | 'PARSE_SLIP'
  | 'COMPARE_PREDICTIONS'
  | 'COMPARE_CHAT';

export interface AiHistoryItem {
  id: number;
  kind: AiHistoryKind;
  title: string;
  provider: string;
  created_at: string;
  user: AiRequestAuthor;
  request: Record<string, any>;
  response: Record<string, any>;
}

export interface AiPassedMatch {
  match_id: number;
  match_label: string;
  league_name: string;
  trap_risk?: 'Basso' | 'Medio' | 'Alto' | string;
  reason: string;
}

export interface AiContextSignals {
  matches_in_dossier?: number;
  standings_used?: boolean;
  h2h_matches?: number;
  fatigue_matches?: number;
  derbies_detected?: number;
  sharp_matches?: number;
  extra_markets_quoted?: string[];
  multigol_enabled?: boolean;
  only_multigol?: boolean;
  multigol_market_derived_matches?: number;
  time_decay_active?: boolean;
  rss_matches?: number;
  injuries_api_used?: boolean;
  advanced_stats_used?: boolean;
  lineups_used?: boolean;
  pre_filtered_from?: number;
}

export interface AiRecommendedPick {
  match_id: number;
  league_name: string;
  match_label: string;
  commence_time: string;
  market: string;
  selection: string;
  best_odds: number;
  best_bookmaker: string;
  is_estimated_odds?: boolean;
  model_prob_pct: number;
  model_fair_odds: number;
  market_fair_prob_pct: number;
  sharp_fair_prob_pct?: number | null;
  sharp_bookmaker?: string | null;
  edge_vs_sharp_pct?: number | null;
  hybrid_prob_pct?: number | null;
  hybrid_edge_pct?: number | null;
  edge_pct: number;
  confidence: 'Alto' | 'Medio' | 'Basso';
  confidence_score: number;
  kelly_quarter_pct: number;
  suggested_stake_pct: number;
  suggested_stake_units: number;
  suggested_stake_amount: number;
  movement: {
    opening_avg_odds: number;
    current_avg_odds: number;
    pct_change: number;
    direction: 'CALO' | 'RIALZO' | 'STABILE';
  } | null;
  ai_prob_pct?: number | null;
  ai_edge_pct?: number | null;
  delta_vs_poisson?: string | null;
  trap_risk?: 'Basso' | 'Medio' | 'Alto' | null;
  key_factors_pro?: string[];
  key_factors_contra?: string[];
  rationale: string;
}

export interface AiAccumulatorSummary {
  legs_count: number;
  combined_odds: number;
  combined_model_prob_pct: number;
  combined_ai_prob_pct?: number;
  combined_edge_pct: number;
  suggested_stake_pct: number;
  suggested_stake_units: number;
  suggested_stake_amount: number;
  potential_return: number;
}

export interface AiRecommendationsResponse {
  risk_profile: 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
  bet_mode: 'SINGOLE' | 'MULTIPLA';
  bankroll: number;
  league_filter: string;
  strategy_summary: string;
  risk_warning: string;
  picks: AiRecommendedPick[];
  passed_matches?: AiPassedMatch[];
  selection_mode?: 'ai_active' | 'local_fallback';
  context_signals?: AiContextSignals;
  accumulator: AiAccumulatorSummary | null;
  available_leagues: string[];
  provider: string;
  history_id?: number;
  created_at?: string;
  requested_by?: AiRequestAuthor;
  quota?: AiQuotaStatus;
}

export interface AiComparePredictionProviderResult {
  provider: AiProviderId;
  label: string;
  model: string;
  scope: 'personale' | 'gruppo';
  status: 'ok' | 'error';
  latency_ms: number;
  overall_view: string;
  picks: AiRecommendedPick[];
  passed_matches?: AiPassedMatch[];
  error: string | null;
}

export interface AiConsensusMatchRow {
  match_id: number;
  match_label: string;
  league_name: string;
  commence_time: string;
  poisson_pick: {
    market: string;
    selection: string;
    best_odds: number;
    edge_pct: number;
    model_prob_pct: number;
  } | null;
  ai_picks: {
    provider: AiProviderId;
    label: string;
    model: string;
    market: string;
    selection: string;
    best_odds: number;
    edge_pct: number;
    confidence: 'Alto' | 'Medio' | 'Basso';
    ai_prob_pct?: number | null;
    trap_risk?: 'Basso' | 'Medio' | 'Alto' | null;
  }[];
  passed_by_provider?: Record<string, string>;
  agreement_level: 'UNANIME' | 'MAGGIORANZA' | 'DIVERGENTE' | 'SINGOLA' | 'SOLO_POISSON';
  top_choice: {
    market: string;
    selection: string;
    votes: number;
    total_ais: number;
  } | null;
  responded_ais: number;
}

export interface AiComparePredictionsResponse {
  risk_profile: 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
  bankroll: number;
  league_filter: string;
  available_leagues: string[];
  matches_analyzed: number;
  poisson_baseline: AiRecommendedPick[];
  results: AiComparePredictionProviderResult[];
  consensus_by_match: AiConsensusMatchRow[];
  context_signals?: AiContextSignals;
  history_id?: number;
  created_at?: string;
  requested_by?: AiRequestAuthor;
  quota?: AiQuotaStatus;
}

export interface AiCompareChatProviderResult {
  provider: AiProviderId;
  label: string;
  model: string;
  scope: 'personale' | 'gruppo';
  status: 'ok' | 'error';
  latency_ms: number;
  reply: string;
  error: string | null;
}

export interface AiCompareChatResponse {
  message: string;
  results: AiCompareChatProviderResult[];
  history_id?: number;
  created_at?: string;
  requested_by?: AiRequestAuthor;
  quota?: AiQuotaStatus;
}

export interface AiPerformanceMetrics {
  total_picks: number;
  settled_picks: number;
  pending_picks: number;
  won: number;
  lost: number;
  void: number;
  hit_rate_pct: number;
  avg_odds: number;
  profit_units_flat: number;
  roi_flat_pct: number;
  profit_units_staked: number;
  roi_staked_pct: number;
  brier_ai: number | null;
  brier_poisson: number | null;
  avg_clv_pct: number | null;
  beat_clv_pct: number | null;
  clv_tracked: number;
}

export interface AiPerformanceProviderRow extends AiPerformanceMetrics {
  provider: string;
  label: string;
  models: string[];
}

export interface AiPerformanceMarketRow extends AiPerformanceMetrics {
  market: string;
}

export interface AiPerformancePickRow {
  id: number;
  provider: string;
  label: string;
  model_name: string;
  match_id: number | null;
  match_label: string;
  league_name: string;
  risk_profile: string;
  market: string;
  selection: string;
  odds: number;
  stake_units: number;
  ai_prob_pct: number | null;
  model_prob_pct: number | null;
  sharp_fair_prob_pct: number | null;
  trap_risk: string | null;
  status: 'PENDING' | 'WON' | 'LOST' | 'VOID';
  score: string | null;
  profit_units_flat: number;
  clv_pct: number | null;
  created_at: string;
}

export interface AiPerformanceResponse {
  overall: AiPerformanceMetrics;
  newly_settled: number;
  by_provider: AiPerformanceProviderRow[];
  by_market: AiPerformanceMarketRow[];
  recent_picks: AiPerformancePickRow[];
}

export interface BacktestResult {
  summary: {
    total_historical_matches: number;
    evaluated_matches: number;
    min_edge_pct: number;
    market_filter: string;
    accuracy_1x2_pct: number;
    accuracy_ou25_pct: number;
    accuracy_btts_pct: number;
    brier_score_1x2: number;
    log_loss_1x2: number;
    value_bets_count: number;
    value_bets_wins: number;
    value_bets_win_rate_pct: number;
    simulated_profit_units: number;
    simulated_roi_pct: number;
    max_drawdown_units: number;
  };
  by_market: {
    market: string;
    bets: number;
    wins: number;
    win_rate_pct: number;
    profit_units: number;
    roi_pct: number;
  }[];
  by_season: {
    season: string;
    matches: number;
    accuracy_1x2_pct: number;
    bets: number;
    wins: number;
    profit_units: number;
    roi_pct: number;
  }[];
  by_league: {
    league_code: string;
    league_name: string;
    matches: number;
    accuracy_1x2_pct: number;
    bets: number;
    wins: number;
    profit_units: number;
    roi_pct: number;
  }[];
  equity_curve: { bet_num: number; date: string; profit: number }[];
}

export interface GroupSettings {
  group_name: string;
  value_bet_min_edge_pct: number;
  telegram_enabled: boolean;
  telegram_configured: boolean;
  telegram_chat_id: string;
  notify_value_bets: boolean;
  active_ai_provider: string | null;
  gemini_configured: boolean;
  gemini_api_key_masked: string;
  gemini_model: string;
  openrouter_configured: boolean;
  openrouter_api_key_masked: string;
  openrouter_model: string;
  openai_configured: boolean;
  openai_api_key_masked: string;
  openai_model: string;
  deepseek_configured: boolean;
  deepseek_api_key_masked: string;
  deepseek_model: string;
  ai_provider_preference: 'auto' | 'gemini' | 'openrouter' | 'deepseek' | 'openai';
  the_odds_api_configured: boolean;
  the_odds_api_key_1_configured?: boolean;
  the_odds_api_key_masked: string;
  the_odds_api_key_2_configured?: boolean;
  the_odds_api_key_2_masked?: string;
  the_odds_api_key_3_configured?: boolean;
  the_odds_api_key_3_masked?: string;
  the_odds_api_key_4_configured?: boolean;
  the_odds_api_key_4_masked?: string;
  the_odds_api_active_slot?: number | null;
  the_odds_api_configured_count?: number;
  football_data_configured: boolean;
  football_data_api_key_masked: string;
  api_football_configured: boolean;
  api_football_key_masked: string;
  ai_daily_limit: number;
}
