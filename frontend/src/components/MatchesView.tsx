import React, { useEffect, useState } from 'react';
import {
  RefreshCw,
  Flame,
  TrendingDown,
  TrendingUp,
  Search,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Database,
  Clock,
  SlidersHorizontal,
  BookOpen,
} from 'lucide-react';
import { apiFetch } from '../api';
import { MatchAnalysis, SyncStatus } from '../types';
import { MatchDetailModal } from './MatchDetailModal';

interface Props {
  onQuickRegister: (prefill: {
    match_id: number;
    league_name: string;
    match_label: string;
    commence_time: string;
    market: string;
    selection: string;
    odds: number;
    bookmaker: string;
  }) => void;
}

const LEAGUES = [
  { code: 'SA', label: 'Serie A' },
  { code: 'SB', label: 'Serie B' },
  { code: 'PL', label: 'Premier League' },
  { code: 'PD', label: 'La Liga' },
  { code: 'BL1', label: 'Bundesliga' },
  { code: 'CL', label: 'Champions League' },
  { code: 'EL', label: 'Europa League' },
  { code: 'ALL', label: 'Tutti i Campionati' },
];

const GLOSSARY_TERMS: { term: string; badge: string; desc: string }[] = [
  {
    term: 'Edge (%)',
    badge: 'Vantaggio matematico',
    desc: 'Percentuale di valore stimato rispetto alla quota del bookmaker: (Probabilità Poisson × Miglior Quota − 1) × 100. Esempio: probabilità 50% (quota equa 2.00) giocata a 2.20 genera un Edge del +10%.',
  },
  {
    term: 'Value / Value Bet',
    badge: 'Quota di valore',
    desc: 'Una giocata con Edge positivo, cioè pagata dal bookmaker più di quanto il modello statistico ritenga equo. Non garantisce la vincita singola, ma punta al rendimento positivo nel lungo periodo.',
  },
  {
    term: 'EV (Valore Atteso, P×Q)',
    badge: 'Expected Value',
    desc: 'Prodotto tra probabilità stimata (P) e miglior quota (Q). Se EV > 1.00 c’è valore positivo: ad esempio EV 1.08 equivale a un Edge del +8%.',
  },
  {
    term: 'Poisson xG (Dixon-Coles)',
    badge: 'Modello statistico',
    desc: 'Gol attesi stimati per squadra di casa e trasferta in base alle medie gol fatti/subiti. Da questi due valori il modello calcola le probabilità di 1X2, Over/Under 2.5, Gol/NoGol e risultati esatti.',
  },
  {
    term: 'Quota Fair (Poisson & Mercato De-Vig)',
    badge: 'Quota equa',
    desc: 'La quota “giusta” priva del margine del bookmaker. La Fair Poisson deriva dal modello statistico; la Fair Mercato (De-Vig) è il consenso medio dei bookmaker depurato dall’aggio.',
  },
  {
    term: 'Margine / Aggio (%)',
    badge: 'Commissione bookmaker',
    desc: 'Il margine implicito applicato dal bookmaker sulle quote (overround). Più l’aggio è basso, più le quote offerte da quel bookmaker sono convenienti.',
  },
  {
    term: 'Fiducia (Alto / Medio / Basso)',
    badge: 'Affidabilità segnale',
    desc: 'Indicatore sintetico basato sull’ampiezza dell’Edge, sulla quantità di partite storiche disponibili per le due squadre e sulla coerenza col mercato.',
  },
  {
    term: 'Movimento Quote (Calo / Rialzo)',
    badge: 'Trend mercato',
    desc: 'Variazione % della quota media dall’apertura a ora. Un Calo (es. −6%) indica forte richiesta su quell’esito; un Rialzo (+6%) segnala allontanamento del mercato.',
  },
  {
    term: 'Mercati: 1X2, Over 2.5, Gol (BTTS)',
    badge: 'Tipologie di esito',
    desc: '1X2: vittoria casa (1), pareggio (X) o trasferta (2). Over/Under 2.5: almeno 3 gol totali o al massimo 2. Gol/NoGol (BTTS): segnano entrambe le squadre oppure almeno una resta a 0.',
  },
  {
    term: 'Kelly frazionario (1/4) & CLV',
    badge: 'Gestione stake & qualità',
    desc: 'Kelly 1/4 dosa la puntata prudente in proporzione all’Edge (usato nei Consigli AI). Il CLV (Closing Line Value) misura se hai giocato a una quota migliore di quella finale di chiusura pre-partita.',
  },
];

export const MatchesView: React.FC<Props> = ({ onQuickRegister }) => {
  const [matches, setMatches] = useState<MatchAnalysis[]>([]);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [league, setLeague] = useState('SA');
  const [onlyValue, setOnlyValue] = useState(false);
  const [includePlayed, setIncludePlayed] = useState(false);
  const [playedCount, setPlayedCount] = useState(0);
  const [minEdge, setMinEdge] = useState(2.5);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [selectedMatch, setSelectedMatch] = useState<MatchAnalysis | null>(null);
  const [autoSyncedOnce, setAutoSyncedOnce] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(true);

  const loadMatches = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        league,
        only_value_bets: String(onlyValue),
        min_edge_pct: String(minEdge),
        include_played: String(includePlayed),
      });
      const data = await apiFetch<{
        matches: MatchAnalysis[];
        played_count?: number;
        sync_status: SyncStatus;
      }>(`/api/matches?${params.toString()}`);
      setMatches(data.matches);
      setPlayedCount(data.played_count ?? 0);
      setSyncStatus(data.sync_status);

      // Se la chiave The Odds API è attiva ma in lista ci sono ancora solo partite Demo, sincronizza automaticamente (rispettando la cache)
      if (
        !autoSyncedOnce &&
        data.sync_status?.odds_api_configured &&
        data.matches.length > 0 &&
        data.matches.every((m) => m.is_demo)
      ) {
        setAutoSyncedOnce(true);
        handleSync(false, 'ALL');
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMatches();
  }, [league, onlyValue, minEdge, includePlayed]);

  const currentLeagueLabel =
    LEAGUES.find((l) => l.code === league)?.label || 'Tutti i Campionati';

  const handleSync = async (force = true, targetLeague: string = league) => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const qs = new URLSearchParams({ force: String(force) });
      if (targetLeague && targetLeague !== 'ALL') {
        qs.set('league', targetLeague);
      }
      const res = await apiFetch<any>(`/api/matches/sync?${qs.toString()}`, { method: 'POST' });
      setSyncStatus(res.sync_status);
      const updated = res.odds?.matches_updated ?? 0;
      const errList: string[] = res.odds?.errors || [];
      if (res.odds?.message) {
        setSyncMsg(res.odds.message);
      } else if (updated > 0) {
        const scopeText =
          targetLeague && targetLeague !== 'ALL'
            ? ` (${LEAGUES.find((l) => l.code === targetLeague)?.label || targetLeague})`
            : '';
        setSyncMsg(
          `Scaricate ${updated} partite reali${scopeText} da The Odds API` +
            (res.stats?.teams_updated ? ` • ${res.stats.teams_updated} squadre aggiornate` : '') +
            (errList.length ? ` (avvisi: ${errList.slice(0, 2).join('; ')})` : '.')
        );
      } else if (errList.length) {
        setSyncMsg(`Nessuna partita reale scaricata: ${errList.join('; ')}`);
      } else {
        setSyncMsg('Sincronizzazione completata: nessuna partita in programma nei prossimi giorni per il filtro selezionato (0 crediti).');
      }
      const params = new URLSearchParams({
        league,
        only_value_bets: String(onlyValue),
        min_edge_pct: String(minEdge),
        include_played: String(includePlayed),
      });
      const fresh = await apiFetch<{
        matches: MatchAnalysis[];
        played_count?: number;
        sync_status: SyncStatus;
      }>(`/api/matches?${params.toString()}`);
      setMatches(fresh.matches);
      setPlayedCount(fresh.played_count ?? 0);
      setSyncStatus(fresh.sync_status);
    } catch (err: any) {
      setSyncMsg(err.message);
    } finally {
      setSyncing(false);
    }
  };

  const filtered = matches.filter((m) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      m.home_team.toLowerCase().includes(q) ||
      m.away_team.toLowerCase().includes(q) ||
      m.league_name.toLowerCase().includes(q)
    );
  });

  const isPlayedMatch = (m: MatchAnalysis) => m.status === 'FINISHED' || m.status === 'LIVE';

  const upcomingFiltered = filtered.filter((m) => !isPlayedMatch(m));
  const playedFiltered = filtered.filter((m) => isPlayedMatch(m));
  const totalValueBets = matches.reduce((acc, m) => acc + m.value_bets.length, 0);

  const renderMatchCard = (m: MatchAnalysis) => {
    const best1x2 = m.markets['1X2']?.best_odds || {};
    const bestOU = m.markets.OU25?.best_odds || {};
    const bestBTTS = m.markets.BTTS?.best_odds || {};
    const topVb = m.value_bets[0];
    const topMove = m.movements.find((mv) => Math.abs(mv.pct_change) >= 3.0);
    const played = isPlayedMatch(m);
    const isLive = m.status === 'LIVE';

    return (
      <div
        key={m.id}
        onClick={() => setSelectedMatch(m)}
        className={`group cursor-pointer bg-slate-900/85 hover:bg-slate-900 border rounded-2xl p-4 transition flex flex-col justify-between gap-3 ${
          played
            ? 'border-slate-800/70 opacity-80 hover:opacity-100 hover:border-slate-600'
            : 'border-slate-800 hover:border-emerald-500/50'
        }`}
      >
        {/* Testata card */}
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              <span className="font-semibold text-emerald-400">{m.league_name}</span>
              <span>•</span>
              <span>
                {new Date(m.commence_time).toLocaleString('it-IT', {
                  weekday: 'short',
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              {played && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    isLive
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}
                >
                  {isLive ? 'In corso' : 'Già giocata'}
                  {m.home_score != null && m.away_score != null ? ` (${m.home_score}-${m.away_score})` : ''}
                </span>
              )}
            </div>
            <h3 className="text-base font-bold text-white mt-1 group-hover:text-emerald-300 transition">
              {m.home_team} <span className="text-slate-500 font-normal">vs</span> {m.away_team}
            </h3>
          </div>

          <div className="text-right shrink-0">
            <div className="text-[11px] text-slate-400">Poisson xG</div>
            <div className="font-mono-num text-sm font-bold text-white">
              {m.poisson.lambda_home.toFixed(2)} - {m.poisson.lambda_away.toFixed(2)}
            </div>
          </div>
        </div>

        {/* Migliori Quote 1X2 + Poisson */}
        <div className="grid grid-cols-3 gap-2">
          {(['1', 'X', '2'] as const).map((sel) => {
            const b = best1x2[sel];
            const p = m.poisson.markets['1X2'][sel];
            const isVb = m.value_bets.some((v) => v.market === '1X2' && v.selection === sel);
            return (
              <div
                key={sel}
                className={`p-2 rounded-xl border text-center ${
                  isVb
                    ? 'bg-emerald-500/10 border-emerald-500/40'
                    : 'bg-slate-950/70 border-slate-800'
                }`}
              >
                <div className="text-[10px] text-slate-400 flex items-center justify-between px-1">
                  <span>{sel}</span>
                  <span className="font-mono-num">{p.prob_pct.toFixed(0)}%</span>
                </div>
                <div className="font-mono-num text-base font-bold text-emerald-300 mt-0.5">
                  {b ? b.odds.toFixed(2) : '-'}
                </div>
                <div className="text-[10px] text-slate-500 truncate">
                  {b ? b.bookmaker : 'n/d'}
                </div>
              </div>
            );
          })}
        </div>

        {/* O/U 2.5 e Gol/NoGol compatti */}
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/60 border border-slate-800/80 flex items-center justify-between">
            <span className="text-slate-400">Over 2.5 ({m.poisson.markets.OU25['Over 2.5'].prob_pct.toFixed(0)}%)</span>
            <span className="font-mono-num font-semibold text-white">
              {bestOU['Over 2.5'] ? `${bestOU['Over 2.5'].odds.toFixed(2)} ` : '-'}
              <span className="text-[10px] text-slate-500">{bestOU['Over 2.5']?.bookmaker}</span>
            </span>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/60 border border-slate-800/80 flex items-center justify-between">
            <span className="text-slate-400">Gol ({m.poisson.markets.BTTS.Gol.prob_pct.toFixed(0)}%)</span>
            <span className="font-mono-num font-semibold text-white">
              {bestBTTS.Gol ? `${bestBTTS.Gol.odds.toFixed(2)} ` : '-'}
              <span className="text-[10px] text-slate-500">{bestBTTS.Gol?.bookmaker}</span>
            </span>
          </div>
        </div>

        {/* Footer card: Value Bet badge + Movimento + Apri dettaglio */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {topVb ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold">
                <Flame className="w-3.5 h-3.5" />
                Value: {topVb.market} {topVb.selection} (+{topVb.edge_pct.toFixed(1)}% • {topVb.confidence})
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">Nessuna value bet</span>
            )}

            {topMove && (
              <span
                className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg font-mono-num text-[11px] font-medium ${
                  topMove.direction === 'CALO'
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {topMove.direction === 'CALO' ? (
                  <TrendingDown className="w-3 h-3" />
                ) : (
                  <TrendingUp className="w-3 h-3" />
                )}
                {topMove.selection} {topMove.pct_change > 0 ? '+' : ''}
                {topMove.pct_change}%
              </span>
            )}
          </div>

          <span className="inline-flex items-center gap-0.5 text-emerald-400 font-medium text-[11px]">
            Analisi & News
            <ChevronRight className="w-3.5 h-3.5" />
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Barra stato API & Cache */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-white">Partite, Quote & Modello Poisson</h2>
            {syncStatus?.is_demo_mode ? (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Modalità Demo (inserisci The Odds API Key in Impostazioni &amp; API Key)
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Dati Reali Attivi (The Odds API)
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              Auto-sync smart: ogni {Math.round((syncStatus?.sync_interval_minutes ?? 240) / 60)}h (
              {syncStatus?.odds_prematch_interval_minutes ?? 60}m pre-match • pausa{' '}
              {syncStatus?.odds_quiet_hours ?? '00:00-08:00'})
            </span>
            <span className="inline-flex items-center gap-1">
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              <strong className="text-white">{totalValueBets}</strong> value bet individuate
            </span>
            {syncStatus?.odds_requests_remaining != null && (
              <span className="inline-flex items-center gap-1">
                <Database className="w-3.5 h-3.5 text-sky-400" />
                Chiamate The Odds API residue: <strong>{syncStatus.odds_requests_remaining}</strong>
                {syncStatus.odds_api_scope === 'gruppo' &&
                  (syncStatus.odds_api_keys_count ?? 0) > 1 &&
                  syncStatus.odds_api_active_slot != null && (
                    <span className="text-sky-300 font-semibold">
                      (Chiave #{syncStatus.odds_api_active_slot}/{syncStatus.odds_api_keys_count})
                    </span>
                  )}
              </span>
            )}
          </div>
        </div>

        <button
          onClick={() => handleSync(true, league)}
          disabled={syncing}
          title={
            league !== 'ALL'
              ? `Aggiorna solo ${currentLeagueLabel} (2 crediti invece di 12)`
              : 'Aggiorna tutti i campionati con partite nei prossimi 5 giorni'
          }
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold transition shadow"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing
            ? 'Aggiornamento...'
            : league !== 'ALL'
            ? `Aggiorna ${currentLeagueLabel}`
            : 'Aggiorna Tutti'}
        </button>
      </div>

      {syncMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-slate-900 border border-emerald-500/30 text-xs text-emerald-300">
          {syncMsg}
        </div>
      )}

      {/* Filtri */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1.5">
          {LEAGUES.map((lg) => (
            <button
              key={lg.code}
              onClick={() => setLeague(lg.code)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium transition border ${
                league === lg.code
                  ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {lg.label}
            </button>
          ))}
        </div>

        <div className="flex-1 min-w-[200px] relative">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cerca squadra..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
          />
        </div>

        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={onlyValue}
            onChange={(e) => setOnlyValue(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          Solo Value Bet
        </label>

        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={includePlayed}
            onChange={(e) => setIncludePlayed(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          Mostra già giocate{playedCount > 0 ? ` (${playedCount})` : ''}
        </label>

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300">
          <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
          <span>Edge ≥ {minEdge}%</span>
          <input
            type="range"
            min={0}
            max={12}
            step={0.5}
            value={minEdge}
            onChange={(e) => setMinEdge(Number(e.target.value))}
            className="w-20 accent-emerald-500"
          />
        </div>
      </div>

      {/* Griglia Partite */}
      {loading ? (
        <div className="grid md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-56 rounded-2xl bg-slate-900/60 border border-slate-800 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-14 bg-slate-900/50 border border-slate-800 rounded-2xl space-y-3">
          <p className="text-sm text-slate-400">
            Nessuna partita in programma trovata con i filtri selezionati.
          </p>
          {!includePlayed && playedCount > 0 && (
            <button
              type="button"
              onClick={() => setIncludePlayed(true)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-emerald-300 transition"
            >
              Mostra anche le {playedCount} partite già giocate
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {upcomingFiltered.length > 0 && (
            <div className="grid xl:grid-cols-2 gap-4">
              {upcomingFiltered.map((m) => renderMatchCard(m))}
            </div>
          )}

          {includePlayed && playedFiltered.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 pt-2 border-t border-slate-800">
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                Partite già giocate / in corso ({playedFiltered.length})
              </div>
              <div className="grid xl:grid-cols-2 gap-4">
                {playedFiltered.map((m) => renderMatchCard(m))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Glossario termini in fondo alle partite */}
      <section className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setGlossaryOpen((prev) => !prev)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-900 transition"
        >
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-white">Guida ai termini utilizzati</h3>
              <p className="text-[11px] text-slate-400">
                Significato di Edge, Value Bet, EV, Poisson xG, De-Vig, Aggio, Fiducia e Movimento Quote
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-300 shrink-0">
            {glossaryOpen ? 'Nascondi' : 'Mostra'}
            {glossaryOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {glossaryOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-2 gap-3">
            {GLOSSARY_TERMS.map((item) => (
              <div
                key={item.term}
                className="p-3 rounded-xl bg-slate-950/65 border border-slate-800/80 space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-300">{item.term}</span>
                  <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-[10px] text-slate-400 font-medium">
                    {item.badge}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {selectedMatch && (
        <MatchDetailModal
          match={selectedMatch}
          onClose={() => setSelectedMatch(null)}
          onQuickRegister={(prefill) => {
            setSelectedMatch(null);
            onQuickRegister(prefill);
          }}
        />
      )}
    </div>
  );
};
