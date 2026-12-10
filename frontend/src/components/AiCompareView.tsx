import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Flame,
  GitCompareArrows,
  Layers,
  MessageSquare,
  Pencil,
  RefreshCw,
  Scale,
  Search,
  Send,
  Shield,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../api';
import {
  AiCompareChatResponse,
  AiComparePredictionsResponse,
  AiConfiguredProvider,
  AiProviderId,
  AiQuotaStatus,
  AiRecommendedPick,
  MatchAnalysis,
} from '../types';
import { QuickBetPrefill } from './RegisterView';

type CompareMode = 'predictions' | 'chat';
type RiskProfile = 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';

interface Props {
  availableProviders: AiConfiguredProvider[];
  onQuotaUpdate: (q: AiQuotaStatus) => void;
  onHistoryRefresh: () => void;
  onQuickRegister?: (prefill: QuickBetPrefill) => void;
  onOpenRegister?: () => void;
  initialPredResult?: AiComparePredictionsResponse | null;
  initialChatResult?: AiCompareChatResponse | null;
  initialMode?: CompareMode;
}

const COMPARE_LEAGUE_OPTIONS: { code: string; name: string }[] = [
  { code: 'SA', name: 'Serie A' },
  { code: 'SB', name: 'Serie B' },
  { code: 'PL', name: 'Premier League' },
  { code: 'PD', name: 'La Liga' },
  { code: 'BL1', name: 'Bundesliga' },
  { code: 'CL', name: 'Champions League' },
  { code: 'EL', name: 'Europa League' },
  { code: 'ALL', name: 'Tutti i campionati' },
];

const PROVIDER_STYLES: Record<
  AiProviderId,
  { badge: string; border: string; headerBg: string; accent: string; dot: string }
> = {
  gemini: {
    badge: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
    border: 'border-sky-500/35',
    headerBg: 'bg-sky-500/10',
    accent: 'text-sky-300',
    dot: 'bg-sky-400',
  },
  openrouter: {
    badge: 'bg-purple-500/15 border-purple-400/40 text-purple-200',
    border: 'border-purple-500/35',
    headerBg: 'bg-purple-500/10',
    accent: 'text-purple-300',
    dot: 'bg-purple-400',
  },
  deepseek: {
    badge: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
    border: 'border-cyan-500/35',
    headerBg: 'bg-cyan-500/10',
    accent: 'text-cyan-300',
    dot: 'bg-cyan-400',
  },
  openai: {
    badge: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
    border: 'border-emerald-500/35',
    headerBg: 'bg-emerald-500/10',
    accent: 'text-emerald-300',
    dot: 'bg-emerald-400',
  },
};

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
    desc: 'Alta probabilità, quote 1.25–2.25',
    icon: Shield,
    activeClass: 'bg-sky-500/20 border-sky-400/60 text-sky-200',
  },
  {
    id: 'BILANCIATO',
    label: 'Bilanciato',
    desc: 'Equilibrio edge %, forma e quote',
    icon: Scale,
    activeClass: 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200',
  },
  {
    id: 'AGGRESSIVO',
    label: 'Aggressivo',
    desc: 'Quote ≥ 1.90 ed edge più spinti',
    icon: Flame,
    activeClass: 'bg-amber-500/20 border-amber-400/60 text-amber-200',
  },
];

const CHAT_COMPARE_PRESETS = [
  'Quali sono le 3 migliori giocate di oggi e perché?',
  'Costruisci una multipla da 3 partite con il miglior equilibrio rischio/quota',
  'Qual è la partita più rischiosa o trappola in programma oggi?',
];

function formatKickoff(iso: string): string {
  try {
    return new Date(iso).toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export const AiCompareView: React.FC<Props> = ({
  availableProviders,
  onQuotaUpdate,
  onHistoryRefresh,
  onQuickRegister,
  onOpenRegister,
  initialPredResult = null,
  initialChatResult = null,
  initialMode = 'predictions',
}) => {
  const [mode, setMode] = useState<CompareMode>(initialMode);
  const [selectedProviders, setSelectedProviders] = useState<AiProviderId[]>(() =>
    availableProviders.map((p) => p.provider)
  );

  // Stato confronto pronostici (scelta campionato -> caricamento partite on-demand)
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('BILANCIATO');
  const [maxPicks, setMaxPicks] = useState<number>(3);
  const [bankroll, setBankroll] = useState<string>('100');
  const [selectedLeagueCode, setSelectedLeagueCode] = useState<string>('');
  const [leagueMatches, setLeagueMatches] = useState<MatchAnalysis[]>([]);
  const [leagueMatchesLoading, setLeagueMatchesLoading] = useState<boolean>(false);
  const [leagueMatchesError, setLeagueMatchesError] = useState<string | null>(null);
  const leagueReqIdRef = useRef<number>(0);

  // Partite complete caricate lazy solo per la modalità Domanda Libera
  const [chatMatches, setChatMatches] = useState<MatchAnalysis[]>([]);
  const [chatMatchesLoaded, setChatMatchesLoaded] = useState<boolean>(false);

  const [selectedMatchIds, setSelectedMatchIds] = useState<number[]>([]);
  const [teamSearch, setTeamSearch] = useState<string>('');
  const [includeBtts, setIncludeBtts] = useState<boolean>(true);
  const [predLoadingMode, setPredLoadingMode] = useState<'standard' | 'multigol' | null>(null);
  const predLoading = predLoadingMode !== null;
  const [predError, setPredError] = useState<string | null>(null);
  const [predResult, setPredResult] = useState<AiComparePredictionsResponse | null>(initialPredResult);

  // Selezione multipla e registrazione diretta dal Confronto AI
  const [selectedCmpKeys, setSelectedCmpKeys] = useState<string[]>([]);
  const [savedCmpKeys, setSavedCmpKeys] = useState<string[]>([]);
  const [savingCmpKey, setSavingCmpKey] = useState<string | null>(null);
  const [bulkCmpSaving, setBulkCmpSaving] = useState(false);
  const [bulkCmpShare, setBulkCmpShare] = useState(false);
  const [bulkCmpFeedback, setBulkCmpFeedback] = useState<{ text: string; isError?: boolean } | null>(null);

  // Stato confronto chat
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatMatchId, setChatMatchId] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatResult, setChatResult] = useState<AiCompareChatResponse | null>(initialChatResult);

  // Sincronizza provider selezionati quando cambia la lista disponibile (includendo subito eventuali nuovi provider configurati)
  const prevAvailRef = React.useRef<AiProviderId[]>(availableProviders.map((p) => p.provider));
  useEffect(() => {
    const availIds = availableProviders.map((p) => p.provider);
    const newlyAdded = availIds.filter((id) => !prevAvailRef.current.includes(id));
    prevAvailRef.current = availIds;
    setSelectedProviders((prev) => {
      const kept = prev.filter((id) => availIds.includes(id));
      const merged = Array.from(new Set([...kept, ...newlyAdded]));
      return merged.length > 0 ? merged : availIds;
    });
  }, [availableProviders]);

  useEffect(() => {
    if (initialPredResult) {
      setPredResult(initialPredResult);
      setMode('predictions');
    }
  }, [initialPredResult]);

  useEffect(() => {
    if (initialChatResult) {
      setChatResult(initialChatResult);
      setMode('chat');
    }
  }, [initialChatResult]);

  const toggleProvider = (id: AiProviderId) => {
    setSelectedProviders((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev; // mantieni almeno 1
        return prev.filter((x) => x !== id);
      }
      return [...prev, id];
    });
  };

  useEffect(() => {
    if (mode === 'chat' && !chatMatchesLoaded) {
      apiFetch<{ matches: MatchAnalysis[] }>('/api/matches')
        .then((res) => {
          setChatMatches(res.matches || []);
          setChatMatchesLoaded(true);
        })
        .catch(console.error);
    }
  }, [mode, chatMatchesLoaded]);

  const loadMatchesForLeague = async (code: string) => {
    if (!code) {
      setSelectedLeagueCode('');
      setLeagueMatches([]);
      setSelectedMatchIds([]);
      setTeamSearch('');
      setLeagueMatchesError(null);
      return;
    }
    const reqId = ++leagueReqIdRef.current;
    setSelectedLeagueCode(code);
    setSelectedMatchIds([]);
    setTeamSearch('');
    setLeagueMatchesError(null);
    setLeagueMatchesLoading(true);
    try {
      const url = code === 'ALL' ? '/api/matches' : `/api/matches?league=${encodeURIComponent(code)}`;
      const res = await apiFetch<{ matches: MatchAnalysis[] }>(url);
      if (reqId !== leagueReqIdRef.current) return;
      const list = res.matches || [];
      setLeagueMatches(list);
      if (code === 'ALL') {
        setChatMatches(list);
        setChatMatchesLoaded(true);
      }
    } catch (err: any) {
      if (reqId !== leagueReqIdRef.current) return;
      setLeagueMatches([]);
      setLeagueMatchesError(err.message || 'Errore nel caricamento delle partite.');
    } finally {
      if (reqId === leagueReqIdRef.current) {
        setLeagueMatchesLoading(false);
      }
    }
  };

  const selectedLeagueName = useMemo(
    () => COMPARE_LEAGUE_OPTIONS.find((l) => l.code === selectedLeagueCode)?.name || '',
    [selectedLeagueCode]
  );

  const toggleMatch = (id: number) => {
    setSelectedMatchIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

  const filteredMatches = useMemo(() => {
    if (!teamSearch.trim()) return leagueMatches;
    const q = teamSearch.trim().toLowerCase();
    return leagueMatches.filter(
      (m) =>
        m.home_team.toLowerCase().includes(q) ||
        m.away_team.toLowerCase().includes(q) ||
        m.league_name.toLowerCase().includes(q)
    );
  }, [leagueMatches, teamSearch]);

  const runComparePredictions = async (onlyMultigol = false) => {
    if (!selectedProviders.length) return;
    if (!selectedLeagueCode) {
      setPredError('Seleziona prima un campionato per caricare le partite.');
      return;
    }
    setPredLoadingMode(onlyMultigol ? 'multigol' : 'standard');
    setPredError(null);
    try {
      const res = await apiFetch<AiComparePredictionsResponse>('/api/ai/compare/predictions', {
        method: 'POST',
        body: JSON.stringify({
          risk_profile: riskProfile,
          max_picks: selectedMatchIds.length > 0 ? selectedMatchIds.length : maxPicks,
          bankroll: Math.max(5, Number(bankroll) || 100),
          league_name: selectedLeagueCode === 'ALL' ? null : selectedLeagueName || null,
          match_ids: selectedMatchIds.length > 0 ? selectedMatchIds : null,
          providers: selectedProviders,
          include_btts: includeBtts,
          include_multigol: onlyMultigol,
          only_multigol: onlyMultigol,
        }),
      });
      setPredResult(res);
      if (res.quota) onQuotaUpdate(res.quota);
      onHistoryRefresh();
    } catch (err: any) {
      setPredError(err.message || 'Errore durante il confronto Multi-AI.');
    } finally {
      setPredLoadingMode(null);
    }
  };

  const runCompareChat = async (overrideMsg?: string) => {
    const content = (overrideMsg ?? chatPrompt).trim();
    if (!content || !selectedProviders.length) return;
    if (!overrideMsg) setChatPrompt(content);
    setChatLoading(true);
    setChatError(null);
    try {
      const res = await apiFetch<AiCompareChatResponse>('/api/ai/compare/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: content,
          providers: selectedProviders,
        }),
      });
      setChatResult(res);
      if (res.quota) onQuotaUpdate(res.quota);
      onHistoryRefresh();
    } catch (err: any) {
      setChatError(err.message || 'Errore durante il confronto Chat Multi-AI.');
    } finally {
      setChatLoading(false);
    }
  };

  const cmpPickKey = (provider: string, pick: AiRecommendedPick) =>
    `${provider}||${pick.match_id}||${pick.market}||${pick.selection}`;

  useEffect(() => {
    setSelectedCmpKeys([]);
    setSavedCmpKeys([]);
    setBulkCmpFeedback(null);
  }, [predResult?.history_id, predResult?.created_at]);

  const toggleCmpKey = (key: string) => {
    setSelectedCmpKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const toggleAllForProvider = (provider: string, picks: AiRecommendedPick[]) => {
    const keys = picks.map((p) => cmpPickKey(provider, p));
    const allIn = keys.length > 0 && keys.every((k) => selectedCmpKeys.includes(k));
    if (allIn) {
      setSelectedCmpKeys((prev) => prev.filter((k) => !keys.includes(k)));
    } else {
      setSelectedCmpKeys((prev) => Array.from(new Set([...prev, ...keys])));
    }
  };

  const buildCmpBetPayload = (pick: AiRecommendedPick, aiLabel: string) => ({
    match_id: pick.match_id ?? null,
    league_name: (pick.league_name || 'Serie A').slice(0, 80),
    match_label: pick.match_label.slice(0, 200),
    commence_time: pick.commence_time || null,
    market: (pick.market || '1X2').slice(0, 40),
    selection: pick.selection.slice(0, 60),
    odds: Math.max(1.01, Math.min(1000, Number(pick.best_odds) || 1.5)),
    stake: Math.max(0.5, Number(pick.suggested_stake_amount) || 5),
    bookmaker: (pick.best_bookmaker || 'Snai').slice(0, 60),
    status: 'PENDING',
    notes: `Confronto Multi-AI (${aiLabel}) • Edge ${pick.edge_pct >= 0 ? '+' : ''}${pick.edge_pct}% • Poisson ${pick.model_prob_pct}%${pick.ai_prob_pct != null ? ` • AI ${pick.ai_prob_pct}%` : ''}`.slice(0, 500),
    is_shared: bulkCmpShare,
  });

  const handleDirectSaveCmpPick = async (provider: string, aiLabel: string, pick: AiRecommendedPick) => {
    const key = cmpPickKey(provider, pick);
    if (savingCmpKey || bulkCmpSaving) return;
    setSavingCmpKey(key);
    setBulkCmpFeedback(null);
    try {
      await apiFetch('/api/bets', {
        method: 'POST',
        body: JSON.stringify(buildCmpBetPayload(pick, aiLabel)),
      });
      setSavedCmpKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
      setSelectedCmpKeys((prev) => prev.filter((k) => k !== key));
      setBulkCmpFeedback({
        text: `Giocata "${pick.match_label} (${pick.market} ${pick.selection})" salvata nel Registro!`,
      });
    } catch (err: any) {
      setBulkCmpFeedback({
        text: err.message || 'Impossibile salvare la giocata nel Registro.',
        isError: true,
      });
    } finally {
      setSavingCmpKey(null);
    }
  };

  const selectedCmpItems = useMemo(() => {
    if (!predResult) return [];
    const out: { key: string; provider: string; aiLabel: string; pick: AiRecommendedPick }[] = [];
    for (const r of predResult.results) {
      if (r.status !== 'ok') continue;
      for (const pk of r.picks) {
        const key = cmpPickKey(r.provider, pk);
        if (selectedCmpKeys.includes(key)) {
          out.push({ key, provider: r.provider, aiLabel: r.label, pick: pk });
        }
      }
    }
    return out;
  }, [predResult, selectedCmpKeys]);

  const handleBulkSaveCmp = async (asMultiple = false) => {
    if (!selectedCmpItems.length || bulkCmpSaving) return;
    setBulkCmpSaving(true);
    setBulkCmpFeedback(null);
    try {
      if (asMultiple && selectedCmpItems.length >= 2) {
        const combOdds = Math.min(
          1000,
          Math.max(
            1.01,
            Number(selectedCmpItems.reduce((acc, it) => acc * (Number(it.pick.best_odds) || 1), 1).toFixed(2))
          )
        );
        const multStake = Math.max(1, Number((Math.max(5, Number(bankroll) || 100) * 0.015).toFixed(2)));
        const matchLabel = `Multipla (${selectedCmpItems.length}): ${selectedCmpItems
          .map((it) => it.pick.match_label)
          .join(' + ')}`.slice(0, 200);
        const selSummary = selectedCmpItems
          .map((it) => `${it.pick.match_label.split(' - ')[0].slice(0, 10)}:${it.pick.selection}`)
          .join(' | ')
          .slice(0, 60);
        const fullLegs = selectedCmpItems
          .map((it) => `${it.pick.match_label} (${it.pick.market} ${it.pick.selection} @ ${it.pick.best_odds.toFixed(2)} - ${it.aiLabel})`)
          .join(' ; ');
        const leagues = Array.from(new Set(selectedCmpItems.map((it) => it.pick.league_name)));
        await apiFetch('/api/bets', {
          method: 'POST',
          body: JSON.stringify({
            match_id: null,
            league_name: (leagues.length === 1 ? leagues[0] : 'Multipla').slice(0, 80),
            match_label: matchLabel,
            commence_time: selectedCmpItems[0].pick.commence_time || null,
            market: 'Altro',
            selection: selSummary || `Multipla ${selectedCmpItems.length} eventi`,
            odds: combOdds,
            stake: multStake,
            bookmaker: (selectedCmpItems[0].pick.best_bookmaker || 'Snai').slice(0, 60),
            status: 'PENDING',
            notes: `Multipla Multi-AI • ${fullLegs}`.slice(0, 500),
            is_shared: bulkCmpShare,
          }),
        });
        const keys = selectedCmpItems.map((it) => it.key);
        setSavedCmpKeys((prev) => Array.from(new Set([...prev, ...keys])));
        setSelectedCmpKeys([]);
        setBulkCmpFeedback({
          text: `Multipla da ${selectedCmpItems.length} selezioni (@ ${combOdds.toFixed(2)}, stake ${multStake.toFixed(2)}€) salvata nel Registro!`,
        });
      } else {
        const newlySaved: string[] = [];
        for (const it of selectedCmpItems) {
          await apiFetch('/api/bets', {
            method: 'POST',
            body: JSON.stringify(buildCmpBetPayload(it.pick, it.aiLabel)),
          });
          newlySaved.push(it.key);
        }
        setSavedCmpKeys((prev) => Array.from(new Set([...prev, ...newlySaved])));
        setSelectedCmpKeys((prev) => prev.filter((k) => !newlySaved.includes(k)));
        setBulkCmpFeedback({
          text:
            newlySaved.length === 1
              ? '1 giocata salvata nel Registro!'
              : `${newlySaved.length} giocate salvate tutte insieme nel Registro!`,
        });
      }
    } catch (err: any) {
      setBulkCmpFeedback({
        text: err.message || 'Errore durante il salvataggio delle giocate.',
        isError: true,
      });
    } finally {
      setBulkCmpSaving(false);
    }
  };

  const handleRegisterAiPick = (pick: AiRecommendedPick, aiLabel: string) => {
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
      notes: `Confronto Multi-AI (${aiLabel}) • Edge ${pick.edge_pct >= 0 ? '+' : ''}${pick.edge_pct}% • Poisson ${pick.model_prob_pct}%`,
    });
  };

  const agreementBadge = (level: string) => {
    if (level === 'UNANIME') {
      return 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200';
    }
    if (level === 'MAGGIORANZA') {
      return 'bg-sky-500/20 border-sky-400/50 text-sky-200';
    }
    if (level === 'DIVERGENTE') {
      return 'bg-amber-500/20 border-amber-400/50 text-amber-200';
    }
    return 'bg-slate-800 border-slate-700 text-slate-300';
  };

  const agreementLabel = (level: string) => {
    if (level === 'UNANIME') return 'Unanime';
    if (level === 'MAGGIORANZA') return 'Maggioranza';
    if (level === 'DIVERGENTE') return 'Divergente';
    if (level === 'SOLO_POISSON') return 'Solo Poisson';
    return 'Scelta singola';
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
      {/* Selezione Provider da mettere a confronto */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <GitCompareArrows className="w-4 h-4 text-emerald-400" />
              Arena Multi-AI: confronta le previsioni fianco a fianco
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Ogni AI riceve gli stessi dati reali (Poisson, quote ADM, forma e movimenti) e sceglie{' '}
              <strong className="text-slate-200">autonomamente</strong> esito, fiducia e motivazione così puoi vedere
              dove concordano e dove divergono.
            </p>
          </div>

          <div className="inline-flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setMode('predictions')}
              className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1.5 transition ${
                mode === 'predictions'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Pronostici Partite
            </button>
            <button
              type="button"
              onClick={() => setMode('chat')}
              className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1.5 transition ${
                mode === 'chat'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Domanda Libera
            </button>
          </div>
        </div>

        {availableProviders.length === 0 ? (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              Nessuna chiave AI configurata al momento. Vai in <strong>Gruppo &amp; Bacheca → Impostazioni &amp; API Key</strong>{' '}
              per inserire le chiavi di <strong>Gemini</strong>, <strong>OpenRouter Free</strong>,{' '}
              <strong>DeepSeek</strong> e/o <strong>OpenAI</strong> e confrontarle qui.
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                AI incluse nel confronto ({selectedProviders.length}/{availableProviders.length} attive • consuma{' '}
                {selectedProviders.length} {selectedProviders.length === 1 ? 'chiamata' : 'chiamate'})
              </span>
              {availableProviders.length === 1 && (
                <span className="text-[11px] text-amber-300">
                  Hai 1 sola AI configurata: la confronteremo col modello Poisson (aggiungi altre chiavi in Impostazioni per confrontare più AI).
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {availableProviders.map((p) => {
                const active = selectedProviders.includes(p.provider);
                const st = PROVIDER_STYLES[p.provider];
                return (
                  <button
                    key={p.provider}
                    type="button"
                    onClick={() => toggleProvider(p.provider)}
                    className={`px-3 py-2 rounded-xl border text-xs transition inline-flex items-center gap-2 ${
                      active
                        ? st.badge
                        : 'bg-slate-950/60 border-slate-800 text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${active ? st.dot : 'bg-slate-600'}`}
                    />
                    <span className="font-bold">{p.label}</span>
                    <span className="text-[10px] font-mono-num opacity-80">{p.model}</span>
                    <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-slate-950/50 border border-white/10">
                      {p.scope}
                    </span>
                    {active && <Check className="w-3.5 h-3.5" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ==================== MODALITÀ 1: CONFRONTO PRONOSTICI ==================== */}
      {mode === 'predictions' && (
        <div className="space-y-4">
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-4">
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
                    <p className="text-[11px] opacity-80 mt-0.5">{opt.desc}</p>
                  </button>
                );
              })}
            </div>

            {/* 1. Scegli prima il Campionato */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Scegli prima il campionato per caricare le partite
                </label>
                {selectedLeagueCode && (
                  <button
                    type="button"
                    disabled={leagueMatchesLoading}
                    onClick={() => loadMatchesForLeague(selectedLeagueCode)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-emerald-300 transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${leagueMatchesLoading ? 'animate-spin' : ''}`} />
                    Ricarica {selectedLeagueName}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {COMPARE_LEAGUE_OPTIONS.map((lg) => {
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

            {/* 2. Selezione opzionale partite specifiche (max 6) */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Scegli partite specifiche da sottoporre a tutte le AI{' '}
                  {selectedLeagueName ? `(${selectedLeagueName})` : ''}{' '}
                  <span className="normal-case font-normal text-slate-500">— opzionale, max 6</span>
                </label>
                {selectedLeagueCode && (
                  selectedMatchIds.length > 0 ? (
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-semibold">
                        {selectedMatchIds.length}/6 selezionate
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedMatchIds([])}
                        className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-300 transition"
                      >
                        <X className="w-3 h-3" />
                        Deseleziona tutte
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-slate-500">
                      Se non selezioni nulla, ogni AI sceglie liberamente le migliori {maxPicks} partite
                    </span>
                  )
                )}
              </div>

              {!selectedLeagueCode ? (
                <div className="py-4 px-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-center text-xs text-slate-400">
                  Seleziona prima un campionato qui sopra per caricare le partite disponibili.
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                      placeholder={`Filtra per squadra in ${selectedLeagueName}...`}
                      className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
                    {leagueMatchesLoading ? (
                      <div className="col-span-full text-center py-3 text-xs text-slate-400 inline-flex items-center justify-center gap-2">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                        Caricamento partite di {selectedLeagueName}...
                      </div>
                    ) : leagueMatchesError ? (
                      <div className="col-span-full text-center py-3 text-xs text-rose-300">
                        {leagueMatchesError}
                      </div>
                    ) : filteredMatches.length === 0 ? (
                      <div className="col-span-full text-center py-3 text-xs text-slate-500">
                        Nessuna partita disponibile per questo filtro.
                      </div>
                    ) : (
                      filteredMatches.map((m) => {
                        const isSel = selectedMatchIds.includes(m.id);
                        const disabled = !isSel && selectedMatchIds.length >= 6;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => toggleMatch(m.id)}
                            className={`text-left px-3 py-2 rounded-xl border text-xs transition flex items-center justify-between gap-2 ${
                              isSel
                                ? 'bg-emerald-500/20 border-emerald-400/60 text-white'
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
                                isSel ? 'bg-emerald-500 border-emerald-400 text-white' : 'border-slate-700'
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

            {/* 3. Bankroll e Numero pronostici (solo se scelta automatica) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  Bankroll (€)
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

              <div>
                {selectedMatchIds.length === 0 ? (
                  <>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      Pronostici automatici per AI (1–6)
                    </label>
                    <div className="grid grid-cols-6 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                      {[1, 2, 3, 4, 5, 6].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setMaxPicks(n)}
                          className={`py-1 rounded-lg text-xs font-bold font-mono-num transition ${
                            maxPicks === n ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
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
                      Partite da analizzare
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
                  <span className="text-[10px] text-slate-400">(1 credito/partita • cache 2h)</span>
                </label>
                <p className="text-[11px] text-slate-400">
                  Suggerimento: seleziona 2–4 partite precise per forzare tutte le AI a pronunciarsi{' '}
                  <strong className="text-slate-200">sulle stesse partite</strong> e vedere subito le divergenze.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => runComparePredictions(false)}
                  disabled={
                    predLoading ||
                    !selectedLeagueCode ||
                    leagueMatchesLoading ||
                    leagueMatches.length === 0 ||
                    selectedProviders.length === 0
                  }
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 transition shadow"
                >
                  {predLoadingMode === 'standard' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Interrogazione di {selectedProviders.length} AI...
                    </>
                  ) : (
                    <>
                      <GitCompareArrows className="w-4 h-4" />
                      Confronta {selectedProviders.length} AI ora
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => runComparePredictions(true)}
                  disabled={
                    predLoading ||
                    !selectedLeagueCode ||
                    leagueMatchesLoading ||
                    leagueMatches.length === 0 ||
                    selectedProviders.length === 0
                  }
                  title="Confronta tutte le AI chiedendo esclusivamente il miglior Multigol (18 fasce Partita/Casa/Ospite)"
                  className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 transition shadow"
                >
                  {predLoadingMode === 'multigol' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Confronto Multigol...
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

          {predError && (
            <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {predError}
            </div>
          )}

          {/* Risultati Confronto Pronostici */}
          {predResult && (
            <div className="space-y-4">
              {/* 1. Tabella Consenso & Divergenze per Partita */}
              {predResult.consensus_by_match.length > 0 && (
                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                        <Scale className="w-4 h-4 text-emerald-400" />
                        Matrice Consenso &amp; Divergenze ({predResult.consensus_by_match.length} partite)
                        {predResult.context_signals?.only_multigol && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-500/25 border border-sky-400/60 text-sky-200 text-[10px] font-bold uppercase tracking-wide">
                            Solo Multigol (18 fasce)
                          </span>
                        )}
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        Confronto diretto tra il modello matematico <strong>Poisson</strong> e le scelte autonome di ogni AI.
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-400 font-mono-num">
                      Profilo {predResult.risk_profile} • {predResult.matches_analyzed} partite nel dossier
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                          <th className="py-2 pr-3">Partita</th>
                          <th className="py-2 px-2">Accordo</th>
                          <th className="py-2 px-2">Modello Poisson</th>
                          {predResult.results.map((r) => (
                            <th key={r.provider} className="py-2 px-2">
                              <span className={PROVIDER_STYLES[r.provider]?.accent || 'text-slate-200'}>
                                {r.label}
                              </span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {predResult.consensus_by_match.map((row) => (
                          <tr key={row.match_id} className="hover:bg-slate-950/50">
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-white">{row.match_label}</div>
                              <div className="text-[10px] text-slate-400">
                                {row.league_name} • {formatKickoff(row.commence_time)}
                              </div>
                            </td>
                            <td className="py-2.5 px-2">
                              <span
                                className={`inline-flex flex-col px-2 py-1 rounded-lg border text-[10px] font-bold ${agreementBadge(
                                  row.agreement_level
                                )}`}
                              >
                                <span>{agreementLabel(row.agreement_level)}</span>
                                {row.top_choice && (
                                  <span className="font-mono-num opacity-85">
                                    {row.top_choice.selection} ({row.top_choice.votes}/{row.top_choice.total_ais})
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="py-2.5 px-2 font-mono-num">
                              {row.poisson_pick ? (
                                <div className="text-[11px]">
                                  <div className="font-bold text-slate-200">
                                    {row.poisson_pick.market} {row.poisson_pick.selection}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    @ {row.poisson_pick.best_odds.toFixed(2)} • edge{' '}
                                    {row.poisson_pick.edge_pct >= 0 ? '+' : ''}
                                    {row.poisson_pick.edge_pct}%
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            {predResult.results.map((r) => {
                              const picked = row.ai_picks.find((ap) => ap.provider === r.provider);
                              const matchesTop =
                                picked &&
                                row.top_choice &&
                                picked.market === row.top_choice.market &&
                                picked.selection === row.top_choice.selection &&
                                row.top_choice.votes >= 2;
                              return (
                                <td key={`${row.match_id}-${r.provider}`} className="py-2.5 px-2 font-mono-num">
                                  {r.status === 'error' ? (
                                    <span className="text-[10px] text-rose-400">Errore</span>
                                  ) : picked ? (
                                    <div
                                      className={`inline-block px-2 py-1 rounded-lg border text-[11px] ${
                                        matchesTop
                                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                                          : 'bg-slate-950 border-slate-800 text-slate-200'
                                      }`}
                                    >
                                      <div className="font-bold">
                                        {picked.market} {picked.selection}
                                      </div>
                                      <div className="text-[10px] opacity-80">
                                        @ {picked.best_odds.toFixed(2)} • {picked.confidence}
                                      </div>
                                    </div>
                                  ) : (
                                    <span
                                      className="text-amber-300/80 text-[11px]"
                                      title={row.passed_by_provider?.[r.provider] || 'Nessuna giocata proposta'}
                                    >
                                      {row.passed_by_provider?.[r.provider] ? 'NO BET' : 'Passa'}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Barra salvataggio multiplo dal Confronto AI */}
              {(selectedCmpItems.length > 0 || bulkCmpFeedback) && (
                <div className="bg-slate-900/95 border border-emerald-500/35 rounded-2xl p-3.5 space-y-2.5">
                  {selectedCmpItems.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5 text-xs">
                        <span className="text-slate-200">
                          <strong className="text-emerald-300 font-mono-num">{selectedCmpItems.length}</strong>{' '}
                          {selectedCmpItems.length === 1 ? 'giocata spuntata' : 'giocate spuntate'}
                          <span className="text-slate-400 font-mono-num ml-1.5">
                            (stake tot:{' '}
                            {selectedCmpItems
                              .reduce((s, it) => s + it.pick.suggested_stake_amount, 0)
                              .toFixed(2)}
                            €)
                          </span>
                        </span>
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={bulkCmpShare}
                            onChange={(e) => setBulkCmpShare(e.target.checked)}
                            className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                          />
                          Condividi in Bacheca
                        </label>
                        <button
                          type="button"
                          onClick={() => setSelectedCmpKeys([])}
                          className="text-[11px] text-slate-400 hover:text-rose-300 transition"
                        >
                          Deseleziona
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedCmpItems.length >= 2 && (
                          <button
                            type="button"
                            disabled={bulkCmpSaving}
                            onClick={() => handleBulkSaveCmp(true)}
                            className="px-3 py-1.5 rounded-xl bg-sky-600/90 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition"
                          >
                            <Layers className="w-3.5 h-3.5" />
                            Salva Multipla (@{' '}
                            {selectedCmpItems
                              .reduce((acc, it) => acc * it.pick.best_odds, 1)
                              .toFixed(2)}
                            )
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={bulkCmpSaving}
                          onClick={() => handleBulkSaveCmp(false)}
                          className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition shadow"
                        >
                          {bulkCmpSaving ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Salvataggio...
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="w-3.5 h-3.5" />
                              Salva {selectedCmpItems.length} nel Registro
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                  {bulkCmpFeedback && (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                        bulkCmpFeedback.isError
                          ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                          : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        {bulkCmpFeedback.text}
                      </span>
                      {!bulkCmpFeedback.isError && onOpenRegister && (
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

              {/* 2. Colonne affiancate: una card completa per ogni AI */}
              <div
                className={`grid grid-cols-1 gap-4 ${
                  predResult.results.length >= 3
                    ? 'xl:grid-cols-3 md:grid-cols-2'
                    : predResult.results.length === 2
                    ? 'lg:grid-cols-2'
                    : ''
                }`}
              >
                {predResult.results.map((res) => {
                  const st = PROVIDER_STYLES[res.provider] || PROVIDER_STYLES.openai;
                  return (
                    <div
                      key={res.provider}
                      className={`bg-slate-900/90 border rounded-2xl overflow-hidden flex flex-col ${
                        res.status === 'error' ? 'border-rose-500/40' : st.border
                      }`}
                    >
                      {/* Header AI */}
                      <div className={`p-3.5 border-b border-slate-800 ${st.headerBg} space-y-1`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Bot className={`w-4 h-4 shrink-0 ${st.accent}`} />
                            <span className="font-bold text-sm text-white truncate">{res.label}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-mono-num">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/70 border border-slate-800 text-slate-300">
                              <Clock className="w-3 h-3" />
                              {formatLatency(res.latency_ms)}
                            </span>
                            {res.status === 'ok' ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <XCircle className="w-4 h-4 text-rose-400" />
                            )}
                          </div>
                        </div>
                        <div className="text-[10px] font-mono-num text-slate-400 flex items-center justify-between gap-2">
                          <span className="truncate">{res.model}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            {res.status === 'ok' && res.picks.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleAllForProvider(res.provider, res.picks)}
                                className="px-2 py-0.5 rounded bg-slate-950/70 hover:bg-slate-800 border border-slate-700 text-[10px] font-sans font-semibold text-slate-200 transition"
                              >
                                {res.picks.every((pk) => selectedCmpKeys.includes(cmpPickKey(res.provider, pk)))
                                  ? 'Deseleziona'
                                  : 'Spunta tutte'}
                              </button>
                            )}
                            <span className="uppercase">{res.scope}</span>
                          </div>
                        </div>
                      </div>

                      {/* Corpo AI */}
                      <div className="p-3.5 space-y-3 flex-1">
                        {res.status === 'error' ? (
                          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                            <strong>Errore provider:</strong> {res.error}
                          </div>
                        ) : (
                          <>
                            {res.overall_view && (
                              <p className="text-xs text-slate-200 leading-relaxed bg-slate-950/60 border border-slate-800/80 rounded-xl p-2.5">
                                {res.overall_view}
                              </p>
                            )}

                            <div className="space-y-2.5">
                              {res.picks.map((pick, pIdx) => {
                                const cKey = cmpPickKey(res.provider, pick);
                                const isChecked = selectedCmpKeys.includes(cKey);
                                const isSaved = savedCmpKeys.includes(cKey);
                                return (
                                <div
                                  key={`${cKey}-${pIdx}`}
                                  className={`p-3 rounded-xl bg-slate-950/80 border space-y-2 transition ${
                                    isSaved
                                      ? 'border-emerald-500/50 bg-emerald-950/15'
                                      : isChecked
                                      ? 'border-sky-400/70 ring-1 ring-sky-400/30'
                                      : 'border-slate-800'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => toggleCmpKey(cKey)}
                                        title={isChecked ? 'Deseleziona giocata' : 'Spunta per salvare in blocco'}
                                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition ${
                                          isChecked
                                            ? 'bg-sky-500 border-sky-400 text-white'
                                            : isSaved
                                            ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300'
                                            : 'bg-slate-900 border-slate-600 hover:border-sky-400'
                                        }`}
                                      >
                                        {(isChecked || isSaved) && <Check className="w-3 h-3" />}
                                      </button>
                                      <div className="min-w-0">
                                        <div className="text-[10px] text-slate-400 truncate">
                                          {pick.league_name} • {formatKickoff(pick.commence_time)}
                                          {isSaved && (
                                            <span className="ml-1.5 text-emerald-300 font-bold">• Salvata ✓</span>
                                          )}
                                        </div>
                                        <div className="text-xs font-bold text-white">{pick.match_label}</div>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span
                                        className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${confidenceStyle(
                                          pick.confidence
                                        )}`}
                                      >
                                        {pick.confidence}
                                      </span>
                                      {pick.trap_risk && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded-md border text-[9px] font-semibold ${trapStyle(
                                            pick.trap_risk
                                          )}`}
                                          title={`Rischio trappola: ${pick.trap_risk}`}
                                        >
                                          T:{pick.trap_risk[0]}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-800">
                                    <div>
                                      <span className="text-[10px] uppercase text-slate-400 block">
                                        {pick.market}
                                      </span>
                                      <span className={`text-sm font-extrabold ${st.accent}`}>
                                        {pick.selection}
                                      </span>
                                    </div>
                                    <div className="text-right font-mono-num">
                                      <div className="text-sm font-extrabold text-white">
                                        @ {pick.best_odds.toFixed(2)}
                                      </div>
                                      <div className="text-[10px] text-slate-400">{pick.best_bookmaker}</div>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-num text-slate-400">
                                    <span>
                                      {pick.ai_prob_pct != null ? (
                                        <>
                                          AI <strong className="text-sky-300">{pick.ai_prob_pct}%</strong> (Poiss {pick.model_prob_pct}%)
                                        </>
                                      ) : (
                                        `Poisson ${pick.model_prob_pct}%`
                                      )}
                                    </span>
                                    <span className={(pick.ai_edge_pct ?? pick.edge_pct) >= 0 ? 'text-emerald-400 font-bold' : 'text-amber-300'}>
                                      Edge {(pick.ai_edge_pct ?? pick.edge_pct) >= 0 ? '+' : ''}
                                      {pick.ai_edge_pct ?? pick.edge_pct}%
                                    </span>
                                    <span className="text-sky-300 font-semibold">
                                      Stake {pick.suggested_stake_amount.toFixed(0)}€ ({pick.suggested_stake_units}u)
                                    </span>
                                  </div>

                                  {pick.delta_vs_poisson && (
                                    <div className="text-[10px] text-sky-200/90 bg-sky-500/10 border border-sky-500/20 rounded-md px-2 py-1">
                                      {pick.delta_vs_poisson}
                                    </div>
                                  )}

                                  {pick.movement && Math.abs(pick.movement.pct_change) >= 1.5 && (
                                    <div className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                                      {pick.movement.pct_change < 0 ? (
                                        <TrendingDown className="w-3 h-3 text-emerald-400" />
                                      ) : (
                                        <TrendingUp className="w-3 h-3 text-amber-400" />
                                      )}
                                      Movimento {pick.movement.pct_change > 0 ? '+' : ''}
                                      {pick.movement.pct_change}%
                                    </div>
                                  )}

                                  {((pick.key_factors_pro && pick.key_factors_pro.length > 0) ||
                                    (pick.key_factors_contra && pick.key_factors_contra.length > 0)) && (
                                    <div className="space-y-1 text-[10px] pt-0.5">
                                      {pick.key_factors_pro && pick.key_factors_pro.length > 0 && (
                                        <div className="text-emerald-300/90">
                                          <strong>Pro:</strong> {pick.key_factors_pro.join(' • ')}
                                        </div>
                                      )}
                                      {pick.key_factors_contra && pick.key_factors_contra.length > 0 && (
                                        <div className="text-amber-300/90">
                                          <strong>Rischi:</strong> {pick.key_factors_contra.join(' • ')}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  <p className="text-[11px] text-slate-300 leading-relaxed">{pick.rationale}</p>

                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={savingCmpKey === cKey || bulkCmpSaving}
                                      onClick={() => handleDirectSaveCmpPick(res.provider, res.label, pick)}
                                      className={`flex-1 py-1.5 px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition ${
                                        isSaved
                                          ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30'
                                          : 'bg-emerald-600/90 hover:bg-emerald-500 text-white'
                                      }`}
                                    >
                                      {savingCmpKey === cKey ? (
                                        <>
                                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                          Salvataggio...
                                        </>
                                      ) : isSaved ? (
                                        <>
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                          Salvata ✓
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
                                        onClick={() => handleRegisterAiPick(pick, res.label)}
                                        title="Apri nel Registro per modificare quota, stake o bookmaker"
                                        className="py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition"
                                      >
                                        <Pencil className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                              })}
                              {res.passed_matches && res.passed_matches.length > 0 && (
                                <div className="p-2.5 rounded-xl bg-amber-500/5 border border-amber-500/25 space-y-1.5">
                                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                                    Partite scartate (NO BET)
                                  </div>
                                  {res.passed_matches.map((pm) => (
                                    <div key={`cmp-pass-${res.provider}-${pm.match_id}`} className="text-[11px] text-slate-300">
                                      <strong className="text-slate-100">{pm.match_label}:</strong> {pm.reason}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== MODALITÀ 2: CONFRONTO DOMANDA LIBERA ==================== */}
      {mode === 'chat' && (
        <div className="space-y-4">
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
            {chatMatches.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-slate-400 font-semibold shrink-0">
                  Confronta tutte le AI su una partita:
                </span>
                <select
                  value={chatMatchId}
                  onChange={(e) => setChatMatchId(e.target.value)}
                  className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Seleziona partita...</option>
                  {chatMatches.map((m) => (
                    <option key={m.id} value={String(m.id)}>
                      {m.home_team} - {m.away_team} ({m.league_name})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!chatMatchId || chatLoading || selectedProviders.length === 0}
                  onClick={() => {
                    const found = chatMatches.find((m) => String(m.id) === chatMatchId);
                    if (found) {
                      const q = `Analizza ${found.home_team} - ${found.away_team} (${found.league_name}) e dimmi qual è la tua giocata migliore tra 1X2, Over/Under 2.5 e Gol/NoGol con pro, rischi e stake.`;
                      setChatPrompt(q);
                      runCompareChat(q);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold transition"
                >
                  Chiedi a tutte
                </button>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {CHAT_COMPARE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={chatLoading || selectedProviders.length === 0}
                  onClick={() => {
                    setChatPrompt(preset);
                    runCompareChat(preset);
                  }}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 transition"
                >
                  {preset}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runCompareChat();
              }}
              className="flex flex-wrap gap-2"
            >
              <input
                type="text"
                value={chatPrompt}
                onChange={(e) => setChatPrompt(e.target.value)}
                placeholder="Scrivi una domanda da porre contemporaneamente a tutte le AI selezionate..."
                className="flex-1 min-w-[240px] px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={chatLoading || !chatPrompt.trim() || selectedProviders.length === 0}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-2 transition"
              >
                {chatLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Confronto in corso...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    Invia a {selectedProviders.length} AI
                  </>
                )}
              </button>
            </form>
          </div>

          {chatError && (
            <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {chatError}
            </div>
          )}

          {chatResult && (
            <div className="space-y-3">
              <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-100">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 block mb-0.5">
                  Domanda inviata a {chatResult.results.length} AI
                </span>
                {chatResult.message}
              </div>

              <div
                className={`grid grid-cols-1 gap-4 ${
                  chatResult.results.length >= 3
                    ? 'xl:grid-cols-3 md:grid-cols-2'
                    : chatResult.results.length === 2
                    ? 'lg:grid-cols-2'
                    : ''
                }`}
              >
                {chatResult.results.map((res) => {
                  const st = PROVIDER_STYLES[res.provider] || PROVIDER_STYLES.openai;
                  return (
                    <div
                      key={res.provider}
                      className={`bg-slate-900/90 border rounded-2xl overflow-hidden flex flex-col ${
                        res.status === 'error' ? 'border-rose-500/40' : st.border
                      }`}
                    >
                      <div className={`p-3.5 border-b border-slate-800 ${st.headerBg} flex items-center justify-between gap-2`}>
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-white flex items-center gap-2">
                            <Bot className={`w-4 h-4 shrink-0 ${st.accent}`} />
                            <span className="truncate">{res.label}</span>
                          </div>
                          <div className="text-[10px] font-mono-num text-slate-400 truncate mt-0.5">
                            {res.model} ({res.scope})
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/70 border border-slate-800 text-[10px] font-mono-num text-slate-300 shrink-0">
                          <Clock className="w-3 h-3" />
                          {formatLatency(res.latency_ms)}
                        </span>
                      </div>
                      <div className="p-4 text-xs text-slate-200 leading-relaxed whitespace-pre-line flex-1">
                        {res.status === 'error' ? (
                          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200">
                            <strong>Errore provider:</strong> {res.error}
                          </div>
                        ) : (
                          res.reply
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
