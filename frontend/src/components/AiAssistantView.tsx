import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Send,
  ShieldAlert,
  Sparkles,
  Gauge,
  Wand2,
  MessageSquare,
  TrendingUp,
  TrendingDown,
  BookmarkPlus,
  Flame,
  Shield,
  Scale,
  Layers,
  Target,
  RefreshCw,
  Search,
  Check,
  X,
  History,
  Clock,
  Trash2,
  ChevronDown,
  ChevronUp,
  Newspaper,
  FileText,
  ExternalLink,
  Users,
  User as UserIcon,
  GitCompareArrows,
  CheckCircle2,
  ClipboardList,
  Pencil,
  BarChart3,
} from 'lucide-react';
import { apiFetch } from '../api';
import {
  AiCompareChatResponse,
  AiComparePredictionsResponse,
  AiHistoryItem,
  AiHistoryKind,
  AiProviderId,
  AiQuotaStatus,
  AiRecommendationsResponse,
  AiRecommendedPick,
  AiRequestAuthor,
  MatchAnalysis,
  User,
} from '../types';
import { AiCompareView } from './AiCompareView';
import { AiPerformanceView } from './AiPerformanceView';
import { QuickBetPrefill } from './RegisterView';

interface ChatMessage {
  id: string;
  historyId?: number;
  role: 'user' | 'assistant';
  content: string;
  provider?: string;
  createdAt?: string;
  author?: AiRequestAuthor;
}

interface Props {
  currentUser: User;
  onQuickRegister?: (prefill: QuickBetPrefill) => void;
  onOpenRegister?: () => void;
}

type SubTab = 'advisor' | 'compare' | 'performance' | 'chat' | 'history';
type RiskProfile = 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
type BetMode = 'SINGOLE' | 'MULTIPLA';

const WELCOME_CHAT_MSG: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Ciao! Sono l’Assistente di Calcio Lab. Posso consigliarti giocate singole o multiple basate sul modello Poisson, confronto quote ADM, edge %, movimenti quote e notizie, oltre ad analizzare il tuo registro (ROI/CLV) e la classifica del gruppo.\n\nTutte le richieste e risposte vengono salvate automaticamente con data, ora e nome utente nello Storico AI.',
};

const SUGGESTED_PROMPTS = [
  'Cosa mi consigli di giocare oggi?',
  'Fammi una multipla con le migliori partite',
  'Quali value bet ha rilevato oggi il modello Poisson?',
  'Analizza il mio ROI e il mio Closing Line Value',
  'Mostrami la classifica aggiornata del gruppo',
];

export const AI_LEAGUE_OPTIONS: { code: string; name: string }[] = [
  { code: 'SA', name: 'Serie A' },
  { code: 'SB', name: 'Serie B' },
  { code: 'PL', name: 'Premier League' },
  { code: 'PD', name: 'La Liga' },
  { code: 'BL1', name: 'Bundesliga' },
  { code: 'CL', name: 'Champions League' },
  { code: 'EL', name: 'Europa League' },
  { code: 'ALL', name: 'Tutti i campionati' },
];

const RISK_OPTIONS: {
  id: RiskProfile;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
  activeClass: string;
}[] = [
  {
    id: 'PRUDENTE',
    label: 'Prudente',
    desc: 'Quote 1.25–2.25, alta probabilità, stake ridotto',
    icon: Shield,
    activeClass: 'bg-sky-500/20 border-sky-400/60 text-sky-200',
  },
  {
    id: 'BILANCIATO',
    label: 'Bilanciato',
    desc: 'Equilibrio tra edge %, fiducia e quota (1.45–3.15)',
    icon: Scale,
    activeClass: 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200',
  },
  {
    id: 'AGGRESSIVO',
    label: 'Aggressivo',
    desc: 'Edge elevati e quote ≥ 1.95 con varianza più alta',
    icon: Flame,
    activeClass: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
  },
];

function formatKickoff(iso: string): string {
  try {
    const dt = new Date(iso);
    return dt.toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function formatDateTimeFull(iso?: string): string {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    return dt.toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function historyItemToRecResult(item: AiHistoryItem): AiRecommendationsResponse {
  const res = item.response || {};
  return {
    risk_profile: res.risk_profile || item.request?.risk_profile || 'BILANCIATO',
    bet_mode: res.bet_mode || item.request?.bet_mode || 'SINGOLE',
    bankroll: Number(res.bankroll ?? item.request?.bankroll ?? 100),
    league_filter: res.league_filter || item.request?.league_name || 'ALL',
    strategy_summary: res.strategy_summary || '',
    risk_warning: res.risk_warning || '',
    picks: Array.isArray(res.picks) ? res.picks : [],
    passed_matches: Array.isArray(res.passed_matches) ? res.passed_matches : [],
    selection_mode: res.selection_mode,
    context_signals: res.context_signals,
    accumulator: res.accumulator || null,
    available_leagues: Array.isArray(res.available_leagues) ? res.available_leagues : [],
    provider: res.provider || item.provider || 'locale',
    history_id: item.id,
    created_at: item.created_at,
    requested_by: item.user,
  };
}

function buildChatMessagesFromHistory(items: AiHistoryItem[]): ChatMessage[] {
  const chatItems = items
    .filter((it) => it.kind === 'CHAT')
    .slice()
    .reverse();
  if (chatItems.length === 0) return [WELCOME_CHAT_MSG];

  const out: ChatMessage[] = [WELCOME_CHAT_MSG];
  for (const it of chatItems) {
    const reqMsg = String(it.response?.message || it.request?.message || it.title || '').trim();
    const reply = String(it.response?.reply || '').trim();
    if (reqMsg) {
      out.push({
        id: `hist-u-${it.id}`,
        historyId: it.id,
        role: 'user',
        content: reqMsg,
        createdAt: it.created_at,
        author: it.user,
      });
    }
    if (reply) {
      out.push({
        id: `hist-a-${it.id}`,
        historyId: it.id,
        role: 'assistant',
        content: reply,
        provider: it.response?.provider || it.provider,
        createdAt: it.created_at,
        author: it.user,
      });
    }
  }
  return out;
}

const KIND_META: Record<
  AiHistoryKind,
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  RECOMMENDATIONS: {
    label: 'Consigli AI',
    badgeClass: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
    icon: Wand2,
  },
  CHAT: {
    label: 'Chat AI',
    badgeClass: 'bg-sky-500/15 border-sky-500/40 text-sky-300',
    icon: MessageSquare,
  },
  NEWS_SUMMARY: {
    label: 'Notizie AI',
    badgeClass: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
    icon: Newspaper,
  },
  PARSE_SLIP: {
    label: 'Schedina AI',
    badgeClass: 'bg-purple-500/15 border-purple-500/40 text-purple-300',
    icon: FileText,
  },
  COMPARE_PREDICTIONS: {
    label: 'Confronto Pronostici',
    badgeClass: 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300',
    icon: GitCompareArrows,
  },
  COMPARE_CHAT: {
    label: 'Confronto Chat',
    badgeClass: 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300',
    icon: GitCompareArrows,
  },
};

export const AiAssistantView: React.FC<Props> = ({ currentUser, onQuickRegister, onOpenRegister }) => {
  const [subTab, setSubTab] = useState<SubTab>('advisor');
  const [quota, setQuota] = useState<AiQuotaStatus | null>(null);

  // Storico AI persistito su DB
  const [historyItems, setHistoryItems] = useState<AiHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(true);
  const [historyKindFilter, setHistoryKindFilter] = useState<'ALL' | AiHistoryKind>('ALL');
  const [historyUserFilter, setHistoryUserFilter] = useState<string>('ALL');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<number[]>([]);
  const [deletingHistoryId, setDeletingHistoryId] = useState<number | null>(null);

  // Stato generatore Consigli AI (scelta campionato -> caricamento partite on-demand)
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('BILANCIATO');
  const [betMode, setBetMode] = useState<BetMode>('SINGOLE');
  const [maxPicks, setMaxPicks] = useState<number>(3);
  const [bankroll, setBankroll] = useState<string>('100');
  const [selectedLeagueCode, setSelectedLeagueCode] = useState<string>('');
  const [advisorMatches, setAdvisorMatches] = useState<MatchAnalysis[]>([]);
  const [advisorMatchesLoading, setAdvisorMatchesLoading] = useState<boolean>(false);
  const [advisorMatchesError, setAdvisorMatchesError] = useState<string | null>(null);
  const leagueReqIdRef = useRef<number>(0);

  // Partite complete caricate lazy solo per il selettore rapido della Chat
  const [allMatches, setAllMatches] = useState<MatchAnalysis[]>([]);
  const [allMatchesLoaded, setAllMatchesLoaded] = useState<boolean>(false);

  const [selectedMatchIds, setSelectedMatchIds] = useState<number[]>([]);
  const [teamSearch, setTeamSearch] = useState<string>('');
  const [includeBtts, setIncludeBtts] = useState<boolean>(true);
  const [chatSelectedMatchId, setChatSelectedMatchId] = useState<string>('');
  const [recLoadingMode, setRecLoadingMode] = useState<'standard' | 'multigol' | null>(null);
  const recLoading = recLoadingMode !== null;
  const [recError, setRecError] = useState<string | null>(null);
  const [recResult, setRecResult] = useState<AiRecommendationsResponse | null>(null);

  // Selezione multipla e salvataggio diretto nel Registro senza cambiare scheda
  const [selectedPickKeys, setSelectedPickKeys] = useState<string[]>([]);
  const [savedPickKeys, setSavedPickKeys] = useState<string[]>([]);
  const [savingPickKey, setSavingPickKey] = useState<string | null>(null);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkShareToBoard, setBulkShareToBoard] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<{ text: string; isError?: boolean } | null>(null);

  // Stato Chat AI
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_CHAT_MSG]);
  const [chatScope, setChatScope] = useState<'all' | 'mine'>('all');
  const [input, setInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  // Selettore rapido del provider AI (per testare al volo una singola AI senza andare in Impostazioni)
  const [providerOverride, setProviderOverride] = useState<'auto' | AiProviderId>('auto');

  // Risultato Confronto Multi-AI riaperto dallo storico
  const [reopenedComparePred, setReopenedComparePred] = useState<AiComparePredictionsResponse | null>(null);
  const [reopenedCompareChat, setReopenedCompareChat] = useState<AiCompareChatResponse | null>(null);
  const [compareInitialMode, setCompareInitialMode] = useState<'predictions' | 'chat'>('predictions');

  const loadMatchesForLeague = async (code: string) => {
    if (!code) {
      setSelectedLeagueCode('');
      setAdvisorMatches([]);
      setSelectedMatchIds([]);
      setTeamSearch('');
      setAdvisorMatchesError(null);
      return;
    }
    const reqId = ++leagueReqIdRef.current;
    setSelectedLeagueCode(code);
    setSelectedMatchIds([]);
    setTeamSearch('');
    setAdvisorMatchesError(null);
    setAdvisorMatchesLoading(true);
    try {
      const url = code === 'ALL' ? '/api/matches' : `/api/matches?league=${encodeURIComponent(code)}`;
      const res = await apiFetch<{ matches: MatchAnalysis[] }>(url);
      if (reqId !== leagueReqIdRef.current) return;
      const list = res.matches || [];
      setAdvisorMatches(list);
      if (code === 'ALL') {
        setAllMatches(list);
        setAllMatchesLoaded(true);
      }
    } catch (err: any) {
      if (reqId !== leagueReqIdRef.current) return;
      setAdvisorMatches([]);
      setAdvisorMatchesError(err.message || 'Errore nel caricamento delle partite del campionato.');
    } finally {
      if (reqId === leagueReqIdRef.current) {
        setAdvisorMatchesLoading(false);
      }
    }
  };

  const loadAllMatchesForChat = () => {
    if (allMatchesLoaded) return;
    apiFetch<{ matches: MatchAnalysis[] }>('/api/matches')
      .then((res) => {
        setAllMatches(res.matches || []);
        setAllMatchesLoaded(true);
      })
      .catch(console.error);
  };

  const loadAiHistory = async (restoreLatest = false) => {
    setHistoryLoading(true);
    try {
      const res = await apiFetch<{ total: number; items: AiHistoryItem[] }>('/api/ai/history?limit=120');
      const items = res.items || [];
      setHistoryItems(items);
      if (restoreLatest) {
        const latestRec = items.find((it) => it.kind === 'RECOMMENDATIONS');
        if (latestRec) {
          setRecResult(historyItemToRecResult(latestRec));
        }
        setMessages(buildChatMessagesFromHistory(items));
        if (items.length > 0) {
          setExpandedHistoryIds([items[0].id]);
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    apiFetch<AiQuotaStatus>('/api/ai/status').then(setQuota).catch(console.error);
    loadAiHistory(true);
  }, []);

  const savedRecItems = useMemo(
    () => historyItems.filter((it) => it.kind === 'RECOMMENDATIONS'),
    [historyItems]
  );

  const distinctHistoryUsers = useMemo(() => {
    const names = new Set<string>();
    for (const it of historyItems) {
      if (it.user?.username) names.add(it.user.username);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [historyItems]);

  const filteredHistoryItems = useMemo(() => {
    return historyItems.filter((it) => {
      if (historyKindFilter !== 'ALL' && it.kind !== historyKindFilter) return false;
      if (historyUserFilter === 'MINE') {
        if (it.user?.id !== currentUser.id && it.user?.username !== currentUser.username) return false;
      } else if (historyUserFilter !== 'ALL') {
        if (it.user?.username !== historyUserFilter) return false;
      }
      if (historySearch.trim()) {
        const q = historySearch.trim().toLowerCase();
        const hay = [
          it.title,
          it.user?.username,
          it.provider,
          it.response?.strategy_summary,
          it.response?.reply,
          it.response?.summary,
          it.request?.message,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [historyItems, historyKindFilter, historyUserFilter, historySearch, currentUser]);

  const visibleChatMessages = useMemo(() => {
    if (chatScope === 'all') return messages;
    return messages.filter(
      (m) =>
        m.id === 'welcome' ||
        !m.author ||
        m.author.id === currentUser.id ||
        m.author.username === currentUser.username
    );
  }, [messages, chatScope, currentUser]);

  const toggleExpandHistory = (id: number) => {
    setExpandedHistoryIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleOpenSavedRec = (item: AiHistoryItem) => {
    setRecResult(historyItemToRecResult(item));
    setSubTab('advisor');
  };

  const handleOpenSavedCompare = (item: AiHistoryItem) => {
    if (item.kind === 'COMPARE_PREDICTIONS') {
      setReopenedComparePred({
        ...(item.response as AiComparePredictionsResponse),
        history_id: item.id,
        created_at: item.created_at,
        requested_by: item.user,
      });
      setCompareInitialMode('predictions');
      setSubTab('compare');
    } else if (item.kind === 'COMPARE_CHAT') {
      setReopenedCompareChat({
        ...(item.response as AiCompareChatResponse),
        history_id: item.id,
        created_at: item.created_at,
        requested_by: item.user,
      });
      setCompareInitialMode('chat');
      setSubTab('compare');
    }
  };

  const handleDeleteHistory = async (item: AiHistoryItem) => {
    if (!window.confirm(`Eliminare "${item.title}" dallo storico AI?`)) return;
    setDeletingHistoryId(item.id);
    try {
      await apiFetch(`/api/ai/history/${item.id}`, { method: 'DELETE' });
      const nextItems = historyItems.filter((x) => x.id !== item.id);
      setHistoryItems(nextItems);
      if (recResult?.history_id === item.id) {
        const nextRec = nextItems.find((x) => x.kind === 'RECOMMENDATIONS');
        setRecResult(nextRec ? historyItemToRecResult(nextRec) : null);
      }
      if (item.kind === 'CHAT') {
        setMessages(buildChatMessagesFromHistory(nextItems));
      }
    } catch (err: any) {
      alert(err.message || 'Impossibile eliminare la voce di storico.');
    } finally {
      setDeletingHistoryId(null);
    }
  };

  const toggleMatchSelection = (id: number) => {
    setSelectedMatchIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 10) return prev;
      return [...prev, id];
    });
  };

  const selectedLeagueName = useMemo(
    () => AI_LEAGUE_OPTIONS.find((l) => l.code === selectedLeagueCode)?.name || '',
    [selectedLeagueCode]
  );

  const filteredPickerMatches = useMemo(() => {
    if (!teamSearch.trim()) return advisorMatches;
    const q = teamSearch.trim().toLowerCase();
    return advisorMatches.filter(
      (m) =>
        m.home_team.toLowerCase().includes(q) ||
        m.away_team.toLowerCase().includes(q) ||
        m.league_name.toLowerCase().includes(q)
    );
  }, [advisorMatches, teamSearch]);

  useEffect(() => {
    if (subTab === 'chat') {
      loadAllMatchesForChat();
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    } else if (subTab === 'compare') {
      apiFetch<AiQuotaStatus>('/api/ai/status').then(setQuota).catch(console.error);
    }
  }, [messages, subTab]);

  const generateRecommendations = async (onlyMultigol = false) => {
    if (!selectedLeagueCode) {
      setRecError('Seleziona prima un campionato per caricare le partite.');
      return;
    }
    const parsedBankroll = Math.max(5, Number(bankroll) || 100);
    setRecLoadingMode(onlyMultigol ? 'multigol' : 'standard');
    setRecError(null);
    try {
      const res = await apiFetch<AiRecommendationsResponse>('/api/ai/recommendations', {
        method: 'POST',
        body: JSON.stringify({
          risk_profile: riskProfile,
          bet_mode: betMode,
          max_picks: selectedMatchIds.length > 0 ? selectedMatchIds.length : maxPicks,
          bankroll: parsedBankroll,
          league_name: selectedLeagueCode === 'ALL' ? null : selectedLeagueName || null,
          match_ids: selectedMatchIds.length > 0 ? selectedMatchIds : null,
          provider_override: providerOverride === 'auto' ? null : providerOverride,
          include_btts: includeBtts,
          include_multigol: onlyMultigol,
          only_multigol: onlyMultigol,
        }),
      });
      setRecResult(res);
      if (res.quota) setQuota(res.quota);
      loadAiHistory(false);
    } catch (err: any) {
      setRecError(err.message || 'Impossibile generare i consigli AI.');
    } finally {
      setRecLoadingMode(null);
    }
  };

  const getPickKey = (pick: AiRecommendedPick) => `${pick.match_id}-${pick.market}-${pick.selection}`;

  useEffect(() => {
    setSelectedPickKeys([]);
    setSavedPickKeys([]);
    setBulkFeedback(null);
  }, [recResult?.history_id, recResult?.created_at]);

  const togglePickChecked = (key: string) => {
    setSelectedPickKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const toggleSelectAllPicks = () => {
    if (!recResult?.picks.length) return;
    const unsavedKeys = recResult.picks
      .map(getPickKey)
      .filter((k) => !savedPickKeys.includes(k));
    const targetKeys = unsavedKeys.length > 0 ? unsavedKeys : recResult.picks.map(getPickKey);
    const allChecked = targetKeys.every((k) => selectedPickKeys.includes(k));
    setSelectedPickKeys(allChecked ? [] : targetKeys);
  };

  const buildPickBetPayload = (pick: AiRecommendedPick) => ({
    match_id: pick.match_id ?? null,
    league_name: (pick.league_name || 'Serie A').slice(0, 80),
    match_label: pick.match_label.slice(0, 200),
    commence_time: pick.commence_time || null,
    market: (pick.market || '1X2').slice(0, 40),
    selection: pick.selection.slice(0, 60),
    odds: Math.max(1.01, Math.min(1000, Number(pick.best_odds) || 1.5)),
    stake: Math.max(0.5, Number(pick.suggested_stake_amount) || 5),
    bookmaker: (pick.best_bookmaker || currentUser.favorite_bookmaker || 'Snai').slice(0, 60),
    status: 'PENDING',
    notes: `Consiglio AI (${recResult?.risk_profile ?? riskProfile}) • Edge ${pick.edge_pct >= 0 ? '+' : ''}${pick.edge_pct}% • Poisson ${pick.model_prob_pct}%${pick.ai_prob_pct != null ? ` • AI ${pick.ai_prob_pct}%` : ''}`.slice(0, 500),
    is_shared: bulkShareToBoard,
  });

  const handleDirectSaveSinglePick = async (pick: AiRecommendedPick) => {
    const key = getPickKey(pick);
    if (savingPickKey || bulkSaving) return;
    setSavingPickKey(key);
    setBulkFeedback(null);
    try {
      await apiFetch('/api/bets', {
        method: 'POST',
        body: JSON.stringify(buildPickBetPayload(pick)),
      });
      setSavedPickKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
      setSelectedPickKeys((prev) => prev.filter((k) => k !== key));
      setBulkFeedback({
        text: `Giocata "${pick.match_label} (${pick.market} ${pick.selection})" salvata nel Registro senza uscire dalla pagina.`,
      });
    } catch (err: any) {
      setBulkFeedback({
        text: err.message || 'Impossibile salvare la giocata nel Registro.',
        isError: true,
      });
    } finally {
      setSavingPickKey(null);
    }
  };

  const handleBulkSavePicks = async (asMultiple = false) => {
    if (!recResult || bulkSaving) return;
    const chosen = recResult.picks.filter((p) => selectedPickKeys.includes(getPickKey(p)));
    if (chosen.length === 0) return;

    setBulkSaving(true);
    setBulkFeedback(null);
    try {
      if (asMultiple && chosen.length >= 2) {
        const combOdds = Math.min(
          1000,
          Math.max(
            1.01,
            Number(chosen.reduce((acc, p) => acc * (Number(p.best_odds) || 1), 1).toFixed(2))
          )
        );
        const multStake =
          recResult.accumulator && chosen.length === recResult.picks.length
            ? recResult.accumulator.suggested_stake_amount
            : Math.max(1, Number((Math.max(5, Number(bankroll) || 100) * 0.015).toFixed(2)));
        const matchLabel = `Multipla (${chosen.length}): ${chosen.map((p) => p.match_label).join(' + ')}`.slice(0, 200);
        const selSummary = chosen.map((p) => `${p.match_label.split(' - ')[0].slice(0, 10)}:${p.selection}`).join(' | ').slice(0, 60);
        const fullLegsNote = chosen
          .map((p) => `${p.match_label} (${p.market} ${p.selection} @ ${p.best_odds.toFixed(2)})`)
          .join(' ; ');
        const leagues = Array.from(new Set(chosen.map((p) => p.league_name)));
        await apiFetch('/api/bets', {
          method: 'POST',
          body: JSON.stringify({
            match_id: null,
            league_name: (leagues.length === 1 ? leagues[0] : 'Multipla').slice(0, 80),
            match_label: matchLabel,
            commence_time: chosen[0].commence_time || null,
            market: 'Altro',
            selection: selSummary || `Multipla ${chosen.length} eventi`,
            odds: combOdds,
            stake: multStake,
            bookmaker: (chosen[0].best_bookmaker || currentUser.favorite_bookmaker || 'Snai').slice(0, 60),
            status: 'PENDING',
            notes: `Multipla AI (${recResult.risk_profile}) • ${fullLegsNote}`.slice(0, 500),
            is_shared: bulkShareToBoard,
          }),
        });
        const keys = chosen.map(getPickKey);
        setSavedPickKeys((prev) => Array.from(new Set([...prev, ...keys])));
        setSelectedPickKeys([]);
        setBulkFeedback({
          text: `Multipla da ${chosen.length} selezioni (@ ${combOdds.toFixed(2)}, stake ${multStake.toFixed(2)}€) salvata nel Registro!`,
        });
      } else {
        let okCount = 0;
        const newlySaved: string[] = [];
        for (const pick of chosen) {
          await apiFetch('/api/bets', {
            method: 'POST',
            body: JSON.stringify(buildPickBetPayload(pick)),
          });
          okCount += 1;
          newlySaved.push(getPickKey(pick));
        }
        setSavedPickKeys((prev) => Array.from(new Set([...prev, ...newlySaved])));
        setSelectedPickKeys((prev) => prev.filter((k) => !newlySaved.includes(k)));
        setBulkFeedback({
          text:
            okCount === 1
              ? '1 giocata salvata nel Registro!'
              : `${okCount} giocate salvate tutte insieme nel Registro!`,
        });
      }
    } catch (err: any) {
      setBulkFeedback({
        text: err.message || 'Errore durante il salvataggio delle giocate nel Registro.',
        isError: true,
      });
    } finally {
      setBulkSaving(false);
    }
  };

  const handleRegisterPick = (pick: AiRecommendedPick) => {
    if (!onQuickRegister) return;
    onQuickRegister({
      match_id: pick.match_id,
      league_name: pick.league_name,
      match_label: pick.match_label,
      commence_time: pick.commence_time,
      market: pick.market,
      selection: pick.selection,
      odds: pick.best_odds,
      stake: pick.suggested_stake_amount,
      bookmaker: pick.best_bookmaker,
      notes: `Consiglio AI (${recResult?.risk_profile ?? riskProfile}) • Edge ${pick.edge_pct >= 0 ? '+' : ''}${pick.edge_pct}% • Poisson ${pick.model_prob_pct}%`,
    });
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || chatLoading) return;

    const nowIso = new Date().toISOString();
    const meAuthor: AiRequestAuthor = {
      id: currentUser.id,
      username: currentUser.username,
      avatar_color: currentUser.avatar_color,
    };
    const tempUserId = `tmp-u-${Date.now()}`;
    const newUserMsg: ChatMessage = {
      id: tempUserId,
      role: 'user',
      content,
      createdAt: nowIso,
      author: meAuthor,
    };
    const nextHistory = [...messages, newUserMsg];
    setMessages(nextHistory);
    if (!textOverride) setInput('');
    setChatLoading(true);

    try {
      const res = await apiFetch<{
        reply: string;
        provider: string;
        history_id?: number;
        created_at?: string;
        requested_by?: AiRequestAuthor;
        quota: AiQuotaStatus;
      }>('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: content,
          history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          provider_override: providerOverride === 'auto' ? null : providerOverride,
        }),
      });
      const ts = res.created_at || new Date().toISOString();
      const author = res.requested_by || meAuthor;
      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === tempUserId ? { ...m, historyId: res.history_id, createdAt: ts, author } : m
        ),
        {
          id: res.history_id ? `hist-a-${res.history_id}` : `tmp-a-${Date.now()}`,
          historyId: res.history_id,
          role: 'assistant',
          content: res.reply,
          provider: res.provider,
          createdAt: ts,
          author,
        },
      ]);
      if (res.quota) setQuota(res.quota);
      loadAiHistory(false);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `Attenzione: ${err.message || 'impossibile completare la richiesta.'}`,
          createdAt: new Date().toISOString(),
          author: meAuthor,
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  };

  const handleAskInChat = (pick: AiRecommendedPick) => {
    setSubTab('chat');
    sendMessage(
      `Approfondisci il consiglio su ${pick.match_label} (${pick.market} ${pick.selection} @ ${pick.best_odds}): quali sono i pro, i rischi e le alternative?`
    );
  };

  const confidenceStyle = (conf: AiRecommendedPick['confidence']) => {
    if (conf === 'Alto') return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    if (conf === 'Medio') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    return 'bg-slate-800 text-slate-300 border-slate-700';
  };

  const trapStyle = (trap?: string | null) => {
    if (trap === 'Alto') return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
    if (trap === 'Medio') return 'bg-amber-500/15 text-amber-200 border-amber-500/35';
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
  };

  return (
    <div className="space-y-4">
      {/* Header + Stato quota giornaliera */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Bot className="w-5 h-5 text-emerald-400" />
            Assistente &amp; Consigli AI Calcio Lab
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Genera giocate consigliate con stake Kelly frazionario oppure chatta sui dati di partite, quote e gruppo.
          </p>
        </div>

        {quota && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border font-medium ${
                quota.ai_enabled
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Modello attivo: {quota.ai_enabled ? `${quota.provider} / ${quota.model}` : quota.provider}
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 font-mono-num">
              <Gauge className="w-3.5 h-3.5 text-sky-400" />
              Limite oggi: {quota.used_today}/{quota.daily_limit}
            </span>
          </div>
        )}
      </div>

      {/* Selettore Modalità: Consigli AI vs Confronta AI vs Chat vs Storico */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setSubTab('advisor')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
              subTab === 'advisor'
                ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-200 shadow-sm'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
            }`}
          >
            <Wand2 className="w-4 h-4" />
            Consigli Giocate AI
          </button>
          <button
            onClick={() => setSubTab('compare')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
              subTab === 'compare'
                ? 'bg-cyan-600/25 border-cyan-500/50 text-cyan-200 shadow-sm'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
            }`}
          >
            <GitCompareArrows className="w-4 h-4" />
            Confronta AI
            {(quota?.available_providers?.length ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-slate-950/70 border border-slate-700/80 text-[10px] font-mono-num">
                {quota?.available_providers?.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setSubTab('performance')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
              subTab === 'performance'
                ? 'bg-amber-600/25 border-amber-500/50 text-amber-200 shadow-sm'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            Performance AI
          </button>
          <button
            onClick={() => setSubTab('chat')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
              subTab === 'chat'
                ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-200 shadow-sm'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            Chat Assistente
          </button>
          <button
            onClick={() => setSubTab('history')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
              subTab === 'history'
                ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-200 shadow-sm'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
            }`}
          >
            <History className="w-4 h-4" />
            Storico AI
            <span className="px-1.5 py-0.5 rounded-md bg-slate-950/70 border border-slate-700/80 text-[10px] font-mono-num">
              {historyItems.length}
            </span>
          </button>
        </div>

        {/* Selettore rapido del provider per Consigli AI e Chat */}
        {(subTab === 'advisor' || subTab === 'chat') && (quota?.available_providers?.length ?? 0) > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <label className="text-[11px] text-slate-400 font-semibold shrink-0">AI da usare:</label>
            <select
              value={providerOverride}
              onChange={(e) => setProviderOverride(e.target.value as 'auto' | AiProviderId)}
              className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
            >
              <option value="auto">Automatico (fallback)</option>
              {quota?.available_providers?.map((p) => (
                <option key={p.provider} value={p.provider}>
                  Solo {p.label} ({p.model})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Banner gioco responsabile */}
      <div className="px-4 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 shrink-0 text-amber-400" />
        <span>
          <strong>Analisi data-driven &amp; gioco responsabile (18+):</strong> i consigli combinano il modello
          matematico Poisson/De-Vig con il ragionamento AI senza inventare quote. Nessuna giocata è sicura: rispetta
          sempre il tuo budget sui bookmaker ADM.
        </span>
      </div>

      {/* ==================== TAB 1: CONSIGLI GIOCATE AI ==================== */}
      {subTab === 'advisor' && (
        <div className="space-y-4">
          {/* Pannello configurazione */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-4">
            {/* Profilo di rischio */}
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                1. Profilo di rischio
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {RISK_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = riskProfile === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setRiskProfile(opt.id)}
                      className={`text-left p-3 rounded-xl border transition ${
                        active
                          ? opt.activeClass
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-xs">
                        <Icon className="w-4 h-4" />
                        {opt.label}
                      </div>
                      <p className="text-[11px] opacity-80 mt-1 leading-snug">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Scegli prima il Campionato per caricare le partite */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  2. Scegli prima il campionato
                </label>
                {selectedLeagueCode && (
                  <button
                    type="button"
                    disabled={advisorMatchesLoading}
                    onClick={() => loadMatchesForLeague(selectedLeagueCode)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-emerald-300 transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${advisorMatchesLoading ? 'animate-spin' : ''}`} />
                    Ricarica {selectedLeagueName}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {AI_LEAGUE_OPTIONS.map((lg) => {
                  const active = selectedLeagueCode === lg.code;
                  return (
                    <button
                      key={lg.code}
                      type="button"
                      onClick={() => loadMatchesForLeague(lg.code)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                        active
                          ? 'bg-emerald-600/25 border-emerald-400/60 text-emerald-200 shadow-sm'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      {lg.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Partite del campionato caricato (opzionale) */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  3. Scegli partite specifiche{' '}
                  {selectedLeagueName ? `(${selectedLeagueName})` : ''}{' '}
                  <span className="normal-case font-normal text-slate-500">— opzionale, max 10</span>
                </label>
                {selectedLeagueCode && (
                  <div className="flex items-center gap-2 text-[11px]">
                    {selectedMatchIds.length > 0 ? (
                      <>
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-semibold">
                          {selectedMatchIds.length}/10 selezionate
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedMatchIds([])}
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-300 transition"
                        >
                          <X className="w-3 h-3" />
                          Deseleziona tutte
                        </button>
                      </>
                    ) : (
                      <span className="text-slate-500">
                        Nessuna spuntata: l&apos;AI sceglie automaticamente le migliori {maxPicks}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {!selectedLeagueCode ? (
                <div className="py-5 px-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-center text-xs text-slate-400">
                  Seleziona prima un campionato al punto 2 per caricare le partite disponibili.
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                      placeholder={`Cerca una squadra in ${selectedLeagueName}...`}
                      className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="max-h-48 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
                    {advisorMatchesLoading ? (
                      <div className="col-span-full text-center py-4 text-xs text-slate-400 inline-flex items-center justify-center gap-2">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                        Caricamento partite di {selectedLeagueName}...
                      </div>
                    ) : advisorMatchesError ? (
                      <div className="col-span-full text-center py-4 text-xs text-rose-300">
                        {advisorMatchesError}
                      </div>
                    ) : advisorMatches.length === 0 ? (
                      <div className="col-span-full text-center py-4 text-xs text-slate-400 flex items-center justify-center gap-2">
                        <span>Nessuna partita in programma per {selectedLeagueName}.</span>
                        <button
                          type="button"
                          onClick={() => loadMatchesForLeague(selectedLeagueCode)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 font-semibold"
                        >
                          Ricarica
                        </button>
                      </div>
                    ) : filteredPickerMatches.length === 0 ? (
                      <div className="col-span-full text-center py-4 text-xs text-slate-500">
                        Nessuna partita trovata per &quot;{teamSearch}&quot;.
                      </div>
                    ) : (
                      filteredPickerMatches.map((m) => {
                        const isSel = selectedMatchIds.includes(m.id);
                        const disabledPick = !isSel && selectedMatchIds.length >= 10;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={disabledPick}
                            onClick={() => toggleMatchSelection(m.id)}
                            className={`text-left px-3 py-2 rounded-xl border text-xs transition flex items-center justify-between gap-2 ${
                              isSel
                                ? 'bg-emerald-500/20 border-emerald-400/60 text-white shadow-sm'
                                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700 disabled:opacity-40'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-semibold truncate">
                                {m.home_team} - {m.away_team}
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {m.league_name} • {formatKickoff(m.commence_time)}
                              </div>
                            </div>
                            <span
                              className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                                isSel
                                  ? 'bg-emerald-500 border-emerald-400 text-white'
                                  : 'border-slate-700'
                              }`}
                            >
                              {isSel && <Check className="w-3 h-3" />}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>

            {/* 4. Modalità, Bankroll e Numero giocate (solo se nessuna partita è selezionata manualmente) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
              {/* Modalità Singole / Multipla */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  4. Modalità
                </label>
                <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setBetMode('SINGOLE')}
                    className={`py-1.5 rounded-lg text-xs font-semibold transition inline-flex items-center justify-center gap-1.5 ${
                      betMode === 'SINGOLE'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Target className="w-3.5 h-3.5" />
                    Singole
                  </button>
                  <button
                    type="button"
                    onClick={() => setBetMode('MULTIPLA')}
                    className={`py-1.5 rounded-lg text-xs font-semibold transition inline-flex items-center justify-center gap-1.5 ${
                      betMode === 'MULTIPLA'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Multipla
                  </button>
                </div>
              </div>

              {/* Bankroll */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  5. Bankroll riferimento (€)
                </label>
                <input
                  type="number"
                  min={5}
                  step={10}
                  value={bankroll}
                  onChange={(e) => setBankroll(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white font-mono-num focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Numero giocate: visibile solo in modalità scelta automatica AI */}
              <div>
                {selectedMatchIds.length === 0 ? (
                  <>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      6. Quante giocate far scegliere all&apos;AI
                    </label>
                    <div className="grid grid-cols-5 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setMaxPicks(n)}
                          className={`py-1 rounded-lg text-xs font-bold font-mono-num transition ${
                            maxPicks === n
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      6. Partite da analizzare
                    </label>
                    <div className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        Analisi manuale: {selectedMatchIds.length}{' '}
                        {selectedMatchIds.length === 1 ? 'partita scelta' : 'partite scelte'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedMatchIds([])}
                        className="text-[11px] underline text-emerald-300 hover:text-white shrink-0"
                      >
                        Auto
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
              <div className="space-y-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeBtts}
                    onChange={(e) => setIncludeBtts(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span className="font-semibold">Includi quote reali BTTS e mercati extra (DC, DNB, O/U 1.5/3.5)</span>
                  <span className="text-[10px] text-slate-400">(on-demand • cache adattiva)</span>
                </label>
                <p className="text-[11px] text-slate-400">
                  Lo stake suggerito in € e unità viene calcolato con <strong className="text-slate-200">Kelly frazionario (1/4)</strong> tarato sul profilo scelto.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => generateRecommendations(false)}
                  disabled={recLoading || !selectedLeagueCode || advisorMatchesLoading || advisorMatches.length === 0}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 transition shadow"
                >
                  {advisorMatchesLoading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Caricamento partite...
                    </>
                  ) : recLoadingMode === 'standard' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Elaborazione consigli...
                    </>
                  ) : (
                    <>
                      <Wand2 className="w-4 h-4" />
                      Genera Consigli AI
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => generateRecommendations(true)}
                  disabled={recLoading || !selectedLeagueCode || advisorMatchesLoading || advisorMatches.length === 0}
                  title="Chiede all'AI esclusivamente la fascia Multigol migliore (Partita, Casa o Ospite tra tutte le 18 fasce)"
                  className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 transition shadow"
                >
                  {recLoadingMode === 'multigol' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Analisi Multigol...
                    </>
                  ) : (
                    <>
                      <Target className="w-4 h-4" />
                      Multigol Consigliato
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {recError && (
            <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {recError}
            </div>
          )}

          {/* Selettore rapido ultime analisi Consigli AI salvate */}
          {savedRecItems.length > 0 && (
            <div className="bg-slate-900/75 border border-slate-800 rounded-2xl p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-emerald-400" />
                  Ultime analisi salvate ({savedRecItems.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setHistoryKindFilter('RECOMMENDATIONS');
                    setSubTab('history');
                  }}
                  className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 transition"
                >
                  Apri tutto lo Storico →
                </button>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {savedRecItems.slice(0, 8).map((item) => {
                  const active = recResult?.history_id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setRecResult(historyItemToRecResult(item))}
                      className={`shrink-0 text-left px-3 py-2 rounded-xl border text-[11px] transition ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-400/60 text-white'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-semibold truncate max-w-[220px]">{item.title}</div>
                      <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                        <span
                          className="w-3.5 h-3.5 rounded-full inline-flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                          style={{ backgroundColor: item.user?.avatar_color || '#10b981' }}
                        >
                          {(item.user?.username || '?').slice(0, 1).toUpperCase()}
                        </span>
                        <span className="font-medium text-slate-300">{item.user?.username}</span>
                        <span>•</span>
                        <span>{formatDateTimeFull(item.created_at)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Stato iniziale prima della prima generazione */}
          {!recResult && !recLoading && !historyLoading && (
            <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-8 text-center space-y-2">
              <Sparkles className="w-7 h-7 text-emerald-400 mx-auto" />
              <h3 className="text-sm font-bold text-white">Pronto a generare le proposte del giorno</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Scegli profilo di rischio, modalità (singole o multipla) e bankroll, poi premi{' '}
                <strong className="text-emerald-300">Genera Consigli AI</strong> per ottenere le giocate con il
                miglior valore statistico e salvarle nel Registro con un clic.
              </p>
            </div>
          )}

          {/* Risultati */}
          {recResult && (
            <div className="space-y-4">
              {/* Sintesi strategia */}
              <div className="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-emerald-300">
                    <Sparkles className="w-4 h-4" />
                    Strategia consigliata • {recResult.risk_profile} ({recResult.bet_mode})
                    {recResult.selection_mode === 'ai_active' && (
                      <span className="px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/45 text-sky-200 text-[10px] font-bold uppercase tracking-wide">
                        Scelta attiva AI
                      </span>
                    )}
                    {recResult.context_signals?.only_multigol && (
                      <span className="px-2 py-0.5 rounded-md bg-sky-500/25 border border-sky-400/60 text-sky-200 text-[10px] font-bold uppercase tracking-wide">
                        Solo Multigol (18 fasce)
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {recResult.requested_by && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] text-slate-200">
                        <span
                          className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[9px] font-bold text-white"
                          style={{ backgroundColor: recResult.requested_by.avatar_color || '#10b981' }}
                        >
                          {recResult.requested_by.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="font-semibold">{recResult.requested_by.username}</span>
                        {recResult.created_at && (
                          <span className="text-slate-400 inline-flex items-center gap-1 ml-1">
                            <Clock className="w-3 h-3" />
                            {formatDateTimeFull(recResult.created_at)}
                          </span>
                        )}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono-num font-semibold ${
                        recResult.provider.includes('locale')
                          ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                          : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      }`}
                    >
                      <Bot className="w-3.5 h-3.5" />
                      Modello usato: {recResult.provider}
                    </span>
                  </div>
                </div>
                {recResult.context_signals && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="text-slate-400 font-semibold">Segnali dossier:</span>
                    {(recResult.context_signals.sharp_matches ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/35 text-cyan-200">
                        Sharp / Pinnacle ({recResult.context_signals.sharp_matches})
                      </span>
                    )}
                    {recResult.context_signals.time_decay_active && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-emerald-300">
                        Poisson Time-Decay
                      </span>
                    )}
                    {(recResult.context_signals.extra_markets_quoted?.length ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/35 text-indigo-200">
                        Mercati extra: {recResult.context_signals.extra_markets_quoted?.join(', ')}
                      </span>
                    )}
                    {recResult.context_signals.multigol_enabled && (
                      <span className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/35 text-sky-200">
                        Multigol (18 fasce)
                      </span>
                    )}
                    {recResult.context_signals.pre_filtered_from && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
                        Pre-filtro top {recResult.context_signals.matches_in_dossier}/{recResult.context_signals.pre_filtered_from}
                      </span>
                    )}
                    {recResult.context_signals.standings_used && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
                        Classifica &amp; Motivazioni
                      </span>
                    )}
                    {(recResult.context_signals.rss_matches ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-emerald-300">
                        News RSS ({recResult.context_signals.rss_matches})
                      </span>
                    )}
                    {recResult.context_signals.injuries_api_used && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-sky-300">
                        Infortuni API
                      </span>
                    )}
                    {recResult.context_signals.advanced_stats_used && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-purple-300">
                        Metriche API
                      </span>
                    )}
                    {recResult.context_signals.lineups_used && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-emerald-300">
                        Formazioni API
                      </span>
                    )}
                    {(recResult.context_signals.h2h_matches ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
                        H2H &amp; Trend ({recResult.context_signals.h2h_matches})
                      </span>
                    )}
                    {(recResult.context_signals.fatigue_matches ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
                        Calendario/Riposo
                      </span>
                    )}
                    {(recResult.context_signals.derbies_detected ?? 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-200">
                        Derby rilevati ({recResult.context_signals.derbies_detected})
                      </span>
                    )}
                  </div>
                )}
                <p className="text-xs text-slate-200 leading-relaxed">{recResult.strategy_summary}</p>
                <p className="text-[11px] text-amber-300/90">{recResult.risk_warning}</p>
              </div>

              {/* Box riepilogo Multipla */}
              {recResult.accumulator && (
                <div className="bg-gradient-to-r from-emerald-950/60 via-slate-900 to-teal-950/60 border border-emerald-500/40 rounded-2xl p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                        <Layers className="w-4 h-4" />
                        Riepilogo Multipla ({recResult.accumulator.legs_count} selezioni)
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Probabilità Poisson combinata: {recResult.accumulator.combined_model_prob_pct}%
                        {recResult.accumulator.combined_ai_prob_pct != null && (
                          <>
                            {' '}• Stima AI:{' '}
                            <span className="text-sky-300 font-semibold">
                              {recResult.accumulator.combined_ai_prob_pct}%
                            </span>
                          </>
                        )}{' '}
                        • Edge combinato:{' '}
                        <span className="text-emerald-300 font-semibold">
                          {recResult.accumulator.combined_edge_pct >= 0 ? '+' : ''}
                          {recResult.accumulator.combined_edge_pct}%
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-mono-num">
                      <div className="px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Quota Totale</div>
                        <div className="text-sm font-extrabold text-white">
                          {recResult.accumulator.combined_odds.toFixed(2)}
                        </div>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Stake Multipla</div>
                        <div className="text-sm font-extrabold text-emerald-300">
                          {recResult.accumulator.suggested_stake_amount.toFixed(2)}€{' '}
                          <span className="text-[11px] font-normal text-slate-400">
                            ({recResult.accumulator.suggested_stake_units}u)
                          </span>
                        </div>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Vincita Lorda</div>
                        <div className="text-sm font-extrabold text-sky-300">
                          {recResult.accumulator.potential_return.toFixed(2)}€
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Barra selezione multipla & registrazione diretta senza cambiare pagina */}
              {recResult.picks.length > 0 && (
                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={toggleSelectAllPicks}
                        className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 transition"
                      >
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        {selectedPickKeys.length > 0 &&
                        selectedPickKeys.length >=
                          recResult.picks.filter((p) => !savedPickKeys.includes(getPickKey(p))).length
                          ? 'Deseleziona tutte'
                          : 'Spunta tutte'}
                      </button>
                      <span className="text-xs text-slate-300">
                        <strong className="text-emerald-300 font-mono-num">{selectedPickKeys.length}</strong> /{' '}
                        {recResult.picks.length} spuntate
                        {selectedPickKeys.length > 0 && (
                          <span className="text-slate-400 font-mono-num ml-1.5">
                            (stake tot:{' '}
                            {recResult.picks
                              .filter((p) => selectedPickKeys.includes(getPickKey(p)))
                              .reduce((s, p) => s + p.suggested_stake_amount, 0)
                              .toFixed(2)}
                            €)
                          </span>
                        )}
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={bulkShareToBoard}
                          onChange={(e) => setBulkShareToBoard(e.target.checked)}
                          className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                        />
                        Condividi in Bacheca
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {selectedPickKeys.length >= 2 && (
                        <button
                          type="button"
                          disabled={bulkSaving}
                          onClick={() => handleBulkSavePicks(true)}
                          className="px-3.5 py-2 rounded-xl bg-sky-600/90 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          Salva Multipla (@{' '}
                          {recResult.picks
                            .filter((p) => selectedPickKeys.includes(getPickKey(p)))
                            .reduce((acc, p) => acc * p.best_odds, 1)
                            .toFixed(2)}
                          )
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={selectedPickKeys.length === 0 || bulkSaving}
                        onClick={() => handleBulkSavePicks(false)}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-1.5 transition shadow"
                      >
                        {bulkSaving ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            Salvataggio...
                          </>
                        ) : (
                          <>
                            <BookmarkPlus className="w-3.5 h-3.5" />
                            Salva {selectedPickKeys.length > 0 ? `${selectedPickKeys.length} ` : ''}nel Registro
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {bulkFeedback && (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                        bulkFeedback.isError
                          ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                          : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        {bulkFeedback.text}
                      </span>
                      {!bulkFeedback.isError && onOpenRegister && (
                        <button
                          type="button"
                          onClick={onOpenRegister}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold inline-flex items-center gap-1 transition shrink-0"
                        >
                          <ClipboardList className="w-3.5 h-3.5" />
                          Apri Registro &amp; CLV →
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Lista giocate consigliate */}
              {recResult.picks.length === 0 ? (
                <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
                  {recResult.passed_matches && recResult.passed_matches.length > 0
                    ? 'L’AI ha scelto di non forzare alcuna giocata su queste partite (vedi motivazioni NO BET sotto).'
                    : 'Nessuna giocata trovata con i filtri attuali. Prova a selezionare "Tutti i campionati".'}
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                  {recResult.picks.map((pick, idx) => {
                    const pKey = getPickKey(pick);
                    const isChecked = selectedPickKeys.includes(pKey);
                    const isSaved = savedPickKeys.includes(pKey);
                    return (
                    <div
                      key={pKey}
                      className={`bg-slate-900/85 border rounded-2xl p-4 flex flex-col justify-between gap-3 transition ${
                        isSaved
                          ? 'border-emerald-500/50 bg-emerald-950/15'
                          : isChecked
                          ? 'border-sky-400/70 ring-1 ring-sky-400/30'
                          : 'border-slate-800 hover:border-emerald-500/40'
                      }`}
                    >
                      <div className="space-y-3">
                        {/* Top row */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => togglePickChecked(pKey)}
                              title={isChecked ? 'Deseleziona giocata' : 'Spunta per registrare in blocco'}
                              className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                                isChecked
                                  ? 'bg-sky-500 border-sky-400 text-white'
                                  : isSaved
                                  ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300'
                                  : 'bg-slate-950 border-slate-600 hover:border-sky-400'
                              }`}
                            >
                              {(isChecked || isSaved) && <Check className="w-3.5 h-3.5" />}
                            </button>
                            <div>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                                <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 font-semibold">
                                  #{idx + 1}
                                </span>
                                <span>{pick.league_name}</span>
                                <span>•</span>
                                <span>{formatKickoff(pick.commence_time)}</span>
                                {isSaved && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold">
                                    Salvata ✓
                                  </span>
                                )}
                              </div>
                              <h3 className="text-sm font-bold text-white mt-1">{pick.match_label}</h3>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${confidenceStyle(
                                pick.confidence
                              )}`}
                            >
                              Fiducia {pick.confidence}
                            </span>
                            {pick.trap_risk && (
                              <span
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${trapStyle(
                                  pick.trap_risk
                                )}`}
                              >
                                Trappola: {pick.trap_risk}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Selezione + Quota */}
                        <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-950/90 border border-slate-800">
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-slate-400">
                              Mercato {pick.market}
                            </div>
                            <div className="text-base font-extrabold text-emerald-300">
                              {pick.selection}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10px] text-slate-400">
                              {pick.is_estimated_odds ? 'Quota rif. ADM' : `Miglior quota (${pick.best_bookmaker})`}
                            </div>
                            <div className="text-lg font-extrabold text-white font-mono-num">
                              {pick.is_estimated_odds ? '~' : ''}@ {pick.best_odds.toFixed(2)}
                            </div>
                            {pick.is_estimated_odds && (
                              <div className="text-[9px] text-amber-300">
                                Verifica quota sul tuo bookmaker
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Metriche chiave */}
                        <div className="grid grid-cols-4 gap-2 text-center font-mono-num">
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">
                              {pick.ai_prob_pct != null ? 'Stima AI / Poiss' : 'Poisson'}
                            </div>
                            <div className="text-xs font-bold text-white">
                              {pick.ai_prob_pct != null ? (
                                <>
                                  <span className="text-sky-300">{pick.ai_prob_pct}%</span>
                                  <span className="text-slate-500 text-[10px]"> / {pick.model_prob_pct}%</span>
                                </>
                              ) : (
                                `${pick.model_prob_pct}%`
                              )}
                            </div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Quota Fair</div>
                            <div className="text-xs font-bold text-slate-200">{pick.model_fair_odds}</div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">
                              {pick.ai_edge_pct != null ? 'Edge AI' : 'Edge'}
                            </div>
                            <div
                              className={`text-xs font-bold ${
                                (pick.ai_edge_pct ?? pick.edge_pct) >= 0 ? 'text-emerald-400' : 'text-amber-300'
                              }`}
                            >
                              {(pick.ai_edge_pct ?? pick.edge_pct) >= 0 ? '+' : ''}
                              {pick.ai_edge_pct ?? pick.edge_pct}%
                            </div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Stake</div>
                            <div className="text-xs font-bold text-sky-300">
                              {pick.suggested_stake_amount.toFixed(0)}€ ({pick.suggested_stake_units}u)
                            </div>
                          </div>
                        </div>

                        {pick.delta_vs_poisson && (
                          <div className="text-[11px] text-sky-200/90 bg-sky-500/10 border border-sky-500/25 rounded-lg px-2.5 py-1.5">
                            <strong className="text-sky-300">Correzione vs Poisson:</strong> {pick.delta_vs_poisson}
                          </div>
                        )}

                        {(pick.sharp_fair_prob_pct != null || pick.hybrid_prob_pct != null) && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono-num">
                            {pick.sharp_fair_prob_pct != null && (
                              <span className="px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-cyan-200">
                                {pick.sharp_bookmaker || 'Sharp'} Fair: {pick.sharp_fair_prob_pct}%
                                {pick.edge_vs_sharp_pct != null && (
                                  <> ({pick.edge_vs_sharp_pct >= 0 ? '+' : ''}{pick.edge_vs_sharp_pct}%)</>
                                )}
                              </span>
                            )}
                            {pick.hybrid_prob_pct != null && (
                              <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
                                Prob. Ibrida: {pick.hybrid_prob_pct}%
                              </span>
                            )}
                          </div>
                        )}

                        {/* Movimento quote se rilevante */}
                        {pick.movement && Math.abs(pick.movement.pct_change) >= 1.5 && (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300">
                            {pick.movement.pct_change < 0 ? (
                              <TrendingDown className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
                            )}
                            Quota {pick.movement.opening_avg_odds} → {pick.movement.current_avg_odds} (
                            {pick.movement.pct_change > 0 ? '+' : ''}
                            {pick.movement.pct_change}%)
                          </div>
                        )}

                        {/* Fattori Pro / Contro strutturati */}
                        {((pick.key_factors_pro && pick.key_factors_pro.length > 0) ||
                          (pick.key_factors_contra && pick.key_factors_contra.length > 0)) && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                            {pick.key_factors_pro && pick.key_factors_pro.length > 0 && (
                              <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-2.5 space-y-1">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                                  Pro
                                </div>
                                <ul className="space-y-0.5 text-slate-300 list-disc pl-3.5">
                                  {pick.key_factors_pro.map((f, i) => (
                                    <li key={i}>{f}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {pick.key_factors_contra && pick.key_factors_contra.length > 0 && (
                              <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-2.5 space-y-1">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                                  Rischi
                                </div>
                                <ul className="space-y-0.5 text-slate-300 list-disc pl-3.5">
                                  {pick.key_factors_contra.map((f, i) => (
                                    <li key={i}>{f}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Motivazione AI */}
                        <p className="text-xs text-slate-300 leading-relaxed bg-slate-950/50 border border-slate-800/70 rounded-xl p-3">
                          {pick.rationale}
                        </p>
                      </div>

                      {/* Azioni */}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={savingPickKey === pKey || bulkSaving}
                          onClick={() => handleDirectSaveSinglePick(pick)}
                          className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition ${
                            isSaved
                              ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          }`}
                        >
                          {savingPickKey === pKey ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Salvataggio...
                            </>
                          ) : isSaved ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Salvata nel Registro ✓
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="w-3.5 h-3.5" />
                              Salva subito
                            </>
                          )}
                        </button>
                        {onQuickRegister && (
                          <button
                            type="button"
                            onClick={() => handleRegisterPick(pick)}
                            title="Apri nel Registro per modificare quota, stake o bookmaker"
                            className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Modifica
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleAskInChat(pick)}
                          className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Chat
                        </button>
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}

              {/* Partite scartate dall'AI (NO BET / PASSA) */}
              {recResult.passed_matches && recResult.passed_matches.length > 0 && (
                <div className="bg-slate-900/80 border border-amber-500/30 rounded-2xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4" />
                      Partite scartate dall&apos;AI — NO BET / PASSA ({recResult.passed_matches.length})
                    </h4>
                    <span className="text-[10px] text-slate-400">
                      L&apos;AI ha preferito evitare queste gare per il profilo {recResult.risk_profile}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {recResult.passed_matches.map((pm) => (
                      <div
                        key={`pass-${pm.match_id}`}
                        className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-bold text-slate-200">{pm.match_label}</div>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold shrink-0 ${trapStyle(
                              pm.trap_risk
                            )}`}
                          >
                            PASSA • {pm.trap_risk || 'Rischio'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">{pm.league_name}</div>
                        <p className="text-[11px] text-slate-300 leading-relaxed">{pm.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 1C: PERFORMANCE AI ==================== */}
      {subTab === 'performance' && <AiPerformanceView />}

      {/* ==================== TAB 1B: CONFRONTA AI (ARENA MULTI-AI) ==================== */}
      {subTab === 'compare' && (
        <AiCompareView
          availableProviders={quota?.available_providers || []}
          onQuotaUpdate={setQuota}
          onHistoryRefresh={() => loadAiHistory(false)}
          onQuickRegister={onQuickRegister}
          onOpenRegister={onOpenRegister}
          initialPredResult={reopenedComparePred}
          initialChatResult={reopenedCompareChat}
          initialMode={compareInitialMode}
        />
      )}

      {/* ==================== TAB 2: CHAT ASSISTENTE ==================== */}
      {subTab === 'chat' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl flex flex-col h-[580px] overflow-hidden">
          {/* Barra intestazione chat salvata */}
          <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/80 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400 inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-emerald-400" />
              Cronologia chat salvata automaticamente con utente, data e ora
            </span>
            <div className="inline-flex items-center gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800 text-[11px]">
              <button
                type="button"
                onClick={() => setChatScope('all')}
                className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 transition ${
                  chatScope === 'all' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Users className="w-3 h-3" />
                Tutti
              </button>
              <button
                type="button"
                onClick={() => setChatScope('mine')}
                className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 transition ${
                  chatScope === 'mine' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <UserIcon className="w-3 h-3" />
                Solo miei
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {visibleChatMessages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line ${
                    m.role === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-sm'
                      : 'bg-slate-950/90 border border-slate-800 text-slate-200 rounded-bl-sm'
                  }`}
                >
                  {m.role === 'user' && (m.author || m.createdAt) && (
                    <div className="flex items-center justify-between gap-3 text-[10px] opacity-90 mb-1 pb-1 border-b border-white/20">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <span
                          className="w-3.5 h-3.5 rounded-full inline-flex items-center justify-center text-[9px] font-bold text-white ring-1 ring-white/40"
                          style={{ backgroundColor: m.author?.avatar_color || '#10b981' }}
                        >
                          {(m.author?.username || currentUser.username).slice(0, 1).toUpperCase()}
                        </span>
                        {m.author?.username || currentUser.username}
                      </span>
                      {m.createdAt && (
                        <span className="inline-flex items-center gap-1 font-mono-num">
                          <Clock className="w-2.5 h-2.5" />
                          {formatDateTimeFull(m.createdAt)}
                        </span>
                      )}
                    </div>
                  )}
                  {m.content}
                  {m.role === 'assistant' && (m.provider || m.createdAt) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 mt-1.5 pt-1 border-t border-slate-800/80">
                      <span>
                        {m.author ? `Risposta per ${m.author.username}` : 'Assistente AI'}
                        {m.createdAt ? ` • ${formatDateTimeFull(m.createdAt)}` : ''}
                      </span>
                      {m.provider && <span>Fonte: {m.provider}</span>}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {chatLoading && (
              <div className="flex justify-start">
                <div className="px-4 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs text-slate-400">
                  Analisi di quote, Poisson e statistiche in corso...
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Selettore rapido partita per la Chat */}
          {allMatches.length > 0 && (
            <div className="px-4 py-2 border-t border-slate-800/80 bg-slate-950/70 flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400 font-semibold shrink-0">Chiedi su una partita:</span>
              <select
                value={chatSelectedMatchId}
                onChange={(e) => setChatSelectedMatchId(e.target.value)}
                className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="">Seleziona squadre / partita...</option>
                {allMatches.map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.home_team} - {m.away_team} ({m.league_name})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!chatSelectedMatchId || chatLoading}
                onClick={() => {
                  const found = allMatches.find((m) => String(m.id) === chatSelectedMatchId);
                  if (found) {
                    sendMessage(
                      `Analizza ${found.home_team} - ${found.away_team} (${found.league_name}) e consigliami la miglior giocata con quota, probabilità Poisson e stake suggerito.`
                    );
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-semibold transition"
              >
                Analizza
              </button>
            </div>
          )}

          {/* Suggerimenti rapidi */}
          <div className="px-4 py-2 border-t border-slate-800/80 bg-slate-950/50 flex flex-wrap gap-1.5">
            {SUGGESTED_PROMPTS.map((sp) => (
              <button
                key={sp}
                onClick={() => sendMessage(sp)}
                disabled={chatLoading}
                className="text-[11px] px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 transition"
              >
                {sp}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-3 border-t border-slate-800 bg-slate-950 flex gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Chiedi consigli di giornata, una multipla, analisi di una partita o il tuo ROI..."
              className="flex-1 px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={chatLoading || !input.trim()}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition"
            >
              <Send className="w-3.5 h-3.5" />
              Invia
            </button>
          </form>
        </div>
      )}

      {/* ==================== TAB 3: STORICO RICHIESTE AI ==================== */}
      {subTab === 'history' && (
        <div className="space-y-4">
          {/* Barra filtri */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['ALL', 'Tutti'],
                    ['RECOMMENDATIONS', 'Consigli AI'],
                    ['COMPARE_PREDICTIONS', 'Confronto Pronostici'],
                    ['COMPARE_CHAT', 'Confronto Chat'],
                    ['CHAT', 'Chat'],
                    ['NEWS_SUMMARY', 'Notizie'],
                    ['PARSE_SLIP', 'Schedine'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setHistoryKindFilter(k)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                      historyKindFilter === k
                        ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => loadAiHistory(false)}
                disabled={historyLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                Aggiorna
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2 relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Cerca nello storico per partita, utente, domanda o risposta..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <select
                value={historyUserFilter}
                onChange={(e) => setHistoryUserFilter(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="ALL">Tutti gli utenti</option>
                <option value="MINE">Solo le mie richieste ({currentUser.username})</option>
                {distinctHistoryUsers.map((uname) => (
                  <option key={uname} value={uname}>
                    Utente: {uname}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Elenco richieste salvate */}
          {historyLoading ? (
            <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
              Caricamento storico richieste AI...
            </div>
          ) : filteredHistoryItems.length === 0 ? (
            <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-8 text-center space-y-2">
              <History className="w-7 h-7 text-slate-500 mx-auto" />
              <h3 className="text-sm font-bold text-white">Nessuna richiesta AI trovata</h3>
              <p className="text-xs text-slate-400">
                Ogni richiesta fatta in Consigli AI, Chat, Notizie partita o Lettura Schedina viene salvata automaticamente qui con data, ora e utente.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistoryItems.map((item) => {
                const meta = KIND_META[item.kind] || KIND_META.CHAT;
                const KindIcon = meta.icon;
                const isExpanded = expandedHistoryIds.includes(item.id);
                const canDelete =
                  currentUser.is_admin ||
                  item.user?.id === currentUser.id ||
                  item.user?.username === currentUser.username;

                return (
                  <div
                    key={item.id}
                    className="bg-slate-900/85 border border-slate-800 rounded-2xl overflow-hidden"
                  >
                    {/* Header riga storico */}
                    <div className="p-4 flex flex-wrap items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => toggleExpandHistory(item.id)}
                        className="flex-1 min-w-0 text-left space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border font-semibold ${meta.badgeClass}`}
                          >
                            <KindIcon className="w-3 h-3" />
                            {meta.label}
                          </span>
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 font-semibold">
                            <span
                              className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[9px] font-bold text-white"
                              style={{ backgroundColor: item.user?.avatar_color || '#10b981' }}
                            >
                              {(item.user?.username || '?').slice(0, 1).toUpperCase()}
                            </span>
                            {item.user?.username || 'Utente'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-400 font-mono-num">
                            <Clock className="w-3 h-3" />
                            {formatDateTimeFull(item.created_at)}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-950/80 border border-slate-800 text-slate-400 font-mono-num">
                            {item.provider}
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white break-words">
                          {item.title}
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.kind === 'RECOMMENDATIONS' && (
                          <button
                            type="button"
                            onClick={() => handleOpenSavedRec(item)}
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold inline-flex items-center gap-1 transition"
                          >
                            <Wand2 className="w-3 h-3" />
                            Apri in Consigli
                          </button>
                        )}
                        {(item.kind === 'COMPARE_PREDICTIONS' || item.kind === 'COMPARE_CHAT') && (
                          <button
                            type="button"
                            onClick={() => handleOpenSavedCompare(item)}
                            className="px-2.5 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-bold inline-flex items-center gap-1 transition"
                          >
                            <GitCompareArrows className="w-3 h-3" />
                            Apri in Confronta AI
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleExpandHistory(item.id)}
                          className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 transition"
                          title={isExpanded ? 'Comprimi' : 'Mostra risultato'}
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            disabled={deletingHistoryId === item.id}
                            onClick={() => handleDeleteHistory(item)}
                            className="p-1.5 rounded-xl bg-slate-950 hover:bg-rose-500/20 border border-slate-800 text-slate-400 hover:text-rose-300 transition disabled:opacity-40"
                            title="Elimina dallo storico"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Corpo espanso con il risultato salvato */}
                    {isExpanded && (
                      <div className="px-4 pb-4 pt-3 border-t border-slate-800/80 bg-slate-950/40 space-y-3 text-xs">
                        {item.kind === 'RECOMMENDATIONS' && (() => {
                          const rec = historyItemToRecResult(item);
                          return (
                            <div className="space-y-3">
                              {rec.strategy_summary && (
                                <p className="text-slate-200 leading-relaxed">{rec.strategy_summary}</p>
                              )}
                              {rec.accumulator && (
                                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 font-mono-num">
                                  <span className="font-bold text-emerald-300">
                                    Multipla ({rec.accumulator.legs_count} selezioni) • Quota {rec.accumulator.combined_odds.toFixed(2)}
                                  </span>
                                  <span className="text-slate-200">
                                    Stake {rec.accumulator.suggested_stake_amount.toFixed(2)}€ ({rec.accumulator.suggested_stake_units}u) • Vincita lorda {rec.accumulator.potential_return.toFixed(2)}€
                                  </span>
                                </div>
                              )}
                              {rec.picks.length > 0 && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                  {rec.picks.map((pick, i) => (
                                    <div
                                      key={`${item.id}-${pick.match_id}-${i}`}
                                      className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2"
                                    >
                                      <div className="flex items-start justify-between gap-2">
                                        <div>
                                          <div className="text-[10px] text-slate-400">
                                            {pick.league_name} • {formatKickoff(pick.commence_time)}
                                          </div>
                                          <div className="font-bold text-white">{pick.match_label}</div>
                                        </div>
                                        <span className="font-mono-num font-bold text-emerald-300">
                                          {pick.market} {pick.selection} @ {Number(pick.best_odds).toFixed(2)}
                                        </span>
                                      </div>
                                      <div className="text-[11px] text-slate-400 font-mono-num">
                                        {pick.best_bookmaker} • Poisson {pick.model_prob_pct}% • Edge{' '}
                                        {pick.edge_pct >= 0 ? '+' : ''}
                                        {pick.edge_pct}% • Stake {Number(pick.suggested_stake_amount).toFixed(0)}€
                                      </div>
                                      <p className="text-[11px] text-slate-300 leading-relaxed">
                                        {pick.rationale}
                                      </p>
                                      {onQuickRegister && (
                                        <button
                                          type="button"
                                          onClick={() => handleRegisterPick(pick)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold transition"
                                        >
                                          <BookmarkPlus className="w-3 h-3" />
                                          Registra nel Registro
                                        </button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {item.kind === 'COMPARE_PREDICTIONS' && Array.isArray(item.response?.results) && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {item.response.results.map((r: any, rIdx: number) => (
                              <div
                                key={`${item.id}-cmp-${rIdx}`}
                                className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-white">{r.label || r.provider}</span>
                                  <span className="text-[10px] font-mono-num text-slate-400">{r.model}</span>
                                </div>
                                {r.status === 'error' ? (
                                  <div className="text-[11px] text-rose-300">Errore: {r.error}</div>
                                ) : (
                                  <>
                                    {r.overall_view && (
                                      <p className="text-[11px] text-slate-300">{r.overall_view}</p>
                                    )}
                                    <div className="space-y-1">
                                      {(r.picks || []).map((pk: any, pIdx: number) => (
                                        <div
                                          key={pIdx}
                                          className="text-[11px] font-mono-num text-emerald-300 bg-slate-950/70 px-2 py-1 rounded-lg border border-slate-800"
                                        >
                                          {pk.match_label}: <strong>{pk.market} {pk.selection}</strong> @{' '}
                                          {Number(pk.best_odds).toFixed(2)} ({pk.confidence})
                                        </div>
                                      ))}
                                    </div>
                                  </>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {item.kind === 'COMPARE_CHAT' && Array.isArray(item.response?.results) && (
                          <div className="space-y-2.5">
                            <div className="p-2.5 rounded-xl bg-emerald-600/15 border border-emerald-500/30 text-slate-200">
                              <span className="text-[10px] font-bold uppercase text-emerald-300 block mb-0.5">
                                Domanda
                              </span>
                              {item.response?.message || item.request?.message || item.title}
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                              {item.response.results.map((r: any, rIdx: number) => (
                                <div
                                  key={`${item.id}-cmpc-${rIdx}`}
                                  className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-cyan-300">{r.label || r.provider}</span>
                                    <span className="text-[10px] font-mono-num text-slate-400">{r.model}</span>
                                  </div>
                                  <div className="text-[11px] text-slate-200 whitespace-pre-line leading-relaxed">
                                    {r.status === 'error' ? `Errore: ${r.error}` : r.reply}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {item.kind === 'CHAT' && (
                          <div className="space-y-2.5">
                            <div className="p-3 rounded-xl bg-emerald-600/15 border border-emerald-500/30 text-slate-200">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 mb-1">
                                Domanda di {item.user?.username}
                              </div>
                              <div className="whitespace-pre-line">
                                {item.response?.message || item.request?.message || item.title}
                              </div>
                            </div>
                            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-200">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300 mb-1">
                                Risposta AI ({item.provider})
                              </div>
                              <div className="whitespace-pre-line leading-relaxed">
                                {item.response?.reply || '—'}
                              </div>
                            </div>
                          </div>
                        )}

                        {item.kind === 'NEWS_SUMMARY' && (
                          <div className="space-y-2">
                            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 whitespace-pre-line leading-relaxed">
                              {item.response?.summary || '—'}
                            </div>
                            {Array.isArray(item.response?.sources) && item.response.sources.length > 0 && (
                              <div className="space-y-1">
                                <div className="text-[11px] font-semibold text-slate-400">Fonti consultate:</div>
                                {item.response.sources.slice(0, 3).map((s: any, sIdx: number) => (
                                  <a
                                    key={sIdx}
                                    href={s.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex items-center justify-between gap-2 text-[11px] text-emerald-400 hover:text-emerald-300 truncate"
                                  >
                                    <span className="truncate">
                                      {s.source} ({s.published_at}): {s.title}
                                    </span>
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {item.kind === 'PARSE_SLIP' && item.response?.parsed && (
                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-1">
                              <div className="font-bold text-white">
                                {item.response.parsed.match_label} ({item.response.parsed.league_name})
                              </div>
                              <div className="text-[11px] text-slate-300 font-mono-num">
                                {item.response.parsed.market} • {item.response.parsed.selection} @{' '}
                                {item.response.parsed.odds} • Stake {item.response.parsed.stake}€ ({item.response.parsed.bookmaker})
                              </div>
                            </div>
                            {onQuickRegister && (
                              <button
                                type="button"
                                onClick={() =>
                                  onQuickRegister({
                                    league_name: item.response.parsed.league_name || 'Serie A',
                                    match_label: item.response.parsed.match_label || '',
                                    market: item.response.parsed.market || '1X2',
                                    selection: item.response.parsed.selection || '1',
                                    odds: Number(item.response.parsed.odds || 1.9),
                                    stake: Number(item.response.parsed.stake || 10),
                                    bookmaker: item.response.parsed.bookmaker || 'Snai',
                                    notes: item.response.parsed.notes || '',
                                  })
                                }
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition"
                              >
                                <BookmarkPlus className="w-3.5 h-3.5" />
                                Registra nel Registro
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
