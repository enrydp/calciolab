import React, { useEffect, useState } from 'react';
import { TrendingDown, TrendingUp, Activity, SlidersHorizontal } from 'lucide-react';
import { ResponsiveContainer, LineChart, Line, Tooltip } from 'recharts';
import { apiFetch } from '../api';
import { OddsMovement } from '../types';

export const MovementsView: React.FC = () => {
  const [movements, setMovements] = useState<OddsMovement[]>([]);
  const [direction, setDirection] = useState<'ALL' | 'CALO' | 'RIALZO'>('ALL');
  const [minPct, setMinPct] = useState(3.0);
  const [includePlayed, setIncludePlayed] = useState(false);
  const [playedCount, setPlayedCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        min_abs_pct: String(minPct),
        include_played: String(includePlayed),
      });
      if (direction !== 'ALL') params.set('direction', direction);
      const data = await apiFetch<{ movements: OddsMovement[]; played_count?: number }>(
        `/api/matches/movements/all?${params.toString()}`
      );
      setMovements(data.movements);
      setPlayedCount(data.played_count ?? 0);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [direction, minPct, includePlayed]);

  const droppingCount = movements.filter((m) => m.direction === 'CALO').length;
  const driftingCount = movements.filter((m) => m.direction === 'RIALZO').length;

  return (
    <div className="space-y-5">
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Activity className="w-5 h-5 text-emerald-400" />
            Radar Movimento Quote (Dropping & Drifting Odds)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Confronto automatico tra la quota media di apertura e l&apos;ultimo rilevamento su tutti i bookmaker monitorati.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="px-3 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
            In Calo: {droppingCount}
          </span>
          <span className="px-3 py-1 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold">
            In Rialzo: {driftingCount}
          </span>
        </div>
      </div>

      {/* Filtri */}
      <div className="flex flex-wrap items-center gap-3">
        {(['ALL', 'CALO', 'RIALZO'] as const).map((dir) => (
          <button
            key={dir}
            onClick={() => setDirection(dir)}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition ${
              direction === dir
                ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {dir === 'ALL' ? 'Tutti i movimenti' : dir === 'CALO' ? 'Solo Quote in Calo' : 'Solo Quote in Rialzo'}
          </button>
        ))}

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300">
          <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
          <span>Variazione ≥ {minPct}%</span>
          <input
            type="range"
            min={1}
            max={15}
            step={1}
            value={minPct}
            onChange={(e) => setMinPct(Number(e.target.value))}
            className="w-24 accent-emerald-500"
          />
        </div>

        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={includePlayed}
            onChange={(e) => setIncludePlayed(e.target.checked)}
            className="accent-emerald-500 rounded"
          />
          Mostra già giocate{playedCount > 0 ? ` (${playedCount})` : ''}
        </label>
      </div>

      {loading ? (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-36 rounded-2xl bg-slate-900/60 border border-slate-800 animate-pulse" />
          ))}
        </div>
      ) : movements.length === 0 ? (
        <div className="text-center py-12 bg-slate-900/50 border border-slate-800 rounded-2xl text-sm text-slate-400">
          Nessun movimento significativo sopra la soglia del {minPct}%.
        </div>
      ) : (
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
          {movements.map((mv, idx) => {
            const isDrop = mv.direction === 'CALO';
            return (
              <div
                key={`${mv.match_id}-${mv.market}-${mv.selection}-${idx}`}
                className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="text-emerald-400 font-medium">{mv.league_name}</span> •{' '}
                      {new Date(mv.commence_time).toLocaleString('it-IT', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {(mv.status === 'FINISHED' || mv.status === 'LIVE') && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                            mv.status === 'LIVE'
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}
                        >
                          {mv.status === 'LIVE' ? 'In corso' : 'Già giocata'}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-white mt-0.5">{mv.match_label}</h3>
                    <div className="text-xs text-slate-300 mt-1">
                      Mercato: <span className="font-semibold text-white">{mv.market}</span> — Esito:{' '}
                      <span className="font-semibold text-emerald-300">{mv.selection}</span>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl font-mono-num text-xs font-bold shrink-0 ${
                      isDrop
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                    }`}
                  >
                    {isDrop ? <TrendingDown className="w-3.5 h-3.5" /> : <TrendingUp className="w-3.5 h-3.5" />}
                    {mv.pct_change > 0 ? '+' : ''}
                    {mv.pct_change}%
                  </span>
                </div>

                <div className="grid grid-cols-3 items-center gap-2 bg-slate-950/70 rounded-xl p-2.5 border border-slate-800/80">
                  <div>
                    <div className="text-[10px] text-slate-500">Apertura</div>
                    <div className="font-mono-num text-sm font-semibold text-slate-300">
                      {mv.opening_avg_odds.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Attuale</div>
                    <div className="font-mono-num text-sm font-bold text-white">
                      {mv.current_avg_odds.toFixed(2)}
                    </div>
                  </div>
                  <div className="h-10">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={mv.history}>
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            borderColor: '#334155',
                            fontSize: '11px',
                            padding: '4px 8px',
                          }}
                        />
                        <Line
                          type="monotone"
                          dataKey="avg_odds"
                          stroke={isDrop ? '#10b981' : '#f43f5e'}
                          strokeWidth={2}
                          dot={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
