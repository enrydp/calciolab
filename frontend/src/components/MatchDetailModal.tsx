import React, { useEffect, useState } from 'react';
import {
  X,
  TrendingDown,
  TrendingUp,
  Newspaper,
  RefreshCw,
  PlusCircle,
  ExternalLink,
  AlertTriangle,
  Sparkles,
  CheckCircle2,
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { apiFetch } from '../api';
import { AiNewsSummary, MatchAnalysis } from '../types';

interface Props {
  match: MatchAnalysis;
  onClose: () => void;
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

const MARKET_LABELS: Record<string, string> = {
  '1X2': 'Esito Finale 1X2',
  OU25: 'Under / Over 2.5',
  BTTS: 'Gol / NoGol (BTTS)',
  MULTIGOL: 'Multigol (Tutte le fasce)',
};

const MARKET_SELECTIONS: Record<string, string[]> = {
  '1X2': ['1', 'X', '2'],
  OU25: ['Over 2.5', 'Under 2.5'],
  BTTS: ['Gol', 'NoGol'],
};

export const MatchDetailModal: React.FC<Props> = ({ match: initialMatch, onClose, onQuickRegister }) => {
  const [match, setMatch] = useState<MatchAnalysis>(initialMatch);
  const [activeMarket, setActiveMarket] = useState<'1X2' | 'OU25' | 'BTTS' | 'MULTIGOL'>('1X2');
  const [mgScope, setMgScope] = useState<'total' | 'home' | 'away'>('total');
  const [news, setNews] = useState<AiNewsSummary | null>(null);
  const [loadingNews, setLoadingNews] = useState(false);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [selectedMoveIdx, setSelectedMoveIdx] = useState(0);
  const [syncingBtts, setSyncingBtts] = useState(false);
  const [bttsMsg, setBttsMsg] = useState<string | null>(null);

  useEffect(() => {
    setMatch(initialMatch);
    setBttsMsg(null);
  }, [initialMatch]);

  const handleSyncBtts = async (force = false) => {
    setSyncingBtts(true);
    setBttsMsg(null);
    try {
      const res = await apiFetch<{ btts_sync: any; match: MatchAnalysis }>(
        `/api/matches/${match.id}/sync-btts?force=${force}`,
        { method: 'POST' }
      );
      if (res.match) setMatch(res.match);
      const st = res.btts_sync?.status;
      if (st === 'synced') {
        setBttsMsg(`Quote reali Gol/NoGol scaricate (${res.btts_sync.snapshots_added} quote da bookmaker, cache 2h).`);
      } else if (st === 'cached') {
        setBttsMsg('Quote Gol/NoGol già aggiornate dalla cache (2h).');
      } else if (st === 'no_api_key') {
        setBttsMsg('Configura The Odds API Key nelle Impostazioni per scaricare le quote Gol/NoGol.');
      } else {
        setBttsMsg('Nessun bookmaker ha ancora pubblicato quote Gol/NoGol per questa partita.');
      }
    } catch (err: any) {
      setBttsMsg(err.message || 'Errore nel caricamento delle quote Gol/NoGol.');
    } finally {
      setSyncingBtts(false);
    }
  };

  const loadNews = async (force = false) => {
    setLoadingNews(true);
    setNewsError(null);
    try {
      const data = await apiFetch<AiNewsSummary>(`/api/ai/news/${match.id}?force=${force}`);
      setNews(data);
    } catch (err: any) {
      setNewsError(err.message || 'Errore nel recupero delle notizie.');
    } finally {
      setLoadingNews(false);
    }
  };

  useEffect(() => {
    loadNews(false);
  }, [match.id]);

  const mktData = activeMarket !== 'MULTIGOL' ? match.markets[activeMarket] : undefined;
  const selections = activeMarket !== 'MULTIGOL' ? MARKET_SELECTIONS[activeMarket] : [];
  const bookmakers = Object.keys(mktData?.per_bookmaker || {});
  const poissonMkt = activeMarket !== 'MULTIGOL' ? match.poisson.markets[activeMarket] : undefined;
  const mgGroup = match.poisson.multigol?.[mgScope] || {};
  const mgEntries = Object.entries(mgGroup);
  const activeMove = match.movements[selectedMoveIdx] || null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-5xl max-h-[92vh] overflow-y-auto shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-20 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-5 py-4 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-medium">
                {match.league_name}
              </span>
              <span>
                {new Date(match.commence_time).toLocaleString('it-IT', {
                  weekday: 'short',
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              {match.is_demo && (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Demo
                </span>
              )}
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
              {match.home_team} <span className="text-slate-500">vs</span> {match.away_team}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-6">
          {/* Riga 1: Modello Poisson + Top Risultati Esatti */}
          <div className="grid lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-slate-950/70 border border-slate-800 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-white">Modello Statistico Poisson (Dixon-Coles)</h3>
                <span className="text-xs font-mono-num text-emerald-400">
                  xG attesi: {match.poisson.lambda_home.toFixed(2)} — {match.poisson.lambda_away.toFixed(2)}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
                {(['1X2', 'OU25', 'BTTS', 'MULTIGOL'] as const).map((mk) => (
                  <button
                    key={mk}
                    onClick={() => setActiveMarket(mk)}
                    className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition border ${
                      activeMarket === mk
                        ? mk === 'MULTIGOL'
                          ? 'bg-sky-600/20 border-sky-500 text-sky-200'
                          : 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {mk === 'MULTIGOL' ? 'Multigol' : MARKET_LABELS[mk]}
                  </button>
                ))}
              </div>

              {activeMarket === 'BTTS' && !match.is_demo && (
                <div className="mb-3 p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-300">
                    {Object.keys(match.markets.BTTS?.consensus || {}).length > 0
                      ? 'Quote reali Gol/NoGol caricate (cache 2h).'
                      : 'Quote bookmaker Gol/NoGol non ancora caricate per questa partita.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSyncBtts(Object.keys(match.markets.BTTS?.consensus || {}).length > 0)}
                    disabled={syncingBtts}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold transition"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncingBtts ? 'animate-spin' : ''}`} />
                    {syncingBtts
                      ? 'Caricamento...'
                      : Object.keys(match.markets.BTTS?.consensus || {}).length > 0
                      ? 'Aggiorna BTTS (1 cred.)'
                      : 'Carica quote Gol/NoGol (1 cred.)'}
                  </button>
                </div>
              )}

              {activeMarket === 'BTTS' && bttsMsg && (
                <div className="mb-3 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200">
                  {bttsMsg}
                </div>
              )}

              {activeMarket === 'MULTIGOL' ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
                      {(
                        [
                          ['total', 'Partita (10 fasce)'],
                          ['home', `Casa • ${match.home_team}`],
                          ['away', `Ospite • ${match.away_team}`],
                        ] as const
                      ).map(([sc, lbl]) => (
                        <button
                          key={sc}
                          type="button"
                          onClick={() => setMgScope(sc)}
                          className={`px-2.5 py-1 rounded-md font-semibold transition ${
                            mgScope === sc
                              ? 'bg-sky-600 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <span className="text-[10px] text-amber-300/90">
                      Quota rif. ADM (da Totals o Poisson ~5.5%): verifica la quota sul tuo bookmaker
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-slate-400 border-b border-slate-800 text-left">
                          <th className="py-2">Fascia Multigol</th>
                          <th className="py-2">Prob. Poisson</th>
                          <th className="py-2 text-right">Quota Fair</th>
                          <th className="py-2 text-right">Quota Rif. ADM</th>
                          <th className="py-2 text-right">Azione</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {mgEntries.map(([lbl, info]) => {
                          const mktDer = match.multigol_market?.[lbl];
                          const refOdd = mktDer ? mktDer.est_adm_odds : info.est_adm_odds;
                          const strong = info.prob_pct >= 65;
                          return (
                            <tr key={lbl} className={strong ? 'bg-sky-500/5' : ''}>
                              <td className="py-2 font-semibold text-white">
                                {lbl}
                                {mktDer && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[9px] text-cyan-200 font-normal">
                                    da Totals ({mktDer.market_fair_prob_pct}%)
                                  </span>
                                )}
                              </td>
                              <td className="py-2">
                                <div className="flex items-center gap-2">
                                  <div className="w-20 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${
                                        strong ? 'bg-emerald-400' : 'bg-sky-400'
                                      }`}
                                      style={{ width: `${Math.min(100, Math.max(4, info.prob_pct))}%` }}
                                    />
                                  </div>
                                  <span className="font-mono-num text-slate-200 font-semibold">
                                    {info.prob_pct.toFixed(1)}%
                                  </span>
                                </div>
                              </td>
                              <td className="py-2 text-right font-mono-num text-slate-300">
                                {info.fair_odds.toFixed(2)}
                              </td>
                              <td className="py-2 text-right font-mono-num font-bold text-amber-300">
                                ~{refOdd.toFixed(2)}
                              </td>
                              <td className="py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onQuickRegister({
                                      match_id: match.id,
                                      league_name: match.league_name,
                                      match_label: `${match.home_team} - ${match.away_team}`,
                                      commence_time: match.commence_time,
                                      market: 'MULTIGOL',
                                      selection: lbl,
                                      odds: refOdd,
                                      bookmaker: 'Snai',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-sky-600 text-slate-200 hover:text-white transition text-[11px]"
                                  title="Precompila nel registro personale (adatta la quota ADM)"
                                >
                                  <PlusCircle className="w-3 h-3" />
                                  Registra
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800 text-left">
                      <th className="py-2">Esito</th>
                      <th className="py-2 text-right">Prob. Poisson</th>
                      <th className="py-2 text-right">Quota Fair Poisson</th>
                      <th className="py-2 text-right">Fair Mercato (De-Vig)</th>
                      <th className="py-2 text-right">Miglior Quota</th>
                      <th className="py-2 text-right">EV (P×Q)</th>
                      <th className="py-2 text-right">Azione</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {selections.map((sel) => {
                      const pm = poissonMkt?.[sel];
                      const cons = mktData?.consensus?.[sel];
                      const ev = pm && cons ? pm.prob * cons.best_odds : 0;
                      const isVal = ev > 1.02;
                      return (
                        <tr key={sel} className={isVal ? 'bg-emerald-500/5' : ''}>
                          <td className="py-2.5 font-semibold text-white">{sel}</td>
                          <td className="py-2.5 text-right font-mono-num text-slate-200">
                            {pm ? `${pm.prob_pct.toFixed(1)}%` : '-'}
                          </td>
                          <td className="py-2.5 text-right font-mono-num text-slate-300">
                            {pm ? pm.fair_odds.toFixed(2) : '-'}
                          </td>
                          <td className="py-2.5 text-right font-mono-num text-slate-400">
                            {cons ? `${cons.fair_odds.toFixed(2)} (${cons.fair_prob_pct.toFixed(1)}%)` : '-'}
                          </td>
                          <td className="py-2.5 text-right font-mono-num">
                            {cons ? (
                              <span className="text-emerald-400 font-bold">
                                {cons.best_odds.toFixed(2)}{' '}
                                <span className="text-[10px] text-slate-400 font-normal">
                                  ({cons.best_bookmaker})
                                </span>
                              </span>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td className="py-2.5 text-right font-mono-num">
                            {ev > 0 ? (
                              <span
                                className={`px-1.5 py-0.5 rounded font-semibold ${
                                  isVal
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'text-slate-400'
                                }`}
                              >
                                {ev.toFixed(3)}
                              </span>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td className="py-2.5 text-right">
                            {cons && (
                              <button
                                onClick={() =>
                                  onQuickRegister({
                                    match_id: match.id,
                                    league_name: match.league_name,
                                    match_label: `${match.home_team} - ${match.away_team}`,
                                    commence_time: match.commence_time,
                                    market: activeMarket,
                                    selection: sel,
                                    odds: cons.best_odds,
                                    bookmaker: cons.best_bookmaker,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white transition text-[11px]"
                                title="Precompila nel registro personale"
                              >
                                <PlusCircle className="w-3 h-3" />
                                Registra
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </div>

            {/* Risultati esatti & Value bet */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4">
                <h3 className="text-sm font-bold text-white mb-2.5">
                  Risultati Esatti più Probabili (Poisson)
                </h3>
                <div className="grid grid-cols-3 gap-2">
                  {match.poisson.top_scores.map((sc) => (
                    <div
                      key={sc.score}
                      className="p-2 rounded-lg bg-slate-900 border border-slate-800 text-center"
                    >
                      <div className="text-sm font-bold font-mono-num text-white">{sc.score}</div>
                      <div className="text-[11px] text-emerald-400 font-mono-num">
                        {sc.probability.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono-num">
                        fair @{sc.fair_odds}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4">
                <h3 className="text-sm font-bold text-white mb-2">
                  Value Bet Rilevate ({match.value_bets.length})
                </h3>
                {match.value_bets.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    Nessun disallineamento sopra soglia per questa partita.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {match.value_bets.map((vb, i) => (
                      <div
                        key={i}
                        className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-white">
                            {vb.market} • {vb.selection}{' '}
                            <span className="text-emerald-300 font-mono-num">@{vb.best_odds.toFixed(2)}</span>
                          </div>
                          <div className="text-[11px] text-slate-300">
                            {vb.best_bookmaker} • Prob. {vb.model_prob_pct}% • EV {vb.ev_product}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-mono-num font-bold text-emerald-300">
                            +{vb.edge_pct.toFixed(1)}%
                          </div>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                              vb.confidence === 'Alto'
                                ? 'bg-emerald-500/20 text-emerald-200'
                                : vb.confidence === 'Medio'
                                ? 'bg-amber-500/20 text-amber-200'
                                : 'bg-slate-700 text-slate-300'
                            }`}
                          >
                            Fiducia {vb.confidence}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Riga 2: Confronto multi-bookmaker + Rimozione Margine */}
          {activeMarket !== 'MULTIGOL' && mktData && (
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Confronto Bookmaker — {MARKET_LABELS[activeMarket]}
                </h3>
                <p className="text-xs text-slate-400">
                  Miglior quota evidenziata in verde • Aggio medio bookmaker:{' '}
                  <span className="font-mono-num text-amber-300">{mktData?.avg_margin_pct ?? 0}%</span>
                </p>
              </div>
            </div>

            {bookmakers.length === 0 ? (
              <p className="text-xs text-slate-400">Quote non disponibili per questo mercato.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800 text-left">
                      <th className="py-2">Bookmaker</th>
                      {selections.map((s) => (
                        <th key={s} className="py-2 text-center">
                          {s}
                        </th>
                      ))}
                      <th className="py-2 text-right">Margine (Aggio)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {bookmakers.map((bm) => {
                      const bmInfo = mktData.per_bookmaker[bm];
                      return (
                        <tr key={bm} className="hover:bg-slate-900/60">
                          <td className="py-2 font-medium text-slate-200">{bm}</td>
                          {selections.map((sel) => {
                            const oddObj = bmInfo.selections[sel];
                            const best = mktData.best_odds[sel];
                            const isBest =
                              oddObj && best && Math.abs(oddObj.odds - best.odds) < 0.001;
                            return (
                              <td key={sel} className="py-2 text-center font-mono-num">
                                {oddObj ? (
                                  <span
                                    className={`inline-block px-2 py-0.5 rounded-md ${
                                      isBest
                                        ? 'bg-emerald-500/20 text-emerald-300 font-bold ring-1 ring-emerald-500/50'
                                        : 'text-slate-300'
                                    }`}
                                  >
                                    {oddObj.odds.toFixed(2)}
                                  </span>
                                ) : (
                                  <span className="text-slate-600">-</span>
                                )}
                              </td>
                            );
                          })}
                          <td className="py-2 text-right font-mono-num text-slate-400">
                            {bmInfo.margin_pct.toFixed(2)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          )}

          {/* Riga 3: Movimento Quote + Notizie Pre-Partita AI/RSS */}
          <div className="grid lg:grid-cols-12 gap-4">
            {/* Movimento quote */}
            <div className="lg:col-span-6 bg-slate-950/70 border border-slate-800 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-white">Movimento Quote (Apertura → Ora)</h3>
                <select
                  value={selectedMoveIdx}
                  onChange={(e) => setSelectedMoveIdx(Number(e.target.value))}
                  className="text-xs bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-200"
                >
                  {match.movements.map((mv, idx) => (
                    <option key={`${mv.market}-${mv.selection}`} value={idx}>
                      {mv.market} • {mv.selection} ({mv.pct_change > 0 ? '+' : ''}
                      {mv.pct_change}%)
                    </option>
                  ))}
                </select>
              </div>

              {activeMove ? (
                <div>
                  <div className="flex items-center gap-3 mb-3 text-xs">
                    <span className="text-slate-400">
                      Apertura:{' '}
                      <strong className="text-white font-mono-num">
                        {activeMove.opening_avg_odds.toFixed(2)}
                      </strong>
                    </span>
                    <span className="text-slate-400">
                      Attuale:{' '}
                      <strong className="text-white font-mono-num">
                        {activeMove.current_avg_odds.toFixed(2)}
                      </strong>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold font-mono-num ${
                        activeMove.direction === 'CALO'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : activeMove.direction === 'RIALZO'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {activeMove.direction === 'CALO' && <TrendingDown className="w-3.5 h-3.5" />}
                      {activeMove.direction === 'RIALZO' && <TrendingUp className="w-3.5 h-3.5" />}
                      {activeMove.pct_change > 0 ? '+' : ''}
                      {activeMove.pct_change}% ({activeMove.direction})
                    </span>
                  </div>
                  <div className="h-44">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={activeMove.history}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                        <XAxis dataKey="time" stroke="#64748b" fontSize={10} />
                        <YAxis domain={['auto', 'auto']} stroke="#64748b" fontSize={10} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            borderColor: '#334155',
                            borderRadius: '0.5rem',
                            fontSize: '12px',
                          }}
                        />
                        <Line
                          type="monotone"
                          dataKey="avg_odds"
                          name="Quota media"
                          stroke={activeMove.direction === 'CALO' ? '#10b981' : '#f43f5e'}
                          strokeWidth={2.5}
                          dot={{ r: 3 }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400">Storico quote non ancora disponibile.</p>
              )}
            </div>

            {/* Notizie pre-partita AI / RSS (max 5 righe) */}
            <div className="lg:col-span-6 bg-slate-950/70 border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-2">
                    <Newspaper className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-sm font-bold text-white">
                      Notizie, Infortuni & Formazioni (max 5 righe)
                    </h3>
                  </div>
                  <button
                    onClick={() => loadNews(true)}
                    disabled={loadingNews}
                    className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingNews ? 'animate-spin' : ''}`} />
                    Aggiorna
                  </button>
                </div>

                {loadingNews && (
                  <p className="text-xs text-slate-400 py-6 text-center">
                    Ricerca notizie da fonti sportive e sintesi in corso...
                  </p>
                )}

                {newsError && (
                  <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {newsError}
                  </div>
                )}

                {!loadingNews && news && (
                  <div className="space-y-3">
                    <div className="text-xs text-slate-200 leading-relaxed whitespace-pre-line bg-slate-900/90 border border-slate-800 rounded-lg p-3">
                      {news.summary}
                    </div>

                    {news.sources.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-slate-400">
                          Fonti consultate:
                        </div>
                        {news.sources.slice(0, 3).map((s, idx) => (
                          <a
                            key={idx}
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
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-emerald-400" />
                  L&apos;AI non calcola probabilità né consiglia giocate
                </span>
                {news && (
                  <span className="inline-flex items-center gap-1 flex-wrap justify-end">
                    <CheckCircle2 className="w-3 h-3 text-slate-400" />
                    {news.cached ? 'Salvato' : 'Appena generato'}
                    {news.requested_by_username ? ` da ${news.requested_by_username}` : ''}
                    {news.created_at
                      ? ` il ${new Date(news.created_at).toLocaleString('it-IT', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`
                      : ''}
                    {' • '}
                    {news.provider}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
