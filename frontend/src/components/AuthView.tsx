import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Lock,
  User as UserIcon,
  KeyRound,
  Trophy,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  Sun,
  Moon,
  FileDown,
  HelpCircle,
  CheckCircle2,
} from 'lucide-react';
import { API_BASE_URL, apiFetch, IS_STATIC_MODE, setToken } from '../api';
import { AppTheme } from '../theme';
import { RecoveryQuestionResponse, User } from '../types';

interface Props {
  onAuthSuccess: (user: User) => void;
  theme?: AppTheme;
  onToggleTheme?: () => void;
}

const BOOKMAKERS = ['Snai', 'Sisal', 'Bet365', 'Eurobet', 'Lottomatica', 'GoldBet', 'Betflag'];
const SECURITY_QUESTIONS = [
  'Qual è la tua squadra del cuore?',
  'Qual è il nome del tuo primo animale domestico?',
  'In quale città sei nato?',
  'Qual è il tuo giocatore preferito di sempre?',
  'Qual è il tuo soprannome tra amici?',
];
const MANUAL_PDF_URL = `${import.meta.env.BASE_URL}Manuale_Calcio_Lab.pdf`;

export const AuthView: React.FC<Props> = ({ onAuthSuccess, theme = 'dark', onToggleTheme }) => {
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>('login');
  const [requiresInvite, setRequiresInvite] = useState(true);
  const [isFirstSetup, setIsFirstSetup] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [favoriteBookmaker, setFavoriteBookmaker] = useState('Snai');
  const [securityQuestion, setSecurityQuestion] = useState(SECURITY_QUESTIONS[0]);
  const [customSecurityQuestion, setCustomSecurityQuestion] = useState('');
  const [securityAnswer, setSecurityAnswer] = useState('');

  // Stato recupero password
  const [recoverMethod, setRecoverMethod] = useState<'question' | 'code'>('code');
  const [recoverLookup, setRecoverLookup] = useState<RecoveryQuestionResponse | null>(null);
  const [lookingUpUser, setLookingUpUser] = useState(false);
  const [recoverAnswer, setRecoverAnswer] = useState('');
  const [recoverCode, setRecoverCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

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

  const handleCheckRecoveryQuestion = async () => {
    const cleanUser = username.trim();
    if (cleanUser.length < 2) {
      setError('Inserisci prima il tuo nome utente (almeno 2 caratteri).');
      return;
    }
    setError(null);
    setInfoMsg(null);
    setLookingUpUser(true);
    try {
      const res = await apiFetch<RecoveryQuestionResponse>(
        `/api/auth/recovery-question?username=${encodeURIComponent(cleanUser)}`
      );
      setRecoverLookup(res);
      if (!res.found) {
        setError('Nessun account trovato con questo nome utente.');
      } else if (res.has_security_question && res.question) {
        setRecoverMethod('question');
        setInfoMsg('Domanda di recupero trovata! Rispondi qui sotto per impostare una nuova password.');
      } else {
        setRecoverMethod('code');
        setInfoMsg(
          "Questo account non ha ancora una domanda di recupero impostata. Chiedi all'amministratore un codice di reset monouso (RST-XXXXXX) dalla sezione Membri Registrati."
        );
      }
    } catch (err: any) {
      setError(err.message || 'Errore durante la verifica dell’account.');
    } finally {
      setLookingUpUser(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);

    if (mode === 'recover') {
      if (newPassword.length < 6) {
        setError('La nuova password deve contenere almeno 6 caratteri.');
        return;
      }
      if (newPassword !== confirmNewPassword) {
        setError('Le due nuove password non coincidono.');
        return;
      }
      if (recoverMethod === 'code' && !recoverCode.trim()) {
        setError("Inserisci il codice di reset fornito dall'amministratore.");
        return;
      }
      if (recoverMethod === 'question' && !recoverAnswer.trim()) {
        setError('Inserisci la risposta alla tua domanda di recupero.');
        return;
      }

      setLoading(true);
      try {
        const data = await apiFetch<{ access_token: string; user: User }>('/api/auth/password-reset', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            new_password: newPassword,
            reset_code: recoverMethod === 'code' ? recoverCode.trim().toUpperCase() : '',
            security_answer: recoverMethod === 'question' ? recoverAnswer.trim() : '',
          }),
        });
        setToken(data.access_token);
        onAuthSuccess(data.user);
      } catch (err: any) {
        setError(err.message || 'Errore durante il recupero della password.');
      } finally {
        setLoading(false);
      }
      return;
    }

    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const chosenQuestion =
        securityQuestion === '__custom__' ? customSecurityQuestion.trim() : securityQuestion.trim();
      const body =
        mode === 'login'
          ? { username: username.trim(), password }
          : {
              username: username.trim(),
              password,
              invite_code: requiresInvite ? inviteCode.trim() : '',
              favorite_bookmaker: favoriteBookmaker,
              ...(securityAnswer.trim()
                ? {
                    security_question: chosenQuestion,
                    security_answer: securityAnswer.trim(),
                  }
                : {}),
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

        {/* Colonna destra: Card Login / Registrazione / Recupero Password */}
        <div className="lg:col-span-6">
          <div className="bg-slate-900/90 backdrop-blur border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl">
            {mode !== 'recover' ? (
              <div className="flex rounded-xl bg-slate-950 p-1 mb-6 border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setInfoMsg(null);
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
                    setInfoMsg(null);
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
            ) : (
              <div className="flex items-center justify-between gap-2 mb-5 pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-base font-bold text-white">Recupera Password</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400 hover:text-emerald-300 transition"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Torna al login
                </button>
              </div>
            )}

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
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <UserIcon className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={60}
                      autoComplete="username"
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        if (mode === 'recover') {
                          setRecoverLookup(null);
                          setInfoMsg(null);
                        }
                      }}
                      placeholder="Inserisci il tuo nome utente"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  {mode === 'recover' && (
                    <button
                      type="button"
                      disabled={lookingUpUser || username.trim().length < 2}
                      onClick={handleCheckRecoveryQuestion}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-xs font-semibold text-emerald-300 shrink-0 transition"
                    >
                      {lookingUpUser ? 'Verifica...' : 'Verifica'}
                    </button>
                  )}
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

              {mode !== 'recover' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-slate-300">Password *</label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('recover');
                          setError(null);
                          setInfoMsg(null);
                          setRecoverLookup(null);
                          setRecoverCode('');
                          setRecoverAnswer('');
                          setNewPassword('');
                          setConfirmNewPassword('');
                        }}
                        className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 transition"
                      >
                        Password dimenticata?
                      </button>
                    )}
                  </div>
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
              )}

              {mode === 'register' && (
                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-slate-800 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <HelpCircle className="w-3.5 h-3.5" />
                    Domanda di recupero password (opzionale, consigliata)
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Ti permette di reimpostare la password in autonomia se la dimentichi (potrai anche aggiungerla dopo dalle Impostazioni).
                  </p>
                  <select
                    value={securityQuestion}
                    onChange={(e) => setSecurityQuestion(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
                  >
                    {SECURITY_QUESTIONS.map((q) => (
                      <option key={q} value={q}>
                        {q}
                      </option>
                    ))}
                    <option value="__custom__">Scrivi una domanda personalizzata...</option>
                  </select>
                  {securityQuestion === '__custom__' && (
                    <input
                      type="text"
                      maxLength={200}
                      value={customSecurityQuestion}
                      onChange={(e) => setCustomSecurityQuestion(e.target.value)}
                      placeholder="Scrivi la tua domanda segreta..."
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  )}
                  <input
                    type="text"
                    maxLength={120}
                    value={securityAnswer}
                    onChange={(e) => setSecurityAnswer(e.target.value)}
                    placeholder="La tua risposta segreta (lascia vuoto per saltare)"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              {mode === 'recover' && (
                <>
                  {/* Scelta metodo di recupero */}
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setRecoverMethod('code');
                        setError(null);
                      }}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold transition ${
                        recoverMethod === 'code'
                          ? 'bg-emerald-600 text-white shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Codice Admin (RST-...)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRecoverMethod('question');
                        setError(null);
                      }}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold transition ${
                        recoverMethod === 'question'
                          ? 'bg-emerald-600 text-white shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Domanda di recupero
                    </button>
                  </div>

                  {recoverMethod === 'code' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Codice di reset monouso (fornito dall&apos;Admin) *
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-amber-400 absolute left-3 top-3" />
                        <input
                          type="text"
                          required
                          value={recoverCode}
                          onChange={(e) => setRecoverCode(e.target.value.toUpperCase())}
                          placeholder="Es. RST-A1B2C3"
                          className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm font-mono-num uppercase text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        L&apos;amministratore può generarlo in 1 clic da <strong>Gruppo → Impostazioni → Membri Registrati</strong> (valido 24h).
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {recoverLookup?.found && recoverLookup.has_security_question && recoverLookup.question ? (
                        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
                          <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-bold mb-0.5">
                            La tua domanda di recupero
                          </div>
                          <div className="font-semibold text-white">{recoverLookup.question}</div>
                        </div>
                      ) : (
                        <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 text-xs text-slate-400">
                          Inserisci il tuo nome utente sopra e clicca <strong>Verifica</strong> per visualizzare la tua domanda di recupero. Se non l&apos;hai mai impostata, usa <strong>Codice Admin</strong>.
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Risposta alla domanda di recupero *
                        </label>
                        <input
                          type="text"
                          required
                          value={recoverAnswer}
                          onChange={(e) => setRecoverAnswer(e.target.value)}
                          placeholder="Inserisci la tua risposta segreta"
                          className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Nuova password *
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                        <input
                          type="password"
                          required
                          minLength={6}
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Minimo 6 caratteri"
                          className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Conferma password *
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                        <input
                          type="password"
                          required
                          minLength={6}
                          autoComplete="new-password"
                          value={confirmNewPassword}
                          onChange={(e) => setConfirmNewPassword(e.target.value)}
                          placeholder="Ripeti la password"
                          className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {infoMsg && (
                <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/35 text-sky-200 text-xs flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                  <span>{infoMsg}</span>
                </div>
              )}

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
                  : mode === 'recover'
                  ? 'Reimposta Password ed Entra'
                  : isFirstSetup
                  ? 'Crea account Amministratore'
                  : 'Crea account nel gruppo'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <p className="mt-5 pt-4 border-t border-slate-800 text-[11px] text-slate-500 text-center">
              Accesso rapido con solo nome utente e password • Recupero tramite domanda segreta o codice dell&apos;Admin.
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
