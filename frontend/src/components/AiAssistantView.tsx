import React, { useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import { apiFetch } from '../api';
import {
  AiQuotaStatus,
  AiRecommendationsResponse,
  AiRecommendedPick,
  MatchAnalysis,
} from '../types';
import { QuickBetPrefill } from './RegisterView';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  provider?: string;
}

interface Props {
  onQuickRegister?: (prefill: QuickBetPrefill) => void;
}

type SubTab = 'advisor' | 'chat';
type RiskProfile = 'PRUDENTE' | 'BILANCIATO' | 'AGGRESSIVO';
type BetMode = 'SINGOLE' | 'MULTIPLA';

const SUGGESTED_PROMPTS = [
  'Cosa mi consigli di giocare oggi?',
  'Fammi una multipla con le migliori partite',
  'Quali value bet ha rilevato oggi il modello Poisson?',
  'Analizza il mio ROI e il mio Closing Line Value',
  'Mostrami la classifica aggiornata del gruppo',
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

export const AiAssistantView: React.FC<Props> = ({ onQuickRegister }) => {
  const [subTab, setSubTab] = useState<SubTab>('advisor');
  const [quota, setQuota] = useState<AiQuotaStatus | null>(null);

  // Stato generatore Consigli AI
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('BILANCIATO');
  const [betMode, setBetMode] = useState<BetMode>('SINGOLE');
  const [maxPicks, setMaxPicks] = useState<number>(3);
  const [bankroll, setBankroll] = useState<string>('100');
  const [leagueFilter, setLeagueFilter] = useState<string>('ALL');
  const [availableLeagues, setAvailableLeagues] = useState<string[]>([]);
  const [allMatches, setAllMatches] = useState<MatchAnalysis[]>([]);
  const [matchesLoading, setMatchesLoading] = useState<boolean>(true);
  const [selectedMatchIds, setSelectedMatchIds] = useState<number[]>([]);
  const [teamSearch, setTeamSearch] = useState<string>('');
  const [chatSelectedMatchId, setChatSelectedMatchId] = useState<string>('');
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [recResult, setRecResult] = useState<AiRecommendationsResponse | null>(null);

  // Stato Chat AI
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      content:
        'Ciao! Sono l’Assistente di Calcio Lab. Posso consigliarti giocate singole o multiple basate sul modello Poisson, confronto quote ADM, edge %, movimenti quote e notizie, oltre ad analizzare il tuo registro (ROI/CLV) e la classifica del gruppo.\n\nTutte le proposte sono ancorate ai dati reali dell’app con gestione stake prudente (Kelly frazionario).',
    },
  ]);
  const [input, setInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadMatchesForPicker = () => {
    setMatchesLoading(true);
    apiFetch<{ matches: MatchAnalysis[] }>('/api/matches')
      .then((res) => {
        const list = res.matches || [];
        setAllMatches(list);
        const leagues = Array.from(new Set(list.map((m) => m.league_name).filter(Boolean))).sort();
        if (leagues.length) setAvailableLeagues(leagues);
      })
      .catch(console.error)
      .finally(() => setMatchesLoading(false));
  };

  useEffect(() => {
    apiFetch<AiQuotaStatus>('/api/ai/status').then(setQuota).catch(console.error);
    loadMatchesForPicker();
  }, []);

  const toggleMatchSelection = (id: number) => {
    setSelectedMatchIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 10) return prev;
      return [...prev, id];
    });
  };

  const filteredPickerMatches = allMatches.filter((m) => {
    if (leagueFilter !== 'ALL' && m.league_name.toLowerCase() !== leagueFilter.toLowerCase()) {
      return false;
    }
    if (teamSearch.trim()) {
      const q = teamSearch.trim().toLowerCase();
      return (
        m.home_team.toLowerCase().includes(q) ||
        m.away_team.toLowerCase().includes(q) ||
        m.league_name.toLowerCase().includes(q)
      );
    }
    return true;
  });

  useEffect(() => {
    if (subTab === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, subTab]);

  const generateRecommendations = async () => {
    const parsedBankroll = Math.max(5, Number(bankroll) || 100);
    setRecLoading(true);
    setRecError(null);
    try {
      const res = await apiFetch<AiRecommendationsResponse>('/api/ai/recommendations', {
        method: 'POST',
        body: JSON.stringify({
          risk_profile: riskProfile,
          bet_mode: betMode,
          max_picks: selectedMatchIds.length > 0 ? selectedMatchIds.length : maxPicks,
          bankroll: parsedBankroll,
          league_name: leagueFilter === 'ALL' ? null : leagueFilter,
          match_ids: selectedMatchIds.length > 0 ? selectedMatchIds : null,
        }),
      });
      setRecResult(res);
      if (res.available_leagues?.length) {
        setAvailableLeagues(res.available_leagues);
      }
      if (res.quota) setQuota(res.quota);
    } catch (err: any) {
      setRecError(err.message || 'Impossibile generare i consigli AI.');
    } finally {
      setRecLoading(false);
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
      notes: `Consiglio AI (${recResult?.risk_profile ?? riskProfile}) • Edge +${pick.edge_pct}% • Poisson ${pick.model_prob_pct}%`,
    });
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || chatLoading) return;

    const newUserMsg: ChatMessage = { role: 'user', content };
    const nextHistory = [...messages, newUserMsg];
    setMessages(nextHistory);
    if (!textOverride) setInput('');
    setChatLoading(true);

    try {
      const res = await apiFetch<{ reply: string; provider: string; quota: AiQuotaStatus }>(
        '/api/ai/chat',
        {
          method: 'POST',
          body: JSON.stringify({
            message: content,
            history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          }),
        }
      );
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: res.reply, provider: res.provider },
      ]);
      if (res.quota) setQuota(res.quota);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Attenzione: ${err.message || 'impossibile completare la richiesta.'}`,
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

      {/* Selettore Modalità: Consigli AI vs Chat */}
      <div className="flex items-center gap-2">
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

            {/* Controlli secondari */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              {/* Modalità Singole / Multipla */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  2. Modalità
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

              {/* Numero selezioni */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  3. Numero giocate (1–10)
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
              </div>

              {/* Bankroll */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  4. Bankroll riferimento (€)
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

              {/* Campionato */}
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                  5. Campionato
                </label>
                <select
                  value={leagueFilter}
                  onChange={(e) => setLeagueFilter(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="ALL">Tutti i campionati</option>
                  {availableLeagues.map((lg) => (
                    <option key={lg} value={lg}>
                      {lg}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 6. Selezione manuale squadre / partite (sempre visibile) */}
            <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  6. Scegli squadre / partite da giocare (opzionale, max 10)
                </label>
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
                        Torna a scelta automatica AI
                      </button>
                    </>
                  ) : (
                    <span className="text-slate-500">
                      Nessuna selezionata: l&apos;AI sceglie automaticamente le migliori {maxPicks}
                    </span>
                  )}
                </div>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={teamSearch}
                  onChange={(e) => setTeamSearch(e.target.value)}
                  placeholder="Cerca una squadra o partita (es. Inter, Milan, Liverpool, Real Madrid)..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="max-h-48 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
                {matchesLoading ? (
                  <div className="col-span-full text-center py-4 text-xs text-slate-400">
                    Caricamento partite disponibili...
                  </div>
                ) : allMatches.length === 0 ? (
                  <div className="col-span-full text-center py-4 text-xs text-slate-400 flex items-center justify-center gap-2">
                    <span>Nessuna partita in cache al momento.</span>
                    <button
                      type="button"
                      onClick={loadMatchesForPicker}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 font-semibold"
                    >
                      Ricarica partite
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
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
              <p className="text-[11px] text-slate-400">
                Lo stake suggerito in € e unità viene calcolato con <strong className="text-slate-200">Kelly frazionario (1/4)</strong> tarato sul profilo scelto.
              </p>
              <button
                type="button"
                onClick={generateRecommendations}
                disabled={recLoading || matchesLoading || allMatches.length === 0}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 transition shadow"
              >
                {matchesLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Caricamento partite...
                  </>
                ) : recLoading ? (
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
            </div>
          </div>

          {recError && (
            <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {recError}
            </div>
          )}

          {/* Stato iniziale prima della prima generazione */}
          {!recResult && !recLoading && (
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
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                    <Sparkles className="w-4 h-4" />
                    Strategia consigliata • {recResult.risk_profile} ({recResult.bet_mode})
                  </div>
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
                        Probabilità stimata Poisson combinata: {recResult.accumulator.combined_model_prob_pct}% • Edge combinato:{' '}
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

              {/* Lista giocate consigliate */}
              {recResult.picks.length === 0 ? (
                <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
                  Nessuna giocata trovata con i filtri attuali. Prova a selezionare &quot;Tutti i campionati&quot;.
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                  {recResult.picks.map((pick, idx) => (
                    <div
                      key={`${pick.match_id}-${pick.market}-${pick.selection}`}
                      className="bg-slate-900/85 border border-slate-800 hover:border-emerald-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
                    >
                      <div className="space-y-3">
                        {/* Top row */}
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-400">
                              <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 font-semibold">
                                #{idx + 1}
                              </span>
                              <span>{pick.league_name}</span>
                              <span>•</span>
                              <span>{formatKickoff(pick.commence_time)}</span>
                            </div>
                            <h3 className="text-sm font-bold text-white mt-1">{pick.match_label}</h3>
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold shrink-0 ${confidenceStyle(
                              pick.confidence
                            )}`}
                          >
                            Fiducia {pick.confidence}
                          </span>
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
                            <div className="text-[10px] text-slate-400">Miglior quota ({pick.best_bookmaker})</div>
                            <div className="text-lg font-extrabold text-white font-mono-num">
                              @ {pick.best_odds.toFixed(2)}
                            </div>
                          </div>
                        </div>

                        {/* Metriche chiave */}
                        <div className="grid grid-cols-4 gap-2 text-center font-mono-num">
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Poisson</div>
                            <div className="text-xs font-bold text-white">{pick.model_prob_pct}%</div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Quota Fair</div>
                            <div className="text-xs font-bold text-slate-200">{pick.model_fair_odds}</div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Edge</div>
                            <div
                              className={`text-xs font-bold ${
                                pick.edge_pct >= 0 ? 'text-emerald-400' : 'text-amber-300'
                              }`}
                            >
                              {pick.edge_pct >= 0 ? '+' : ''}
                              {pick.edge_pct}%
                            </div>
                          </div>
                          <div className="p-2 rounded-xl bg-slate-950/60 border border-slate-800/80">
                            <div className="text-[10px] text-slate-400">Stake</div>
                            <div className="text-xs font-bold text-sky-300">
                              {pick.suggested_stake_amount.toFixed(0)}€ ({pick.suggested_stake_units}u)
                            </div>
                          </div>
                        </div>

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

                        {/* Motivazione AI */}
                        <p className="text-xs text-slate-300 leading-relaxed bg-slate-950/50 border border-slate-800/70 rounded-xl p-3">
                          {pick.rationale}
                        </p>
                      </div>

                      {/* Azioni */}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {onQuickRegister && (
                          <button
                            type="button"
                            onClick={() => handleRegisterPick(pick)}
                            className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition"
                          >
                            <BookmarkPlus className="w-3.5 h-3.5" />
                            Registra nel Registro
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleAskInChat(pick)}
                          className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Chiedi in Chat
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: CHAT ASSISTENTE ==================== */}
      {subTab === 'chat' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl flex flex-col h-[540px] overflow-hidden">
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line ${
                    m.role === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-sm'
                      : 'bg-slate-950/90 border border-slate-800 text-slate-200 rounded-bl-sm'
                  }`}
                >
                  {m.content}
                  {m.provider && (
                    <div className="text-[10px] text-slate-500 mt-1.5 text-right">
                      Fonte risposta: {m.provider}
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
    </div>
  );
};
