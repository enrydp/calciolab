import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, User as UserIcon, KeyRound, Trophy, ArrowRight, Sparkles, Sun, Moon, FileDown } from 'lucide-react';
import { API_BASE_URL, apiFetch, IS_STATIC_MODE, setToken } from '../api';
import { AppTheme } from '../theme';
import { User } from '../types';

interface Props {
  onAuthSuccess: (user: User) => void;
  theme?: AppTheme;
  onToggleTheme?: () => void;
}

const BOOKMAKERS = ['Snai', 'Sisal', 'Bet365', 'Eurobet', 'Lottomatica', 'GoldBet', 'Betflag'];
const MANUAL_PDF_URL = `${import.meta.env.BASE_URL}Manuale_Calcio_Lab.pdf`;

export const AuthView: React.FC<Props> = ({ onAuthSuccess, theme = 'dark', onToggleTheme }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [requiresInvite, setRequiresInvite] = useState(true);
  const [isFirstSetup, setIsFirstSetup] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [favoriteBookmaker, setFavoriteBookmaker] = useState('Snai');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ has_users: boolean; requires_invite: boolean }>('/api/auth/bootstrap-status')
      .then((res) => {
        setRequiresInvite(res.requires_invite);
        if (!res.has_users) {
          setIsFirstSetup(true);
          setMode('register');
        }
      })
      .catch(() => {
        // fallback standard
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login'
          ? { username: username.trim(), password }
          : {
              username: username.trim(),
              password,
              invite_code: requiresInvite ? inviteCode.trim() : '',
              favorite_bookmaker: favoriteBookmaker,
            };
      const data = await apiFetch<{ access_token: string; user: User }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setToken(data.access_token);
      onAuthSuccess(data.user);
    } catch (err: any) {
      setError(err.message || 'Errore durante l’autenticazione.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-between p-4 sm:p-6 relative overflow-hidden">
      {/* Sfondo radiale elegante */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(16,185,129,0.12),_transparent_55%)]" />

      <div className="fixed top-4 right-4 z-20 flex items-center gap-2">
        <a
          href={MANUAL_PDF_URL}
          download="Manuale_Calcio_Lab.pdf"
          title="Scarica il Manuale d'Uso (PDF)"
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-sky-300 transition shadow"
        >
          <FileDown className="w-4 h-4" />
          Manuale PDF
        </a>
        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Passa al tema chiaro' : 'Passa al tema scuro'}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 transition shadow"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-4 h-4 text-amber-400" />
                Tema chiaro
              </>
            ) : (
              <>
                <Moon className="w-4 h-4 text-sky-400" />
                Tema scuro
              </>
            )}
          </button>
        )}
      </div>

      <div className="max-w-5xl w-full mx-auto my-auto grid lg:grid-cols-12 gap-8 items-center relative z-10">
        {/* Colonna sinistra: Presentazione */}
        <div className="lg:col-span-6 space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
            <Lock className="w-3.5 h-3.5" />
            Gruppo Privato su Invito • Bookmaker con Licenza ADM
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-950/60">
                <Trophy className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                  Calcio <span className="text-emerald-400">Lab</span>
                </h1>
                <p className="text-sm text-slate-400">
                  Laboratorio statistico, registro personale e classifica amici
                </p>
              </div>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3 text-sm">
            {[
              { title: 'Modello Poisson & De-Vig', desc: 'Probabilità 1X2, Over/Under 2.5, Gol/NoGol e value bet con fiducia.' },
              { title: 'Confronto Quote & Movimenti', desc: 'Miglior quota evidenziata, quote in calo/rialzo e cache 15 min.' },
              { title: 'Registro Personale & CLV', desc: 'ROI, andamento nel tempo e controllo Closing Line Value.' },
              { title: 'Gruppo & Consigli AI', desc: 'Classifica amici, bacheca pre-match, consigli singole/multiple e chat AI.' },
            ].map((f) => (
              <div key={f.title} className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800/80">
                <div className="font-semibold text-slate-100 mb-1">{f.title}</div>
                <p className="text-xs text-slate-400 leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>

          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-200/90 leading-relaxed">
              <strong>Avviso importante:</strong> Calcio Lab <strong>NON</strong> accetta, gestisce o trasferisce
              denaro e <strong>NON</strong> piazza scommesse. È esclusivamente uno strumento privato di analisi
              statistica, registro manuale e classifica tra amici che operano presso bookmaker autorizzati ADM.
            </p>
          </div>
        </div>

        {/* Colonna destra: Card Login / Registrazione */}
        <div className="lg:col-span-6">
          <div className="bg-slate-900/90 backdrop-blur border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl">
            <div className="flex rounded-xl bg-slate-950 p-1 mb-6 border border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition ${
                  mode === 'login'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Accedi
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition ${
                  mode === 'register'
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isFirstSetup ? 'Crea Admin' : 'Registrati'}
              </button>
            </div>

            {isFirstSetup && mode === 'register' && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-start gap-2">
                <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Primo avvio:</strong> nessun account presente. Il primo nome utente registrato diventerà
                  automaticamente <strong>Amministratore</strong> del gruppo (nessun codice invito richiesto).
                </span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && requiresInvite && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Codice Invito Privato *
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-emerald-400 absolute left-3 top-3" />
                    <input
                      type="text"
                      required
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                      placeholder="Inserisci il codice invito ricevuto"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm font-mono-num uppercase text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nome utente *
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={60}
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Inserisci il tuo nome utente"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {mode === 'register' && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Bookmaker ADM preferito
                  </label>
                  <select
                    value={favoriteBookmaker}
                    onChange={(e) => setFavoriteBookmaker(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                  >
                    {BOOKMAKERS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Password *</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimo 6 caratteri"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 text-rose-300 text-xs">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-emerald-950/60"
              >
                {loading
                  ? 'Attendere...'
                  : mode === 'login'
                  ? 'Entra in Calcio Lab'
                  : isFirstSetup
                  ? 'Crea account Amministratore'
                  : 'Crea account nel gruppo'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <p className="mt-5 pt-4 border-t border-slate-800 text-[11px] text-slate-500 text-center">
              Accesso rapido con solo nome utente e password • Nessuna email richiesta.
            </p>
          </div>
        </div>
      </div>

      <footer className="text-center text-[11px] text-slate-500 mt-8 space-y-1">
        <div>
          Calcio Lab • Gioco responsabile 18+ • Strumento di analisi statistica privo di transazioni monetarie
        </div>
        <div className="text-[10px]">
          {IS_STATIC_MODE ? (
            <span className="text-amber-400">Modalità: Solo Browser (dati locali su questo dispositivo)</span>
          ) : (
            <span className="text-emerald-400">
              Modalità: Server Condiviso {API_BASE_URL ? `(${API_BASE_URL})` : '(locale)'}
            </span>
          )}
        </div>
      </footer>
    </div>
  );
};
