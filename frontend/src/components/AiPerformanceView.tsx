import React, { useEffect, useState } from 'react';
import {
  Award,
  BarChart3,
  CheckCircle2,
  Clock,
  RefreshCw,
  Target,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../api';
import { AiPerformanceResponse } from '../types';

function formatShortDate(iso: string): string {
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

export const AiPerformanceView: React.FC = () => {
  const [data, setData] = useState<AiPerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState<string>('ALL');
  const [marketFilter, setMarketFilter] = useState<string>('ALL');
  const [daysFilter, setDaysFilter] = useState<string>('ALL');

  const buildQuery = () => {
    const params = new URLSearchParams();
    if (riskFilter !== 'ALL') params.set('risk_profile', riskFilter);
    if (marketFilter !== 'ALL') params.set('market', marketFilter);
    if (daysFilter !== 'ALL') params.set('days', daysFilter);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  };

  const fetchPerformance = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<AiPerformanceResponse>(`/api/ai/performance${buildQuery()}`);
      setData(res);
    } catch (err: any) {
      setError(err.message || 'Errore nel caricamento delle performance AI.');
    } finally {
      setLoading(false);
    }
  };

  const handleSettleNow = async () => {
    setSettling(true);
    setError(null);
    try {
      const res = await apiFetch<AiPerformanceResponse>(`/api/ai/performance/settle${buildQuery()}`, {
        method: 'POST',
      });
      setData(res);
    } catch (err: any) {
      setError(err.message || 'Errore durante la verifica dei risultati.');
    } finally {
      setSettling(false);
    }
  };

  useEffect(() => {
    fetchPerformance();
  }, [riskFilter, marketFilter, daysFilter]);

  const statusBadge = (status: string) => {
    if (status === 'WON') {
      return 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300';
    }
    if (status === 'LOST') {
      return 'bg-rose-500/20 border-rose-500/40 text-rose-300';
    }
    if (status === 'VOID') {
      return 'bg-slate-700/50 border-slate-600 text-slate-300';
    }
    return 'bg-amber-500/15 border-amber-500/35 text-amber-200';
  };

  return (
    <div className="space-y-4">
      {/* Header + Filtri + Bottone Verifica */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-400" />
              Tracking Performance AI vs Modello Poisson
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Valutazione automatica post-partita su Hit Rate, ROI (flat 1u e pesato), Brier Score (calibrazione probabilità) e CLV medio per provider.
            </p>
          </div>
          <button
            type="button"
            disabled={settling || loading}
            onClick={handleSettleNow}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition shadow"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${settling ? 'animate-spin' : ''}`} />
            {settling ? 'Verifica in corso...' : 'Verifica risultati finali'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
          <select
            value={riskFilter}
            onChange={(e) => setRiskFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="ALL">Tutti i profili</option>
            <option value="PRUDENTE">Solo Prudente</option>
            <option value="BILANCIATO">Solo Bilanciato</option>
            <option value="AGGRESSIVO">Solo Aggressivo</option>
          </select>
          <select
            value={marketFilter}
            onChange={(e) => setMarketFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="ALL">Tutti i mercati</option>
            <option value="1X2">1X2</option>
            <option value="OU25">Over/Under 2.5</option>
            <option value="BTTS">Gol/NoGol (BTTS)</option>
            <option value="DC">Doppia Chance (DC)</option>
            <option value="OU15">Over/Under 1.5</option>
            <option value="OU35">Over/Under 3.5</option>
            <option value="DNB">Draw No Bet (DNB)</option>
            <option value="MULTIGOL">Multigol (MG)</option>
          </select>
          <select
            value={daysFilter}
            onChange={(e) => setDaysFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="ALL">Tutto lo storico</option>
            <option value="7">Ultimi 7 giorni</option>
            <option value="30">Ultimi 30 giorni</option>
            <option value="90">Ultimi 90 giorni</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
          Caricamento metriche AI...
        </div>
      ) : !data || data.overall.total_picks === 0 ? (
        <div className="bg-slate-900/70 border border-dashed border-slate-800 rounded-2xl p-8 text-center space-y-2">
          <Target className="w-7 h-7 text-emerald-400 mx-auto" />
          <div className="text-sm font-bold text-white">Nessun pronostico AI tracciato ancora</div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Genera dei consigli nella scheda <strong className="text-emerald-300">Consigli Giocate AI</strong> o lancia un{' '}
            <strong className="text-cyan-300">Confronta AI</strong>: ogni pick verrà salvato e valutato automaticamente al termine delle partite.
          </p>
        </div>
      ) : (
        <>
          {/* KPI principali */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 font-mono-num">
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Pick Tracciati</div>
              <div className="text-lg font-extrabold text-white mt-0.5">{data.overall.total_picks}</div>
              <div className="text-[10px] text-slate-400">
                {data.overall.settled_picks} valutati • {data.overall.pending_picks} in attesa
              </div>
            </div>
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Hit Rate</div>
              <div className="text-lg font-extrabold text-emerald-300 mt-0.5">
                {data.overall.settled_picks > 0 ? `${data.overall.hit_rate_pct}%` : '—'}
              </div>
              <div className="text-[10px] text-slate-400">
                {data.overall.won}W - {data.overall.lost}L{data.overall.void > 0 ? ` - ${data.overall.void}V` : ''}
              </div>
            </div>
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">ROI Flat (1u)</div>
              <div
                className={`text-lg font-extrabold mt-0.5 ${
                  data.overall.roi_flat_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {data.overall.settled_picks > 0
                  ? `${data.overall.roi_flat_pct >= 0 ? '+' : ''}${data.overall.roi_flat_pct}%`
                  : '—'}
              </div>
              <div className="text-[10px] text-slate-400">
                Profitto: {data.overall.profit_units_flat >= 0 ? '+' : ''}
                {data.overall.profit_units_flat}u
              </div>
            </div>
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Brier AI / Poiss</div>
              <div className="text-lg font-extrabold text-sky-300 mt-0.5">
                {data.overall.brier_ai != null ? data.overall.brier_ai.toFixed(3) : '—'}
              </div>
              <div className="text-[10px] text-slate-400">
                Poisson: {data.overall.brier_poisson != null ? data.overall.brier_poisson.toFixed(3) : '—'} (più basso = meglio)
              </div>
            </div>
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">CLV Medio</div>
              <div
                className={`text-lg font-extrabold mt-0.5 ${
                  (data.overall.avg_clv_pct ?? 0) >= 0 ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {data.overall.avg_clv_pct != null
                  ? `${data.overall.avg_clv_pct >= 0 ? '+' : ''}${data.overall.avg_clv_pct}%`
                  : '—'}
              </div>
              <div className="text-[10px] text-slate-400">
                {data.overall.clv_tracked > 0 ? `Batte chiusura: ${data.overall.beat_clv_pct}%` : 'Su quote chiusura'}
              </div>
            </div>
          </div>

          {/* Classifica per Provider AI vs Poisson */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="text-xs font-bold text-white flex items-center gap-2">
              <Award className="w-4 h-4 text-amber-400" />
              Classifica Provider AI vs Baseline Poisson
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                    <th className="py-2 pr-3">Provider</th>
                    <th className="py-2 px-2 text-right">Valutati</th>
                    <th className="py-2 px-2 text-right">Hit Rate</th>
                    <th className="py-2 px-2 text-right">Quota Media</th>
                    <th className="py-2 px-2 text-right">ROI 1u</th>
                    <th className="py-2 px-2 text-right">ROI Stake</th>
                    <th className="py-2 px-2 text-right">Brier AI</th>
                    <th className="py-2 pl-2 text-right">CLV Medio</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono-num">
                  {data.by_provider.map((row) => (
                    <tr key={row.provider} className="hover:bg-slate-800/30">
                      <td className="py-2.5 pr-3 font-sans">
                        <div className="font-bold text-white">{row.label}</div>
                        {row.models.length > 0 && (
                          <div className="text-[10px] text-slate-400 truncate max-w-[200px]">
                            {row.models.join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right text-slate-300">
                        {row.settled_picks}/{row.total_picks}
                      </td>
                      <td className="py-2.5 px-2 text-right text-slate-200 font-semibold">
                        {row.settled_picks > 0 ? `${row.hit_rate_pct}%` : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-right text-slate-300">
                        {row.avg_odds > 0 ? row.avg_odds.toFixed(2) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-bold ${
                          row.roi_flat_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {row.settled_picks > 0 ? `${row.roi_flat_pct >= 0 ? '+' : ''}${row.roi_flat_pct}%` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right ${
                          row.roi_staked_pct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {row.settled_picks > 0 ? `${row.roi_staked_pct >= 0 ? '+' : ''}${row.roi_staked_pct}%` : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-right text-sky-300">
                        {row.brier_ai != null
                          ? row.brier_ai.toFixed(3)
                          : row.brier_poisson != null
                          ? row.brier_poisson.toFixed(3)
                          : '—'}
                      </td>
                      <td className="py-2.5 pl-2 text-right text-slate-200">
                        {row.avg_clv_pct != null ? `${row.avg_clv_pct >= 0 ? '+' : ''}${row.avg_clv_pct}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Breakdown per Mercato */}
          {data.by_market.length > 0 && (
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-sky-400" />
                Resa per Mercato
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 font-mono-num">
                {data.by_market.map((m) => (
                  <div key={m.market} className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="text-[11px] font-bold text-white">{m.market}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {m.won}W-{m.lost}L ({m.pending_picks} P)
                    </div>
                    <div
                      className={`text-xs font-extrabold mt-1 ${
                        m.roi_flat_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {m.settled_picks > 0 ? `${m.roi_flat_pct >= 0 ? '+' : ''}${m.roi_flat_pct}%` : 'In attesa'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Ultimi pick tracciati */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <div className="text-xs font-bold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-slate-400" />
              Ultimi pronostici tracciati ({data.recent_picks.length})
            </div>
            <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
              {data.recent_picks.map((pk) => (
                <div
                  key={pk.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800/90 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 text-[10px] font-bold">
                        {pk.label}
                      </span>
                      <span className="font-semibold text-white truncate">{pk.match_label}</span>
                      {pk.score && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200 font-mono-num text-[10px]">
                          {pk.score}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>{pk.league_name}</span>
                      <span>•</span>
                      <span className="text-emerald-300 font-semibold">
                        {pk.market} {pk.selection} @ {pk.odds.toFixed(2)}
                      </span>
                      {pk.ai_prob_pct != null && <span>• AI {pk.ai_prob_pct}%</span>}
                      {pk.sharp_fair_prob_pct != null && <span>• Sharp {pk.sharp_fair_prob_pct}%</span>}
                      {pk.clv_pct != null && (
                        <span className={pk.clv_pct >= 0 ? 'text-emerald-400' : 'text-amber-300'}>
                          • CLV {pk.clv_pct >= 0 ? '+' : ''}
                          {pk.clv_pct}%
                        </span>
                      )}
                      <span>• {formatShortDate(pk.created_at)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 font-mono-num shrink-0">
                    {pk.status !== 'PENDING' && (
                      <span
                        className={`text-xs font-bold ${
                          pk.profit_units_flat >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pk.profit_units_flat >= 0 ? '+' : ''}
                        {pk.profit_units_flat.toFixed(2)}u
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${statusBadge(
                        pk.status
                      )}`}
                    >
                      {pk.status === 'WON' && <CheckCircle2 className="w-3 h-3" />}
                      {pk.status === 'LOST' && <XCircle className="w-3 h-3" />}
                      {pk.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
