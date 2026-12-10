import React, { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Share2,
  Sparkles,
  Upload,
  FileText,
  Target,
  AlertCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
  Cell,
} from 'recharts';
import { apiFetch } from '../api';
import { AutoSettleResponse, Bet, MatchAnalysis, UserStats } from '../types';

export interface QuickBetPrefill {
  match_id?: number;
  league_name: string;
  match_label: string;
  commence_time?: string;
  market: string;
  selection: string;
  odds: number;
  stake?: number;
  bookmaker: string;
  notes?: string;
}

interface Props {
  prefill: QuickBetPrefill | null;
  onPrefillConsumed: () => void;
}

const BOOKMAKERS = ['Snai', 'Sisal', 'Bet365', 'Eurobet', 'Lottomatica', 'GoldBet', 'Betflag', 'Altro ADM'];
const MARKETS = ['1X2', 'OU25', 'BTTS', 'DC', 'DNB', 'MULTIGOL', 'Altro'];

export const RegisterView: React.FC<Props> = ({ prefill, onPrefillConsumed }) => {
  const [bets, setBets] = useState<Bet[]>([]);
  const [stats, setStats] = useState<UserStats | null>(null);
  const [upcomingMatches, setUpcomingMatches] = useState<MatchAnalysis[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);

  // Modulo inserimento
  const [showForm, setShowForm] = useState(false);
  const [inputMode, setInputMode] = useState<'manual' | 'text' | 'photo'>('manual');
  const [matchId, setMatchId] = useState<number | ''>('');
  const [leagueName, setLeagueName] = useState('Serie A');
  const [matchLabel, setMatchLabel] = useState('');
  const [commenceTime, setCommenceTime] = useState('');
  const [market, setMarket] = useState('1X2');
  const [selection, setSelection] = useState('1');
  const [odds, setOdds] = useState('1.95');
  const [stake, setStake] = useState('20');
  const [bookmaker, setBookmaker] = useState('Snai');
  const [betStatus, setBetStatus] = useState('PENDING');
  const [closingOdds, setClosingOdds] = useState('');
  const [notes, setNotes] = useState('');
  const [isShared, setIsShared] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Inserimento rapido testo / foto con conferma manuale
  const [slipText, setSlipText] = useState('');
  const [parsingSlip, setParsingSlip] = useState(false);
  const [needsConfirmBanner, setNeedsConfirmBanner] = useState(false);

  // Verifica esiti automatica
  const [autoSettling, setAutoSettling] = useState(false);
  const [settleReport, setSettleReport] = useState<AutoSettleResponse | null>(null);
  const [settleError, setSettleError] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [betsRes, statsRes, matchesRes] = await Promise.all([
        apiFetch<{ bets: Bet[] }>(`/api/bets?status=${statusFilter}`),
        apiFetch<UserStats>('/api/bets/stats/me'),
        apiFetch<{ matches: MatchAnalysis[] }>('/api/matches'),
      ]);
      setBets(betsRes.bets);
      setStats(statsRes);
      setUpcomingMatches(matchesRes.matches);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [statusFilter]);

  useEffect(() => {
    if (prefill) {
      setShowForm(true);
      setInputMode('manual');
      setMatchId(prefill.match_id ?? '');
      setLeagueName(prefill.league_name);
      setMatchLabel(prefill.match_label);
      setCommenceTime(prefill.commence_time || '');
      setMarket(prefill.market);
      setSelection(prefill.selection);
      setOdds(String(prefill.odds));
      if (prefill.stake) setStake(String(prefill.stake));
      setBookmaker(prefill.bookmaker);
      setNotes(prefill.notes || '');
      setBetStatus('PENDING');
      setNeedsConfirmBanner(false);
      onPrefillConsumed();
    }
  }, [prefill]);

  const handleSelectUpcoming = (idStr: string) => {
    if (!idStr) {
      setMatchId('');
      setCommenceTime('');
      return;
    }
    const id = Number(idStr);
    const m = upcomingMatches.find((x) => x.id === id);
    setMatchId(id);
    if (m) {
      setLeagueName(m.league_name);
      setMatchLabel(`${m.home_team} - ${m.away_team}`);
      setCommenceTime(m.commence_time);
    }
  };

  const applyParsedToForm = (parsed: any) => {
    if (!parsed) return;
    setMatchLabel(parsed.match_label || '');
    setLeagueName(parsed.league_name || 'Serie A');
    setMarket(MARKETS.includes(parsed.market) ? parsed.market : 'Altro');
    setSelection(parsed.selection || '');
    setOdds(String(parsed.odds || 1.9));
    setStake(String(parsed.stake || 10));
    setBookmaker(parsed.bookmaker || 'Snai');
    setNotes(parsed.notes || '');
    setInputMode('manual');
    setNeedsConfirmBanner(true);
  };

  const handleParseText = async () => {
    if (!slipText.trim()) return;
    setParsingSlip(true);
    setFormError(null);
    try {
      const res = await apiFetch<any>('/api/ai/parse-slip/text', {
        method: 'POST',
        body: JSON.stringify({ text: slipText }),
      });
      applyParsedToForm(res.parsed);
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setParsingSlip(false);
    }
  };

  const handleParsePhoto = async (file: File) => {
    setParsingSlip(true);
    setFormError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<any>('/api/ai/parse-slip/image', {
        method: 'POST',
        body: fd,
      });
      if (!res.parsed) {
        setFormError(res.message || 'Impossibile leggere la foto senza chiave AI in .env.');
      } else {
        applyParsedToForm(res.parsed);
      }
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setParsingSlip(false);
    }
  };

  const handleSaveBet = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await apiFetch('/api/bets', {
        method: 'POST',
        body: JSON.stringify({
          match_id: matchId === '' ? null : Number(matchId),
          league_name: leagueName,
          match_label: matchLabel,
          commence_time: commenceTime || null,
          market,
          selection,
          odds: Number(odds),
          stake: Number(stake),
          bookmaker,
          status: betStatus,
          closing_odds: closingOdds ? Number(closingOdds) : null,
          notes: notes || null,
          is_shared: isShared,
        }),
      });
      setShowForm(false);
      setNeedsConfirmBanner(false);
      setMatchLabel('');
      setNotes('');
      setClosingOdds('');
      setIsShared(false);
      await loadAll();
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSettle = async (betId: number, newStatus: string) => {
    try {
      await apiFetch(`/api/bets/${betId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus }),
      });
      await loadAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleUpdateClosing = async (bet: Bet) => {
    const val = window.prompt(
      `Inserisci la quota di chiusura (Closing Odds) per "${bet.match_label} (${bet.selection})":`,
      bet.closing_odds ? String(bet.closing_odds) : ''
    );
    if (!val) return;
    const parsed = Number(val.replace(',', '.'));
    if (isNaN(parsed) || parsed <= 1) {
      alert('Inserisci una quota valida > 1.00');
      return;
    }
    try {
      await apiFetch(`/api/bets/${bet.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ closing_odds: parsed }),
      });
      await loadAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleShareToggle = async (bet: Bet) => {
    try {
      await apiFetch(`/api/bets/${bet.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_shared: !bet.is_shared }),
      });
      await loadAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleDelete = async (betId: number) => {
    if (!window.confirm('Eliminare definitivamente questa giocata dal registro?')) return;
    await apiFetch(`/api/bets/${betId}`, { method: 'DELETE' });
    await loadAll();
  };

  const handleAutoSettle = async () => {
    setAutoSettling(true);
    setSettleError(null);
    try {
      const res = await apiFetch<AutoSettleResponse>('/api/bets/auto-settle', { method: 'POST' });
      setSettleReport(res);
      if (res.settled_count > 0) {
        await loadAll();
      }
    } catch (err: any) {
      setSettleError(err.message || 'Errore durante la verifica automatica degli esiti.');
    } finally {
      setAutoSettling(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Registro Personale & Closing Line Value (CLV)</h2>
          <p className="text-xs text-slate-400">
            Annota le giocate piazzate sul tuo bookmaker ADM: gli esiti delle partite terminate vengono verificati automaticamente ogni 15 min o su richiesta.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAutoSettle}
            disabled={autoSettling}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 disabled:opacity-50 text-sky-200 text-xs font-semibold transition"
            title="Controlla i risultati finali online e aggiorna automaticamente le giocate in attesa"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${autoSettling ? 'animate-spin' : ''}`} />
            {autoSettling ? 'Verifica risultati...' : 'Verifica esiti auto'}
            {(stats?.pending_bets ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-sky-500/30 text-sky-100 text-[10px] font-mono-num">
                {stats?.pending_bets}
              </span>
            )}
          </button>
          <button
            onClick={() => {
              setShowForm(!showForm);
              setFormError(null);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition shadow"
          >
            <Plus className="w-4 h-4" />
            {showForm ? 'Chiudi Modulo' : 'Nuova Giocata'}
          </button>
        </div>
      </div>

      {/* Risultato verifica esiti automatica */}
      {settleError && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{settleError}</span>
          <button type="button" onClick={() => setSettleError(null)} className="text-rose-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {settleReport && (
        <div
          className={`p-4 rounded-2xl border text-xs space-y-2.5 ${
            settleReport.settled_count > 0
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-100'
              : 'bg-slate-900/90 border-slate-700 text-slate-200'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{settleReport.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSettleReport(null)}
              className="text-slate-400 hover:text-white shrink-0"
              title="Chiudi"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {settleReport.settled_bets.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {settleReport.settled_bets.map((sb) => (
                <div
                  key={sb.bet_id}
                  className="px-3 py-2 rounded-xl bg-slate-950/75 border border-slate-800 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-white truncate">
                      {sb.match_label}{' '}
                      <span className="font-mono-num text-emerald-300">({sb.score})</span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {sb.market} {sb.selection} • {sb.source}
                    </div>
                  </div>
                  <div className="text-right font-mono-num shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        sb.status === 'WON'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : sb.status === 'LOST'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {sb.status === 'WON' ? 'VINTA' : sb.status === 'LOST' ? 'PERSA' : 'RIMBORSO'}
                    </span>
                    <div
                      className={`text-[11px] font-bold mt-0.5 ${
                        sb.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {sb.profit >= 0 ? '+' : ''}
                      {sb.profit.toFixed(2)}€
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {settleReport.unmatched.length > 0 && (
            <div className="text-[11px] text-slate-400 space-y-1 pt-1 border-t border-slate-800/80">
              <div className="font-semibold text-slate-300">
                Rimaste in attesa ({settleReport.unmatched.length}):
              </div>
              {settleReport.unmatched.slice(0, 5).map((u) => (
                <div key={u.bet_id} className="truncate">
                  • <strong className="text-slate-200">{u.match_label}</strong>: {u.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Modulo Nuova Giocata (Manuale / Testo / Foto) */}
      {showForm && (
        <div className="bg-slate-900 border border-emerald-500/40 rounded-2xl p-5 space-y-4 shadow-xl">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
            <button
              type="button"
              onClick={() => setInputMode('manual')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                inputMode === 'manual' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              Inserimento Manuale
            </button>
            <button
              type="button"
              onClick={() => setInputMode('text')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                inputMode === 'text' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Rapido da Testo (AI)
            </button>
            <button
              type="button"
              onClick={() => setInputMode('photo')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                inputMode === 'photo' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              Da Foto Schedina (AI)
            </button>
          </div>

          {inputMode === 'text' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-300">
                Incolla o scrivi la giocata in linguaggio naturale (es.{' '}
                <code className="text-emerald-300">
                  &quot;Inter - Milan, Over 2.5 a 1.85 su Snai, stake 25 euro&quot;
                </code>
                ). I campi verranno precompilati per la tua <strong>conferma manuale</strong>.
              </p>
              <textarea
                rows={3}
                value={slipText}
                onChange={(e) => setSlipText(e.target.value)}
                placeholder="Es: Napoli - Atalanta, Gol quota 1.72 su Sisal, 20€"
                className="w-full p-3 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={handleParseText}
                disabled={parsingSlip || !slipText.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {parsingSlip ? 'Estrazione in corso...' : 'Estrai campi per conferma'}
              </button>
            </div>
          )}

          {inputMode === 'photo' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-300">
                Carica una foto o screenshot della schedina del tuo bookmaker ADM. L&apos;Assistente AI
                estrae i dati e apre il modulo per la tua <strong>conferma manuale obbligatoria</strong>{' '}
                prima del salvataggio.
              </p>
              <label className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-slate-700 hover:border-emerald-500 rounded-xl cursor-pointer bg-slate-950/60 transition">
                <Upload className="w-6 h-6 text-emerald-400 mb-2" />
                <span className="text-xs text-slate-200 font-medium">
                  {parsingSlip ? 'Analisi immagine in corso...' : 'Clicca per caricare foto schedina (JPG, PNG, WEBP)'}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleParsePhoto(f);
                  }}
                />
              </label>
            </div>
          )}

          {inputMode === 'manual' && (
            <form onSubmit={handleSaveBet} className="space-y-4">
              {needsConfirmBanner && (
                <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  Dati estratti automaticamente! Controlla ogni campo e clicca &quot;Conferma e Salva&quot; per registrare la giocata.
                </div>
              )}

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block text-slate-400 mb-1">Collega a partita in programma (consigliato per CLV)</label>
                  <select
                    value={matchId}
                    onChange={(e) => handleSelectUpcoming(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  >
                    <option value="">-- Inserimento libero --</option>
                    {upcomingMatches.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.league_name}: {m.home_team} - {m.away_team}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Partita *</label>
                  <input
                    required
                    value={matchLabel}
                    onChange={(e) => setMatchLabel(e.target.value)}
                    placeholder="Es. Inter - Milan"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Campionato</label>
                  <input
                    value={leagueName}
                    onChange={(e) => setLeagueName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Mercato *</label>
                  <select
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  >
                    {MARKETS.map((mk) => (
                      <option key={mk} value={mk}>
                        {mk}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Selezione / Esito *</label>
                  <input
                    required
                    value={selection}
                    onChange={(e) => setSelection(e.target.value)}
                    placeholder="Es. 1, Over 2.5, Gol"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Bookmaker ADM *</label>
                  <select
                    value={bookmaker}
                    onChange={(e) => setBookmaker(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  >
                    {BOOKMAKERS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Quota presa *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1.01"
                    required
                    value={odds}
                    onChange={(e) => setOdds(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Stake (unità / € registrato) *</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    required
                    value={stake}
                    onChange={(e) => setStake(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Esito</label>
                  <select
                    value={betStatus}
                    onChange={(e) => setBetStatus(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  >
                    <option value="PENDING">In attesa (Pre-match)</option>
                    <option value="WON">Vinta</option>
                    <option value="LOST">Persa</option>
                    <option value="VOID">Rimborsata (Void)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Closing Odds (opzionale per CLV)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1.01"
                    value={closingOdds}
                    onChange={(e) => setClosingOdds(e.target.value)}
                    placeholder="Auto se partita collegata"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-slate-400 mb-1">Note / Motivazione</label>
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Es. Quota sopra la fair di Poisson..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isShared}
                    onChange={(e) => setIsShared(e.target.checked)}
                    disabled={betStatus !== 'PENDING'}
                    className="accent-emerald-500"
                  />
                  Condividi nella bacheca del gruppo (consentito solo pre-match)
                </label>

                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold transition"
                >
                  {saving ? 'Salvataggio...' : 'Conferma e Salva nel Registro'}
                </button>
              </div>
            </form>
          )}

          {formError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs">
              {formError}
            </div>
          )}
        </div>
      )}

      {/* KPI Personali + CLV */}
      {stats && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">ROI Personale</div>
              <div
                className={`text-2xl font-extrabold font-mono-num mt-1 ${
                  stats.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {stats.roi_pct >= 0 ? '+' : ''}
                {stats.roi_pct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Giocato: {stats.total_staked.toFixed(1)}
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Profitto / Perdita</div>
              <div
                className={`text-2xl font-extrabold font-mono-num mt-1 ${
                  stats.total_profit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {stats.total_profit >= 0 ? '+' : ''}
                {stats.total_profit.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {stats.pending_bets} in attesa
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Percentuale Vincite</div>
              <div className="text-2xl font-extrabold font-mono-num text-white mt-1">
                {stats.win_rate_pct.toFixed(1)}%
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {stats.wins}V - {stats.losses}P • Quota media {stats.avg_odds.toFixed(2)}
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Serie di Vincite</div>
              <div className="text-2xl font-extrabold font-mono-num text-amber-300 mt-1">
                {stats.current_win_streak}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Miglior serie: {stats.best_win_streak}
              </div>
            </div>

            <div className="col-span-2 lg:col-span-1 bg-slate-900/80 border border-emerald-500/30 rounded-2xl p-4">
              <div className="text-xs text-emerald-300 flex items-center gap-1 font-semibold">
                <Target className="w-3.5 h-3.5" />
                Closing Line Value (CLV)
              </div>
              <div
                className={`text-2xl font-extrabold font-mono-num mt-1 ${
                  (stats.clv.avg_clv_pct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {stats.clv.avg_clv_pct != null
                  ? `${stats.clv.avg_clv_pct >= 0 ? '+' : ''}${stats.clv.avg_clv_pct.toFixed(2)}%`
                  : 'n/d'}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                {stats.clv.beat_closing_line_pct != null
                  ? `Batti la chiusura nel ${stats.clv.beat_closing_line_pct.toFixed(0)}% dei casi`
                  : 'Nessun CLV ancora'}
              </div>
            </div>
          </div>

          {/* Box spiegazione CLV */}
          <div className="px-4 py-2.5 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-300">
            <strong className="text-emerald-400">Diagnosi CLV:</strong> {stats.clv.verdict}
          </div>

          {/* Grafici: Andamento nel tempo + Rendimento per Campionato & Mercato */}
          <div className="grid lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <h3 className="text-sm font-bold text-white mb-3">Andamento Profitto nel Tempo</h3>
              {stats.timeline.length > 0 ? (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={stats.timeline}>
                      <defs>
                        <linearGradient id="plGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="date" stroke="#64748b" fontSize={11} />
                      <YAxis stroke="#64748b" fontSize={11} />
                      <ReferenceLine y={0} stroke="#475569" strokeDasharray="3 3" />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          borderRadius: '0.75rem',
                          fontSize: '12px',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="cumulative_profit"
                        name="Profitto cumulato"
                        stroke="#10b981"
                        strokeWidth={2.2}
                        fill="url(#plGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-xs text-slate-400 py-10 text-center">
                  Nessuna giocata conclusa per costruire il grafico.
                </p>
              )}
            </div>

            <div className="lg:col-span-3 bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <h3 className="text-sm font-bold text-white mb-3">Profitto per Campionato</h3>
              {stats.by_league.length > 0 ? (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stats.by_league} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis type="number" stroke="#64748b" fontSize={10} />
                      <YAxis type="category" dataKey="name" width={85} stroke="#94a3b8" fontSize={10} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          fontSize: '11px',
                        }}
                      />
                      <Bar dataKey="profit" name="Profitto" radius={[0, 4, 4, 0]}>
                        {stats.by_league.map((entry, idx) => (
                          <Cell key={idx} fill={entry.profit >= 0 ? '#10b981' : '#f43f5e'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-xs text-slate-400 py-10 text-center">Dati insufficienti.</p>
              )}
            </div>

            <div className="lg:col-span-3 bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <h3 className="text-sm font-bold text-white mb-3">Profitto per Mercato</h3>
              {stats.by_market.length > 0 ? (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stats.by_market} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis type="number" stroke="#64748b" fontSize={10} />
                      <YAxis type="category" dataKey="name" width={70} stroke="#94a3b8" fontSize={10} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          fontSize: '11px',
                        }}
                      />
                      <Bar dataKey="profit" name="Profitto" radius={[0, 4, 4, 0]}>
                        {stats.by_market.map((entry, idx) => (
                          <Cell key={idx} fill={entry.profit >= 0 ? '#3b82f6' : '#f43f5e'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="text-xs text-slate-400 py-10 text-center">Dati insufficienti.</p>
              )}
            </div>
          </div>
        </>
      )}

      {/* Tabella Storico Giocate */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white">Le Mie Giocate Registrate ({bets.length})</h3>
          <div className="flex gap-1.5">
            {[
              { k: 'ALL', l: 'Tutte' },
              { k: 'PENDING', l: 'In attesa' },
              { k: 'WON', l: 'Vinte' },
              { k: 'LOST', l: 'Perse' },
            ].map((f) => (
              <button
                key={f.k}
                onClick={() => setStatusFilter(f.k)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                  statusFilter === f.k
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {f.l}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800 text-left">
                <th className="py-2">Partita</th>
                <th className="py-2">Mercato / Esito</th>
                <th className="py-2">Bookmaker</th>
                <th className="py-2 text-right">Quota</th>
                <th className="py-2 text-right">Stake</th>
                <th className="py-2 text-right">CLV</th>
                <th className="py-2 text-center">Esito</th>
                <th className="py-2 text-right">P/L</th>
                <th className="py-2 text-right">Azioni</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    Caricamento registro...
                  </td>
                </tr>
              ) : bets.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    Nessuna giocata trovata. Clicca &quot;Nuova Giocata&quot; per iniziare.
                  </td>
                </tr>
              ) : (
                bets.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 pr-2">
                      <div className="font-semibold text-white">{b.match_label}</div>
                      <div className="text-[10px] text-slate-400">{b.league_name}</div>
                    </td>
                    <td className="py-2.5 pr-2">
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] mr-1">
                        {b.market}
                      </span>
                      <span className="font-semibold text-emerald-300">{b.selection}</span>
                    </td>
                    <td className="py-2.5 text-slate-300">{b.bookmaker}</td>
                    <td className="py-2.5 text-right font-mono-num text-white">{b.odds.toFixed(2)}</td>
                    <td className="py-2.5 text-right font-mono-num text-slate-300">{b.stake.toFixed(1)}</td>
                    <td className="py-2.5 text-right font-mono-num">
                      <button
                        onClick={() => handleUpdateClosing(b)}
                        title="Clicca per aggiornare la Closing Odds"
                        className={`px-1.5 py-0.5 rounded text-[11px] hover:underline ${
                          b.clv_pct == null
                            ? 'text-slate-500'
                            : b.clv_pct >= 0
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {b.clv_pct != null
                          ? `${b.clv_pct >= 0 ? '+' : ''}${b.clv_pct.toFixed(1)}%`
                          : '+ CLV'}
                      </button>
                    </td>
                    <td className="py-2.5 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          b.status === 'WON'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : b.status === 'LOST'
                            ? 'bg-rose-500/20 text-rose-300'
                            : b.status === 'VOID'
                            ? 'bg-slate-700 text-slate-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {b.status === 'WON'
                          ? 'Vinta'
                          : b.status === 'LOST'
                          ? 'Persa'
                          : b.status === 'VOID'
                          ? 'Void'
                          : 'In attesa'}
                      </span>
                    </td>
                    <td
                      className={`py-2.5 text-right font-mono-num font-bold ${
                        b.profit > 0 ? 'text-emerald-400' : b.profit < 0 ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {b.profit > 0 ? '+' : ''}
                      {b.profit.toFixed(2)}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        {b.status === 'PENDING' && (
                          <>
                            <button
                              onClick={() => handleSettle(b.id, 'WON')}
                              title="Segna Vinta"
                              className="p-1 rounded bg-emerald-500/15 hover:bg-emerald-500/30 text-emerald-300"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleSettle(b.id, 'LOST')}
                              title="Segna Persa"
                              className="p-1 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-300"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleShareToggle(b)}
                              title={b.is_shared ? 'Rimuovi dalla bacheca' : 'Condividi in bacheca pre-match'}
                              className={`p-1 rounded ${
                                b.is_shared
                                  ? 'bg-sky-500/25 text-sky-300'
                                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                              }`}
                            >
                              <Share2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => handleDelete(b.id)}
                          title="Elimina"
                          className="p-1 rounded bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
