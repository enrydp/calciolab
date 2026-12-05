import React, { useEffect, useState } from 'react';
import { FlaskConical, Play, Info } from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { apiFetch } from '../api';
import { BacktestResult } from '../types';

export const BacktestView: React.FC = () => {
  const [options, setOptions] = useState<{
    total_historical_matches: number;
    seasons: string[];
    leagues: { code: string; name: string }[];
  } | null>(null);
  const [leagueCode, setLeagueCode] = useState('ALL');
  const [season, setSeason] = useState('ALL');
  const [market, setMarket] = useState('ALL');
  const [minEdge, setMinEdge] = useState(3.0);
  const [minHist, setMinHist] = useState(4);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [loading, setLoading] = useState(false);

  const runBacktest = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<BacktestResult>('/api/matches/backtest', {
        method: 'POST',
        body: JSON.stringify({
          league_code: leagueCode,
          season,
          market,
          min_edge_pct: minEdge,
          min_history_matches: minHist,
        }),
      });
      setResult(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    apiFetch<any>('/api/matches/backtest/options').then(setOptions).catch(console.error);
    runBacktest();
  }, []);

  const s = result?.summary;

  return (
    <div className="space-y-5">
      {/* Header + Parametri */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <FlaskConical className="w-5 h-5 text-emerald-400" />
              Backtest Walk-Forward Modello Poisson
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Valutazione cronologica senza data leakage su stagioni passate ({options?.total_historical_matches ?? '...'} partite storiche in database).
              Le statistiche di attacco/difesa vengono aggiornate solo <strong>dopo</strong> ogni partita.
            </p>
          </div>
          <button
            onClick={runBacktest}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold transition"
          >
            <Play className="w-3.5 h-3.5" />
            {loading ? 'Calcolo in corso...' : 'Esegui Backtest'}
          </button>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Campionato</label>
            <select
              value={leagueCode}
              onChange={(e) => setLeagueCode(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            >
              <option value="ALL">Tutti i campionati</option>
              {options?.leagues.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Stagione</label>
            <select
              value={season}
              onChange={(e) => setSeason(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            >
              <option value="ALL">Tutte le stagioni</option>
              {options?.seasons.map((sn) => (
                <option key={sn} value={sn}>
                  {sn}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Mercato Value Bet</label>
            <select
              value={market}
              onChange={(e) => setMarket(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            >
              <option value="ALL">Tutti (1X2, O/U 2.5, Gol/NoGol)</option>
              <option value="1X2">Solo 1X2</option>
              <option value="OU25">Solo Over/Under 2.5</option>
              <option value="BTTS">Solo Gol/NoGol</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Soglia Edge Minimo: {minEdge}%</label>
            <input
              type="range"
              min={0}
              max={15}
              step={0.5}
              value={minEdge}
              onChange={(e) => setMinEdge(Number(e.target.value))}
              className="w-full accent-emerald-500 mt-2"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Warm-up partite squadra: {minHist}</label>
            <input
              type="range"
              min={2}
              max={10}
              step={1}
              value={minHist}
              onChange={(e) => setMinHist(Number(e.target.value))}
              className="w-full accent-emerald-500 mt-2"
            />
          </div>
        </div>
      </div>

      {s && (
        <>
          {/* KPI principali */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">ROI Simulato (1u fisso)</div>
              <div
                className={`text-2xl font-extrabold font-mono-num mt-1 ${
                  s.simulated_roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {s.simulated_roi_pct >= 0 ? '+' : ''}
                {s.simulated_roi_pct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Profitto: {s.simulated_profit_units >= 0 ? '+' : ''}
                {s.simulated_profit_units.toFixed(2)} u su {s.value_bets_count} segnali
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Brier Score / Log-Loss (1X2)</div>
              <div className="text-2xl font-extrabold font-mono-num text-white mt-1">
                {s.brier_score_1x2.toFixed(3)}{' '}
                <span className="text-sm font-normal text-slate-400">/ {s.log_loss_1x2.toFixed(3)}</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Benchmark casuale Brier: 0.667 (più basso = meglio)
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Accuratezza Predizioni</div>
              <div className="text-2xl font-extrabold font-mono-num text-emerald-300 mt-1">
                {s.accuracy_1x2_pct.toFixed(1)}%
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                O/U 2.5: {s.accuracy_ou25_pct.toFixed(1)}% • Gol/NoGol: {s.accuracy_btts_pct.toFixed(1)}%
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="text-xs text-slate-400">Partite Valutate / Drawdown</div>
              <div className="text-2xl font-extrabold font-mono-num text-white mt-1">
                {s.evaluated_matches}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Win Rate VB: {s.value_bets_win_rate_pct.toFixed(1)}% • Max DD: -{s.max_drawdown_units.toFixed(1)} u
              </div>
            </div>
          </div>

          {/* Curva Equity */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white">
                Curva di Equity Simulata (Unità Cumulate sulle Value Bet ≥ {s.min_edge_pct}%)
              </h3>
              <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                <Info className="w-3.5 h-3.5" />
                Simulazione storica statistica — i rendimenti passati non garantiscono risultati futuri
              </span>
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={result.equity_curve}>
                  <defs>
                    <linearGradient id="btGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="date" stroke="#64748b" fontSize={11} />
                  <YAxis stroke="#64748b" fontSize={11} />
                  <ReferenceLine y={0} stroke="#475569" strokeDasharray="4 4" />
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
                    dataKey="profit"
                    name="Profitto cumulato (u)"
                    stroke="#10b981"
                    strokeWidth={2.2}
                    fill="url(#btGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Tabelle breakdown */}
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <h3 className="text-sm font-bold text-white mb-3">Rendimento per Mercato</h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800 text-left">
                    <th className="py-2">Mercato</th>
                    <th className="py-2 text-right">Segnali</th>
                    <th className="py-2 text-right">Win Rate</th>
                    <th className="py-2 text-right">Profitto (u)</th>
                    <th className="py-2 text-right">ROI %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono-num">
                  {result.by_market.map((r) => (
                    <tr key={r.market}>
                      <td className="py-2.5 font-sans font-semibold text-white">{r.market}</td>
                      <td className="py-2.5 text-right text-slate-300">{r.bets}</td>
                      <td className="py-2.5 text-right text-slate-300">{r.win_rate_pct.toFixed(1)}%</td>
                      <td className={`py-2.5 text-right font-semibold ${r.profit_units >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {r.profit_units >= 0 ? '+' : ''}
                        {r.profit_units.toFixed(2)}
                      </td>
                      <td className={`py-2.5 text-right font-semibold ${r.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {r.roi_pct >= 0 ? '+' : ''}
                        {r.roi_pct.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <h3 className="text-sm font-bold text-white mb-3">Rendimento per Stagione & Campionato</h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800 text-left">
                    <th className="py-2">Stagione</th>
                    <th className="py-2 text-right">Partite</th>
                    <th className="py-2 text-right">Acc. 1X2</th>
                    <th className="py-2 text-right">Segnali</th>
                    <th className="py-2 text-right">ROI %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono-num">
                  {result.by_season.map((r) => (
                    <tr key={r.season}>
                      <td className="py-2.5 font-sans font-semibold text-white">{r.season}</td>
                      <td className="py-2.5 text-right text-slate-300">{r.matches}</td>
                      <td className="py-2.5 text-right text-slate-300">{r.accuracy_1x2_pct.toFixed(1)}%</td>
                      <td className="py-2.5 text-right text-slate-300">{r.bets}</td>
                      <td className={`py-2.5 text-right font-semibold ${r.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {r.roi_pct >= 0 ? '+' : ''}
                        {r.roi_pct.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
