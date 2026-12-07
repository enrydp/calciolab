import React, { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Trash2,
  Download,
  Upload,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ExternalLink,
  UserCheck,
  Database,
} from 'lucide-react';
import { apiFetch } from '../api';
import { PersonalAiKeys } from '../types';

type CheckInfo = { status: 'ok' | 'error' | 'warning' | 'missing'; ok: boolean; message: string };

export const PersonalAiKeysCard: React.FC = () => {
  const [myKeys, setMyKeys] = useState<PersonalAiKeys | null>(null);
  const [gemKey, setGemKey] = useState('');
  const [gemModel, setGemModel] = useState('gemini-2.5-flash');
  const [orKey, setOrKey] = useState('');
  const [orModel, setOrModel] = useState('openrouter/free');
  const [dsKey, setDsKey] = useState('');
  const [dsModel, setDsModel] = useState('deepseek-chat');
  const [oaiKey, setOaiKey] = useState('');
  const [oaiModel, setOaiModel] = useState('gpt-4o-mini');
  const [pref, setPref] = useState<'auto' | 'gemini' | 'openrouter' | 'deepseek' | 'openai'>('auto');
  const [oddsKey, setOddsKey] = useState('');
  const [fdKey, setFdKey] = useState('');
  const [apifKey, setApifKey] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckInfo>>({});
  const importRef = useRef<HTMLInputElement | null>(null);

  const loadMyKeys = async () => {
    try {
      const res = await apiFetch<PersonalAiKeys>('/api/ai/my-keys');
      setMyKeys(res);
      setGemModel(res.gemini_model || 'gemini-2.5-flash');
      setOrModel(res.openrouter_model || 'openrouter/free');
      setDsModel(res.deepseek_model || 'deepseek-chat');
      setOaiModel(res.openai_model || 'gpt-4o-mini');
      setPref(res.ai_provider_preference || 'auto');
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadMyKeys();
  }, []);

  const savePending = async () => {
    const cleanOrModel = orModel.trim() || 'openrouter/free';
    if (cleanOrModel.toLowerCase() !== 'openrouter/free' && !cleanOrModel.toLowerCase().endsWith(':free')) {
      throw new Error(
        "OpenRouter è limitato ai soli modelli gratuiti: usa 'openrouter/free' oppure un modello che termina con ':free'."
      );
    }
    const body: Record<string, any> = {
      gemini_model: gemModel.trim() || 'gemini-2.5-flash',
      openrouter_model: cleanOrModel,
      deepseek_model: dsModel.trim() || 'deepseek-chat',
      openai_model: oaiModel.trim() || 'gpt-4o-mini',
      ai_provider_preference: pref,
    };
    if (gemKey.trim()) body.gemini_api_key = gemKey.trim();
    if (orKey.trim()) body.openrouter_api_key = orKey.trim();
    if (dsKey.trim()) body.deepseek_api_key = dsKey.trim();
    if (oaiKey.trim()) body.openai_api_key = oaiKey.trim();
    if (oddsKey.trim()) body.the_odds_api_key = oddsKey.trim();
    if (fdKey.trim()) body.football_data_api_key = fdKey.trim();
    if (apifKey.trim()) body.api_football_key = apifKey.trim();

    await apiFetch('/api/ai/my-keys', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    setGemKey('');
    setOrKey('');
    setDsKey('');
    setOaiKey('');
    setOddsKey('');
    setFdKey('');
    setApifKey('');
  };

  const runVerify = async () => {
    setTesting(true);
    try {
      const res = await apiFetch<{ checked_at: string; results: Record<string, CheckInfo> }>(
        '/api/ai/my-keys/test',
        { method: 'POST' }
      );
      setChecks(res.results || {});
      const configured = Object.values(res.results || {}).filter((r) => r.status !== 'missing');
      const okCount = configured.filter((r) => r.ok).length;
      let syncNote = '';
      if (res.results?.the_odds_api?.ok) {
        try {
          const syncRes = await apiFetch<any>('/api/matches/sync?force=true', { method: 'POST' });
          const upd = syncRes?.odds?.matches_updated ?? 0;
          if (upd > 0) {
            syncNote = ` • Scaricate ${upd} partite reali (partite Demo sostituite).`;
          }
        } catch {
          // ignore
        }
      }
      if (!configured.length) {
        setMsg('Nessuna chiave personale inserita: userai automaticamente le chiavi del gruppo (se presenti).');
      } else if (okCount === configured.length) {
        setMsg(
          `Perfetto! Tutte le tue ${okCount} chiavi API personali sono valide e attive solo per il tuo account.${syncNote}`
        );
      } else {
        setMsg(
          `Verifica completata: ${okCount}/${configured.length} chiavi personali valide. Controlla i dettagli.${syncNote}`
        );
      }
    } catch (err: any) {
      setMsg(err.message || 'Errore nella verifica delle chiavi personali.');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setSaving(true);
    try {
      await savePending();
      await loadMyKeys();
    } catch (err: any) {
      setMsg(err.message || 'Errore nel salvataggio.');
      setSaving(false);
      return;
    } finally {
      setSaving(false);
    }
    await runVerify();
  };

  const handleTestClick = async () => {
    setMsg(null);
    if (gemKey.trim() || orKey.trim() || dsKey.trim() || oaiKey.trim() || oddsKey.trim() || fdKey.trim() || apifKey.trim()) {
      setSaving(true);
      try {
        await savePending();
        await loadMyKeys();
      } catch (err: any) {
        setMsg(err.message || 'Errore nel salvataggio.');
        setSaving(false);
        return;
      } finally {
        setSaving(false);
      }
    }
    await runVerify();
  };

  const handleClear = async (
    field:
      | 'gemini_api_key'
      | 'openrouter_api_key'
      | 'deepseek_api_key'
      | 'openai_api_key'
      | 'the_odds_api_key'
      | 'football_data_api_key'
      | 'api_football_key',
    label: string
  ) => {
    setMsg(null);
    try {
      await apiFetch('/api/ai/my-keys', {
        method: 'PATCH',
        body: JSON.stringify({ [field]: '' }),
      });
      setMsg(`${label} personale rimossa.`);
      await loadMyKeys();
    } catch (err: any) {
      setMsg(err.message || 'Errore nella rimozione.');
    }
  };

  const handleExportBackup = async () => {
    setMsg(null);
    setSaving(true);
    try {
      if (gemKey.trim() || orKey.trim() || dsKey.trim() || oaiKey.trim() || oddsKey.trim() || fdKey.trim() || apifKey.trim()) {
        await savePending();
        await loadMyKeys();
      }
      const backup = await apiFetch<Record<string, any>>('/api/ai/my-keys/backup');
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my_keybackup.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setMsg('File my_keybackup.json scaricato! Contiene solo le tue chiavi API personali.');
    } catch (err: any) {
      setMsg(err.message || 'Errore durante l’esportazione.');
    } finally {
      setSaving(false);
    }
  };

  const handleImportBackup = async (file: File) => {
    setMsg(null);
    setSaving(true);
    try {
      const parsed = JSON.parse(await file.text());
      const src = parsed?.keys && typeof parsed.keys === 'object' ? parsed.keys : parsed;
      const fields = [
        'gemini_api_key',
        'gemini_model',
        'openrouter_api_key',
        'openrouter_model',
        'deepseek_api_key',
        'deepseek_model',
        'openai_api_key',
        'openai_model',
        'ai_provider_preference',
        'the_odds_api_key',
        'football_data_api_key',
        'api_football_key',
      ];
      const payload: Record<string, any> = {};
      for (const f of fields) {
        if (src?.[f] !== undefined && src[f] !== null) payload[f] = src[f];
      }
      if (!Object.keys(payload).length) {
        throw new Error('Nessuna chiave AI valida trovata nel file.');
      }
      await apiFetch('/api/ai/my-keys', { method: 'PATCH', body: JSON.stringify(payload) });
      await loadMyKeys();
      await runVerify();
    } catch (err: any) {
      setMsg(err.message || 'Impossibile leggere il file JSON.');
    } finally {
      setSaving(false);
      if (importRef.current) importRef.current.value = '';
    }
  };

  const renderBadge = (id: string) => {
    const info = checks[id];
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
    <div className="bg-slate-900/85 border border-emerald-500/30 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            Le mie Chiavi API Personali (AI &amp; Dati Live — private per il tuo account)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Ogni utente può inserire le proprie chiavi AI e Dati Live senza modificare né vedere quelle degli altri.
            Hanno priorità sulle chiavi del gruppo (con fallback automatico al gruppo se mancanti o esaurite).
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border text-xs font-semibold ${
            myKeys?.effective_scope === 'personale'
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : myKeys?.effective_scope === 'gruppo'
              ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
              : 'bg-slate-800 border-slate-700 text-slate-300'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          In uso per te: {myKeys?.effective_provider ?? 'caricamento...'}
        </span>
      </div>

      <form onSubmit={handleSaveAndVerify} className="space-y-4 text-xs">
        <div className="grid lg:grid-cols-2 gap-3">
          {/* 1. Gemini Personale */}
          <div className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label className="font-semibold text-slate-200 block">1. Google Gemini (Personale)</label>
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                >
                  Genera chiave gratuita
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
              {myKeys?.gemini_configured && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono-num text-emerald-400">
                    {myKeys.gemini_api_key_masked}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleClear('gemini_api_key', 'Gemini API Key')}
                    title="Rimuovi chiave personale"
                    className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
            <input
              type="password"
              value={gemKey}
              onChange={(e) => setGemKey(e.target.value)}
              placeholder={myKeys?.gemini_configured ? 'Nuova chiave per sostituirla...' : 'AIzaSy...'}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
              <input
                type="text"
                value={gemModel}
                onChange={(e) => setGemModel(e.target.value)}
                placeholder="gemini-2.5-flash"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
              />
            </div>
            {renderBadge('gemini')}
          </div>

          {/* 2. OpenRouter Personale (Solo Modelli Free) */}
          <div className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label className="font-semibold text-slate-200 block">
                  2. OpenRouter (Personale • Solo Free)
                </label>
                <a
                  href="https://openrouter.ai/settings/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                >
                  Genera chiave gratuita (modelli :free)
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
              {myKeys?.openrouter_configured && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono-num text-emerald-400">
                    {myKeys.openrouter_api_key_masked}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleClear('openrouter_api_key', 'OpenRouter API Key')}
                    title="Rimuovi chiave personale"
                    className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
            <input
              type="password"
              value={orKey}
              onChange={(e) => setOrKey(e.target.value)}
              placeholder={myKeys?.openrouter_configured ? 'Nuova chiave per sostituirla...' : 'sk-or-v1-...'}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 shrink-0">Modello free:</span>
              <input
                type="text"
                value={orModel}
                onChange={(e) => setOrModel(e.target.value)}
                placeholder="openrouter/free"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
              />
            </div>
            <div className="text-[10px] text-slate-400">
              Bloccato solo su <code className="text-emerald-300">openrouter/free</code> o modelli che terminano con{' '}
              <code className="text-emerald-300">:free</code>.
            </div>
            {renderBadge('openrouter')}
          </div>

          {/* 3. DeepSeek Personale */}
          <div className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label className="font-semibold text-slate-200 block">3. DeepSeek (Personale)</label>
                <a
                  href="https://platform.deepseek.com/api_keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                >
                  Genera chiave su DeepSeek
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
              {myKeys?.deepseek_configured && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono-num text-emerald-400">
                    {myKeys.deepseek_api_key_masked}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleClear('deepseek_api_key', 'DeepSeek API Key')}
                    title="Rimuovi chiave personale"
                    className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
            <input
              type="password"
              value={dsKey}
              onChange={(e) => setDsKey(e.target.value)}
              placeholder={myKeys?.deepseek_configured ? 'Nuova chiave per sostituirla...' : 'sk-...'}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
              <input
                type="text"
                value={dsModel}
                onChange={(e) => setDsModel(e.target.value)}
                placeholder="deepseek-chat"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
              />
            </div>
            {renderBadge('deepseek')}
          </div>

          {/* 4. OpenAI (ChatGPT) Personale */}
          <div className="space-y-2 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label className="font-semibold text-slate-200 block">4. OpenAI / ChatGPT (Personale)</label>
                <a
                  href="https://platform.openai.com/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                >
                  Genera chiave su OpenAI
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
              {myKeys?.openai_configured && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono-num text-emerald-400">
                    {myKeys.openai_api_key_masked}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleClear('openai_api_key', 'OpenAI API Key')}
                    title="Rimuovi chiave personale"
                    className="p-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
            <input
              type="password"
              value={oaiKey}
              onChange={(e) => setOaiKey(e.target.value)}
              placeholder={myKeys?.openai_configured ? 'Nuova chiave per sostituirla...' : 'sk-...'}
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 shrink-0">Modello:</span>
              <input
                type="text"
                value={oaiModel}
                onChange={(e) => setOaiModel(e.target.value)}
                placeholder="gpt-4o-mini"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-mono-num text-[11px]"
              />
            </div>
            {renderBadge('openai')}
          </div>
        </div>

        {/* Dati Live Partite & Quote (opzionali — personali) */}
        <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
          <div className="text-xs font-bold text-sky-300 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5" />
            Dati Live Partite &amp; Quote (opzionali — personali)
          </div>
          <div className="grid md:grid-cols-3 gap-3">
            <div>
              <div className="flex items-start justify-between mb-1 gap-2">
                <div>
                  <label className="text-slate-300 font-medium block">The Odds API Key</label>
                  <a
                    href="https://the-odds-api.com/#get-access"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300 underline underline-offset-2"
                  >
                    Ottieni chiave gratuita
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </div>
                {myKeys?.the_odds_api_configured && (
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-mono-num text-emerald-400">
                      {myKeys.the_odds_api_key_masked}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleClear('the_odds_api_key', 'The Odds API Key')}
                      title="Rimuovi chiave personale"
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <input
                type="password"
                value={oddsKey}
                onChange={(e) => setOddsKey(e.target.value)}
                placeholder={myKeys?.the_odds_api_configured ? '•••••••• (attiva)' : 'Chiave quote live'}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-sky-500"
              />
              {renderBadge('the_odds_api')}
            </div>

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
                {myKeys?.football_data_configured && (
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-mono-num text-emerald-400">
                      {myKeys.football_data_api_key_masked}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleClear('football_data_api_key', 'Football-Data Key')}
                      title="Rimuovi chiave personale"
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <input
                type="password"
                value={fdKey}
                onChange={(e) => setFdKey(e.target.value)}
                placeholder={myKeys?.football_data_configured ? '•••••••• (attiva)' : 'Chiave classifiche'}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-sky-500"
              />
              {renderBadge('football_data')}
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
                {myKeys?.api_football_configured && (
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-mono-num text-emerald-400">
                      {myKeys.api_football_key_masked}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleClear('api_football_key', 'API-Football Key')}
                      title="Rimuovi chiave personale"
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <input
                type="password"
                value={apifKey}
                onChange={(e) => setApifKey(e.target.value)}
                placeholder={myKeys?.api_football_configured ? '•••••••• (attiva)' : 'Chiave risultati live'}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono-num focus:outline-none focus:border-sky-500"
              />
              {renderBadge('api_football')}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 mr-2">
            <label className="text-slate-400">Ordine preferito:</label>
            <select
              value={pref}
              onChange={(e) => setPref(e.target.value as any)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
            >
              <option value="auto">Automatico (Gemini → OpenRouter Free → DeepSeek → ChatGPT → Gruppo)</option>
              <option value="gemini">Google Gemini prima</option>
              <option value="openrouter">OpenRouter (Solo Free) prima</option>
              <option value="deepseek">DeepSeek prima</option>
              <option value="openai">OpenAI / ChatGPT prima</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={saving || testing}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold"
          >
            {saving ? 'Salvataggio...' : testing ? 'Verifica...' : 'Salva e Verifica Mie Chiavi'}
          </button>

          <button
            type="button"
            disabled={saving || testing}
            onClick={handleTestClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${testing ? 'animate-spin' : ''}`} />
            Verifica
          </button>

          <button
            type="button"
            disabled={saving || testing}
            onClick={handleExportBackup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            my_keybackup.json
          </button>

          <button
            type="button"
            disabled={saving || testing}
            onClick={() => importRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-semibold border border-slate-700 transition"
          >
            <Upload className="w-3.5 h-3.5 text-sky-400" />
            Ripristina
          </button>

          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImportBackup(f);
            }}
          />
        </div>

        {msg && (
          <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-500/30 text-emerald-300 text-xs">
            {msg}
          </div>
        )}
      </form>
    </div>
  );
};
