import React, { useEffect, useRef, useState } from 'react';
import {
  Trophy,
  MessageSquare,
  Send,
  ShieldCheck,
  KeyRound,
  Copy,
  Bell,
  Plus,
  Flame,
  Check,
  Sparkles,
  Trash2,
  Database,
  Download,
  Upload,
  Sun,
  Moon,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Users,
  ExternalLink,
  Lock,
  HelpCircle,
} from 'lucide-react';
import { apiFetch } from '../api';
import { AppTheme } from '../theme';
import {
  BoardItem,
  GroupSettings,
  InviteCode,
  LeaderboardEntry,
  PasswordResetCodeInfo,
  User,
} from '../types';
import { PersonalAiKeysCard } from './PersonalAiKeysCard';

const SECURITY_QUESTIONS = [
  'Qual è la tua squadra del cuore?',
  'Qual è il nome del tuo primo animale domestico?',
  'In quale città sei nato?',
  'Qual è il tuo giocatore preferito di sempre?',
  'Qual è il tuo soprannome tra amici?',
];

interface Props {
  currentUser: User;
  onUserUpdated?: (user: User) => void;
  onEnablePush: () => void;
  pushPermission: string;
  openSettingsCounter?: number;
  theme?: AppTheme;
  onChangeTheme?: (t: AppTheme) => void;
}

export const GroupView: React.FC<Props> = ({
  currentUser,
  onUserUpdated,
  onEnablePush,
  pushPermission,
  openSettingsCounter = 0,
  theme = 'dark',
  onChangeTheme,
}) => {
  const [subTab, setSubTab] = useState<'leaderboard' | 'board' | 'settings'>(
    openSettingsCounter > 0 ? 'settings' : 'leaderboard'
  );
  const [period, setPeriod] = useState<'all' | 'month' | 'week'>('all');
  const [sortBy, setSortBy] = useState<'roi' | 'profit' | 'streak' | 'clv'>('roi');
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [board, setBoard] = useState<BoardItem[]>([]);
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const [settings, setSettings] = useState<GroupSettings | null>(null);
  const [commentInputs, setCommentInputs] = useState<Record<number, string>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Gestione Membri (Admin: Reset password & Eliminazione utenti)
  const [generatedResetCodes, setGeneratedResetCodes] = useState<Record<number, PasswordResetCodeInfo>>({});
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<number | null>(null);
  const [busyMemberId, setBusyMemberId] = useState<number | null>(null);
  const [memberActionMsg, setMemberActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Sicurezza Account personale (Cambio password & Domanda di recupero)
  const [curPwdForChange, setCurPwdForChange] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [pwdChangeMsg, setPwdChangeMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingPwd, setSavingPwd] = useState(false);

  const [curPwdForSecQ, setCurPwdForSecQ] = useState('');
  const [secQChoice, setSecQChoice] = useState(SECURITY_QUESTIONS[0]);
  const [secQCustom, setSecQCustom] = useState('');
  const [secAnswer, setSecAnswer] = useState('');
  const [secQMsg, setSecQMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingSecQ, setSavingSecQ] = useState(false);

  // Telegram & Settings form
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgEnabled, setTgEnabled] = useState(false);
  const [minEdge, setMinEdge] = useState(4.0);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);

  // API Keys form (AI & Dati Live)
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-2.5-flash');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [openrouterModel, setOpenrouterModel] = useState('openrouter/free');
  const [openaiKey, setOpenaiKey] = useState('');
  const [openaiModel, setOpenaiModel] = useState('gpt-4o-mini');
  const [deepseekKey, setDeepseekKey] = useState('');
  const [deepseekModel, setDeepseekModel] = useState('deepseek-chat');
  const [aiProviderPref, setAiProviderPref] = useState<'auto' | 'gemini' | 'openrouter' | 'deepseek' | 'openai'>('auto');
  const [aiDailyLimit, setAiDailyLimit] = useState(50);
  const [oddsKey, setOddsKey] = useState('');
  const [oddsKey2, setOddsKey2] = useState('');
  const [oddsKey3, setOddsKey3] = useState('');
  const [oddsKey4, setOddsKey4] = useState('');
  const [fdKey, setFdKey] = useState('');
  const [apifKey, setApifKey] = useState('');
  const [apiKeysMsg, setApiKeysMsg] = useState<string | null>(null);
  const [savingApiKeys, setSavingApiKeys] = useState(false);
  const [testingKeys, setTestingKeys] = useState(false);
  const [keyChecks, setKeyChecks] = useState<
    Record<string, { status: 'ok' | 'error' | 'warning' | 'missing'; ok: boolean; message: string }>
  >({});
  const keyBackupInputRef = useRef<HTMLInputElement | null>(null);

  const loadLeaderboard = async () => {
    const res = await apiFetch<{ leaderboard: LeaderboardEntry[] }>(
      `/api/group/leaderboard?period=${period}&sort_by=${sortBy}`
    );
    setLeaderboard(res.leaderboard);
  };

  const loadBoard = async () => {
    const res = await apiFetch<{ items: BoardItem[] }>('/api/group/board');
    setBoard(res.items);
  };

  const loadInvitesAndSettings = async () => {
    const [invRes, setRes, memRes] = await Promise.all([
      apiFetch<InviteCode[]>('/api/auth/invites'),
      apiFetch<GroupSettings>('/api/group/settings'),
      apiFetch<User[]>('/api/auth/members').catch(() => [] as User[]),
    ]);
    setInvites(invRes);
    setMembers(memRes);
    setSettings(setRes);
    setTgEnabled(setRes.telegram_enabled);
    setTgChatId(setRes.telegram_chat_id || '');
    setMinEdge(setRes.value_bet_min_edge_pct);
    setGeminiModel(setRes.gemini_model || 'gemini-2.5-flash');
    setOpenrouterModel(setRes.openrouter_model || 'openrouter/free');
    setOpenaiModel(setRes.openai_model || 'gpt-4o-mini');
    setDeepseekModel(setRes.deepseek_model || 'deepseek-chat');
    setAiProviderPref(setRes.ai_provider_preference || 'auto');
    setAiDailyLimit(setRes.ai_daily_limit || 50);
  };

  useEffect(() => {
    if (openSettingsCounter > 0) {
      setSubTab('settings');
    }
  }, [openSettingsCounter]);

  useEffect(() => {
    loadLeaderboard();
  }, [period, sortBy]);

  useEffect(() => {
    loadBoard();
    loadInvitesAndSettings();
  }, []);

  const handleToggleReaction = async (betId: number, emoji: string) => {
    await apiFetch(`/api/group/board/${betId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    });
    await loadBoard();
  };

  const handleAddComment = async (betId: number) => {
    const content = (commentInputs[betId] || '').trim();
    if (!content) return;
    await apiFetch(`/api/group/board/${betId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    });
    setCommentInputs((prev) => ({ ...prev, [betId]: '' }));
    await loadBoard();
  };

  const handleCreateInvite = async () => {
    try {
      await apiFetch('/api/auth/invites', {
        method: 'POST',
        body: JSON.stringify({ max_uses: 5, expires_days: 30 }),
      });
      await loadInvitesAndSettings();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleGenerateResetCode = async (member: User) => {
    setMemberActionMsg(null);
    setBusyMemberId(member.id);
    try {
      const res = await apiFetch<PasswordResetCodeInfo>(`/api/auth/members/${member.id}/reset-code`, {
        method: 'POST',
      });
      setGeneratedResetCodes((prev) => ({ ...prev, [member.id]: res }));
      setMemberActionMsg({
        type: 'ok',
        text: `Codice di reset generato per ${member.username}: ${res.code} (valido 24 ore, monouso). Invialo all'utente per reimpostare la password dalla schermata di login.`,
      });
    } catch (err: any) {
      setMemberActionMsg({
        type: 'err',
        text: err.message || 'Errore nella generazione del codice di reset.',
      });
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleDeleteMember = async (member: User) => {
    setMemberActionMsg(null);
    setBusyMemberId(member.id);
    try {
      await apiFetch(`/api/auth/members/${member.id}`, { method: 'DELETE' });
      setConfirmDeleteUserId(null);
      setGeneratedResetCodes((prev) => {
        const next = { ...prev };
        delete next[member.id];
        return next;
      });
      setMemberActionMsg({
        type: 'ok',
        text: `Utente "${member.username}" eliminato definitivamente insieme alle sue giocate e commenti.`,
      });
      await Promise.all([loadInvitesAndSettings(), loadLeaderboard(), loadBoard()]);
    } catch (err: any) {
      setMemberActionMsg({
        type: 'err',
        text: err.message || "Errore durante l'eliminazione dell'utente.",
      });
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdChangeMsg(null);
    if (newPwd.length < 6) {
      setPwdChangeMsg({ type: 'err', text: 'La nuova password deve contenere almeno 6 caratteri.' });
      return;
    }
    if (newPwd !== confirmNewPwd) {
      setPwdChangeMsg({ type: 'err', text: 'Le due nuove password non coincidono.' });
      return;
    }
    setSavingPwd(true);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: curPwdForChange,
          new_password: newPwd,
        }),
      });
      setCurPwdForChange('');
      setNewPwd('');
      setConfirmNewPwd('');
      setPwdChangeMsg({ type: 'ok', text: 'Password aggiornata con successo.' });
    } catch (err: any) {
      setPwdChangeMsg({ type: 'err', text: err.message || 'Errore durante il cambio password.' });
    } finally {
      setSavingPwd(false);
    }
  };

  const handleSaveSecurityQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecQMsg(null);
    const chosenQ = secQChoice === '__custom__' ? secQCustom.trim() : secQChoice.trim();
    if (chosenQ.length < 3) {
      setSecQMsg({ type: 'err', text: 'Inserisci una domanda valida (almeno 3 caratteri).' });
      return;
    }
    if (secAnswer.trim().length < 2) {
      setSecQMsg({ type: 'err', text: 'Inserisci una risposta di almeno 2 caratteri.' });
      return;
    }
    setSavingSecQ(true);
    try {
      const updatedUser = await apiFetch<User>('/api/auth/security-question', {
        method: 'PUT',
        body: JSON.stringify({
          current_password: curPwdForSecQ,
          security_question: chosenQ,
          security_answer: secAnswer.trim(),
        }),
      });
      setCurPwdForSecQ('');
      setSecAnswer('');
      setSecQMsg({
        type: 'ok',
        text: 'Domanda di recupero salvata! Ora puoi reimpostare la password in autonomia se la dimentichi.',
      });
      onUserUpdated?.(updatedUser);
      await loadInvitesAndSettings();
    } catch (err: any) {
      setSecQMsg({ type: 'err', text: err.message || 'Errore nel salvataggio della domanda di recupero.' });
    } finally {
      setSavingSecQ(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    try {
      const body: any = {
        value_bet_min_edge_pct: minEdge,
        telegram_enabled: tgEnabled,
        telegram_chat_id: tgChatId,
      };
      if (tgToken.trim()) body.telegram_bot_token = tgToken.trim();
      await apiFetch('/api/group/settings', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setTgToken('');
      setSettingsMsg('Impostazioni gruppo salvate con successo.');
      await loadInvitesAndSettings();
    } catch (err: any) {
      setSettingsMsg(err.message);
    }
  };

  const handleTestTelegram = async () => {
    setSettingsMsg(null);
    const res = await apiFetch<any>('/api/group/telegram/test', { method: 'POST' });
    setSettingsMsg(
      res.sent
        ? 'Messaggio di test inviato su Telegram!'
        : `Invio Telegram non riuscito: ${res.reason}`
    );
  };

  const savePendingApiKeys = async () => {
    const cleanOrModel = openrouterModel.trim() || 'openrouter/free';
    if (cleanOrModel.toLowerCase() !== 'openrouter/free' && !cleanOrModel.toLowerCase().endsWith(':free')) {
      throw new Error(
        "OpenRouter è limitato ai soli modelli gratuiti: usa 'openrouter/free' oppure un modello che termina con ':free'."
      );
    }
    const body: Record<string, any> = {
      gemini_model: geminiModel.trim() || 'gemini-2.5-flash',
      openrouter_model: cleanOrModel,
      openai_model: openaiModel.trim() || 'gpt-4o-mini',
      deepseek_model: deepseekModel.trim() || 'deepseek-chat',
      ai_provider_preference: aiProviderPref,
      ai_daily_limit: Math.max(1, Number(aiDailyLimit) || 50),
    };
    if (geminiKey.trim()) body.gemini_api_key = geminiKey.trim();
    if (openrouterKey.trim()) body.openrouter_api_key = openrouterKey.trim();
    if (openaiKey.trim()) body.openai_api_key = openaiKey.trim();
    if (deepseekKey.trim()) body.deepseek_api_key = deepseekKey.trim();
    if (oddsKey.trim()) body.the_odds_api_key = oddsKey.trim();
    if (oddsKey2.trim()) body.the_odds_api_key_2 = oddsKey2.trim();
    if (oddsKey3.trim()) body.the_odds_api_key_3 = oddsKey3.trim();
    if (oddsKey4.trim()) body.the_odds_api_key_4 = oddsKey4.trim();
    if (fdKey.trim()) body.football_data_api_key = fdKey.trim();
    if (apifKey.trim()) body.api_football_key = apifKey.trim();

    await apiFetch('/api/group/settings', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    setGeminiKey('');
    setOpenrouterKey('');
    setOpenaiKey('');
    setDeepseekKey('');
    setOddsKey('');
    setOddsKey2('');
    setOddsKey3('');
    setOddsKey4('');
    setFdKey('');
    setApifKey('');
  };

  const runVerifyApiKeys = async () => {
    setTestingKeys(true);
    try {
      const res = await apiFetch<{
        checked_at: string;
        results: Record<string, { status: 'ok' | 'error' | 'warning' | 'missing'; ok: boolean; message: string }>;
      }>('/api/group/settings/test-keys', { method: 'POST' });
      setKeyChecks(res.results || {});
      const configured = Object.values(res.results || {}).filter((r) => r.status !== 'missing');
      const okCount = configured.filter((r) => r.ok).length;
      const anyOddsOk = ['the_odds_api', 'the_odds_api_2', 'the_odds_api_3', 'the_odds_api_4'].some(
        (k) => res.results?.[k]?.ok
      );
      let syncNote = '';
      if (anyOddsOk) {
        try {
          const syncRes = await apiFetch<any>('/api/matches/sync?force=true', { method: 'POST' });
          const upd = syncRes?.odds?.matches_updated ?? 0;
          if (upd > 0) {
            syncNote = ` • Scaricate ${upd} partite reali (partite Demo sostituite).`;
          }
        } catch {
          // ignora eventuali errori di sync secondari
        }
      }
      await loadInvitesAndSettings();
      if (!configured.length) {
        setApiKeysMsg('Nessuna chiave API inserita da verificare.');
      } else if (okCount === configured.length) {
        setApiKeysMsg(`Verifica completata: tutte le ${okCount} chiavi configurate sono valide e funzionanti!${syncNote}`);
      } else {
        setApiKeysMsg(
          `Verifica completata: ${okCount}/${configured.length} chiavi valide. Controlla i dettagli accanto a ciascuna chiave.${syncNote}`
        );
      }
    } catch (err: any) {
      setApiKeysMsg(err.message || 'Errore durante la verifica delle chiavi API.');
    } finally {
      setTestingKeys(false);
    }
  };

  const handleTestApiKeysClick = async () => {
    setApiKeysMsg(null);
    if (
      geminiKey.trim() ||
      openrouterKey.trim() ||
      openaiKey.trim() ||
      deepseekKey.trim() ||
      oddsKey.trim() ||
      oddsKey2.trim() ||
      oddsKey3.trim() ||
      oddsKey4.trim() ||
      fdKey.trim() ||
      apifKey.trim()
    ) {
      setSavingApiKeys(true);
      try {
        await savePendingApiKeys();
        await loadInvitesAndSettings();
      } catch (err: any) {
        setApiKeysMsg(err.message || 'Errore nel salvataggio prima della verifica.');
        setSavingApiKeys(false);
        return;
      } finally {
        setSavingApiKeys(false);
      }
    }
    await runVerifyApiKeys();
  };

  const handleSaveApiKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiKeysMsg(null);
    setSavingApiKeys(true);
    try {
      await savePendingApiKeys();
      await loadInvitesAndSettings();
    } catch (err: any) {
      setApiKeysMsg(err.message || 'Errore nel salvataggio delle chiavi API.');
      setSavingApiKeys(false);
      return;
    } finally {
      setSavingApiKeys(false);
    }
    await runVerifyApiKeys();
  };

  const handleDownloadKeyBackup = async () => {
    setApiKeysMsg(null);
    setSavingApiKeys(true);
    try {
      // Se ci sono chiavi appena digitate nel form, le salva prima di esportare
      if (
        geminiKey.trim() ||
        openrouterKey.trim() ||
        openaiKey.trim() ||
        deepseekKey.trim() ||
        oddsKey.trim() ||
        oddsKey2.trim() ||
        oddsKey3.trim() ||
        oddsKey4.trim() ||
        fdKey.trim() ||
        apifKey.trim()
      ) {
        await savePendingApiKeys();
        await loadInvitesAndSettings();
      }
      const backup = await apiFetch<Record<string, any>>('/api/group/settings/keybackup');
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'keybackup.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setApiKeysMsg('File keybackup.json salvato con successo! Conservalo al sicuro (non caricarlo online).');
    } catch (err: any) {
      setApiKeysMsg(err.message || 'Errore durante l’esportazione di keybackup.json.');
    } finally {
      setSavingApiKeys(false);
    }
  };

  const handleImportKeyBackup = async (file: File) => {
    setApiKeysMsg(null);
    setSavingApiKeys(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const src = parsed?.keys && typeof parsed.keys === 'object' ? parsed.keys : parsed;
      if (!src || typeof src !== 'object') {
        throw new Error('Formato file keybackup.json non valido.');
      }
      const allowedFields = [
        'gemini_api_key',
        'gemini_model',
        'openrouter_api_key',
        'openrouter_model',
        'openai_api_key',
        'openai_model',
        'deepseek_api_key',
        'deepseek_model',
        'ai_provider_preference',
        'the_odds_api_key',
        'the_odds_api_key_2',
        'the_odds_api_key_3',
        'the_odds_api_key_4',
        'football_data_api_key',
        'api_football_key',
        'ai_daily_limit',
        'telegram_bot_token',
        'telegram_chat_id',
      ];
      const payload: Record<string, any> = {};
      for (const k of allowedFields) {
        if (src[k] !== undefined && src[k] !== null) {
          payload[k] = src[k];
        }
      }
      if (!Object.keys(payload).length) {
        throw new Error('Nessuna chiave API valida trovata nel file selezionato.');
      }
      await apiFetch('/api/group/settings', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      await loadInvitesAndSettings();
      await runVerifyApiKeys();
    } catch (err: any) {
      setApiKeysMsg(err.message || 'Impossibile leggere il file keybackup.json.');
    } finally {
      setSavingApiKeys(false);
      if (keyBackupInputRef.current) keyBackupInputRef.current.value = '';
    }
  };

  const handleClearApiKey = async (
    field:
      | 'gemini_api_key'
      | 'openrouter_api_key'
      | 'openai_api_key'
      | 'deepseek_api_key'
      | 'the_odds_api_key'
      | 'the_odds_api_key_2'
      | 'the_odds_api_key_3'
      | 'the_odds_api_key_4'
      | 'football_data_api_key'
      | 'api_football_key',
    label: string
  ) => {
    setApiKeysMsg(null);
    try {
      await apiFetch('/api/group/settings', {
        method: 'PATCH',
        body: JSON.stringify({ [field]: '' }),
      });
      setApiKeysMsg(`${label} rimossa.`);
      await loadInvitesAndSettings();
    } catch (err: any) {
      setApiKeysMsg(err.message || 'Errore nella rimozione.');
    }
  };

  const renderKeyCheckBadge = (keyId: string) => {
    const info = keyChecks[keyId];
    if (!info || info.status === 'missing') return null;
    if (info.status === 'ok') {
      return (
        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-semibold text-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{info.message}</span>
        </div>
      );
    }
    if (info.status === 'warning') {
      return (
        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[11px] font-semibold text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{info.message}</span>
        </div>
      );
    }
    return (
      <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] font-semibold text-rose-300">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{info.message}</span>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/80 border border-slate-800 rounded-2xl p-3">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'leaderboard', label: 'Classifica Gruppo', icon: Trophy },
            { id: 'board', label: `Bacheca Pre-Match (${board.length})`, icon: MessageSquare },
            { id: 'settings', label: 'Impostazioni & API Key', icon: KeyRound },
          ].map((t) => {
            const Icon = t.icon;
            const renderKeyCheckBadge = (keyId: string) => {
    const info = keyChecks[keyId];
    if (!info || info.status === 'missing') return null;
    if (info.status === 'ok') {
      return (
        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-semibold text-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{info.message}</span>
        </div>
      );
    }
    if (info.status === 'warning') {
      return (
        <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[11px] font-semibold text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{info.message}</span>
        </div>
      );
    }
    return (
      <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] font-semibold text-rose-300">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{info.message}</span>
      </div>
    );
  };

  return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id as any)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition ${
                  subTab === t.id
                    ? 'bg-emerald-600 text-white shadow'
                    : 'bg-slate-950/70 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: CLASSIFICA */}
      {subTab === 'leaderboard' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1.5">
              {[
                { k: 'all', l: 'Tutta la stagione' },
                { k: 'month', l: 'Ultimi 30 giorni' },
                { k: 'week', l: 'Ultimi 7 giorni' },
              ].map((p) => (
                <button
                  key={p.k}
                  onClick={() => setPeriod(p.k as any)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium border ${
                    period === p.k
                      ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                      : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`}
                >
                  {p.l}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>Ordina per:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-white"
              >
                <option value="roi">ROI %</option>
                <option value="profit">Profitto Netto</option>
                <option value="streak">Serie di Vincite</option>
                <option value="clv">CLV Medio %</option>
              </select>
            </div>
          </div>

          {/* Podio top 3 */}
          <div className="grid md:grid-cols-3 gap-4">
            {leaderboard.slice(0, 3).map((m, idx) => (
              <div
                key={m.user_id}
                className={`rounded-2xl p-4 border ${
                  idx === 0
                    ? 'bg-gradient-to-b from-amber-500/15 to-slate-900 border-amber-500/40'
                    : 'bg-slate-900/80 border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2.5">
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center text-white font-bold text-sm"
                      style={{ backgroundColor: m.avatar_color }}
                    >
                      {m.username.slice(0, 1).toUpperCase()}
                    </div>
                    <div>
                      <div className="font-bold text-white text-sm">{m.username}</div>
                      <div className="text-[11px] text-slate-400">{m.favorite_bookmaker}</div>
                    </div>
                  </div>
                  <span className="text-lg font-extrabold font-mono-num text-amber-300">
                    #{m.rank}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center bg-slate-950/60 rounded-xl p-2.5">
                  <div>
                    <div className="text-[10px] text-slate-500">ROI</div>
                    <div className={`font-mono-num text-xs font-bold ${m.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.roi_pct >= 0 ? '+' : ''}
                      {m.roi_pct.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Profitto</div>
                    <div className={`font-mono-num text-xs font-bold ${m.total_profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.total_profit >= 0 ? '+' : ''}
                      {m.total_profit.toFixed(1)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Serie</div>
                    <div className="font-mono-num text-xs font-bold text-amber-300">
                      {m.current_win_streak} 🔥
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Tabella completa */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800 text-left">
                  <th className="py-2">#</th>
                  <th className="py-2">Membro</th>
                  <th className="py-2 text-right">Giocate</th>
                  <th className="py-2 text-right">Win Rate</th>
                  <th className="py-2 text-right">ROI %</th>
                  <th className="py-2 text-right">Profitto</th>
                  <th className="py-2 text-right">Serie (Best)</th>
                  <th className="py-2 text-right">CLV Medio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {leaderboard.map((m) => (
                  <tr
                    key={m.user_id}
                    className={m.user_id === currentUser.id ? 'bg-emerald-500/5' : ''}
                  >
                    <td className="py-3 font-bold text-slate-300">#{m.rank}</td>
                    <td className="py-3 font-sans">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-bold text-white"
                          style={{ backgroundColor: m.avatar_color }}
                        >
                          {m.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="font-semibold text-white">{m.username}</span>
                      </div>
                    </td>
                    <td className="py-3 text-right text-slate-300">
                      {m.wins}V / {m.losses}P
                    </td>
                    <td className="py-3 text-right text-slate-300">{m.win_rate_pct.toFixed(1)}%</td>
                    <td className={`py-3 text-right font-bold ${m.roi_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.roi_pct >= 0 ? '+' : ''}
                      {m.roi_pct.toFixed(2)}%
                    </td>
                    <td className={`py-3 text-right font-bold ${m.total_profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.total_profit >= 0 ? '+' : ''}
                      {m.total_profit.toFixed(2)}
                    </td>
                    <td className="py-3 text-right text-amber-300">
                      {m.current_win_streak} <span className="text-slate-500">({m.best_win_streak})</span>
                    </td>
                    <td
                      className={`py-3 text-right ${
                        m.avg_clv_pct == null
                          ? 'text-slate-500'
                          : m.avg_clv_pct >= 0
                          ? 'text-emerald-300'
                          : 'text-rose-300'
                      }`}
                    >
                      {m.avg_clv_pct != null
                        ? `${m.avg_clv_pct >= 0 ? '+' : ''}${m.avg_clv_pct.toFixed(2)}%`
                        : 'n/d'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: BACHECA PRE-MATCH */}
      {subTab === 'board' && (
        <div className="space-y-4">
          <div className="px-4 py-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
            In bacheca compaiono solo giocate condivise <strong>prima del calcio d&apos;inizio</strong> dal Registro Personale: trasparenza totale nel gruppo!
          </div>

          {board.length === 0 ? (
            <div className="text-center py-12 bg-slate-900/60 border border-slate-800 rounded-2xl text-sm text-slate-400">
              Nessuna giocata condivisa al momento. Condividine una dal Registro Personale prima del calcio d&apos;inizio!
            </div>
          ) : (
            <div className="grid lg:grid-cols-2 gap-4">
              {board.map((item) => (
                <div
                  key={item.id}
                  className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white"
                          style={{ backgroundColor: item.author.avatar_color }}
                        >
                          {item.author.username.slice(0, 1).toUpperCase()}
                        </div>
                        <div>
                          <div className="text-xs font-bold text-white">{item.author.username}</div>
                          <div className="text-[10px] text-slate-400">
                            Condivisa il {new Date(item.shared_at).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                          </div>
                        </div>
                      </div>

                      {item.is_prematch_verified && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                          <ShieldCheck className="w-3 h-3" />
                          Pre-match verificata
                        </span>
                      )}
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="text-emerald-400 font-semibold">{item.league_name}</span>
                        <span>{item.bookmaker}</span>
                      </div>
                      <div className="text-sm font-bold text-white">{item.match_label}</div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-slate-200 font-medium">
                          {item.market}: <strong className="text-emerald-300">{item.selection}</strong>
                        </span>
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 font-mono-num font-bold">
                          @{item.odds.toFixed(2)}
                        </span>
                        <span className="text-slate-400 font-mono-num">Stake: {item.stake}</span>
                      </div>
                      {item.notes && (
                        <p className="text-xs text-slate-300 italic pt-1 border-t border-slate-800/70">
                          &ldquo;{item.notes}&rdquo;
                        </p>
                      )}
                    </div>

                    {/* Reazioni emoji */}
                    <div className="flex flex-wrap gap-1.5">
                      {item.reactions.map((rx) => (
                        <button
                          key={rx.emoji}
                          onClick={() => handleToggleReaction(item.id, rx.emoji)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border transition ${
                            rx.reacted_by_me
                              ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                              : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-600'
                          }`}
                        >
                          <span>{rx.emoji}</span>
                          {rx.count > 0 && <span className="font-mono-num text-[11px]">{rx.count}</span>}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Commenti */}
                  <div className="space-y-2 pt-3 border-t border-slate-800">
                    {item.comments.length > 0 && (
                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {item.comments.map((c) => (
                          <div key={c.id} className="text-xs bg-slate-950/60 rounded-lg px-2.5 py-2">
                            <span className="font-semibold text-emerald-300 mr-1.5">{c.username}:</span>
                            <span className="text-slate-200">{c.content}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={commentInputs[item.id] || ''}
                        onChange={(e) =>
                          setCommentInputs((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        onKeyDown={(e) => e.key === 'Enter' && handleAddComment(item.id)}
                        placeholder="Scrivi un commento..."
                        className="flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        onClick={() => handleAddComment(item.id)}
                        className="p-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IMPOSTAZIONI, API KEY, INVITI & NOTIFICHE */}
      {subTab === 'settings' && (
        <div className="space-y-5">
          {/* Card Aspetto / Tema */}
          {onChangeTheme && (
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  {theme === 'dark' ? (
                    <Moon className="w-4 h-4 text-sky-400" />
                  ) : (
                    <Sun className="w-4 h-4 text-amber-400" />
                  )}
                  Aspetto dell&apos;interfaccia
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Scegli tra tema scuro o tema chiaro (salvato automaticamente nel browser).
                </p>
              </div>
              <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-950 border border-slate-800">
                <button
                  type="button"
                  onClick={() => onChangeTheme('dark')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    theme === 'dark'
                      ? 'bg-emerald-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  Scuro
                </button>
                <button
                  type="button"
                  onClick={() => onChangeTheme('light')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    theme === 'light'
                      ? 'bg-emerald-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                  Chiaro
                </button>
              </div>
            </div>
          )}

          {/* Card Chiavi AI Personali (visibile e modificabile da ogni utente senza toccare gli altri) */}
          <PersonalAiKeysCard />

          {/* Card Chiavi API del Gruppo (AI condivisa di riserva & Dati Live) */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  Chiavi API del Gruppo (AI condivisa di riserva &amp; Dati Live)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Inserisci qui le tue chiavi API senza modificare file <code className="text-slate-300">.env</code>:
                  vengono salvate nel database locale e attivate immediatamente.
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border text-xs font-semibold ${
                  settings?.active_ai_provider
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                AI attiva: {settings?.active_ai_provider ?? 'motore locale'}
              </span>
            </div>

            {!currentUser.is_admin && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                Solo l&apos;amministratore del gruppo può inserire o modificare le chiavi API.
              </div>
            )}

            <form onSubmit={handleSaveApiKeys} className="space-y-4 text-xs">
              {/* Sezione AI */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Assistente AI (Priorità: Gemini → OpenRouter Free → DeepSeek → ChatGPT)
                </div>

                <div className="grid lg:grid-cols-2 gap-3">
                  {/* 1. Gemini */}
                  <div className="space-y-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <label className="font-semibold text-slate-200 block">1. Google Gemini API Key</label>
                        <a
                          href="https://aistudio.google.com/apikey"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                        >
                          Genera chiave su Google AI Studio
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.gemini_configured && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono-num text-emerald-400">
                            {settings.gemini_api_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('gemini_api_key', 'Gemini API Key')}
                              title="Rimuovi chiave"
                              className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={geminiKey}
                      onChange={(e) => setGeminiKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={
                        settings?.gemini_configured
                          ? 'Incolla una nuova chiave per sostituirla...'
                          : 'AIzaSy...'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
                      <input
                        type="text"
                        value={geminiModel}
                        onChange={(e) => setGeminiModel(e.target.value)}
                        disabled={!currentUser.is_admin}
                        placeholder="gemini-2.5-flash"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
                      />
                    </div>
                    {renderKeyCheckBadge('gemini')}
                  </div>

                  {/* 2. OpenRouter (Solo Free) */}
                  <div className="space-y-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <label className="font-semibold text-slate-200 block">
                          2. OpenRouter API Key (Solo Free)
                        </label>
                        <a
                          href="https://openrouter.ai/settings/keys"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                        >
                          Genera chiave gratuita su OpenRouter
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.openrouter_configured && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono-num text-emerald-400">
                            {settings.openrouter_api_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('openrouter_api_key', 'OpenRouter API Key')}
                              title="Rimuovi chiave"
                              className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={openrouterKey}
                      onChange={(e) => setOpenrouterKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={
                        settings?.openrouter_configured
                          ? 'Incolla una nuova chiave per sostituirla...'
                          : 'sk-or-v1-...'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 shrink-0">Modello free:</span>
                      <input
                        type="text"
                        value={openrouterModel}
                        onChange={(e) => setOpenrouterModel(e.target.value)}
                        disabled={!currentUser.is_admin}
                        placeholder="openrouter/free"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
                      />
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Consente solo <code className="text-emerald-300">openrouter/free</code> o modelli{' '}
                      <code className="text-emerald-300">:free</code> (zero addebiti).
                    </div>
                    {renderKeyCheckBadge('openrouter')}
                  </div>

                  {/* 3. DeepSeek */}
                  <div className="space-y-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <label className="font-semibold text-slate-200 block">3. DeepSeek API Key</label>
                        <a
                          href="https://platform.deepseek.com/api_keys"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                        >
                          Genera chiave su DeepSeek Platform
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.deepseek_configured && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono-num text-emerald-400">
                            {settings.deepseek_api_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('deepseek_api_key', 'DeepSeek API Key')}
                              title="Rimuovi chiave"
                              className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={deepseekKey}
                      onChange={(e) => setDeepseekKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={
                        settings?.deepseek_configured
                          ? 'Incolla una nuova chiave per sostituirla...'
                          : 'sk-...'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
                      <input
                        type="text"
                        value={deepseekModel}
                        onChange={(e) => setDeepseekModel(e.target.value)}
                        disabled={!currentUser.is_admin}
                        placeholder="deepseek-chat"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
                      />
                    </div>
                    {renderKeyCheckBadge('deepseek')}
                  </div>

                  {/* 4. OpenAI / ChatGPT */}
                  <div className="space-y-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <label className="font-semibold text-slate-200 block">4. OpenAI / ChatGPT API Key</label>
                        <a
                          href="https://platform.openai.com/api-keys"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                        >
                          Genera chiave su OpenAI Platform
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.openai_configured && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-mono-num text-emerald-400">
                            {settings.openai_api_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('openai_api_key', 'OpenAI API Key')}
                              title="Rimuovi chiave"
                              className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={openaiKey}
                      onChange={(e) => setOpenaiKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={
                        settings?.openai_configured
                          ? 'Incolla una nuova chiave per sostituirla...'
                          : 'sk-...'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
                      <input
                        type="text"
                        value={openaiModel}
                        onChange={(e) => setOpenaiModel(e.target.value)}
                        disabled={!currentUser.is_admin}
                        placeholder="gpt-4o-mini"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
                      />
                    </div>
                    {renderKeyCheckBadge('openai')}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1">
                  <div className="flex items-center gap-2">
                    <label className="text-slate-400">Provider AI preferito:</label>
                    <select
                      value={aiProviderPref}
                      onChange={(e) => setAiProviderPref(e.target.value as any)}
                      disabled={!currentUser.is_admin}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                    >
                      <option value="auto">Automatico (Gemini → OpenRouter Free → DeepSeek → ChatGPT)</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="openrouter">OpenRouter (Solo Free)</option>
                      <option value="deepseek">DeepSeek</option>
                      <option value="openai">OpenAI / ChatGPT</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-slate-400">Limite giornaliero chiamate AI:</label>
                    <input
                      type="number"
                      min={1}
                      max={5000}
                      value={aiDailyLimit}
                      onChange={(e) => setAiDailyLimit(Number(e.target.value))}
                      disabled={!currentUser.is_admin}
                      className="w-24 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono-num"
                    />
                  </div>
                </div>
              </div>

              {/* Sezione Dati Live */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="text-xs font-bold text-sky-300 flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5" />
                  Dati Live Partite &amp; Quote (opzionali)
                </div>

                {/* The Odds API — fino a 4 chiavi con failover automatico (solo gruppo condiviso / admin) */}
                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800/90 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <label className="text-slate-200 font-semibold block">
                        The Odds API Key — Pool Gruppo (fino a 4 chiavi)
                      </label>
                      <div className="flex flex-wrap items-center gap-2 mt-0.5">
                        <a
                          href="https://the-odds-api.com/#get-access"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 underline underline-offset-2"
                        >
                          Ottieni chiave gratuita
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                        <span className="text-[10px] text-slate-400">
                          • Failover automatico 1 → 2 → 3 → 4 quando i crediti di una chiave si esauriscono (gestito solo dall&apos;admin).
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 border border-slate-700 text-slate-300">
                        {settings?.the_odds_api_configured_count ?? (settings?.the_odds_api_configured ? 1 : 0)}/4 configurate
                      </span>
                      {settings?.the_odds_api_active_slot != null && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
                          Attiva: Chiave #{settings.the_odds_api_active_slot}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid md:grid-cols-2 gap-3">
                    {(
                      [
                        {
                          slot: 1,
                          label: 'Chiave #1 (Principale)',
                          field: 'the_odds_api_key' as const,
                          checkKey: 'the_odds_api',
                          value: oddsKey,
                          setter: setOddsKey,
                          configured: settings?.the_odds_api_key_1_configured ?? Boolean(settings?.the_odds_api_key_masked),
                          masked: settings?.the_odds_api_key_masked || '',
                        },
                        {
                          slot: 2,
                          label: 'Chiave #2 (Backup)',
                          field: 'the_odds_api_key_2' as const,
                          checkKey: 'the_odds_api_2',
                          value: oddsKey2,
                          setter: setOddsKey2,
                          configured: Boolean(settings?.the_odds_api_key_2_configured),
                          masked: settings?.the_odds_api_key_2_masked || '',
                        },
                        {
                          slot: 3,
                          label: 'Chiave #3 (Backup)',
                          field: 'the_odds_api_key_3' as const,
                          checkKey: 'the_odds_api_3',
                          value: oddsKey3,
                          setter: setOddsKey3,
                          configured: Boolean(settings?.the_odds_api_key_3_configured),
                          masked: settings?.the_odds_api_key_3_masked || '',
                        },
                        {
                          slot: 4,
                          label: 'Chiave #4 (Backup)',
                          field: 'the_odds_api_key_4' as const,
                          checkKey: 'the_odds_api_4',
                          value: oddsKey4,
                          setter: setOddsKey4,
                          configured: Boolean(settings?.the_odds_api_key_4_configured),
                          masked: settings?.the_odds_api_key_4_masked || '',
                        },
                      ] as const
                    ).map((item) => {
                      const isActive = item.configured && settings?.the_odds_api_active_slot === item.slot;
                      return (
                        <div key={item.slot} className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800/80">
                          <div className="flex items-center justify-between mb-1.5 gap-2">
                            <div className="flex items-center gap-1.5">
                              <label className="text-slate-300 font-medium text-[11px]">{item.label}</label>
                              {isActive && (
                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-[9px] font-bold uppercase tracking-wide text-emerald-300">
                                  In uso
                                </span>
                              )}
                            </div>
                            {item.configured && (
                              <div className="flex items-center gap-1">
                                <span className="text-[10px] font-mono-num text-emerald-400">{item.masked}</span>
                                {currentUser.is_admin && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleClearApiKey(item.field, `The Odds API ${item.label}`)
                                    }
                                    className="text-slate-400 hover:text-rose-300"
                                    title={`Rimuovi ${item.label}`}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          <input
                            type="password"
                            value={item.value}
                            onChange={(e) => item.setter(e.target.value)}
                            disabled={!currentUser.is_admin}
                            placeholder={
                              item.configured ? '•••••••• (salvata)' : `Inserisci The Odds API Key #${item.slot}`
                            }
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                          />
                          {renderKeyCheckBadge(item.checkKey)}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="grid md:grid-cols-2 gap-3">

                  <div>
                    <div className="flex items-start justify-between mb-1 gap-2">
                      <div>
                        <label className="text-slate-300 font-medium block">Football-Data.org Key</label>
                        <a
                          href="https://www.football-data.org/client/register"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 underline underline-offset-2"
                        >
                          Ottieni chiave gratuita
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.football_data_configured && (
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] font-mono-num text-emerald-400">
                            {settings.football_data_api_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('football_data_api_key', 'Football-Data Key')}
                              className="text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={fdKey}
                      onChange={(e) => setFdKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={settings?.football_data_configured ? '•••••••• (attiva)' : 'Chiave classifiche'}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                    />
                    {renderKeyCheckBadge('football_data')}
                  </div>

                  <div>
                    <div className="flex items-start justify-between mb-1 gap-2">
                      <div>
                        <label className="text-slate-300 font-medium block">API-Football Key</label>
                        <a
                          href="https://dashboard.api-football.com/register"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 underline underline-offset-2"
                        >
                          Ottieni chiave gratuita
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                      {settings?.api_football_configured && (
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] font-mono-num text-emerald-400">
                            {settings.api_football_key_masked}
                          </span>
                          {currentUser.is_admin && (
                            <button
                              type="button"
                              onClick={() => handleClearApiKey('api_football_key', 'API-Football Key')}
                              className="text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={apifKey}
                      onChange={(e) => setApifKey(e.target.value)}
                      disabled={!currentUser.is_admin}
                      placeholder={settings?.api_football_configured ? '•••••••• (attiva)' : 'Alternativa stats'}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                    />
                    {renderKeyCheckBadge('api_football')}
                  </div>
                </div>
              </div>

              {currentUser.is_admin && (
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={savingApiKeys || testingKeys}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold"
                  >
                    {savingApiKeys ? 'Salvataggio...' : testingKeys ? 'Verifica in corso...' : 'Salva e Verifica Chiavi'}
                  </button>

                  <button
                    type="button"
                    disabled={savingApiKeys || testingKeys}
                    onClick={handleTestApiKeysClick}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${testingKeys ? 'animate-spin' : ''}`} />
                    Verifica Chiavi
                  </button>

                  <button
                    type="button"
                    disabled={savingApiKeys || testingKeys}
                    onClick={handleDownloadKeyBackup}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                    Scarica keybackup.json
                  </button>

                  <button
                    type="button"
                    disabled={savingApiKeys}
                    onClick={() => keyBackupInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
                  >
                    <Upload className="w-3.5 h-3.5 text-sky-400" />
                    Ripristina keybackup.json
                  </button>

                  <input
                    ref={keyBackupInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImportKeyBackup(f);
                    }}
                  />

                  {apiKeysMsg && (
                    <div className="w-full p-2.5 rounded-xl bg-slate-950 border border-emerald-500/30 text-emerald-300 text-xs">
                      {apiKeysMsg}
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>

          <div className="grid lg:grid-cols-2 gap-5">
            {/* Sicurezza Account & Recupero Password (per tutti gli utenti) */}
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Lock className="w-4 h-4 text-emerald-400" />
                    Sicurezza Account &amp; Recupero Password
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Cambia la tua password o imposta la domanda segreta per recuperare l&apos;accesso in autonomia.
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                    currentUser.has_security_question
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                  }`}
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  {currentUser.has_security_question
                    ? 'Recupero autonomo attivo'
                    : 'Domanda di recupero non impostata'}
                </span>
              </div>

              <div className="grid lg:grid-cols-2 gap-4 text-xs">
                {/* Domanda di recupero */}
                <form
                  onSubmit={handleSaveSecurityQuestion}
                  className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3"
                >
                  <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                    <HelpCircle className="w-3.5 h-3.5" />
                    {currentUser.has_security_question
                      ? 'Aggiorna Domanda di Recupero'
                      : 'Imposta Domanda di Recupero'}
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Domanda segreta</label>
                    <select
                      value={secQChoice}
                      onChange={(e) => setSecQChoice(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    >
                      {SECURITY_QUESTIONS.map((q) => (
                        <option key={q} value={q}>
                          {q}
                        </option>
                      ))}
                      <option value="__custom__">Scrivi una domanda personalizzata...</option>
                    </select>
                  </div>
                  {secQChoice === '__custom__' && (
                    <div>
                      <label className="block text-slate-400 mb-1">Domanda personalizzata</label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        maxLength={200}
                        value={secQCustom}
                        onChange={(e) => setSecQCustom(e.target.value)}
                        placeholder="Es. Qual è stata la mia prima partita allo stadio?"
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-slate-400 mb-1">Risposta segreta</label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={120}
                      value={secAnswer}
                      onChange={(e) => setSecAnswer(e.target.value)}
                      placeholder="La tua risposta (non distingue maiuscole/minuscole)"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Password attuale (per conferma)</label>
                    <input
                      type="password"
                      required
                      value={curPwdForSecQ}
                      onChange={(e) => setCurPwdForSecQ(e.target.value)}
                      placeholder="Inserisci la tua password attuale"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  {secQMsg && (
                    <div
                      className={`p-2.5 rounded-xl border text-xs ${
                        secQMsg.type === 'ok'
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                      }`}
                    >
                      {secQMsg.text}
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={savingSecQ}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold transition"
                  >
                    {savingSecQ ? 'Salvataggio...' : 'Salva Domanda di Recupero'}
                  </button>
                </form>

                {/* Cambio Password */}
                <form
                  onSubmit={handleChangePassword}
                  className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3"
                >
                  <div className="font-bold text-sky-300 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5" />
                    Cambia la tua Password
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Password attuale</label>
                    <input
                      type="password"
                      required
                      value={curPwdForChange}
                      onChange={(e) => setCurPwdForChange(e.target.value)}
                      placeholder="Password attuale"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Nuova password (min. 6 caratteri)</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                      placeholder="Nuova password"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Conferma nuova password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={confirmNewPwd}
                      onChange={(e) => setConfirmNewPwd(e.target.value)}
                      placeholder="Ripeti nuova password"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  {pwdChangeMsg && (
                    <div
                      className={`p-2.5 rounded-xl border text-xs ${
                        pwdChangeMsg.type === 'ok'
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                      }`}
                    >
                      {pwdChangeMsg.text}
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={savingPwd}
                    className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold transition"
                  >
                    {savingPwd ? 'Aggiornamento...' : 'Aggiorna Password'}
                  </button>
                </form>
              </div>
            </div>

            {/* Membri del Gruppo */}
            <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-3 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Users className="w-4 h-4 text-emerald-400" />
                    Membri Registrati ({members.length})
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {currentUser.is_admin
                      ? 'Gestisci gli utenti iscritti: genera un codice di reset password (valido 24h) o elimina un utente.'
                      : 'Tutti gli utenti iscritti nel gruppo condiviso (nome utente, ruolo e bookmaker preferito).'}
                  </p>
                </div>
              </div>

              {memberActionMsg && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                    memberActionMsg.type === 'ok'
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                      : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                  }`}
                >
                  {memberActionMsg.type === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <span>{memberActionMsg.text}</span>
                </div>
              )}

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {members.map((m) => {
                  const resetInfo = generatedResetCodes[m.id];
                  const isConfirmingDelete = confirmDeleteUserId === m.id;
                  const isSelf = m.id === currentUser.id;
                  const isBusy = busyMemberId === m.id;

                  return (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-2.5 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-8 h-8 rounded-full inline-flex items-center justify-center text-xs font-bold text-white shrink-0"
                            style={{ backgroundColor: m.avatar_color }}
                          >
                            {m.username.slice(0, 1).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <div className="font-semibold text-white truncate flex items-center gap-1.5">
                              <span className="truncate">{m.username}</span>
                              {m.is_admin && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold shrink-0">
                                  Admin
                                </span>
                              )}
                              {isSelf && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] shrink-0">
                                  Tu
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                              <span>{m.favorite_bookmaker}</span>
                              {m.has_security_question && (
                                <span
                                  title="Domanda di recupero password configurata"
                                  className="text-emerald-400 text-[10px]"
                                >
                                  • Recupero attivo
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {currentUser.is_admin && !isConfirmingDelete && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleGenerateResetCode(m)}
                              title={`Genera codice reset password per ${m.username}`}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-amber-500/20 text-amber-300 hover:text-amber-200 disabled:opacity-50 transition"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmDeleteUserId(m.id);
                                  setMemberActionMsg(null);
                                }}
                                title={`Elimina utente ${m.username}`}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/25 text-slate-400 hover:text-rose-300 disabled:opacity-50 transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Codice di reset appena generato dall'Admin */}
                      {currentUser.is_admin && resetInfo && (
                        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/35 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] text-amber-300 font-semibold">
                              Codice reset (24h):
                            </div>
                            <div className="font-mono-num font-bold text-white text-xs">
                              {resetInfo.code}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(resetInfo.code);
                              setCopiedCode(resetInfo.code);
                              setTimeout(() => setCopiedCode(null), 2000);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] shrink-0"
                          >
                            {copiedCode === resetInfo.code ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            {copiedCode === resetInfo.code ? 'Copiato' : 'Copia'}
                          </button>
                        </div>
                      )}

                      {/* Conferma eliminazione inline */}
                      {currentUser.is_admin && isConfirmingDelete && !isSelf && (
                        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/40 space-y-2">
                          <p className="text-[11px] text-rose-200 leading-snug">
                            Eliminare definitivamente <strong>{m.username}</strong> e tutte le sue giocate?
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteMember(m)}
                              className="flex-1 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold text-[11px] transition"
                            >
                              {isBusy ? 'Eliminazione...' : 'Conferma Elimina'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteUserId(null)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] transition"
                            >
                              Annulla
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

          {/* Codici invito */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-emerald-400" />
                  Codici Invito del Gruppo Privato
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Solo chi possiede un codice attivo può registrarsi a Calcio Lab.
                </p>
              </div>
              {currentUser.is_admin && (
                <button
                  onClick={handleCreateInvite}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nuovo Invito
                </button>
              )}
            </div>

            <div className="space-y-2">
              {invites.map((inv) => (
                <div
                  key={inv.id}
                  className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-mono-num font-bold text-emerald-300 text-sm">{inv.code}</div>
                    <div className="text-[11px] text-slate-400">
                      Usi: {inv.uses_count}/{inv.max_uses} • {inv.is_active ? 'Attivo' : 'Disattivato'}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(inv.code);
                      setCopiedCode(inv.code);
                      setTimeout(() => setCopiedCode(null), 2000);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                  >
                    {copiedCode === inv.code ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCode === inv.code ? 'Copiato' : 'Copia'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Notifiche Push & Telegram */}
          <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Bell className="w-4 h-4 text-emerald-400" />
              Notifiche Value Bet (Browser Push & Telegram)
            </h3>

            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">Notifiche Push del Browser</div>
                <div className="text-[11px] text-slate-400">
                  Stato attuale: <strong>{pushPermission}</strong>
                </div>
              </div>
              <button
                onClick={onEnablePush}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-emerald-600 text-white text-xs font-semibold transition"
              >
                Attiva Notifiche Push
              </button>
            </div>

            <form onSubmit={handleSaveSettings} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 flex items-center gap-1">
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  Soglia minima Edge Value Bet per alert: <strong>{minEdge}%</strong>
                </label>
                <input
                  type="range"
                  min={2}
                  max={15}
                  step={0.5}
                  value={minEdge}
                  onChange={(e) => setMinEdge(Number(e.target.value))}
                  disabled={!currentUser.is_admin}
                  className="w-full accent-emerald-500"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tgEnabled}
                  onChange={(e) => setTgEnabled(e.target.checked)}
                  disabled={!currentUser.is_admin}
                  className="accent-emerald-500"
                />
                Abilita invio automatico Value Bet su Telegram
              </label>

              <div className="grid sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-400 mb-1">Telegram Bot Token (opz.)</label>
                  <input
                    type="password"
                    value={tgToken}
                    onChange={(e) => setTgToken(e.target.value)}
                    disabled={!currentUser.is_admin}
                    placeholder={settings?.telegram_configured ? '•••••••• (configurato)' : '123456:ABC...'}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Telegram Chat ID</label>
                  <input
                    value={tgChatId}
                    onChange={(e) => setTgChatId(e.target.value)}
                    disabled={!currentUser.is_admin}
                    placeholder="-1001234567890"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono-num"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {currentUser.is_admin && (
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                  >
                    Salva Impostazioni
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleTestTelegram}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                >
                  Invia Test Telegram
                </button>
              </div>

              {settingsMsg && (
                <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-500/30 text-emerald-300">
                  {settingsMsg}
                </div>
              )}
            </form>
          </div>
          </div>
        </div>
      )}
    </div>
  );
};
