import React, { useEffect, useState } from 'react';
import {
  Trophy,
  BarChart3,
  Activity,
  FlaskConical,
  ClipboardList,
  Users,
  Bot,
  Bell,
  LogOut,
  ShieldCheck,
  CheckCheck,
  Menu,
  X,
  Settings,
  Sun,
  Moon,
  BookOpen,
  FileDown,
} from 'lucide-react';
import { apiFetch, getToken, setToken } from './api';
import { applyTheme, AppTheme, getSavedTheme } from './theme';
import { NotificationItem, User } from './types';
import { AuthView } from './components/AuthView';
import { MatchesView } from './components/MatchesView';
import { MovementsView } from './components/MovementsView';
import { BacktestView } from './components/BacktestView';
import { QuickBetPrefill, RegisterView } from './components/RegisterView';
import { GroupView } from './components/GroupView';
import { AiAssistantView } from './components/AiAssistantView';
import { WelcomeMascotOverlay } from './components/WelcomeMascotOverlay';

type TabId = 'matches' | 'movements' | 'backtest' | 'register' | 'group' | 'ai';

const MANUAL_PDF_URL = `${import.meta.env.BASE_URL}Manuale_Calcio_Lab.pdf`;

const NAV_ITEMS: { id: TabId; label: string; icon: React.ComponentType<any> }[] = [
  { id: 'matches', label: 'Partite & Quote', icon: BarChart3 },
  { id: 'movements', label: 'Movimenti Quote', icon: Activity },
  { id: 'backtest', label: 'Backtest Poisson', icon: FlaskConical },
  { id: 'register', label: 'Registro & CLV', icon: ClipboardList },
  { id: 'group', label: 'Gruppo & Bacheca', icon: Users },
  { id: 'ai', label: 'Assistente AI', icon: Bot },
];

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('matches');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Notifiche in-app & push
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [pushPermission, setPushPermission] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'non supportato'
  );

  // Prefill rapido da scheda partita -> registro personale
  const [quickPrefill, setQuickPrefill] = useState<QuickBetPrefill | null>(null);
  const [openSettingsCounter, setOpenSettingsCounter] = useState(0);
  const [theme, setTheme] = useState<AppTheme>(() => getSavedTheme());
  const [showWelcomeMascot, setShowWelcomeMascot] = useState(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  useEffect(() => {
    const onExpired = () => {
      setUser(null);
    };
    window.addEventListener('calciolab:auth-expired', onExpired);
    return () => window.removeEventListener('calciolab:auth-expired', onExpired);
  }, []);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    apiFetch<User>('/api/auth/me')
      .then((u) => setUser(u))
      .catch(() => setToken(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  const loadNotifications = async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ unread_count: number; notifications: NotificationItem[] }>(
        '/api/group/notifications'
      );
      setNotifications(res.notifications);
      setUnreadCount(res.unread_count);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!user) return;
    loadNotifications();
    const timer = setInterval(loadNotifications, 60_000);
    return () => clearInterval(timer);
  }, [user]);

  const handleMarkAllRead = async () => {
    await apiFetch('/api/group/notifications/read-all', { method: 'POST' });
    await loadNotifications();
  };

  const handleEnablePush = async () => {
    if (typeof Notification === 'undefined') {
      alert('Il tuo browser non supporta le notifiche push.');
      return;
    }
    const perm = await Notification.requestPermission();
    setPushPermission(perm);
    if (perm === 'granted') {
      new Notification('Calcio Lab — Notifiche Attive', {
        body: 'Riceverai avvisi quando il modello Poisson rileva nuove Value Bet.',
      });
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setShowWelcomeMascot(false);
    setActiveTab('matches');
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-sm text-slate-400">
        Avvio di Calcio Lab...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        onAuthSuccess={(u) => {
          setUser(u);
          setShowWelcomeMascot(true);
        }}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-slate-950/90 backdrop-blur border-b border-slate-800/90">
        <div className="max-w-7xl mx-auto px-4 h-15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileNavOpen(!mobileNavOpen)}
              className="lg:hidden p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-300"
            >
              {mobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
            <div
              onClick={() => setActiveTab('matches')}
              className="cursor-pointer flex items-center gap-2.5"
            >
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow">
                <Trophy className="w-4 h-4 text-white" />
              </div>
              <div>
                <div className="font-extrabold text-base tracking-tight leading-none text-white">
                  Calcio <span className="text-emerald-400">Lab</span>
                </div>
                <div className="text-[10px] text-slate-500 hidden sm:block">
                  Analisi, Registro & Classifica • Bookmaker ADM
                </div>
              </div>
            </div>
          </div>

          {/* Nav desktop */}
          <nav className="hidden lg:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition ${
                    active
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Azioni utente + Notifiche */}
          <div className="flex items-center gap-2 relative">
            <a
              href={MANUAL_PDF_URL}
              download="Manuale_Calcio_Lab.pdf"
              title="Scarica il Manuale d'Uso (PDF)"
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-sky-300 transition inline-flex items-center gap-1.5"
            >
              <BookOpen className="w-4 h-4" />
              <span className="hidden xl:inline text-xs font-semibold">Manuale</span>
            </a>

            <button
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Passa al tema chiaro' : 'Passa al tema scuro'}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-amber-400 transition"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              onClick={() => {
                setActiveTab('group');
                setOpenSettingsCounter((c) => c + 1);
              }}
              title="Impostazioni & API Key"
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-emerald-300 transition"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              onClick={() => setNotifOpen(!notifOpen)}
              className="relative p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 transition"
              title="Notifiche Value Bet"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-emerald-500 text-[10px] font-bold text-slate-950 flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-3 z-50 space-y-2">
                <div className="flex items-center justify-between px-1 pb-1 border-b border-slate-800">
                  <span className="text-xs font-bold text-white">Notifiche & Value Bet</span>
                  <button
                    onClick={handleMarkAllRead}
                    className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Segna lette
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto space-y-1.5">
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-6">Nessuna notifica.</p>
                  ) : (
                    notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`p-2.5 rounded-xl text-xs border ${
                          n.is_read
                            ? 'bg-slate-950/40 border-slate-800/70 text-slate-400'
                            : 'bg-emerald-500/10 border-emerald-500/30 text-slate-200'
                        }`}
                      >
                        <div className="font-semibold text-white">{n.title}</div>
                        <p className="text-[11px] mt-0.5 leading-relaxed">{n.message}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="hidden sm:flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold text-white"
                style={{ backgroundColor: user.avatar_color }}
              >
                {user.username.slice(0, 1).toUpperCase()}
              </span>
              <span className="text-xs font-semibold text-slate-200 max-w-[110px] truncate">
                {user.username}
              </span>
            </div>

            <button
              onClick={handleLogout}
              title="Esci"
              className="p-2 rounded-xl bg-slate-900 hover:bg-rose-500/20 border border-slate-800 text-slate-400 hover:text-rose-300 transition"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Nav mobile */}
        {mobileNavOpen && (
          <div className="lg:hidden border-t border-slate-800 bg-slate-950 px-4 py-3 grid grid-cols-2 gap-2">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold ${
                    activeTab === item.id
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-slate-900 text-slate-400'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </button>
              );
            })}
            <a
              href={MANUAL_PDF_URL}
              download="Manuale_Calcio_Lab.pdf"
              onClick={() => setMobileNavOpen(false)}
              className="col-span-2 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-sky-500/15 border border-sky-500/35 text-sky-200 hover:bg-sky-500/25 transition"
            >
              <FileDown className="w-4 h-4" />
              Scarica Manuale d&apos;Uso (PDF)
            </a>
          </div>
        )}
      </header>

      {/* Banner disclaimer legale permanente */}
      <div className="bg-slate-900/70 border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 py-1.5 flex items-center justify-center gap-2 text-[11px] text-slate-400 text-center">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            <strong>Calcio Lab</strong> non accetta, gestisce o trasferisce denaro e non piazza scommesse:
            è uno strumento privato di analisi statistica, registro manuale e classifica tra amici su bookmaker con licenza ADM (18+).
          </span>
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6">
        {activeTab === 'matches' && (
          <MatchesView
            onQuickRegister={(prefill) => {
              setQuickPrefill(prefill);
              setActiveTab('register');
            }}
          />
        )}
        {activeTab === 'movements' && <MovementsView />}
        {activeTab === 'backtest' && <BacktestView />}
        {activeTab === 'register' && (
          <RegisterView
            prefill={quickPrefill}
            onPrefillConsumed={() => setQuickPrefill(null)}
          />
        )}
        {activeTab === 'group' && (
          <GroupView
            currentUser={user}
            onUserUpdated={setUser}
            onEnablePush={handleEnablePush}
            pushPermission={pushPermission}
            openSettingsCounter={openSettingsCounter}
            theme={theme}
            onChangeTheme={setTheme}
          />
        )}
        {activeTab === 'ai' && (
          <AiAssistantView
            currentUser={user}
            onQuickRegister={(prefill) => {
              setQuickPrefill(prefill);
              setActiveTab('register');
            }}
            onOpenRegister={() => setActiveTab('register')}
          />
        )}
      </main>
      {showWelcomeMascot && (
        <WelcomeMascotOverlay
          username={user.username}
          onClose={() => setShowWelcomeMascot(false)}
        />
      )}
    </div>
  );
}
