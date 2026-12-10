from __future__ import annotations
import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import logging
import re
import time
from typing import Any
import xml.etree.ElementTree as ET
import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    AiNewsSummary,
    AiPickEvaluation,
    AiRequestHistory,
    AiUsageLog,
    ApiCache,
    HistoricalMatch,
    Match,
    OddsSnapshot,
    TeamStats,
    User,
)
from app.services.analytics import compute_group_leaderboard, compute_user_stats
from app.services.ai_performance import record_ai_pick_evaluations
from app.services.data_sync import (
    LEAGUES,
    _resolve_live_keys,
    build_match_analysis,
    build_recent_games_index,
    sync_btts_odds_for_matches,
)
from app.services.poisson import compute_hybrid_probability

logger = logging.getLogger("calciolab.ai")


def _iso_utc(dt: datetime | None) -> str:
    if dt is None:
        return datetime.now(timezone.utc).isoformat()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def save_ai_history(
    db: Session,
    user: User,
    kind: str,
    title: str,
    request_data: dict[str, Any],
    response_data: dict[str, Any],
    provider: str,
) -> AiRequestHistory:
    entry = AiRequestHistory(
        user_id=user.id,
        username=user.username,
        avatar_color=user.avatar_color or "#10b981",
        kind=kind,
        title=(title or kind)[:250],
        request_json=json.dumps(request_data, ensure_ascii=False),
        response_json=json.dumps(response_data, ensure_ascii=False),
        provider=(provider or "locale")[:120],
        created_at=datetime.now(timezone.utc),
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def serialize_ai_history_item(row: AiRequestHistory) -> dict[str, Any]:
    try:
        req_obj = json.loads(row.request_json or "{}")
    except Exception:
        req_obj = {}
    try:
        res_obj = json.loads(row.response_json or "{}")
    except Exception:
        res_obj = {}
    return {
        "id": row.id,
        "kind": row.kind,
        "title": row.title,
        "provider": row.provider,
        "created_at": _iso_utc(row.created_at),
        "user": {
            "id": row.user_id,
            "username": row.username,
            "avatar_color": row.avatar_color or "#10b981",
        },
        "request": req_obj,
        "response": res_obj,
    }


def list_ai_history(
    db: Session,
    user: User,
    kind: str | None = None,
    scope: str = "all",
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(AiRequestHistory)
    if kind and kind.strip().upper() not in ("", "ALL"):
        q = q.filter(AiRequestHistory.kind == kind.strip().upper())
    if (scope or "all").strip().lower() == "mine":
        q = q.filter(AiRequestHistory.user_id == user.id)
    total = q.count()
    rows = (
        q.order_by(AiRequestHistory.created_at.desc(), AiRequestHistory.id.desc())
        .limit(max(1, min(200, limit)))
        .all()
    )
    return {
        "total": total,
        "items": [serialize_ai_history_item(r) for r in rows],
    }


def delete_ai_history_item(db: Session, user: User, item_id: int) -> tuple[bool, str | None]:
    row = db.query(AiRequestHistory).filter(AiRequestHistory.id == item_id).first()
    if not row:
        return False, "not_found"
    if not user.is_admin and row.user_id != user.id:
        return False, "forbidden"
    db.delete(row)
    db.commit()
    return True, None

RSS_FEEDS = [
    ("Sky Sport Italia", "https://sport.sky.it/rss/sport_calcio.xml"),
    ("La Gazzetta dello Sport", "https://www.gazzetta.it/dynamic-feed/rss/section/Calcio.xml"),
    ("Football Italia", "https://football-italia.net/feed/"),
    ("BBC Sport Football", "https://feeds.bbci.co.uk/sport/football/rss.xml"),
]

INJURY_KEYWORDS = [
    "infortun", "squalific", "formazion", "convocat", "indisponibil", "dubbio",
    "rientr", "stop", "out", "allenamento", "diffidat", "injury", "injured",
    "suspended", "lineup", "team news", "doubtful", "ruled out", "returns",
]

ADVISORY_SYSTEM_PROMPT = """Sei l'Assistente AI di "Calcio Lab", una web app italiana di analisi statistica e registro personale per un gruppo privato di amici che scommettono responsabilmente presso bookmaker con licenza ADM (18+).

REGOLE OPERATIVE:
1. Calcio Lab NON accetta denaro e NON piazza scommesse; fornisci analisi e consigli ragionati basati esclusivamente sui dati reali presenti nel contesto.
2. Puoi consigliare giocate (singole o multiple), spiegare pro e contro e suggerire uno stake prudente in unità o % bankroll (Kelly frazionario), MA devi basarti SEMPRE e SOLO su partite, quote, probabilità Poisson, edge %, movimenti quote e notizie forniti nel contesto JSON.
3. NON inventare mai partite, quote, infortuni o probabilità che non siano nei dati forniti.
4. Rispondi sempre in italiano chiaro, concreto, trasparente sui rischi e orientato al gioco responsabile."""


DEFAULT_OPENROUTER_FREE_MODEL = "openrouter/free"

_OPENROUTER_FREE_CACHE: dict[str, Any] = {"fetched_at": 0.0, "models": []}
_OPENROUTER_PREFERRED_FREE_HINTS = (
    "gemma-4-31b",
    "gemma-4-26b",
    "llama-3.3",
    "mistral",
    "qwen",
    "nemotron-3.5-super",
    "nemotron-3-ultra",
)


async def _get_openrouter_fallback_free_models(client: httpx.AsyncClient) -> list[str]:
    """Recupera (con cache 30 min) l'elenco aggiornato di modelli :free affidabili da OpenRouter."""
    now_ts = time.time()
    if _OPENROUTER_FREE_CACHE["models"] and (now_ts - float(_OPENROUTER_FREE_CACHE["fetched_at"])) < 1800:
        return list(_OPENROUTER_FREE_CACHE["models"])

    fallback_static = [
        "google/gemma-4-31b-it:free",
        "google/gemma-4-26b-a4b-it:free",
        "nvidia/nemotron-3.5-super-vl:free",
    ]
    try:
        resp = await client.get("https://openrouter.ai/api/v1/models", timeout=10.0)
        if resp.status_code != 200:
            return fallback_static
        data = resp.json().get("data") or []
        candidates: list[tuple[int, str]] = []
        for m in data:
            mid = str(m.get("id") or "").strip()
            if not mid.endswith(":free") or mid.startswith("~"):
                continue
            low = mid.lower()
            if "toolcall" in low or "1.7b" in low or "nano" in low:
                continue
            sp = m.get("supported_parameters") or []
            is_reasoning = "reasoning" in sp or "include_reasoning" in sp
            # Priorità: prima non-reasoning, poi modelli noti grandi (Gemma 4, Llama, ecc.)
            score = 0 if not is_reasoning else 10
            for idx, hint in enumerate(_OPENROUTER_PREFERRED_FREE_HINTS):
                if hint in low:
                    score = min(score, idx + 1)
                    break
            candidates.append((score, mid))
        candidates.sort(key=lambda x: (x[0], x[1]))
        chosen = [mid for _, mid in candidates[:4]]
        if chosen:
            _OPENROUTER_FREE_CACHE["models"] = chosen
            _OPENROUTER_FREE_CACHE["fetched_at"] = now_ts
            return chosen
    except Exception:
        pass
    return fallback_static

PROVIDER_DISPLAY_LABELS: dict[str, str] = {
    "gemini": "Google Gemini",
    "openrouter": "OpenRouter Free",
    "deepseek": "DeepSeek",
    "openai": "OpenAI / ChatGPT",
}


def is_openrouter_free_model(model: str | None) -> bool:
    """Consente esclusivamente il router gratuito openrouter/free oppure modelli con suffisso :free."""
    m = (model or "").strip().lower()
    if not m:
        return True
    return m == DEFAULT_OPENROUTER_FREE_MODEL or m.endswith(":free")


def normalize_openrouter_free_model(model: str | None, strict: bool = False) -> str:
    """Normalizza e garantisce che il modello OpenRouter sia sempre gratuito."""
    m = (model or "").strip()
    if not m:
        return DEFAULT_OPENROUTER_FREE_MODEL
    low = m.lower()
    if low == DEFAULT_OPENROUTER_FREE_MODEL:
        return DEFAULT_OPENROUTER_FREE_MODEL
    if low.endswith(":free"):
        return m
    if strict:
        raise ValueError(
            "OpenRouter è limitato ai soli modelli gratuiti: usa 'openrouter/free' oppure un modello che termina con ':free'."
        )
    return DEFAULT_OPENROUTER_FREE_MODEL


def _get_ordered_ai_providers(
    user: User | None = None,
    require_vision: bool = False,
) -> list[dict[str, str]]:
    """
    Restituisce la catena ordinata dei provider AI configurati per fallback automatico:
    1) Prima le chiavi AI personali dell'utente corrente (se inserite)
    2) Poi le chiavi AI del gruppo (se inserite dall'Admin)
    Priorità di default: gemini -> openrouter (solo free) -> deepseek -> openai
    Ogni voce: {"scope": "personale"|"gruppo", "provider": "gemini"|"openrouter"|"deepseek"|"openai", "api_key": ..., "model": ...}
    """
    base_order = ["gemini", "openrouter", "deepseek", "openai"]
    chain: list[dict[str, str]] = []
    seen_keys: set[tuple[str, str]] = set()

    def _append_group(
        scope: str,
        pref_raw: str,
        gem_key: str,
        gem_model: str,
        or_key: str,
        or_model: str,
        ds_key: str,
        ds_model: str,
        oai_key: str,
        oai_model: str,
    ) -> None:
        pref = (pref_raw or "auto").strip().lower()
        order = [pref] + [p for p in base_order if p != pref] if pref in base_order else base_order
        for p in order:
            if require_vision and p == "deepseek":
                continue
            if p == "gemini" and gem_key.strip():
                k = gem_key.strip()
                if ("gemini", k) not in seen_keys:
                    seen_keys.add(("gemini", k))
                    chain.append({"scope": scope, "provider": "gemini", "api_key": k, "model": gem_model.strip() or "gemini-2.5-flash"})
            elif p == "openrouter" and or_key.strip():
                k = or_key.strip()
                if ("openrouter", k) not in seen_keys:
                    seen_keys.add(("openrouter", k))
                    safe_or_model = normalize_openrouter_free_model(or_model, strict=False)
                    chain.append({"scope": scope, "provider": "openrouter", "api_key": k, "model": safe_or_model})
            elif p == "deepseek" and ds_key.strip():
                k = ds_key.strip()
                if ("deepseek", k) not in seen_keys:
                    seen_keys.add(("deepseek", k))
                    chain.append({"scope": scope, "provider": "deepseek", "api_key": k, "model": ds_model.strip() or "deepseek-chat"})
            elif p == "openai" and oai_key.strip():
                k = oai_key.strip()
                if ("openai", k) not in seen_keys:
                    seen_keys.add(("openai", k))
                    chain.append({"scope": scope, "provider": "openai", "api_key": k, "model": oai_model.strip() or "gpt-4o-mini"})

    # 1. Chiavi personali dell'utente (massima priorità, isolate dagli altri)
    if user is not None:
        _append_group(
            "personale",
            getattr(user, "ai_provider_preference", "auto") or "auto",
            getattr(user, "gemini_api_key", "") or "",
            getattr(user, "gemini_model", "gemini-2.5-flash") or "gemini-2.5-flash",
            getattr(user, "openrouter_api_key", "") or "",
            getattr(user, "openrouter_model", DEFAULT_OPENROUTER_FREE_MODEL) or DEFAULT_OPENROUTER_FREE_MODEL,
            getattr(user, "deepseek_api_key", "") or "",
            getattr(user, "deepseek_model", "deepseek-chat") or "deepseek-chat",
            getattr(user, "openai_api_key", "") or "",
            getattr(user, "openai_model", "gpt-4o-mini") or "gpt-4o-mini",
        )

    # 2. Chiavi condivise del gruppo (fallback automatico)
    _append_group(
        "gruppo",
        settings.AI_PROVIDER_PREFERENCE or "auto",
        settings.GEMINI_API_KEY or "",
        settings.GEMINI_MODEL or "gemini-2.5-flash",
        settings.OPENROUTER_API_KEY or "",
        settings.OPENROUTER_MODEL or DEFAULT_OPENROUTER_FREE_MODEL,
        settings.DEEPSEEK_API_KEY or "",
        settings.DEEPSEEK_MODEL or "deepseek-chat",
        settings.OPENAI_API_KEY or "",
        settings.OPENAI_MODEL or "gpt-4o-mini",
    )

    return chain


def get_unique_configured_providers(
    user: User | None = None,
    require_vision: bool = False,
) -> list[dict[str, str]]:
    """
    Restituisce un solo entry per ciascun provider configurato (priorità: personale > gruppo).
    Utile per la UI (selettore rapido) e per il confronto parallelo Multi-AI.
    """
    chain = _get_ordered_ai_providers(user=user, require_vision=require_vision)
    seen: set[str] = set()
    unique: list[dict[str, str]] = []
    for entry in chain:
        prov = entry["provider"]
        if prov in seen:
            continue
        seen.add(prov)
        unique.append({
            **entry,
            "label": PROVIDER_DISPLAY_LABELS.get(prov, prov.title()),
        })
    return unique


def get_ai_quota_status(db: Session, user: User | None = None) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    start_of_day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    chain = _get_ordered_ai_providers(user=user)
    unique_providers = get_unique_configured_providers(user=user)
    first = chain[0] if chain else None
    using_personal = bool(first and first["scope"] == "personale")

    q = db.query(AiUsageLog).filter(AiUsageLog.created_at >= start_of_day)
    if using_personal and user is not None:
        q = q.filter(AiUsageLog.user_id == user.id)
    used_today = q.count()
    limit = settings.AI_DAILY_LIMIT

    if first:
        provider_label = f"{first['provider']} ({first['scope']})"
        model_name = first["model"]
    else:
        provider_label = "locale (configura API Key in Impostazioni)"
        model_name = "parser-locale"

    return {
        "ai_enabled": first is not None,
        "provider": provider_label,
        "model": model_name,
        "scope": first["scope"] if first else "locale",
        "available_providers": [
            {
                "provider": p["provider"],
                "model": p["model"],
                "scope": p["scope"],
                "label": p["label"],
            }
            for p in unique_providers
        ],
        "daily_limit": limit,
        "used_today": used_today,
        "remaining_today": max(0, limit - used_today),
        "summary_cache_hours": settings.AI_SUMMARY_CACHE_HOURS,
    }


def _check_and_log_ai_call(db: Session, user: User | None, feature: str, provider: str) -> None:
    status = get_ai_quota_status(db, user=user)
    if status["remaining_today"] <= 0:
        raise RuntimeError(
            f"Limite giornaliero di {status['daily_limit']} chiamate AI raggiunto. Riprova domani o aumenta il limite nelle Impostazioni."
        )
    db.add(AiUsageLog(user_id=user.id if user else None, feature=feature, provider=provider))
    db.commit()


def _extract_chat_completion_text(data: dict[str, Any], provider_name: str) -> str:
    """Estrae in modo sicuro il testo da risposte OpenAI-compatible (OpenRouter, DeepSeek, OpenAI)."""
    if isinstance(data, dict) and data.get("error") and not data.get("choices"):
        err = data["error"]
        err_msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
        raise RuntimeError(f"{provider_name}: {err_msg[:180]}")

    choices = data.get("choices") if isinstance(data, dict) else None
    if not choices or not isinstance(choices, list):
        raise RuntimeError(f"{provider_name} ha restituito una risposta senza scelte valide.")

    first = choices[0] if isinstance(choices[0], dict) else {}
    msg = first.get("message") if isinstance(first.get("message"), dict) else {}
    content = msg.get("content")

    text = ""
    if isinstance(content, str):
        text = content.strip()
    elif isinstance(content, list):
        chunks: list[str] = []
        for part in content:
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                chunks.append(part["text"])
            elif isinstance(part, str):
                chunks.append(part)
        text = "\n".join(chunks).strip()

    if text:
        return text

    # Alcuni modelli di ragionamento su OpenRouter/DeepSeek restituiscono content=null
    # quando esauriscono i max_tokens nella fase di reasoning.
    reasoning = msg.get("reasoning") or msg.get("reasoning_content") or ""
    if isinstance(reasoning, str) and reasoning.strip():
        r_clean = reasoning.strip()
        # Se nel reasoning c'è comunque un oggetto JSON completo, proviamo a usarlo
        if "{" in r_clean and "}" in r_clean:
            s_idx = r_clean.rfind("{")
            # Cerca il blocco JSON più esterno valido
            try:
                _extract_json_object(r_clean)
                return r_clean
            except Exception:
                pass
            if s_idx != -1:
                try:
                    _extract_json_object(r_clean[s_idx:])
                    return r_clean[s_idx:]
                except Exception:
                    pass
        finish_reason = first.get("finish_reason") or ""
        used_model = data.get("model") or provider_name
        raise RuntimeError(
            f"Il modello '{used_model}' ha restituito contenuto vuoto (ragionamento interrotto: {finish_reason or 'length'}). Riprova o seleziona un altro modello :free nelle Impostazioni."
        )

    used_model = data.get("model") or provider_name
    raise RuntimeError(
        f"Il modello '{used_model}' ha restituito una risposta vuota. Riprova tra qualche secondo o cambia modello nelle Impostazioni."
    )


GEMINI_FALLBACK_MODELS: tuple[str, ...] = (
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
)


def _sanitize_error_text(exc: Any) -> str:
    """Rimuove eventuali parametri ?key=... / apiKey=... dai messaggi di errore prima di loggarli o mostrarli in UI."""
    txt = str(exc or "")
    txt = re.sub(r"([?&](?:key|apiKey|token)=)[^&\s'\"]+", r"\1***", txt, flags=re.IGNORECASE)
    return txt


async def _call_single_provider(
    provider: str,
    api_key: str,
    model: str,
    system_prompt: str,
    user_prompt: str,
    image_bytes: bytes | None = None,
    image_mime: str = "image/jpeg",
    expect_json: bool = False,
) -> str:
    if provider == "gemini":
        primary_model = (model or "gemini-2.5-flash").strip()
        models_to_try: list[str] = [primary_model]
        for alt_m in GEMINI_FALLBACK_MODELS:
            if alt_m.lower() != primary_model.lower() and alt_m not in models_to_try:
                models_to_try.append(alt_m)

        headers = {"x-goog-api-key": api_key}
        last_err_msg = "Gemini temporaneamente non disponibile (HTTP 503)."
        async with httpx.AsyncClient(timeout=30.0) as client:
            for idx_m, cand_model in enumerate(models_to_try[:3]):
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{cand_model}:generateContent"
                is_gemma = "gemma" in cand_model.lower()
                text_prompt = f"{system_prompt}\n\n{user_prompt}" if is_gemma else user_prompt
                parts: list[dict[str, Any]] = [{"text": text_prompt}]
                if image_bytes:
                    parts.append({
                        "inline_data": {
                            "mime_type": image_mime,
                            "data": base64.b64encode(image_bytes).decode("ascii"),
                        }
                    })
                gen_cfg: dict[str, Any] = {"temperature": 0.2, "maxOutputTokens": 4096}
                if expect_json and not is_gemma:
                    gen_cfg["responseMimeType"] = "application/json"
                payload: dict[str, Any] = {
                    "contents": [{"role": "user", "parts": parts}],
                    "generationConfig": gen_cfg,
                }
                if not is_gemma:
                    payload["system_instruction"] = {"parts": [{"text": system_prompt}]}

                # Su modello primario fa 1 retry breve in caso di 503/429/500/502/504, poi fallback su modello stabile
                max_attempts = 2 if idx_m == 0 else 1
                resp: httpx.Response | None = None
                for attempt in range(max_attempts):
                    try:
                        resp = await client.post(url, headers=headers, json=payload)
                        if resp.status_code == 400 and "responseMimeType" in gen_cfg:
                            payload_retry = {
                                **payload,
                                "generationConfig": {k: v for k, v in gen_cfg.items() if k != "responseMimeType"},
                            }
                            resp = await client.post(url, headers=headers, json=payload_retry)
                    except httpx.RequestError as req_exc:
                        last_err_msg = f"Gemini ({cand_model}) errore rete: {_sanitize_error_text(req_exc)[:140]}"
                        resp = None
                        if attempt + 1 < max_attempts:
                            await asyncio.sleep(1.2)
                            continue
                        break

                    if resp.status_code == 200:
                        break
                    if resp.status_code in (429, 500, 502, 503, 504):
                        detail = ""
                        try:
                            detail = str((resp.json().get("error") or {}).get("message") or "")[:120]
                        except Exception:
                            pass
                        last_err_msg = (
                            f"Gemini ({cand_model}) temporaneamente sovraccarico (HTTP {resp.status_code})"
                            + (f": {detail}" if detail else ".")
                        )
                        if attempt + 1 < max_attempts:
                            await asyncio.sleep(1.2)
                            continue
                        break
                    # Altri errori (es. 404 modello non disponibile -> prova fallback; 401/403 chiave errata -> stop)
                    detail = ""
                    try:
                        detail = str((resp.json().get("error") or {}).get("message") or "")[:140]
                    except Exception:
                        pass
                    last_err_msg = f"Gemini ({cand_model}) HTTP {resp.status_code}" + (f": {detail}" if detail else "")
                    if resp.status_code in (401, 403):
                        raise RuntimeError(last_err_msg)
                    break

                if resp is not None and resp.status_code == 200:
                    data = resp.json()
                    cands = data.get("candidates") or []
                    if not cands:
                        last_err_msg = f"Gemini ({cand_model}) ha restituito una risposta vuota."
                        continue
                    resp_parts = ((cands[0].get("content") or {}).get("parts")) or []
                    # Escludi eventuali parti interne 'thought' di Gemini 2.5+
                    non_thought = [
                        p.get("text", "")
                        for p in resp_parts
                        if isinstance(p, dict) and p.get("text") and not p.get("thought")
                    ]
                    all_txt = non_thought or [p.get("text", "") for p in resp_parts if isinstance(p, dict) and p.get("text")]
                    out_txt = "\n".join(all_txt).strip()
                    if out_txt:
                        if idx_m > 0:
                            logger.info("Gemini fallback riuscito: %s -> %s", primary_model, cand_model)
                        return out_txt
                    last_err_msg = f"Gemini ({cand_model}) ha restituito testo vuoto."
                    continue

                if idx_m + 1 < min(len(models_to_try), 3):
                    logger.warning(
                        "Gemini modello '%s' fallito (%s), provo fallback '%s'...",
                        cand_model,
                        last_err_msg,
                        models_to_try[idx_m + 1],
                    )
                    continue

        raise RuntimeError(last_err_msg)

    if provider == "openrouter":
        safe_model = normalize_openrouter_free_model(model, strict=True)
        url = "https://openrouter.ai/api/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "HTTP-Referer": "https://enrydp.github.io/calciolab",
            "X-Title": "Calcio Lab",
        }
        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("ascii")
            user_content: Any = [
                {"type": "text", "text": user_prompt},
                {"type": "image_url", "image_url": {"url": f"data:{image_mime};base64,{b64}"}},
            ]
        else:
            user_content = user_prompt

        last_err: Exception | None = None
        async with httpx.AsyncClient(timeout=40.0) as client:
            models_to_try = [safe_model]
            if safe_model.lower() == DEFAULT_OPENROUTER_FREE_MODEL:
                extra_free = await _get_openrouter_fallback_free_models(client)
                for m_alt in extra_free:
                    if m_alt not in models_to_try:
                        models_to_try.append(m_alt)

            for idx_m, candidate_model in enumerate(models_to_try[:4]):
                # Disattiva il ragionamento verboso (reasoning.enabled=False) così i modelli free
                # come Nemotron/Gemma 4 non bruciano tutti i token pensando senza emettere content.
                payload = {
                    "model": candidate_model,
                    "temperature": 0.2,
                    "max_tokens": 6000,
                    "reasoning": {"enabled": False},
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_content},
                    ],
                }
                try:
                    resp = await client.post(url, headers=headers, json=payload)
                    # Alcuni provider rigettano reasoning.enabled=False con 400: ritenta senza quel campo
                    if resp.status_code == 400:
                        payload_no_r = {k: v for k, v in payload.items() if k != "reasoning"}
                        resp = await client.post(url, headers=headers, json=payload_no_r)
                    resp.raise_for_status()
                    data = resp.json()
                    return _extract_chat_completion_text(data, "OpenRouter")
                except Exception as exc:
                    last_err = exc
                    if idx_m + 1 < min(len(models_to_try), 4):
                        logger.warning(
                            "OpenRouter modello '%s' fallito (%s), provo fallback free '%s'...",
                            candidate_model,
                            exc,
                            models_to_try[idx_m + 1],
                        )
                        continue
                    raise
        raise last_err or RuntimeError("OpenRouter non ha restituito una risposta valida.")

    if provider == "deepseek":
        url = "https://api.deepseek.com/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}"}
        payload = {
            "model": model or "deepseek-chat",
            "temperature": 0.2,
            "max_tokens": 4096,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            return _extract_chat_completion_text(data, "DeepSeek")

    if provider == "openai":
        url = "https://api.openai.com/v1/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}"}
        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("ascii")
            user_content: Any = [
                {"type": "text", "text": user_prompt},
                {"type": "image_url", "image_url": {"url": f"data:{image_mime};base64,{b64}"}},
            ]
        else:
            user_content = user_prompt
        payload = {
            "model": model or "gpt-4o-mini",
            "temperature": 0.2,
            "max_tokens": 4096,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        }
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            return _extract_chat_completion_text(data, "OpenAI")

    raise RuntimeError(f"Provider AI non supportato: {provider}")


async def _call_llm_with_fallback(
    system_prompt: str,
    user_prompt: str,
    image_bytes: bytes | None = None,
    image_mime: str = "image/jpeg",
    user: User | None = None,
    provider_override: str | None = None,
    expect_json: bool = False,
) -> tuple[str, str]:
    """
    Chiama prima le chiavi AI personali dell'utente (se configurate) e poi le chiavi AI del gruppo.
    Se provider_override è impostato su un provider specifico (gemini/openrouter/deepseek/openai),
    usa solo quel provider senza fallback verso altri.
    Ritorna (testo_risposta, provider_e_modello).
    """
    chain = _get_ordered_ai_providers(user=user, require_vision=bool(image_bytes))
    forced = (provider_override or "").strip().lower()
    if forced in ("gemini", "openrouter", "deepseek", "openai"):
        chain = [entry for entry in chain if entry["provider"] == forced]
        if not chain:
            lbl = PROVIDER_DISPLAY_LABELS.get(forced, forced)
            raise RuntimeError(f"Il provider '{lbl}' non è configurato nelle Impostazioni.")
    elif not chain:
        raise RuntimeError("Nessuna chiave AI (Gemini, OpenRouter Free, DeepSeek o OpenAI) configurata nelle Impostazioni.")

    last_exc: Exception | None = None
    for idx, entry in enumerate(chain):
        prov = entry["provider"]
        scope = entry["scope"]
        mname = entry["model"]
        try:
            text = await _call_single_provider(
                prov,
                entry["api_key"],
                mname,
                system_prompt,
                user_prompt,
                image_bytes=image_bytes,
                image_mime=image_mime,
                expect_json=expect_json,
            )
            if forced in ("gemini", "openrouter", "deepseek", "openai"):
                tag = f"{scope} • scelto"
            else:
                tag = scope if idx == 0 else f"{scope} • fallback automatico"
            label = f"{prov} / {mname} ({tag})"
            return text, label
        except Exception as exc:
            last_exc = exc
            if idx + 1 < len(chain):
                nxt = chain[idx + 1]
                logger.warning(
                    "Provider AI %s (%s) non disponibile (%s), passaggio automatico a %s (%s)",
                    prov,
                    scope,
                    exc,
                    nxt["provider"],
                    nxt["scope"],
                )
            else:
                logger.warning("Provider AI %s (%s) fallito (nessun altro fallback LLM): %s", prov, scope, exc)

    raise last_exc or RuntimeError("Tutti i provider AI configurati hanno restituito errore.")


async def verify_ai_keys_live(
    gemini_key: str,
    gemini_model: str,
    openrouter_key: str,
    openrouter_model: str,
    deepseek_key: str,
    deepseek_model: str,
    openai_key: str,
) -> dict[str, dict[str, Any]]:
    """Verifica live (0 token) per Gemini, OpenRouter (solo free), DeepSeek e OpenAI."""
    results: dict[str, dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=12.0) as client:
        # 1. Gemini
        gk = (gemini_key or "").strip()
        gm = (gemini_model or "gemini-2.5-flash").strip()
        if not gk:
            results["gemini"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{gm}",
                    params={"key": gk},
                )
                if resp.status_code == 200:
                    results["gemini"] = {"status": "ok", "ok": True, "message": f"Valida ({gm})"}
                else:
                    err_detail = ""
                    try:
                        err_detail = resp.json().get("error", {}).get("message", "")
                    except Exception:
                        pass
                    list_resp = await client.get(
                        "https://generativelanguage.googleapis.com/v1beta/models",
                        params={"key": gk, "pageSize": 50},
                    )
                    if list_resp.status_code == 200:
                        models_data = list_resp.json().get("models", [])
                        valid_ids = [
                            m.get("name", "").replace("models/", "")
                            for m in models_data
                            if "generateContent" in (m.get("supportedGenerationMethods") or [])
                        ]
                        picks = [m for m in valid_ids if any(k in m for k in ("flash", "gemma-3"))][:4] or valid_ids[:4]
                        sugg = f" Prova: {', '.join(picks)}" if picks else ""
                        results["gemini"] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave valida, ma modello '{gm}' non riconosciuto.{sugg}",
                        }
                    else:
                        msg_clean = f": {err_detail[:90]}" if err_detail else ""
                        results["gemini"] = {
                            "status": "error",
                            "ok": False,
                            "message": f"Chiave Gemini non valida (HTTP {resp.status_code}){msg_clean}",
                        }
            except Exception as exc:
                results["gemini"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 2. OpenRouter (solo modelli free, 0 token consumati)
        ork = (openrouter_key or "").strip()
        orm = (openrouter_model or DEFAULT_OPENROUTER_FREE_MODEL).strip() or DEFAULT_OPENROUTER_FREE_MODEL
        if not ork:
            results["openrouter"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        elif not is_openrouter_free_model(orm):
            results["openrouter"] = {
                "status": "error",
                "ok": False,
                "message": f"Modello '{orm}' non gratuito: usa 'openrouter/free' o un modello ':free'.",
            }
        else:
            try:
                resp = await client.get(
                    "https://openrouter.ai/api/v1/auth/key",
                    headers={"Authorization": f"Bearer {ork}"},
                )
                if resp.status_code == 200:
                    key_data = resp.json().get("data") or {}
                    if key_data.get("disabled"):
                        results["openrouter"] = {
                            "status": "error",
                            "ok": False,
                            "message": "Chiave OpenRouter disabilitata",
                        }
                    else:
                        tier_note = " • solo free"
                        results["openrouter"] = {
                            "status": "ok",
                            "ok": True,
                            "message": f"Valida ({orm}{tier_note})",
                        }
                else:
                    results["openrouter"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["openrouter"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 3. DeepSeek
        dk = (deepseek_key or "").strip()
        dm = (deepseek_model or "deepseek-chat").strip()
        if not dk:
            results["deepseek"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.deepseek.com/models",
                    headers={"Authorization": f"Bearer {dk}"},
                )
                if resp.status_code == 200:
                    bal_note = ""
                    try:
                        b_resp = await client.get(
                            "https://api.deepseek.com/user/balance",
                            headers={"Authorization": f"Bearer {dk}"},
                        )
                        if b_resp.status_code == 200:
                            infos = b_resp.json().get("balance_infos") or []
                            if infos and infos[0].get("total_balance") is not None:
                                bal_note = f", saldo {infos[0]['total_balance']} {infos[0].get('currency', 'USD')}"
                    except Exception:
                        pass
                    results["deepseek"] = {"status": "ok", "ok": True, "message": f"Valida ({dm}{bal_note})"}
                else:
                    results["deepseek"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["deepseek"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

        # 3. OpenAI
        ok_key = (openai_key or "").strip()
        if not ok_key:
            results["openai"] = {"status": "missing", "ok": False, "message": "Non configurata"}
        else:
            try:
                resp = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={"Authorization": f"Bearer {ok_key}"},
                )
                if resp.status_code == 200:
                    results["openai"] = {"status": "ok", "ok": True, "message": "Valida"}
                else:
                    results["openai"] = {
                        "status": "error",
                        "ok": False,
                        "message": f"Chiave non valida (HTTP {resp.status_code})",
                    }
            except Exception as exc:
                results["openai"] = {"status": "error", "ok": False, "message": f"Errore rete: {str(exc)[:80]}"}

    return results


_RSS_FEED_CACHE: dict[str, Any] = {"fetched_at": 0.0, "items": []}
_RSS_CACHE_TTL_SECONDS = 1200  # 20 minuti

_DERBY_PAIRS: tuple[tuple[str, str], ...] = (
    ("inter", "milan"),
    ("roma", "lazio"),
    ("juventus", "torino"),
    ("genoa", "sampdoria"),
    ("fiorentina", "bologna"),
    ("napoli", "roma"),
    ("inter", "juventus"),
    ("milan", "juventus"),
    ("liverpool", "everton"),
    ("arsenal", "tottenham"),
    ("manchester city", "manchester united"),
    ("man city", "man united"),
    ("chelsea", "arsenal"),
    ("chelsea", "tottenham"),
    ("liverpool", "manchester united"),
    ("real madrid", "atletico"),
    ("real madrid", "barcelona"),
    ("barcelona", "espanyol"),
    ("sevilla", "betis"),
    ("bayern", "dortmund"),
    ("psg", "marseille"),
    ("paris", "marseille"),
)


def _norm_team_key(name: str) -> str:
    low = (name or "").lower().strip()
    low = re.sub(r"\b(fc|ac|as|ssc|us|uc|cf|sc|afc|bc|calcio|club)\b", " ", low)
    low = re.sub(r"[^a-z0-9\s]", " ", low)
    return re.sub(r"\s+", " ", low).strip()


def _team_matches_name(a: str, b: str) -> bool:
    na, nb = _norm_team_key(a), _norm_team_key(b)
    if not na or not nb:
        return False
    if na == nb or na in nb or nb in na:
        return True
    toks_a = {t for t in na.split() if len(t) >= 4}
    toks_b = {t for t in nb.split() if len(t) >= 4}
    return bool(toks_a and toks_b and (toks_a & toks_b))


def _is_derby_match(home_team: str, away_team: str) -> bool:
    h = (home_team or "").lower()
    a = (away_team or "").lower()
    for t1, t2 in _DERBY_PAIRS:
        if (t1 in h and t2 in a) or (t2 in h and t1 in a):
            return True
    return False


async def _fetch_all_rss_items_cached() -> list[dict[str, str]]:
    """Scarica in parallelo (con cache 20 min) tutti gli item dai feed RSS configurati."""
    now_ts = time.time()
    if _RSS_FEED_CACHE["items"] and (now_ts - float(_RSS_FEED_CACHE["fetched_at"])) < _RSS_CACHE_TTL_SECONDS:
        return list(_RSS_FEED_CACHE["items"])

    async def _one_feed(client: httpx.AsyncClient, source_name: str, feed_url: str) -> list[dict[str, str]]:
        out: list[dict[str, str]] = []
        try:
            resp = await client.get(feed_url, headers={"User-Agent": "CalcioLab/1.0"})
            if resp.status_code != 200:
                return out
            root = ET.fromstring(resp.text)
            for item in root.findall(".//item")[:40]:
                title = (item.findtext("title") or "").strip()
                desc = re.sub(r"<[^>]+>", " ", (item.findtext("description") or "")).strip()
                link = (item.findtext("link") or "").strip()
                pub = (item.findtext("pubDate") or "").strip()
                if not title:
                    continue
                out.append({
                    "title": title[:180],
                    "snippet": desc[:260],
                    "source": source_name,
                    "published_at": pub[:31] if pub else datetime.now(timezone.utc).strftime("%d/%m/%Y"),
                    "url": link,
                    "_haystack": f"{title} {desc}".lower(),
                })
        except Exception as exc:
            logger.debug("RSS %s non raggiungibile: %s", source_name, exc)
        return out

    items: list[dict[str, str]] = []
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=True) as client:
            batches = await asyncio.gather(*(_one_feed(client, s, u) for s, u in RSS_FEEDS))
            for b in batches:
                items.extend(b)
    except Exception as exc:
        logger.debug("Errore fetch RSS batch: %s", exc)

    if items:
        _RSS_FEED_CACHE["items"] = items
        _RSS_FEED_CACHE["fetched_at"] = now_ts
    return items


_RSS_GENERIC_TOKENS = {
    "real", "city", "united", "club", "sporting", "atletico", "athletic",
    "borussia", "olympique", "saint", "calcio", "palace", "forest",
    "rovers", "wanderers", "albion", "hotspur", "villa", "paris",
    "germain", "hellas", "bayer", "west", "aston", "nottingham", "inter",
}

_TEAM_RSS_ALIASES: dict[str, tuple[str, ...]] = {
    "inter": ("inter", "nerazzurri", "inter milan"),
    "milan": ("milan", "rossoneri", "ac milan"),
    "juventus": ("juventus", "juve", "bianconeri"),
    "napoli": ("napoli", "partenopei"),
    "roma": ("roma", "giallorossi"),
    "lazio": ("lazio", "biancocelesti"),
    "atalanta": ("atalanta", "dea"),
    "fiorentina": ("fiorentina", "viola"),
    "bologna": ("bologna",),
    "real madrid": ("real madrid", "blancos"),
    "atletico madrid": ("atletico madrid", "atletico de madrid", "colchoneros"),
    "barcelona": ("barcelona", "barcellona", "blaugrana"),
    "manchester city": ("manchester city", "man city"),
    "manchester united": ("manchester united", "man utd", "man united"),
    "bayern monaco": ("bayern monaco", "bayern munich", "bayern"),
    "bayern munich": ("bayern munich", "bayern monaco", "bayern"),
    "bayer leverkusen": ("bayer leverkusen", "leverkusen"),
    "borussia dortmund": ("borussia dortmund", "dortmund"),
    "paris saint germain": ("paris saint germain", "paris saint-germain", "psg"),
    "psg": ("psg", "paris saint germain", "paris saint-germain"),
    "tottenham": ("tottenham", "spurs"),
    "newcastle": ("newcastle", "magpies"),
    "aston villa": ("aston villa",),
    "west ham": ("west ham",),
    "athletic club": ("athletic club", "athletic bilbao"),
    "real sociedad": ("real sociedad",),
    "rb lipsia": ("rb lipsia", "rb leipzig", "lipsia", "leipzig"),
    "eintracht francoforte": ("eintracht francoforte", "eintracht frankfurt", "eintracht"),
    "stoccarda": ("stoccarda", "stuttgart"),
}


def _build_team_rss_patterns(team_name: str) -> list[re.Pattern[str]]:
    """Costruisce regex con word-boundary precise per evitare falsi match RSS (es. 'inter'/'intervista', 'real'/'realtà')."""
    norm = _norm_team_key(team_name)
    phrases: list[str] = []
    if norm:
        phrases.append(norm)
    raw_low = re.sub(r"\s+", " ", (team_name or "").strip().lower())
    if raw_low and raw_low not in phrases:
        phrases.append(raw_low)
    for alias in _TEAM_RSS_ALIASES.get(norm, ()):
        if alias not in phrases:
            phrases.append(alias)
    # Token singolo solo se sufficientemente lungo (>=5) e NON ambiguo tra più club
    for tok in norm.split():
        if len(tok) >= 5 and tok not in _RSS_GENERIC_TOKENS and tok not in phrases:
            phrases.append(tok)
    patterns: list[re.Pattern[str]] = []
    for p in phrases:
        if len(p) < 3:
            continue
        patterns.append(re.compile(rf"(?<!\w){re.escape(p)}(?!\w)", re.IGNORECASE))
    return patterns


def _short_rss_date(pub_raw: str) -> str:
    txt = (pub_raw or "").strip()
    if not txt:
        return ""
    m = re.search(r"(\d{1,2})\s+([A-Za-z]{3})", txt)
    if m:
        return f"{m.group(1)} {m.group(2)}"
    m2 = re.search(r"(\d{1,2}/\d{1,2})", txt)
    if m2:
        return m2.group(1)
    return txt[:12]


def _team_matches_rss(haystack: str, patterns: list[re.Pattern[str]]) -> bool:
    return any(pat.search(haystack) for pat in patterns)


async def fetch_match_news_rss(home_team: str, away_team: str) -> list[dict[str, str]]:
    """
    Recupera notizie recenti su infortuni, squalifiche e probabili formazioni
    da fonti sportive affidabili via feed RSS pubblici (con word-boundary e cache condivisa).
    """
    patterns = _build_team_rss_patterns(home_team) + _build_team_rss_patterns(away_team)
    all_items = await _fetch_all_rss_items_cached()
    articles: list[dict[str, str]] = []

    for it in all_items:
        haystack = it.get("_haystack") or f"{it['title']} {it['snippet']}".lower()
        if not _team_matches_rss(haystack, patterns):
            continue
        relevance = 2 if any(kw in haystack for kw in INJURY_KEYWORDS) else 1
        articles.append({
            "title": it["title"],
            "snippet": it["snippet"],
            "source": it["source"],
            "published_at": it["published_at"],
            "url": it["url"],
            "relevance": str(relevance),
        })

    articles.sort(key=lambda a: int(a.get("relevance", "1")), reverse=True)
    return articles[:6]


async def _fetch_api_football_injuries_map(
    db: Session,
    league_dates: dict[str, set[str]],
    user: User | None = None,
) -> tuple[dict[str, list[str]], bool]:
    """
    Se è configurata la chiave API-Football, recupera (con cache DB 6h) gli infortuni/squalifiche
    per le date effettive delle partite del dossier (oltre alla data odierna), così non si perdono
    gli indisponibili delle gare del weekend chieste a metà settimana.
    """
    _, _, apif_key = _resolve_live_keys(user)
    if not apif_key or not league_dates:
        return {}, False

    league_id_by_code = {lg["code"]: lg.get("apif_id") for lg in LEAGUES if lg.get("apif_id")}
    now = datetime.now(timezone.utc)
    season = now.year if now.month >= 7 else now.year - 1
    today_str = now.strftime("%Y-%m-%d")
    injuries_by_team: dict[str, list[str]] = {}
    used_any = False

    async with httpx.AsyncClient(timeout=6.0) as client:
        for lcode in sorted(league_dates.keys()):
            apif_id = league_id_by_code.get(lcode)
            if not apif_id:
                continue
            dates_for_lg = sorted(set(league_dates[lcode]) | {today_str})[:3]
            for target_date in dates_for_lg:
                cache_key = f"apif_injuries_{lcode}_{target_date}"
                cached = db.query(ApiCache).filter(ApiCache.cache_key == cache_key).first()
                raw_list: list[dict[str, Any]] | None = None
                if cached:
                    exp = cached.expires_at
                    if exp.tzinfo is None:
                        exp = exp.replace(tzinfo=timezone.utc)
                    if exp > now:
                        try:
                            raw_list = json.loads(cached.payload_json or "[]")
                            used_any = True
                        except Exception:
                            raw_list = None

                if raw_list is None:
                    try:
                        resp = await client.get(
                            "https://v3.football.api-sports.io/injuries",
                            headers={"x-apisports-key": apif_key},
                            params={"league": apif_id, "season": season, "date": target_date},
                        )
                        if resp.status_code == 200:
                            body = resp.json()
                            raw_list = body.get("response") or []
                            used_any = True
                            exp_at = now + timedelta(hours=6)
                            if cached:
                                cached.payload_json = json.dumps(raw_list[:150], ensure_ascii=False)
                                cached.fetched_at = now
                                cached.expires_at = exp_at
                            else:
                                db.add(ApiCache(
                                    cache_key=cache_key,
                                    source="api_football",
                                    payload_json=json.dumps(raw_list[:150], ensure_ascii=False),
                                    fetched_at=now,
                                    expires_at=exp_at,
                                ))
                            db.commit()
                    except Exception as exc:
                        logger.debug("API-Football injuries %s %s saltato: %s", lcode, target_date, exc)
                        continue

                for entry in (raw_list or []):
                    team_name = str(((entry.get("team") or {}).get("name")) or "").strip()
                    player_name = str(((entry.get("player") or {}).get("name")) or "").strip()
                    reason = str(
                        ((entry.get("player") or {}).get("reason"))
                        or ((entry.get("player") or {}).get("type"))
                        or "indisponibile"
                    ).strip()
                    if not team_name or not player_name:
                        continue
                    tkey = _norm_team_key(team_name)
                    arr = injuries_by_team.setdefault(tkey, [])
                    txt = f"{player_name} ({reason})"
                    if txt not in arr and len(arr) < 6:
                        arr.append(txt)

    return injuries_by_team, used_any


async def _fetch_api_football_advanced_context(
    db: Session,
    analyzed: list[dict[str, Any]],
    user: User | None = None,
) -> tuple[dict[int, dict[str, Any]], dict[str, bool]]:
    """
    Se è configurata la chiave API-Football, recupera (con cache DB) per le partite imminenti:
    - fixture_id corrispondente su API-Football (cache 6h per lega+data)
    - probabili/ufficiali formazioni (lineups, cache 1h se partita entro 24h)
    - previsioni/metriche avanzate fixture (tiri/attacco/difesa/comparativa, cache 6h)
    Restituisce ({match_id: extra_block}, {"advanced_stats_used": bool, "lineups_used": bool}).
    """
    _, _, apif_key = _resolve_live_keys(user)
    if not apif_key or not analyzed:
        return {}, {"advanced_stats_used": False, "lineups_used": False}

    league_id_by_code = {lg["code"]: lg.get("apif_id") for lg in LEAGUES if lg.get("apif_id")}
    now = datetime.now(timezone.utc)
    season = now.year if now.month >= 7 else now.year - 1

    # Raggruppa (league_code, date) per i primi 6 match non demo
    targets = [a for a in analyzed if not a.get("is_demo")][:6]
    if not targets:
        return {}, {"advanced_stats_used": False, "lineups_used": False}

    fixtures_by_ld: dict[tuple[str, str], list[dict[str, Any]]] = {}
    advanced_by_mid: dict[int, dict[str, Any]] = {}
    adv_used = False
    lineups_used = False

    async with httpx.AsyncClient(timeout=6.0) as client:
        for a in targets:
            lcode = str(a.get("league_code") or "")
            apif_id = league_id_by_code.get(lcode)
            if not apif_id:
                continue
            mdate = str(a.get("commence_time") or "")[:10]
            if len(mdate) != 10:
                continue
            ld_key = (lcode, mdate)
            if ld_key not in fixtures_by_ld:
                ck = f"apif_fixtures_{lcode}_{mdate}"
                cached = db.query(ApiCache).filter(ApiCache.cache_key == ck).first()
                flist: list[dict[str, Any]] | None = None
                if cached:
                    exp = cached.expires_at
                    if exp.tzinfo is None:
                        exp = exp.replace(tzinfo=timezone.utc)
                    if exp > now:
                        try:
                            flist = json.loads(cached.payload_json or "[]")
                        except Exception:
                            flist = None
                if flist is None:
                    try:
                        resp = await client.get(
                            "https://v3.football.api-sports.io/fixtures",
                            headers={"x-apisports-key": apif_key},
                            params={"league": apif_id, "season": season, "date": mdate},
                        )
                        if resp.status_code == 200:
                            flist = resp.json().get("response") or []
                            exp_at = now + timedelta(hours=6)
                            if cached:
                                cached.payload_json = json.dumps(flist[:60], ensure_ascii=False)
                                cached.fetched_at = now
                                cached.expires_at = exp_at
                            else:
                                db.add(ApiCache(
                                    cache_key=ck,
                                    source="api_football",
                                    payload_json=json.dumps(flist[:60], ensure_ascii=False),
                                    fetched_at=now,
                                    expires_at=exp_at,
                                ))
                            db.commit()
                    except Exception:
                        flist = []
                fixtures_by_ld[ld_key] = flist or []

            # Trova fixture_id per questa partita
            fid: int | None = None
            for fx in fixtures_by_ld.get(ld_key, []):
                teams = fx.get("teams") or {}
                fh = str((teams.get("home") or {}).get("name") or "")
                fa = str((teams.get("away") or {}).get("name") or "")
                if _team_matches_name(fh, a["home_team"]) and _team_matches_name(fa, a["away_team"]):
                    fid = (fx.get("fixture") or {}).get("id")
                    break
            if not fid:
                continue

            mid = int(a["id"])
            extra: dict[str, Any] = {}

            # 1) Lineups (solo se entro 24h dal calcio d'inizio, cache 1h)
            try:
                ko_dt = datetime.fromisoformat(str(a["commence_time"]).replace("Z", "+00:00"))
                if ko_dt.tzinfo is None:
                    ko_dt = ko_dt.replace(tzinfo=timezone.utc)
                hours_to_ko = (ko_dt - now).total_seconds() / 3600.0
            except Exception:
                hours_to_ko = 99.0

            if -1.0 <= hours_to_ko <= 24.0:
                lck = f"apif_lineups_{fid}"
                lc = db.query(ApiCache).filter(ApiCache.cache_key == lck).first()
                ldata: list[dict[str, Any]] | None = None
                if lc:
                    exp = lc.expires_at
                    if exp.tzinfo is None:
                        exp = exp.replace(tzinfo=timezone.utc)
                    if exp > now:
                        try:
                            ldata = json.loads(lc.payload_json or "[]")
                        except Exception:
                            ldata = None
                if ldata is None:
                    try:
                        r_lu = await client.get(
                            "https://v3.football.api-sports.io/fixtures/lineups",
                            headers={"x-apisports-key": apif_key},
                            params={"fixture": fid},
                        )
                        if r_lu.status_code == 200:
                            ldata = r_lu.json().get("response") or []
                            exp_at = now + timedelta(hours=1)
                            if lc:
                                lc.payload_json = json.dumps(ldata[:4], ensure_ascii=False)
                                lc.fetched_at = now
                                lc.expires_at = exp_at
                            else:
                                db.add(ApiCache(
                                    cache_key=lck,
                                    source="api_football",
                                    payload_json=json.dumps(ldata[:4], ensure_ascii=False),
                                    fetched_at=now,
                                    expires_at=exp_at,
                                ))
                            db.commit()
                    except Exception:
                        ldata = []
                if ldata:
                    lineups_summary: dict[str, Any] = {}
                    for side_lu in ldata[:2]:
                        tname = str((side_lu.get("team") or {}).get("name") or "")
                        formation = str(side_lu.get("formation") or "")
                        starters = [
                            str((p.get("player") or {}).get("name") or "")
                            for p in (side_lu.get("startXI") or [])[:11]
                            if (p.get("player") or {}).get("name")
                        ]
                        side_key = "casa" if _team_matches_name(tname, a["home_team"]) else "trasferta"
                        lineups_summary[side_key] = {
                            "modulo": formation,
                            "titolari": starters[:11],
                        }
                    if lineups_summary:
                        extra["formazioni_ufficiali"] = lineups_summary
                        lineups_used = True

            # 2) Metriche avanzate pre-match (predictions: confronto attacco/difesa/forma/xG-style API-Football, cache 6h)
            pck = f"apif_pred_{fid}"
            pc = db.query(ApiCache).filter(ApiCache.cache_key == pck).first()
            pdata: list[dict[str, Any]] | None = None
            if pc:
                exp = pc.expires_at
                if exp.tzinfo is None:
                    exp = exp.replace(tzinfo=timezone.utc)
                if exp > now:
                    try:
                        pdata = json.loads(pc.payload_json or "[]")
                    except Exception:
                        pdata = None
            if pdata is None:
                try:
                    r_pr = await client.get(
                        "https://v3.football.api-sports.io/predictions",
                        headers={"x-apisports-key": apif_key},
                        params={"fixture": fid},
                    )
                    if r_pr.status_code == 200:
                        pdata = r_pr.json().get("response") or []
                        exp_at = now + timedelta(hours=6)
                        if pc:
                            pc.payload_json = json.dumps(pdata[:1], ensure_ascii=False)
                            pc.fetched_at = now
                            pc.expires_at = exp_at
                        else:
                            db.add(ApiCache(
                                cache_key=pck,
                                source="api_football",
                                payload_json=json.dumps(pdata[:1], ensure_ascii=False),
                                fetched_at=now,
                                expires_at=exp_at,
                            ))
                        db.commit()
                except Exception:
                    pdata = []
            if pdata and isinstance(pdata[0], dict):
                p0 = pdata[0]
                comp = p0.get("comparison") or {}
                teams_p = p0.get("teams") or {}
                h_l5 = ((teams_p.get("home") or {}).get("last_5")) or {}
                a_l5 = ((teams_p.get("away") or {}).get("last_5")) or {}
                extra["metriche_avanzate_api"] = {
                    "comparazione": {
                        k: comp.get(k)
                        for k in ("form", "att", "def", "poisson_distribution", "h2h", "total")
                        if comp.get(k)
                    },
                    "ultime5_attacco_difesa": {
                        "casa": {"att": h_l5.get("att"), "def": h_l5.get("def"), "forma": h_l5.get("form")},
                        "trasferta": {"att": a_l5.get("att"), "def": a_l5.get("def"), "forma": a_l5.get("form")},
                    },
                }
                adv_used = True

            if extra:
                advanced_by_mid[mid] = extra

    return advanced_by_mid, {"advanced_stats_used": adv_used, "lineups_used": lineups_used}


def _unpack_enrichment_result(
    res: tuple[Any, ...],
) -> tuple[dict[int, str], dict[str, list[str]], dict[int, dict[str, Any]], dict[str, Any]]:
    """Supporta sia il ritorno a 4 elementi (con metriche avanzate API) sia eventuali mock a 3 elementi."""
    if len(res) == 4:
        return res[0], res[1], res[2], res[3]
    return res[0], res[1], {}, res[2]


async def _enrich_news_and_injuries_for_matches(
    db: Session,
    analyzed: list[dict[str, Any]],
    news_map: dict[int, str],
    user: User | None = None,
) -> tuple[dict[int, str], dict[str, list[str]], dict[int, dict[str, Any]], dict[str, Any]]:
    """
    Arricchisce automaticamente le partite con:
    - lanci RSS freschi con word-boundary, data e snippet (infortuni, squalifiche, formazioni);
    - infortuni/squalifiche da API-Football sulle date effettive delle partite del dossier;
    - metriche avanzate e formazioni ufficiali da API-Football (se la chiave è configurata).
    """
    enriched_news = dict(news_map)
    rss_matches = 0
    try:
        all_rss = await _fetch_all_rss_items_cached()
    except Exception:
        all_rss = []

    if all_rss:
        for a in analyzed:
            mid = int(a["id"])
            if enriched_news.get(mid):
                rss_matches += 1
                continue
            patterns = _build_team_rss_patterns(a["home_team"]) + _build_team_rss_patterns(a["away_team"])
            hits: list[tuple[int, str]] = []
            for it in all_rss:
                hay = it.get("_haystack") or ""
                if _team_matches_rss(hay, patterns):
                    rel = 2 if any(kw in hay for kw in INJURY_KEYWORDS) else 1
                    dt_lbl = _short_rss_date(it.get("published_at", ""))
                    src_tag = f"{it['source']} {dt_lbl}".strip()
                    snip = (it.get("snippet") or "").strip()
                    snip_clean = f" — {snip[:100]}" if snip and snip.lower() not in it["title"].lower() else ""
                    hits.append((rel, f"[{src_tag}] {it['title']}{snip_clean}"))
            if hits:
                hits.sort(key=lambda x: x[0], reverse=True)
                enriched_news[mid] = " | ".join(t for _, t in hits[:3])[:480]
                rss_matches += 1
    else:
        rss_matches = sum(1 for a in analyzed if enriched_news.get(int(a["id"])))

    league_dates: dict[str, set[str]] = {}
    for a in analyzed:
        lcode = str(a.get("league_code") or "")
        mdate = str(a.get("commence_time") or "")[:10]
        if lcode:
            s = league_dates.setdefault(lcode, set())
            if len(mdate) == 10:
                s.add(mdate)

    injuries_map, injuries_api_used = await _fetch_api_football_injuries_map(db, league_dates, user=user)
    advanced_by_mid, adv_flags = await _fetch_api_football_advanced_context(db, analyzed, user=user)
    return enriched_news, injuries_map, advanced_by_mid, {
        "rss_matches": rss_matches,
        "injuries_api_used": injuries_api_used,
        "advanced_stats_used": adv_flags["advanced_stats_used"],
        "lineups_used": adv_flags["lineups_used"],
    }


def _enforce_max_five_lines(text: str) -> str:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    return "\n".join(lines[:5])


async def get_or_generate_match_news_summary(
    db: Session,
    match: Match,
    user: User,
    force_refresh: bool = False,
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    cached = db.query(AiNewsSummary).filter(AiNewsSummary.match_id == match.id).first()
    if cached and not force_refresh:
        exp = cached.expires_at
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp > now:
            return {
                "match_id": match.id,
                "summary": cached.summary_text,
                "sources": json.loads(cached.sources_json or "[]"),
                "provider": cached.provider,
                "cached": True,
                "requested_by_username": cached.requested_by_username or "",
                "created_at": _iso_utc(cached.created_at),
                "expires_at": _iso_utc(cached.expires_at),
            }

    # Recupera notizie reali via RSS + dati strutturati dal modello Poisson
    articles = await fetch_match_news_rss(match.home_team, match.away_team)
    snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == match.id).all()
    team_stats = db.query(TeamStats).all()
    analysis = build_match_analysis(match, snaps, team_stats)

    today_str = now.strftime("%d/%m/%Y")
    avail_providers = _get_ordered_ai_providers(user=user)
    provider_used = avail_providers[0]["provider"] if avail_providers else "rss_locale"

    if avail_providers:
        _check_and_log_ai_call(db, user, "NEWS_SUMMARY", avail_providers[0]["provider"])
        news_block = (
            "\n".join(
                f"- [{a['source']} | {a['published_at']}] {a['title']} — {a['snippet']}"
                for a in articles
            )
            if articles
            else f"Nessun lancio RSS specifico trovato oggi ({today_str}) sulle fonti consultate (Sky Sport, Gazzetta, Football Italia, BBC Sport)."
        )
        prompt = f"""Partita: {match.home_team} vs {match.away_team} ({match.league_name}, data {match.commence_time.strftime('%d/%m/%Y %H:%M')} UTC).

NOTIZIE RECUPERATE (infortuni, squalifiche, formazioni):
{news_block}

DATI STRUTTURATI DEL MODELLO STATISTICO:
- Gol attesi Poisson: {match.home_team} {analysis['poisson']['lambda_home']} vs {match.away_team} {analysis['poisson']['lambda_away']}
- Probabilità Poisson 1X2: 1={analysis['poisson']['markets']['1X2']['1']['prob_pct']}%, X={analysis['poisson']['markets']['1X2']['X']['prob_pct']}%, 2={analysis['poisson']['markets']['1X2']['2']['prob_pct']}%
- Value bet segnalate dal modello: {len(analysis['value_bets'])}

COMPITO:
Scrivi un riassunto in italiano di MASSIMO 5 RIGHE su infortuni, squalifiche, probabili formazioni e impatto sul quadro statistico fornito.
Cita SEMPRE fonte e data tra parentesi per ogni notizia. Se non ci sono notizie recenti nei feed, dichiaralo chiaramente citando le fonti verificate e la data ({today_str}) e sintetizza i dati statistici forniti."""
        try:
            raw, used_label = await _call_llm_with_fallback(ADVISORY_SYSTEM_PROMPT, prompt, user=user)
            summary_text = _enforce_max_five_lines(raw)
            provider_used = used_label
        except Exception as exc:
            logger.warning("Fallback riassunto notizie dopo errore LLM: %s", exc)
            provider_used = "rss_locale_fallback"
            summary_text = _build_local_news_summary(match, articles, analysis, today_str)
    else:
        summary_text = _build_local_news_summary(match, articles, analysis, today_str)

    expires = now + timedelta(hours=settings.AI_SUMMARY_CACHE_HOURS)
    sources_clean = [
        {
            "title": a["title"],
            "source": a["source"],
            "published_at": a["published_at"],
            "url": a["url"],
        }
        for a in articles
    ]

    if cached:
        cached.summary_text = summary_text
        cached.sources_json = json.dumps(sources_clean, ensure_ascii=False)
        cached.provider = provider_used
        cached.requested_by_username = user.username
        cached.created_at = now
        cached.expires_at = expires
    else:
        cached = AiNewsSummary(
            match_id=match.id,
            summary_text=summary_text,
            sources_json=json.dumps(sources_clean, ensure_ascii=False),
            provider=provider_used,
            requested_by_username=user.username,
            created_at=now,
            expires_at=expires,
        )
        db.add(cached)
    db.commit()

    match_label = f"{match.home_team} - {match.away_team}"
    hist = save_ai_history(
        db=db,
        user=user,
        kind="NEWS_SUMMARY",
        title=f"Notizie AI: {match_label} ({match.league_name})",
        request_data={
            "match_id": match.id,
            "match_label": match_label,
            "league_name": match.league_name,
        },
        response_data={
            "match_id": match.id,
            "match_label": match_label,
            "league_name": match.league_name,
            "summary": summary_text,
            "sources": sources_clean,
            "provider": provider_used,
        },
        provider=provider_used,
    )

    return {
        "match_id": match.id,
        "summary": summary_text,
        "sources": sources_clean,
        "provider": provider_used,
        "cached": False,
        "requested_by_username": user.username,
        "history_id": hist.id,
        "created_at": _iso_utc(now),
        "expires_at": _iso_utc(expires),
    }


def _build_local_news_summary(
    match: Match,
    articles: list[dict[str, str]],
    analysis: dict[str, Any],
    today_str: str,
) -> str:
    lines: list[str] = []
    if articles:
        for a in articles[:3]:
            lines.append(f"• {a['title']} ({a['source']}, {a['published_at']}).")
    else:
        lines.append(
            f"• Nessun aggiornamento specifico su infortuni o squalifiche rilevato nei feed consultati (Sky Sport, Gazzetta, Football Italia, BBC Sport — verifica del {today_str})."
        )
    p = analysis["poisson"]
    m1x2 = p["markets"]["1X2"]
    lines.append(
        f"• Contesto modello Poisson: gol attesi {match.home_team} {p['lambda_home']} vs {match.away_team} {p['lambda_away']} (1: {m1x2['1']['prob_pct']}%, X: {m1x2['X']['prob_pct']}%, 2: {m1x2['2']['prob_pct']}%)."
    )
    if analysis["movements"]:
        top_mv = analysis["movements"][0]
        if abs(top_mv["pct_change"]) >= 3.0:
            lines.append(
                f"• Movimento quote rilevato: {top_mv['market']} {top_mv['selection']} passato da {top_mv['opening_avg_odds']} a {top_mv['current_avg_odds']} ({top_mv['pct_change']:+.1f}%)."
            )
    lines.append(
        "• Nota: sintesi puramente informativa (nessun consiglio di puntata; configura GEMINI_API_KEY o OPENAI_API_KEY in .env per riassunti AI avanzati)."
    )
    return _enforce_max_five_lines("\n".join(lines))


def _collect_upcoming_analyses(
    db: Session,
    limit: int = 30,
    league_name: str | None = None,
    match_ids: list[int] | None = None,
) -> tuple[list[dict[str, Any]], dict[int, str], list[str]]:
    now = datetime.now(timezone.utc)
    all_matches = (
        db.query(Match)
        .filter(Match.status != "FINISHED", Match.commence_time > now)
        .order_by(Match.commence_time.asc())
        .all()
    )
    if not all_matches:
        all_matches = (
            db.query(Match)
            .filter(Match.status != "FINISHED")
            .order_by(Match.commence_time.asc())
            .all()
        )
    if not all_matches:
        all_matches = db.query(Match).order_by(Match.commence_time.asc()).limit(limit).all()

    available_leagues = sorted({m.league_name for m in all_matches if m.league_name})

    if match_ids:
        wanted = set(match_ids)
        # Cerca anche tra tutti i match in DB se l'utente ha selezionato id specifici
        selected_matches = [m for m in all_matches if m.id in wanted]
        if len(selected_matches) < len(wanted):
            extra = db.query(Match).filter(Match.id.in_(wanted)).all()
            seen = {m.id for m in selected_matches}
            for em in extra:
                if em.id not in seen:
                    selected_matches.append(em)
        # Mantieni l'ordine scelto dall'utente
        order_idx = {mid: idx for idx, mid in enumerate(match_ids)}
        selected_matches.sort(key=lambda m: order_idx.get(m.id, 999))
    else:
        filtered = all_matches
        if league_name and league_name.strip() and league_name.upper() != "ALL":
            target = league_name.strip().lower()
            filtered = [m for m in all_matches if m.league_name.lower() == target]
        selected_matches = filtered[:limit]

    team_stats = db.query(TeamStats).all()
    analyzed: list[dict[str, Any]] = []
    sel_ids = [m.id for m in selected_matches]

    news_map: dict[int, str] = {}
    if sel_ids:
        cached_news = db.query(AiNewsSummary).filter(AiNewsSummary.match_id.in_(sel_ids)).all()
        for cn in cached_news:
            news_map[cn.match_id] = cn.summary_text

    recent_idx = build_recent_games_index(db)
    for m in selected_matches:
        snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all()
        analyzed.append(build_match_analysis(m, snaps, team_stats, recent_games_index=recent_idx))

    return analyzed, news_map, available_leagues


def _pre_rank_matches_for_ai(
    analyzed: list[dict[str, Any]],
    profile: str,
    news_map: dict[int, str],
    max_matches: int = 8,
) -> list[dict[str, Any]]:
    """
    Pre-filtra le partite più ricche di segnali quando l'utente non ha selezionato match manuali,
    riducendo il rumore nel prompt (evita l'effetto lost-in-the-middle su 14+ dossier lunghi).
    """
    if len(analyzed) <= max_matches:
        return analyzed

    scored: list[tuple[float, int, dict[str, Any]]] = []
    for idx, a in enumerate(analyzed):
        score = 0.0
        sample = int(a.get("sample_games") or 0)
        score += min(12.0, sample * 1.2)

        # Qualità dei mercati e presenza bookmaker sharp
        quoted_mkts = 0
        has_sharp = False
        best_hybrid_edge = -99.0
        best_profile_fit = 0.0
        for mkt_code in ("1X2", "OU25", "BTTS", "DC", "OU15", "OU35", "DNB"):
            mdata = a.get("markets", {}).get(mkt_code) or {}
            cons = mdata.get("consensus") or {}
            if not cons:
                continue
            quoted_mkts += 1
            if mdata.get("has_sharp"):
                has_sharp = True
            p_src = a["poisson"]["markets"].get(mkt_code) or a["poisson"].get("derived_markets", {}).get(mkt_code) or {}
            for sel, c in cons.items():
                p_info = p_src.get(sel)
                if not p_info:
                    continue
                odd = float(c.get("best_odds") or 1.0)
                hp = compute_hybrid_probability(
                    float(p_info["prob"]),
                    float(c["fair_prob"]),
                    sharp_fair_prob=c.get("sharp_fair_prob"),
                    sample_games=sample if sample > 0 else 8,
                )
                hedge = (hp * odd - 1.0) * 100.0
                if hedge > best_hybrid_edge:
                    best_hybrid_edge = hedge
                if profile == "PRUDENTE" and 1.20 <= odd <= 2.25 and hp >= 0.50:
                    best_profile_fit = max(best_profile_fit, 10.0 + hedge)
                elif profile == "AGGRESSIVO" and odd >= 1.90 and hedge >= 0.0:
                    best_profile_fit = max(best_profile_fit, 8.0 + hedge * 1.3)
                elif profile == "BILANCIATO" and 1.40 <= odd <= 3.15:
                    best_profile_fit = max(best_profile_fit, 8.0 + hedge)

        score += quoted_mkts * 2.5
        if has_sharp:
            score += 8.0
        if best_hybrid_edge > -90.0:
            score += max(-5.0, min(18.0, best_hybrid_edge * 2.0))
        score += max(0.0, min(16.0, best_profile_fit))

        # Bonus per movimenti quote significativi e news
        mvs = a.get("movements") or []
        if mvs and abs(float(mvs[0].get("pct_change") or 0.0)) >= 3.0:
            score += 6.0
        if news_map.get(int(a["id"])):
            score += 4.0
        # Leggera preferenza alle partite più vicine nel tempo
        score += max(0.0, 4.0 - idx * 0.25)
        scored.append((score, -idx, a))

    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    chosen = [a for _, _, a in scored[:max_matches]]
    # Riordina cronologicamente per leggibilità nel dossier
    chosen.sort(key=lambda a: str(a.get("commence_time") or ""))
    return chosen


def _compute_stake_sizing(
    kelly_quarter_pct: float,
    risk_profile: str,
    bankroll: float,
) -> tuple[float, float, float]:
    """Restituisce (stake_pct, stake_units, stake_amount) deterministico da Kelly frazionario."""
    cfg = {
        "PRUDENTE": {"mult": 0.55, "min_pct": 0.5, "max_pct": 2.5},
        "BILANCIATO": {"mult": 1.0, "min_pct": 1.0, "max_pct": 4.5},
        "AGGRESSIVO": {"mult": 1.35, "min_pct": 1.5, "max_pct": 7.0},
    }[risk_profile]

    base = kelly_quarter_pct if kelly_quarter_pct > 0 else cfg["min_pct"]
    pct = max(cfg["min_pct"], min(cfg["max_pct"], base * cfg["mult"]))
    pct = round(pct, 2)
    units = round(max(0.5, min(5.0, round(pct * 2.0) / 2.0)), 1)
    amount = round(max(1.0 if bankroll >= 10 else 0.5, bankroll * pct / 100.0), 2)
    return pct, units, amount


def _build_local_pick_rationale(pick: dict[str, Any]) -> str:
    parts = [
        f"Il modello Poisson assegna {pick['model_prob_pct']}% (quota fair {pick['model_fair_odds']}) "
        f"contro il {pick['market_fair_prob_pct']}% del mercato; la miglior quota {pick['best_odds']} su {pick['best_bookmaker']} "
        f"genera un edge del {pick['edge_pct']:+.2f}% [fiducia {pick['confidence']}]."
    ]
    mv = pick.get("movement")
    if mv and abs(mv.get("pct_change", 0)) >= 2.0:
        trend = "in calo (soldi sul segno)" if mv["pct_change"] < 0 else "in rialzo"
        parts.append(f"Quota {trend} ({mv['pct_change']:+.1f}% dall'apertura).")
    if pick.get("cached_news"):
        first_line = pick["cached_news"].splitlines()[0].lstrip("•- ").strip()
        if first_line and "Nessun aggiornamento specifico" not in first_line:
            parts.append(f"News: {first_line[:130]}")
    return " ".join(parts)


async def _ensure_btts_for_ai_scope(
    db: Session,
    user: User,
    league_name: str | None,
    explicit_ids: list[int],
    max_auto: int = 4,
    include_extra_markets: bool = False,
) -> dict[str, Any]:
    """Scarica on-demand (con cache adattiva 6h / 90m pre-match) le quote reali BTTS (e mercati extra DC/DNB/OU15/OU35 se richiesto) solo per le partite nel perimetro della richiesta AI."""
    now = datetime.now(timezone.utc)
    if explicit_ids:
        target_matches = db.query(Match).filter(Match.id.in_(explicit_ids)).all()
    else:
        q = (
            db.query(Match)
            .filter(Match.status != "FINISHED", Match.commence_time > now)
            .order_by(Match.commence_time.asc())
        )
        all_up = q.all()
        if league_name and league_name.strip() and league_name.upper() != "ALL":
            t_low = league_name.strip().lower()
            all_up = [m for m in all_up if (m.league_name or "").lower() == t_low]
        near_horizon = now + timedelta(hours=72)
        near_matches = [m for m in all_up if (m.commence_time.replace(tzinfo=timezone.utc) if m.commence_time.tzinfo is None else m.commence_time) <= near_horizon]
        pool = near_matches if near_matches else all_up
        target_matches = pool[: max(1, min(4, max_auto))]
    if not target_matches:
        return {"status": "skipped", "fetched_matches": 0, "cached_matches": 0}
    try:
        return await sync_btts_odds_for_matches(
            db,
            target_matches,
            user=user,
            force=False,
            include_extra_markets=include_extra_markets,
        )
    except Exception as exc:
        logger.warning("Sincronizzazione mercati extra on-demand saltata: %s", exc)
        return {"status": "error", "fetched_matches": 0, "cached_matches": 0}


def _compute_league_standings_index(
    all_team_stats: list[TeamStats],
) -> dict[str, list[dict[str, Any]]]:
    """Costruisce la classifica per ogni campionato a partire da TeamStats."""
    by_league: dict[str, list[TeamStats]] = {}
    for row in all_team_stats:
        by_league.setdefault(row.league_code, []).append(row)

    standings_by_league: dict[str, list[dict[str, Any]]] = {}
    for lcode, rows in by_league.items():
        # Deduplica eventuali stagioni multiple tenendo la più aggiornata
        latest_by_team: dict[str, TeamStats] = {}
        for r in rows:
            key = _norm_team_key(r.team_name)
            prev = latest_by_team.get(key)
            if prev is None or (r.played_home + r.played_away) >= (prev.played_home + prev.played_away):
                latest_by_team[key] = r
        ordered = sorted(
            latest_by_team.values(),
            key=lambda r: (
                int(r.points or 0),
                (int(r.goals_for_home or 0) + int(r.goals_for_away or 0))
                - (int(r.goals_against_home or 0) + int(r.goals_against_away or 0)),
                int(r.goals_for_home or 0) + int(r.goals_for_away or 0),
            ),
            reverse=True,
        )
        total_teams = len(ordered)
        top_pts = int(ordered[0].points or 0) if ordered else 0
        top4_pts = int(ordered[min(3, total_teams - 1)].points or 0) if ordered else 0
        bottom3_pts = int(ordered[max(0, total_teams - 3)].points or 0) if ordered else 0

        table: list[dict[str, Any]] = []
        for idx, r in enumerate(ordered, start=1):
            pts = int(r.points or 0)
            gf = int(r.goals_for_home or 0) + int(r.goals_for_away or 0)
            ga = int(r.goals_against_home or 0) + int(r.goals_against_away or 0)
            if total_teams >= 8:
                if idx <= 4 or (top4_pts - pts) <= 3:
                    obiettivo = "vertice/Champions"
                elif idx <= 7:
                    obiettivo = "zona Europa"
                elif idx >= total_teams - 3 or (pts - bottom3_pts) <= 3:
                    obiettivo = "lotta salvezza"
                else:
                    obiettivo = "metà classifica"
            else:
                obiettivo = "alta classifica" if idx <= max(1, total_teams // 2) else "bassa classifica"
            table.append({
                "team_name": r.team_name,
                "team_key": _norm_team_key(r.team_name),
                "rank": idx,
                "total_teams": total_teams,
                "points": pts,
                "goal_diff": gf - ga,
                "pts_from_top": pts - top_pts,
                "pts_from_top4": pts - top4_pts,
                "pts_from_bottom3": pts - bottom3_pts,
                "obiettivo": obiettivo,
            })
        standings_by_league[lcode] = table
    return standings_by_league


def _find_standing_entry(
    standings_by_league: dict[str, list[dict[str, Any]]],
    league_code: str,
    team_name: str,
) -> dict[str, Any] | None:
    table = standings_by_league.get(league_code) or []
    for row in table:
        if _team_matches_name(row["team_name"], team_name):
            return {
                "pos": f"{row['rank']}/{row['total_teams']}",
                "punti": row["points"],
                "diff_reti": row["goal_diff"],
                "distacco_vetta": row["pts_from_top"],
                "distacco_top4": row["pts_from_top4"],
                "margine_salvezza": row["pts_from_bottom3"],
                "obiettivo": row["obiettivo"],
            }
    return None


def _compute_h2h_and_recent_trends(
    db: Session,
    analyzed: list[dict[str, Any]],
) -> tuple[dict[int, dict[str, Any]], dict[tuple[int, str], dict[str, Any]], dict[int, dict[str, Any]]]:
    """
    Calcola da HistoricalMatch e Match nel DB:
    - scontri diretti (H2H) recenti per ciascuna partita;
    - trend ultime 5 partite (gol fatti/subiti, % Over 2.5, % Gol/BTTS, Clean Sheet);
    - calendario / giorni di riposo (affaticamento pre/post match).
    """
    hist_rows = (
        db.query(HistoricalMatch)
        .order_by(HistoricalMatch.match_date.desc())
        .limit(1200)
        .all()
    )
    all_db_matches = db.query(Match).order_by(Match.commence_time.asc()).all()

    # Unifica risultati passati (HistoricalMatch + Match FINISHED con score)
    past_results: list[dict[str, Any]] = []
    for h in hist_rows:
        dt = h.match_date
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        past_results.append({
            "date": dt,
            "home": h.home_team,
            "away": h.away_team,
            "hg": int(h.home_goals),
            "ag": int(h.away_goals),
        })
    for m in all_db_matches:
        if (m.status or "").upper() == "FINISHED" and m.home_score is not None and m.away_score is not None:
            dt = m.commence_time
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            past_results.append({
                "date": dt,
                "home": m.home_team,
                "away": m.away_team,
                "hg": int(m.home_score),
                "ag": int(m.away_score),
            })
    past_results.sort(key=lambda r: r["date"], reverse=True)

    h2h_by_mid: dict[int, dict[str, Any]] = {}
    recent_by_mid_side: dict[tuple[int, str], dict[str, Any]] = {}
    fatigue_by_mid: dict[int, dict[str, Any]] = {}

    for a in analyzed:
        mid = int(a["id"])
        ht = a["home_team"]
        at = a["away_team"]
        try:
            kickoff = datetime.fromisoformat(str(a["commence_time"]).replace("Z", "+00:00"))
            if kickoff.tzinfo is None:
                kickoff = kickoff.replace(tzinfo=timezone.utc)
        except Exception:
            kickoff = datetime.now(timezone.utc)

        # 1) H2H (ultimi 5 precedenti tra le due squadre)
        h2h_games: list[dict[str, Any]] = []
        for r in past_results:
            if r["date"] >= kickoff:
                continue
            same_order = _team_matches_name(r["home"], ht) and _team_matches_name(r["away"], at)
            rev_order = _team_matches_name(r["home"], at) and _team_matches_name(r["away"], ht)
            if same_order or rev_order:
                h2h_games.append({**r, "_same_order": same_order})
                if len(h2h_games) >= 5:
                    break
        if h2h_games:
            home_w = 0
            draws = 0
            away_w = 0
            tot_goals = 0
            scores: list[str] = []
            for g in h2h_games:
                tot_goals += g["hg"] + g["ag"]
                if g["_same_order"]:
                    scores.append(f"{g['hg']}-{g['ag']}")
                    if g["hg"] > g["ag"]:
                        home_w += 1
                    elif g["hg"] == g["ag"]:
                        draws += 1
                    else:
                        away_w += 1
                else:
                    scores.append(f"{g['ag']}-{g['hg']}*")
                    if g["ag"] > g["hg"]:
                        home_w += 1
                    elif g["ag"] == g["hg"]:
                        draws += 1
                    else:
                        away_w += 1
            h2h_by_mid[mid] = {
                "precedenti": len(h2h_games),
                "vittorie_casa": home_w,
                "pareggi": draws,
                "vittorie_trasferta": away_w,
                "media_gol": round(tot_goals / len(h2h_games), 2),
                "ultimi_risultati": scores,
            }

        # 2) Trend ultime 5 partite (gol fatti/subiti, % Over 2.5, % BTTS, Clean Sheet)
        for side_label, team_name in (("casa", ht), ("trasferta", at)):
            team_recent: list[tuple[int, int]] = []
            for r in past_results:
                if r["date"] >= kickoff:
                    continue
                if _team_matches_name(r["home"], team_name):
                    team_recent.append((r["hg"], r["ag"]))
                elif _team_matches_name(r["away"], team_name):
                    team_recent.append((r["ag"], r["hg"]))
                if len(team_recent) >= 5:
                    break
                if team_recent:
                    n = len(team_recent)
                    gfs = [gf for gf, _ in team_recent]
                    gas = [ga for _, ga in team_recent]
                    gf_avg = round(sum(gfs) / n, 2)
                    ga_avg = round(sum(gas) / n, 2)
                    ov25_pct = round(sum(1 for gf, ga in team_recent if gf + ga >= 3) / n * 100.0, 0)
                    btts_pct = round(sum(1 for gf, ga in team_recent if gf >= 1 and ga >= 1) / n * 100.0, 0)
                    cs = sum(1 for _, ga in team_recent if ga == 0)
                    scored_pct = round(sum(1 for gf in gfs if gf >= 1) / n * 100.0, 0)
                    gf_var = sum((x - gf_avg) ** 2 for x in gfs) / n
                    recent_by_mid_side[(mid, side_label)] = {
                        "gare": n,
                        "media_gf": gf_avg,
                        "media_gs": ga_avg,
                        "over25_pct": int(ov25_pct),
                        "btts_pct": int(btts_pct),
                        "a_segno_pct": int(scored_pct),
                        "volatilita_gf": round(gf_var ** 0.5, 2),
                        "clean_sheet": cs,
                    }

        # 3) Calendario / giorni di riposo (da Match schedulati/finiti + HistoricalMatch)
        def _team_rest_info(team_name: str) -> dict[str, Any] | None:
            prev_dt: datetime | None = None
            next_dt: datetime | None = None
            for m in all_db_matches:
                if m.id == mid:
                    continue
                if not (_team_matches_name(m.home_team, team_name) or _team_matches_name(m.away_team, team_name)):
                    continue
                mdt = m.commence_time
                if mdt.tzinfo is None:
                    mdt = mdt.replace(tzinfo=timezone.utc)
                delta_days = (kickoff - mdt).total_seconds() / 86400.0
                if 0.5 <= delta_days <= 21.0:
                    if prev_dt is None or mdt > prev_dt:
                        prev_dt = mdt
                elif -21.0 <= delta_days <= -0.5:
                    if next_dt is None or mdt < next_dt:
                        next_dt = mdt
            if prev_dt is None:
                for r in past_results:
                    delta_days = (kickoff - r["date"]).total_seconds() / 86400.0
                    if 0.5 <= delta_days <= 21.0 and (
                        _team_matches_name(r["home"], team_name) or _team_matches_name(r["away"], team_name)
                    ):
                        prev_dt = r["date"]
                        break
            if prev_dt is None and next_dt is None:
                return None
            days_prev = round((kickoff - prev_dt).total_seconds() / 86400.0, 1) if prev_dt else None
            days_next = round((next_dt - kickoff).total_seconds() / 86400.0, 1) if next_dt else None
            tight = bool((days_prev is not None and days_prev <= 4.0) or (days_next is not None and days_next <= 4.0))
            return {
                "giorni_riposo": days_prev,
                "giorni_prossima_gara": days_next,
                "calendario_fitto": tight,
            }

        h_rest = _team_rest_info(ht)
        a_rest = _team_rest_info(at)
        if h_rest or a_rest:
            fatigue_by_mid[mid] = {"casa": h_rest, "trasferta": a_rest}

    return h2h_by_mid, recent_by_mid_side, fatigue_by_mid


def _build_rich_match_dossier(
    db: Session,
    analyzed: list[dict[str, Any]],
    news_map: dict[int, str],
    injuries_map: dict[str, list[str]],
    profile: str,
    bankroll: float,
    explicit_ids: list[int],
    effective_max: int,
    advanced_by_mid: dict[int, dict[str, Any]] | None = None,
    include_multigol: bool = False,
    only_multigol: bool = False,
) -> tuple[
    list[dict[str, Any]],
    dict[int, dict[str, Any]],
    dict[tuple[int, str, str], dict[str, Any]],
    list[dict[str, Any]],
    dict[str, Any],
]:
    """
    Costruisce il dossier arricchito per l'AI, il lookup delle opzioni reali quotate
    (inclusi mercati extra DC/OU15/OU35/DNB se quotati, MULTIGOL se abilitato/dedicato, e riferimento sharp Pinnacle/Betfair)
    e la baseline deterministica Poisson/Ibrida.
    """
    if only_multigol:
        include_multigol = True
    all_team_stats = db.query(TeamStats).all()
    standings_by_league = _compute_league_standings_index(all_team_stats)
    h2h_by_mid, recent_by_mid_side, fatigue_by_mid = _compute_h2h_and_recent_trends(db, analyzed)
    adv_map = advanced_by_mid or {}

    match_by_id: dict[int, dict[str, Any]] = {}
    option_lookup: dict[tuple[int, str, str], dict[str, Any]] = {}
    dossier: list[dict[str, Any]] = []
    poisson_candidates: list[dict[str, Any]] = []

    standings_hits = 0
    h2h_hits = 0
    fatigue_hits = 0
    derby_hits = 0
    sharp_hits = 0
    mg_derived_hits = 0
    extra_markets_set: set[str] = set()

    for a in analyzed:
        mid = int(a["id"])
        match_by_id[mid] = a
        match_label = f"{a['home_team']} - {a['away_team']}"
        movements_by_key = {(mv["market"], mv["selection"]): mv for mv in a.get("movements", [])}

        # Costruisci mercati quotati reali + option_lookup + candidati Poisson/Ibridi
        markets_dossier: dict[str, list[dict[str, Any]]] = {}
        vb_by_key = {(vb["market"], vb["selection"]): vb for vb in a.get("value_bets", [])}
        sample_g = int(a.get("sample_games") or 8)
        match_has_sharp = False

        all_poisson_mkts = {
            **a["poisson"].get("markets", {}),
            **(a["poisson"].get("derived_markets") or {}),
        }

        for mkt_code in ("1X2", "OU25", "BTTS", "DC", "OU15", "OU35", "DNB"):
            p_sels = all_poisson_mkts.get(mkt_code, {})
            mkt_data = a["markets"].get(mkt_code, {})
            cons_map = mkt_data.get("consensus", {})
            avg_margin = mkt_data.get("avg_margin_pct", 0.0)
            if mkt_data.get("has_sharp"):
                match_has_sharp = True
            mkt_rows: list[dict[str, Any]] = []
            for sel, p_info in p_sels.items():
                if sel not in cons_map:
                    continue
                c = cons_map[sel]
                prob = float(p_info["prob"])
                prob_pct = round(prob * 100.0, 2)
                best_odd = round(float(c["best_odds"]), 2)
                avg_odd = round(float(c.get("avg_odds", best_odd)), 2)
                spread_pct = round(float(c.get("odds_spread_pct", 0.0)), 2)
                bm_count = int(c.get("bookmaker_count", 1))
                sharp_p = c.get("sharp_fair_prob")
                sharp_pct = c.get("sharp_fair_prob_pct")
                sharp_bm = c.get("sharp_bookmaker")
                edge_vs_sharp = c.get("edge_vs_sharp_pct")
                hybrid_prob = compute_hybrid_probability(
                    prob,
                    float(c["fair_prob"]),
                    sharp_fair_prob=sharp_p,
                    sample_games=sample_g if sample_g > 0 else 8,
                )
                hybrid_prob_pct = round(hybrid_prob * 100.0, 2)
                hybrid_edge_pct = round((hybrid_prob * best_odd - 1.0) * 100.0, 2)
                edge_pct = round((prob * best_odd - 1.0) * 100.0, 2)
                kelly_p = min(prob, hybrid_prob) if sharp_p is not None else prob
                kelly_full = ((best_odd - 1.0) * kelly_p - (1.0 - kelly_p)) / max(best_odd - 1.0, 0.01)
                kelly_q_pct = round(max(0.0, kelly_full * 0.25) * 100.0, 2)
                mv = movements_by_key.get((mkt_code, sel))
                vb_match = vb_by_key.get((mkt_code, sel))
                if vb_match:
                    conf_score = int(vb_match["confidence_score"])
                    conf_label = vb_match["confidence"]
                else:
                    conf_score = int(min(95, max(30, round(hybrid_prob_pct * 0.7 + max(0.0, hybrid_edge_pct) * 3.5 + 15))))
                    conf_label = (
                        "Alto"
                        if (hybrid_edge_pct >= 4.0 and hybrid_prob_pct >= 45.0)
                        else ("Medio" if (hybrid_edge_pct >= 1.0 or (hybrid_prob >= 0.55 and hybrid_edge_pct >= -1.5)) else "Basso")
                    )
                stake_pct, stake_units, stake_amount = _compute_stake_sizing(kelly_q_pct, profile, bankroll)

                opt_info = {
                    "match_id": mid,
                    "league_name": a["league_name"],
                    "match_label": match_label,
                    "commence_time": a["commence_time"],
                    "market": mkt_code,
                    "selection": sel,
                    "best_odds": best_odd,
                    "best_bookmaker": c["best_bookmaker"],
                    "model_prob_pct": prob_pct,
                    "model_fair_odds": p_info["fair_odds"],
                    "market_fair_prob_pct": c["fair_prob_pct"],
                    "sharp_fair_prob_pct": sharp_pct,
                    "sharp_bookmaker": sharp_bm,
                    "edge_vs_sharp_pct": edge_vs_sharp,
                    "hybrid_prob_pct": hybrid_prob_pct,
                    "hybrid_edge_pct": hybrid_edge_pct,
                    "edge_pct": edge_pct,
                    "confidence": conf_label,
                    "confidence_score": conf_score,
                    "kelly_quarter_pct": kelly_q_pct,
                    "suggested_stake_pct": stake_pct,
                    "suggested_stake_units": stake_units,
                    "suggested_stake_amount": stake_amount,
                    "movement": (
                        {
                            "opening_avg_odds": mv["opening_avg_odds"],
                            "current_avg_odds": mv["current_avg_odds"],
                            "pct_change": mv["pct_change"],
                            "direction": mv["direction"],
                        }
                        if mv
                        else None
                    ),
                    "cached_news": news_map.get(mid),
                }
                if not only_multigol:
                    option_lookup[(mid, mkt_code, sel)] = opt_info
                row_mkt: dict[str, Any] = {
                    "esito": sel,
                    "prob_poisson_pct": prob_pct,
                    "prob_mercato_fair_pct": c["fair_prob_pct"],
                    "prob_ibrida_pct": hybrid_prob_pct,
                    "miglior_quota": best_odd,
                    "quota_media": avg_odd,
                    "spread_vs_media_pct": spread_pct,
                    "bookmaker": c["best_bookmaker"],
                    "num_bookmaker": bm_count,
                    "aggio_medio_pct": avg_margin,
                    "edge_pct": edge_pct,
                    "edge_ibrido_pct": hybrid_edge_pct,
                }
                if sharp_pct is not None:
                    row_mkt["prob_sharp_fair_pct"] = sharp_pct
                    row_mkt["sharp_bookmaker"] = sharp_bm
                    row_mkt["edge_vs_sharp_pct"] = edge_vs_sharp
                mkt_rows.append(row_mkt)

                # Ranking per baseline Poisson/Ibrida (solo quando non siamo in modalità dedicata solo Multigol)
                if not only_multigol:
                    if profile == "PRUDENTE":
                        in_band = 1.20 <= best_odd <= 2.25 and hybrid_prob_pct >= 46.0 and hybrid_edge_pct >= -1.0
                        score = (hybrid_prob_pct * 1.2) + (conf_score * 0.85) + (hybrid_edge_pct * 2.5) - max(0.0, best_odd - 2.2) * 18.0
                    elif profile == "AGGRESSIVO":
                        in_band = best_odd >= 1.95 and edge_pct >= 3.0
                        score = (hybrid_edge_pct * 3.8) + (best_odd * 11.0) + (conf_score * 0.4)
                    else:
                        in_band = 1.45 <= best_odd <= 3.15 and hybrid_edge_pct >= 1.0
                        score = (hybrid_edge_pct * 3.0) + (conf_score * 0.85) + (hybrid_prob_pct * 0.55)
                    if in_band:
                        score += 25.0
                    if edge_vs_sharp is not None and edge_vs_sharp >= 0.0:
                        score += 7.0
                    if mv and mv.get("direction") == "CALO":
                        score += 6.0
                    if vb_match or explicit_ids or (hybrid_prob >= 0.45 and hybrid_edge_pct >= -2.5):
                        poisson_candidates.append({**opt_info, "_score": score, "_in_band": in_band})
            if mkt_rows:
                markets_dossier[mkt_code] = mkt_rows
                if mkt_code in ("DC", "OU15", "OU35", "DNB") and not only_multigol:
                    extra_markets_set.add(mkt_code)

        if match_has_sharp:
            sharp_hits += 1

        # Mercato MULTIGOL (tutte le 18 fasce: Partita, Casa, Ospite)
        mg_poisson_all = (a["poisson"].get("derived_markets") or {}).get("MULTIGOL") or {}
        mg_mkt_derived = a.get("multigol_market") or {}
        if mg_mkt_derived:
            mg_derived_hits += 1
        if include_multigol and mg_poisson_all:
            mg_rows: list[dict[str, Any]] = []
            for sel, p_info in mg_poisson_all.items():
                prob = float(p_info["prob"])
                prob_pct = round(prob * 100.0, 2)
                mkt_der = mg_mkt_derived.get(sel)
                if mkt_der:
                    mkt_fair_prob = float(mkt_der["market_fair_prob"])
                    mkt_fair_prob_pct = float(mkt_der["market_fair_prob_pct"])
                    ref_odd = float(mkt_der["est_adm_odds"])
                    bm_label = "Stima ADM (da Totals)"
                    source_tag = "derived_from_totals"
                else:
                    mkt_fair_prob = prob
                    mkt_fair_prob_pct = prob_pct
                    ref_odd = float(p_info["est_adm_odds"])
                    bm_label = "Quota rif. ADM (Poisson)"
                    source_tag = "poisson_ref"

                hybrid_prob = compute_hybrid_probability(
                    prob,
                    mkt_fair_prob,
                    sharp_fair_prob=mkt_fair_prob if mkt_der else None,
                    sample_games=sample_g if sample_g > 0 else 8,
                )
                hybrid_prob_pct = round(hybrid_prob * 100.0, 2)
                edge_pct = round((prob * ref_odd - 1.0) * 100.0, 2)
                hybrid_edge_pct = round((hybrid_prob * ref_odd - 1.0) * 100.0, 2)
                kelly_full = ((ref_odd - 1.0) * hybrid_prob - (1.0 - hybrid_prob)) / max(ref_odd - 1.0, 0.01)
                kelly_q_pct = round(max(0.0, kelly_full * 0.25) * 100.0, 2)
                conf_score = int(min(92, max(35, round(hybrid_prob_pct * 0.8 + max(0.0, hybrid_edge_pct) * 2.5 + 10))))
                conf_label = "Alto" if hybrid_prob_pct >= 68.0 else ("Medio" if hybrid_prob_pct >= 50.0 else "Basso")
                stake_pct, stake_units, stake_amount = _compute_stake_sizing(kelly_q_pct, profile, bankroll)

                opt_mg = {
                    "match_id": mid,
                    "league_name": a["league_name"],
                    "match_label": match_label,
                    "commence_time": a["commence_time"],
                    "market": "MULTIGOL",
                    "selection": sel,
                    "best_odds": ref_odd,
                    "best_bookmaker": bm_label,
                    "is_estimated_odds": True,
                    "model_prob_pct": prob_pct,
                    "model_fair_odds": p_info["fair_odds"],
                    "market_fair_prob_pct": mkt_fair_prob_pct,
                    "sharp_fair_prob_pct": mkt_fair_prob_pct if mkt_der else None,
                    "sharp_bookmaker": "Totals De-Vig" if mkt_der else None,
                    "edge_vs_sharp_pct": None,
                    "hybrid_prob_pct": hybrid_prob_pct,
                    "hybrid_edge_pct": hybrid_edge_pct,
                    "edge_pct": edge_pct,
                    "confidence": conf_label,
                    "confidence_score": conf_score,
                    "kelly_quarter_pct": kelly_q_pct,
                    "suggested_stake_pct": stake_pct,
                    "suggested_stake_units": stake_units,
                    "suggested_stake_amount": stake_amount,
                    "movement": None,
                    "cached_news": news_map.get(mid),
                }
                option_lookup[(mid, "MULTIGOL", sel)] = opt_mg
                row_mg: dict[str, Any] = {
                    "esito": sel,
                    "prob_poisson_pct": prob_pct,
                    "quota_fair_poisson": p_info["fair_odds"],
                    "quota_rif_adm": ref_odd,
                    "quota_stimata": True,
                    "fonte_quota": source_tag,
                }
                if mkt_der:
                    row_mg["prob_mercato_totals_pct"] = mkt_fair_prob_pct
                    row_mg["prob_ibrida_pct"] = hybrid_prob_pct
                    row_mg["edge_vs_totals_pct"] = round((prob * float(mkt_der["market_fair_odds"]) - 1.0) * 100.0, 2)
                mg_rows.append(row_mg)

                # In modalità dedicata Multigol Consigliato, popola anche la baseline/fallback locale
                if only_multigol:
                    if profile == "PRUDENTE":
                        mg_in_band = 1.20 <= ref_odd <= 1.75 and hybrid_prob_pct >= 62.0
                        mg_score = (hybrid_prob_pct * 1.4) + (12.0 if mkt_der else 0.0) - abs(ref_odd - 1.45) * 20.0
                    elif profile == "AGGRESSIVO":
                        mg_in_band = 1.75 <= ref_odd <= 2.90 and hybrid_prob_pct >= 36.0
                        mg_score = (hybrid_prob_pct * 0.8) + (ref_odd * 14.0) + (10.0 if mkt_der else 0.0)
                    else:
                        mg_in_band = 1.38 <= ref_odd <= 2.15 and hybrid_prob_pct >= 50.0
                        mg_score = (hybrid_prob_pct * 1.15) + (12.0 if mkt_der else 0.0) - abs(ref_odd - 1.65) * 16.0
                    if mg_in_band:
                        mg_score += 25.0
                    poisson_candidates.append({**opt_mg, "_score": mg_score, "_in_band": mg_in_band})
            if mg_rows:
                if only_multigol:
                    # Sposta le quote classiche in contesto sola-lettura e lascia SOLO MULTIGOL selezionabile in mercati
                    base_context_markets = {k: v for k, v in markets_dossier.items() if k in ("1X2", "OU25")}
                    markets_dossier = {"MULTIGOL": mg_rows}
                else:
                    base_context_markets = None
                    markets_dossier["MULTIGOL"] = mg_rows
                extra_markets_set.add("MULTIGOL")
        else:
            base_context_markets = None

        # Classifica e motivazioni
        h_stand = _find_standing_entry(standings_by_league, a["league_code"], a["home_team"])
        a_stand = _find_standing_entry(standings_by_league, a["league_code"], a["away_team"])
        if h_stand or a_stand:
            standings_hits += 1

        # Spaccato casa / trasferta
        hs = a.get("home_stats") or {}
        as_ = a.get("away_stats") or {}
        ph = int(hs.get("played_home", 0))
        pa = int(as_.get("played_away", 0))
        home_split = (
            {
                "gare_casa": ph,
                "media_gf_casa": round(float(hs.get("goals_for_home", 0)) / ph, 2),
                "media_gs_casa": round(float(hs.get("goals_against_home", 0)) / ph, 2),
            }
            if ph > 0
            else None
        )
        away_split = (
            {
                "gare_trasferta": pa,
                "media_gf_trasferta": round(float(as_.get("goals_for_away", 0)) / pa, 2),
                "media_gs_trasferta": round(float(as_.get("goals_against_away", 0)) / pa, 2),
            }
            if pa > 0
            else None
        )

        # Mercati derivati di copertura (1X, X2, Over 1.5, Under 3.5, DNB)
        derived = a["poisson"].get("derived_markets") or {}
        coverage_probs: dict[str, float] = {}
        if derived.get("DC"):
            coverage_probs["1X_pct"] = derived["DC"]["1X"]["prob_pct"]
            coverage_probs["X2_pct"] = derived["DC"]["X2"]["prob_pct"]
        if derived.get("OU15"):
            coverage_probs["Over15_pct"] = derived["OU15"]["Over 1.5"]["prob_pct"]
        if derived.get("OU35"):
            coverage_probs["Under35_pct"] = derived["OU35"]["Under 3.5"]["prob_pct"]
        if derived.get("DNB"):
            coverage_probs["1_DNB_pct"] = derived["DNB"]["1 DNB"]["prob_pct"]
            coverage_probs["2_DNB_pct"] = derived["DNB"]["2 DNB"]["prob_pct"]

        # Infortuni API-Football per casa/trasferta
        h_inj = injuries_map.get(_norm_team_key(a["home_team"])) or []
        a_inj = injuries_map.get(_norm_team_key(a["away_team"])) or []
        injuries_block = None
        if h_inj or a_inj:
            injuries_block = {"casa": h_inj, "trasferta": a_inj}

        h2h_info = h2h_by_mid.get(mid)
        if h2h_info:
            h2h_hits += 1
        fatigue_info = fatigue_by_mid.get(mid)
        if fatigue_info:
            fatigue_hits += 1
        is_derby = _is_derby_match(a["home_team"], a["away_team"])
        if is_derby:
            derby_hits += 1

        recent_block = None
        r_home = recent_by_mid_side.get((mid, "casa"))
        r_away = recent_by_mid_side.get((mid, "trasferta"))
        if r_home or r_away:
            recent_block = {"casa": r_home, "trasferta": r_away}

        # Sintesi compatta Multigol (sempre presente come supporto tattico anche se il mercato MULTIGOL non è giocabile)
        mg_summary = {
            lbl: {
                "prob_pct": mg_poisson_all[lbl]["prob_pct"],
                "fair": mg_poisson_all[lbl]["fair_odds"],
            }
            for lbl in ("MG 1-3", "MG 1-4", "MG 2-4", "MG 2-5", "MG Casa 1-3", "MG Ospite 1-2")
            if lbl in mg_poisson_all
        }

        entry_dossier: dict[str, Any] = {
            "match_id": mid,
            "partita": match_label,
            "campionato": a["league_name"],
            "orario": a["commence_time"][:16],
            "is_derby": is_derby,
            "campione_gare_min": a.get("sample_games", min(ph, pa)),
            "forma": {"casa": a.get("home_form", ""), "trasferta": a.get("away_form", "")},
            "gol_attesi_poisson": {
                "casa": a["poisson"]["lambda_home"],
                "trasferta": a["poisson"]["lambda_away"],
            },
            "top_risultati_esatti": [
                f"{ts['score']} ({ts['probability']}%)" for ts in (a["poisson"].get("top_scores") or [])[:4]
            ],
            "mercati_copertura_poisson": coverage_probs,
            "multigol_riferimento": mg_summary,
            "mercati": markets_dossier,
            **(
                {"contesto_quote_base": base_context_markets}
                if base_context_markets
                else {}
            ),
            "movimenti_quote": [
                {
                    "mercato": mv["market"],
                    "esito": mv["selection"],
                    "apertura": mv["opening_avg_odds"],
                    "attuale": mv["current_avg_odds"],
                    "variazione_pct": mv["pct_change"],
                    "direzione": mv["direction"],
                }
                for mv in a.get("movements", [])[:4]
            ],
        }
        if h_stand or a_stand:
            entry_dossier["classifica"] = {"casa": h_stand, "trasferta": a_stand}
        if home_split or away_split:
            entry_dossier["rendimento_casa_trasferta"] = {"casa": home_split, "trasferta": away_split}
        if recent_block:
            entry_dossier["trend_ultime_5"] = recent_block
        if h2h_info:
            entry_dossier["scontri_diretti_h2h"] = h2h_info
        if fatigue_info:
            entry_dossier["calendario_e_riposo"] = fatigue_info
        if news_map.get(mid):
            entry_dossier["notizie_rss"] = news_map[mid][:480]
        if injuries_block:
            entry_dossier["infortuni_api"] = injuries_block
        if adv_map.get(mid):
            entry_dossier.update(adv_map[mid])

        dossier.append(entry_dossier)

    # Calcola baseline deterministica Poisson (max 1 per partita)
    poisson_candidates.sort(key=lambda c: (c["_in_band"], c["_score"]), reverse=True)
    poisson_baseline: list[dict[str, Any]] = []
    used_p_matches: set[int] = set()
    for c in poisson_candidates:
        if c["match_id"] in used_p_matches:
            continue
        used_p_matches.add(c["match_id"])
        clean_p = {k: v for k, v in c.items() if not k.startswith("_")}
        clean_p["rationale"] = _build_local_pick_rationale(clean_p)
        poisson_baseline.append(clean_p)
        if len(poisson_baseline) >= effective_max:
            break

    context_signals = {
        "matches_in_dossier": len(dossier),
        "standings_used": standings_hits > 0,
        "h2h_matches": h2h_hits,
        "fatigue_matches": fatigue_hits,
        "derbies_detected": derby_hits,
        "sharp_matches": sharp_hits,
        "extra_markets_quoted": sorted(extra_markets_set),
        "multigol_enabled": include_multigol,
        "only_multigol": only_multigol,
        "multigol_market_derived_matches": mg_derived_hits,
        "time_decay_active": True,
    }
    return dossier, match_by_id, option_lookup, poisson_baseline, context_signals


def _build_active_ai_prompt(
    username: str,
    profile: str,
    bankroll: float,
    dossier: list[dict[str, Any]],
    effective_max: int,
    explicit_ids: list[int],
    bet_mode: str = "SINGOLE",
    include_risk_warning: bool = True,
    only_multigol: bool = False,
) -> str:
    """Costruisce il prompt strutturato (con CoT ordinato e regola anti-overconfidence) per Consigli AI e Confronta AI."""
    profile_rules = {
        "PRUDENTE": (
            "privilegia alta probabilità reale (stima AI >= 50%), quote contenute (~1.20–2.25) e bassa varianza; "
            "se disponibili in 'mercati' sfrutta mercati di copertura reali (DC 1X/X2, OU15 Over 1.5, DNB, OU35 Under 3.5); "
            "se una gara ha qualche incognita proponi comunque l'esito più prudente con confidence Basso/Medio e stake ridotto (0.5–1.0u), "
            "riservando passed_matches (NO BET) solo a vere trappole estreme"
        ),
        "BILANCIATO": (
            "cerca il miglior equilibrio tra stima probabilistica AI, valore matematico (edge_ibrido_pct e edge_vs_sharp_pct), "
            "classifica/motivazioni, forma recente, H2H, spread tra bookmaker e movimenti quote (fascia indicativa ~1.45–3.15); "
            "usa passed_matches (NO BET) solo per vere trappole estreme contraddette da più segnali forti (es. quota in forte rialzo + assenze pesanti confermate)"
        ),
        "AGGRESSIVO": (
            "punta su quote più alte (>= 1.90) ed edge interessanti dove almeno due segnali concreti "
            "(forma recente, classifica, H2H, spread bookmaker / edge_vs_sharp_pct, calo quota o news) "
            "supportano uno scenario tattico credibile, accettando maggiore varianza; usa passed_matches solo se una gara è totalmente priva di logica"
        ),
    }[profile]

    if bet_mode == "MULTIPLA":
        if explicit_ids:
            selection_rule = (
                f"Modalità MULTIPLA (selezione manuale utente): l'utente ha scelto espressamente queste {len(dossier)} partite. "
                f"Inserisci in 'picks' il miglior esito coerente col profilo {profile} (max 1 per partita) per tutte le {len(dossier)} partite scelte, "
                f"segnalando eventuali gare più delicate tramite trap_risk e key_factors_contra; "
                f"usa 'passed_matches' solo se una partita è una trappola estrema con segnali chiaramente contrari."
            )
        else:
            selection_rule = (
                f"Modalità MULTIPLA: scegli autonomamente {effective_max} selezioni coerenti dal dossier "
                f"(massimo 1 giocata per partita, cercando di arrivare a {effective_max} gambe solide evitando gare con trap_risk Alto). "
                f"Usa 'passed_matches' con parsimonia solo per vere trappole estreme."
            )
    else:
        if explicit_ids:
            selection_rule = (
                f"Selezione manuale utente: l'utente ha scelto ESATTAMENTE queste {len(dossier)} partite perché vuole un'indicazione concreta su ciascuna. "
                f"Inserisci in 'picks' la miglior giocata (massimo 1 per partita) per TUTTE le {len(dossier)} partite selezionate: "
                f"se una partita è equilibrata o rischiosa NON scartarla come NO BET, ma proponi comunque l'esito più solido "
                f"evidenziando onestamente trap_risk ('Medio' o 'Alto'), confidence ('Basso'), stake ridotto (0.5–1.0u) e rischi in key_factors_contra. "
                f"Lascia 'passed_matches' vuoto ([]) salvo impossibilità assoluta di lettura."
            )
        else:
            selection_rule = (
                f"Scegli autonomamente le {effective_max} migliori giocate dal dossier (massimo 1 per partita), puntando a fornire effettivamente {effective_max} proposte concrete "
                f"(o leggermente meno solo se il dossier ha meno gare giocabili). "
                f"Usa 'passed_matches' (NO BET) con parsimonia SOLO per vere trappole estreme, non per scartare partite semplicemente equilibrate "
                f"(per quelle basta ridurre confidence e stake_units)."
            )

    available_market_codes = sorted({mkt for d in dossier for mkt in d.get("mercati", {}).keys()})
    markets_hint = " | ".join(available_market_codes) if available_market_codes else "1X2 | OU25"
    allowed_sels: list[str] = []
    if "1X2" in available_market_codes:
        allowed_sels.extend(["1", "X", "2"])
    if "OU25" in available_market_codes:
        allowed_sels.extend(["Over 2.5", "Under 2.5"])
    if "BTTS" in available_market_codes:
        allowed_sels.extend(["Gol", "NoGol"])
    if "DC" in available_market_codes:
        allowed_sels.extend(["1X", "X2", "12"])
    if "OU15" in available_market_codes:
        allowed_sels.extend(["Over 1.5", "Under 1.5"])
    if "OU35" in available_market_codes:
        allowed_sels.extend(["Over 3.5", "Under 3.5"])
    if "DNB" in available_market_codes:
        allowed_sels.extend(["1 DNB", "2 DNB"])
    if "MULTIGOL" in available_market_codes:
        allowed_sels.extend([
            "MG 1-2", "MG 1-3", "MG 1-4", "MG 1-5", "MG 2-3", "MG 2-4", "MG 2-5", "MG 2-6", "MG 3-5", "MG 3-6",
            "MG Casa 1-2", "MG Casa 1-3", "MG Casa 1-4", "MG Casa 2-4",
            "MG Ospite 1-2", "MG Ospite 1-3", "MG Ospite 1-4", "MG Ospite 2-4",
        ])
    sels_hint = " | ".join(allowed_sels) if allowed_sels else "1 | X | 2 | Over 2.5 | Under 2.5"
    if only_multigol:
        multigol_note = (
            "\n6. MODALITÀ DEDICATA MULTIGOL CONSIGLIATO: devi proporre ESCLUSIVAMENTE giocate del mercato `MULTIGOL` "
            "(Partita: MG 1-2..MG 3-6, Casa: MG Casa 1-2..MG Casa 2-4, Ospite: MG Ospite 1-2..MG Ospite 2-4) "
            "presenti in `mercati.MULTIGOL`. Usa `contesto_quote_base`, gol attesi Poisson, volatilità ultime 5 gare, "
            "H2H, classifica e notizie per individuare la fascia Multigol più solida per il profilo richiesto "
            "(sulle partite più equilibrate o volatili preferisci fasce protettive più ampie come MG 1-4, MG 1-5 o MG 2-5 invece di dichiarare NO BET)."
        )
    elif "MULTIGOL" in available_market_codes:
        multigol_note = (
            "\n6. MERCATO MULTIGOL ABILITATO: dentro `mercati.MULTIGOL` hai tutte le fasce partita, casa e ospite con `quota_rif_adm` (stimata da linee alternate_totals o Poisson fair con aggio ~5.5%). Puoi scegliere MULTIGOL quando la distribuzione gol attesi e la volatilità delle ultime 5 gare rendono la fascia più solida di 1X2/O/U (es. MG 1-3, MG 2-4, MG 2-5, MG Casa 1-3, MG Ospite 1-2)."
        )
    else:
        multigol_note = ""

    summary_key = "strategy_summary" if include_risk_warning else "overall_view"
    risk_line = (
        '\n  "risk_warning": "1 breve frase di gestione del rischio e gioco responsabile",'
        if include_risk_warning
        else ""
    )

    return f"""Agisci come analista calcistico senior e selettore attivo per Calcio Lab.
Utente: {username} | Profilo: {profile} ({profile_rules}).
Modalità: {bet_mode} | Bankroll di riferimento: {bankroll}€.
{selection_rule}

METODO DI RAGIONAMENTO OBBLIGATORIO (prima di emettere ogni pronostico):
1. NON copiare ciecamente l'edge più alto di Poisson: confronta SEMPRE `prob_poisson_pct`, `prob_sharp_fair_pct` (Pinnacle/Betfair se presente), `prob_mercato_fair_pct` e `prob_ibrida_pct`.
2. ANCORAGGIO ANTI-OVERCONFIDENCE REALISTICO: il consenso sharp/mercato incorpora già informazioni su rose e liquidità, quindi NON discostare `ai_prob_pct` di oltre ±7-8 punti percentuali rispetto a `prob_sharp_fair_pct` (o `prob_mercato_fair_pct`) a meno di segnali forti e convergenti. NOTA IMPORTANTE SUI BOOKMAKER ADM: un `edge_vs_sharp_pct` leggermente negativo (tra -5% e 0%) è del tutto normale per via dell'aggio dei bookmaker europei/ADM e NON è da solo motivo per dichiarare NO BET! Segnala invece `trap_risk: Alto` (o scarta solo nei casi estremi) quando `edge_vs_sharp_pct < -8%` unito a forte rialzo quota o assenze pesanti confermate.
3. Integra TUTTI i segnali del dossier: classifica e motivazioni, spaccato casa/trasferta, trend e volatilità ultime 5 gare, scontri diretti (H2H), calendario/riposo, flag derby, movimenti quote, notizie RSS (con data/snippet), infortuni API e (se presenti) formazioni/metriche avanzate.
4. RAGIONA PRIMA DI DECIDERE: per ogni giocata compila PRIMA `key_factors_pro`, `key_factors_contra`, `delta_vs_poisson` e `trap_risk`, e SOLO DOPO fissa `ai_prob_pct`, `market` e `selection`.
5. Usa ESCLUSIVAMENTE `match_id`, mercati ({markets_hint}) ed esiti ({sels_hint}) effettivamente presenti dentro "mercati" di quella partita nel dossier JSON. NON inventare mai quote, partite, mercati non quotati o assenze non presenti nei dati.{multigol_note}

DOSSIER PARTITE ARRICCHITO (JSON):
{json.dumps(dossier, ensure_ascii=False)}

Rispondi SOLO con un oggetto JSON valido (nessun testo extra, nessun markdown) mantenendo esattamente quest'ordine dei campi (prima fattori e rischi, poi probabilità e scelta):
{{
  "{summary_key}": "2-3 frasi concrete in italiano che riassumono la lettura complessiva, il criterio seguito e i segnali decisivi",{risk_line}
  "picks": [
    {{
      "match_id": 123,
      "key_factors_pro": ["fattore concreto 1 dai dati", "fattore concreto 2 dai dati"],
      "key_factors_contra": ["rischio concreto 1"],
      "delta_vs_poisson": "es. -4% rispetto a Poisson per allineamento a Pinnacle e turno europeo ravvicinato",
      "trap_risk": "Basso | Medio | Alto",
      "ai_prob_pct": 58.0,
      "market": "{markets_hint}",
      "selection": "{sels_hint}",
      "confidence": "Alto | Medio | Basso",
      "stake_units": 1.5,
      "rationale": "2 frasi concrete in italiano che sintetizzano perché hai scelto proprio questo esito rispetto alle alternative"
    }}
  ],
  "passed_matches": []
}}
(Compila `passed_matches` con oggetti `{{"match_id": ..., "trap_risk": "Alto", "reason": "..."}}` SOLO in caso di vere trappole estreme; altrimenti lascialo `[]`.)"""


def _clamp_profile_stake(
    stake_units_raw: Any,
    profile: str,
    bankroll: float,
    fallback_units: float,
    trap_risk: str | None = None,
) -> tuple[float, float, float]:
    """Normalizza e vincola lo stake suggerito dall'AI entro i limiti del profilo di rischio."""
    bounds = {
        "PRUDENTE": {"min_pct": 0.5, "max_pct": 2.5},
        "BILANCIATO": {"min_pct": 1.0, "max_pct": 4.5},
        "AGGRESSIVO": {"min_pct": 1.5, "max_pct": 7.0},
    }[profile]
    try:
        su = float(stake_units_raw)
    except Exception:
        su = float(fallback_units)
    if trap_risk == "Alto":
        su = min(su, 1.5 if profile != "PRUDENTE" else 1.0)
    su = round(max(0.5, min(5.0, su)), 1)
    stake_pct = round(max(bounds["min_pct"], min(bounds["max_pct"], su)), 2)
    stake_units = round(max(0.5, min(5.0, round(stake_pct * 2.0) / 2.0)), 1)
    stake_amt = round(max(1.0 if bankroll >= 10 else 0.5, bankroll * stake_pct / 100.0), 2)
    return stake_pct, stake_units, stake_amt


def _parse_and_validate_ai_decision(
    raw_text: str,
    match_by_id: dict[int, dict[str, Any]],
    option_lookup: dict[tuple[int, str, str], dict[str, Any]],
    profile: str,
    bankroll: float,
    effective_max: int,
) -> dict[str, Any]:
    """
    Estrae, valida e normalizza la decisione strutturata dell'AI:
    - verifica ogni (match_id, market, selection) contro le quote reali nel DB;
    - estrae ai_prob_pct, ai_edge_pct, delta_vs_poisson, trap_risk, pro/contro;
    - riconosce e valida eventuali partite scartate (NO BET / PASSA).
    """
    parsed = _extract_json_object(raw_text)
    summary = str(
        parsed.get("strategy_summary")
        or parsed.get("overall_view")
        or parsed.get("sintesi")
        or ""
    ).strip()
    risk_warning = str(parsed.get("risk_warning") or "").strip()

    def _resolve_mid(item: dict[str, Any]) -> int | None:
        mid: int | None = None
        raw_mid = item.get("match_id") if item.get("match_id") is not None else item.get("id")
        if raw_mid is not None:
            try:
                mid = int(raw_mid)
            except Exception:
                m_num = re.search(r"\d+", str(raw_mid))
                if m_num:
                    mid = int(m_num.group(0))
        if mid not in match_by_id:
            p_lbl = str(item.get("partita") or item.get("match_label") or item.get("match") or "").lower()
            if p_lbl:
                for cand_id, cand_m in match_by_id.items():
                    if cand_m["home_team"].lower() in p_lbl and cand_m["away_team"].lower() in p_lbl:
                        mid = cand_id
                        break
        if mid not in match_by_id and len(match_by_id) == 1:
            mid = next(iter(match_by_id.keys()))
        return mid if (mid is not None and mid in match_by_id) else None

    def _clean_factors(val: Any) -> list[str]:
        if isinstance(val, list):
            return [str(x).strip()[:160] for x in val if str(x).strip()][:3]
        if isinstance(val, str) and val.strip():
            return [val.strip()[:160]]
        return []

    def _clean_trap(val: Any) -> str | None:
        t = str(val or "").strip().capitalize()
        return t if t in ("Basso", "Medio", "Alto") else None

    raw_picks = None
    for list_key in ("picks", "pronostici", "recommendations", "selections", "giocate", "bets"):
        if isinstance(parsed.get(list_key), list):
            raw_picks = parsed[list_key]
            break
    if raw_picks is None:
        if any(k in parsed for k in ("market", "mercato", "selection", "esito")):
            raw_picks = [parsed]
        else:
            raw_picks = []

    validated_picks: list[dict[str, Any]] = []
    passed_matches: list[dict[str, Any]] = []
    seen_pick_mids: set[int] = set()
    seen_pass_mids: set[int] = set()

    pass_tokens = {"passa", "pass", "no bet", "nobet", "no_bet", "skip", "salta", "nessuna", "nessun esito", "evita"}

    for rp in raw_picks:
        if not isinstance(rp, dict):
            continue
        mid = _resolve_mid(rp)
        if mid is None or mid in seen_pick_mids:
            continue
        m_obj = match_by_id[mid]
        raw_mkt = str(rp.get("market") or rp.get("mercato") or "")
        raw_sel = str(
            rp.get("selection")
            or rp.get("esito")
            or rp.get("pick")
            or rp.get("segno")
            or rp.get("outcome")
            or ""
        )
        if raw_sel.strip().lower() in pass_tokens or raw_mkt.strip().lower() in pass_tokens:
            if mid not in seen_pass_mids:
                seen_pass_mids.add(mid)
                passed_matches.append({
                    "match_id": mid,
                    "match_label": f"{m_obj['home_team']} - {m_obj['away_team']}",
                    "league_name": m_obj["league_name"],
                    "trap_risk": _clean_trap(rp.get("trap_risk")) or "Alto",
                    "reason": str(rp.get("rationale") or rp.get("reason") or "Partita troppo incerta per il profilo scelto.").strip()[:260],
                })
            continue

        mkt_norm, sel_norm = _normalize_market_selection(
            raw_mkt,
            raw_sel,
            home_team=m_obj.get("home_team", ""),
            away_team=m_obj.get("away_team", ""),
        )
        opt = option_lookup.get((mid, mkt_norm, sel_norm))
        if not opt:
            for (k_mid, _, k_sel), val in option_lookup.items():
                if k_mid == mid and k_sel.lower() == sel_norm.lower():
                    opt = val
                    break
        if not opt:
            continue

        seen_pick_mids.add(mid)
        trap_risk = _clean_trap(rp.get("trap_risk"))
        conf_raw = str(rp.get("confidence") or rp.get("fiducia") or "").strip().capitalize()
        conf = conf_raw if conf_raw in ("Alto", "Medio", "Basso") else opt["confidence"]

        ai_prob_pct: float | None = None
        ai_edge_pct: float | None = None
        raw_ai_prob = rp.get("ai_prob_pct") if rp.get("ai_prob_pct") is not None else rp.get("prob_ai_pct")
        if raw_ai_prob is not None:
            try:
                val_p = float(str(raw_ai_prob).replace("%", "").replace(",", ".").strip())
                if 0.0 < val_p <= 1.0:
                    val_p *= 100.0
                if 3.0 <= val_p <= 97.0:
                    ai_prob_pct = round(val_p, 1)
                    ai_edge_pct = round(((ai_prob_pct / 100.0) * float(opt["best_odds"]) - 1.0) * 100.0, 2)
            except Exception:
                ai_prob_pct = None

        delta_vs_poisson = str(rp.get("delta_vs_poisson") or rp.get("poisson_adjustment") or "").strip()[:200] or None
        key_pro = _clean_factors(rp.get("key_factors_pro") or rp.get("pro"))
        key_contra = _clean_factors(rp.get("key_factors_contra") or rp.get("contro") or rp.get("risks"))

        su_raw = rp.get("stake_units") if rp.get("stake_units") is not None else rp.get("stake", opt["suggested_stake_units"])
        stake_pct, stake_units, stake_amt = _clamp_profile_stake(
            su_raw, profile, bankroll, opt["suggested_stake_units"], trap_risk=trap_risk
        )
        rationale = (
            str(
                rp.get("rationale")
                or rp.get("motivazione")
                or rp.get("spiegazione")
                or rp.get("motivo")
                or ""
            ).strip()
            or _build_local_pick_rationale(opt)
        )

        validated_picks.append({
            **{k: v for k, v in opt.items() if not k.startswith("_") and k != "cached_news"},
            "confidence": conf,
            "suggested_stake_units": stake_units,
            "suggested_stake_pct": stake_pct,
            "suggested_stake_amount": stake_amt,
            "ai_prob_pct": ai_prob_pct,
            "ai_edge_pct": ai_edge_pct,
            "delta_vs_poisson": delta_vs_poisson,
            "trap_risk": trap_risk,
            "key_factors_pro": key_pro,
            "key_factors_contra": key_contra,
            "rationale": rationale,
        })
        if len(validated_picks) >= effective_max:
            break

    raw_passed = parsed.get("passed_matches") or parsed.get("scartate") or parsed.get("no_bet") or []
    if isinstance(raw_passed, list):
        for pm in raw_passed:
            if not isinstance(pm, dict):
                continue
            mid = _resolve_mid(pm)
            if mid is None or mid in seen_pick_mids or mid in seen_pass_mids:
                continue
            m_obj = match_by_id[mid]
            reason = str(pm.get("reason") or pm.get("motivazione") or pm.get("rationale") or "").strip()
            if not reason:
                reason = "Partita scartata dall'AI per rischio elevato o assenza di valore reale."
            seen_pass_mids.add(mid)
            passed_matches.append({
                "match_id": mid,
                "match_label": f"{m_obj['home_team']} - {m_obj['away_team']}",
                "league_name": m_obj["league_name"],
                "trap_risk": _clean_trap(pm.get("trap_risk")) or "Medio",
                "reason": reason[:260],
            })

    return {
        "summary": summary,
        "risk_warning": risk_warning,
        "picks": validated_picks,
        "passed_matches": passed_matches,
        "raw_picks_preview": str(raw_picks)[:300],
    }


def _compute_accumulator_summary(
    selected: list[dict[str, Any]],
    bankroll: float,
) -> dict[str, Any] | None:
    if len(selected) < 2:
        return None
    comb_odds = 1.0
    comb_prob = 1.0
    comb_ai_prob = 1.0
    has_ai_probs = all(p.get("ai_prob_pct") is not None for p in selected)
    for p in selected:
        comb_odds *= float(p["best_odds"])
        comb_prob *= float(p["model_prob_pct"]) / 100.0
        if has_ai_probs:
            comb_ai_prob *= float(p["ai_prob_pct"]) / 100.0
    eff_prob = comb_ai_prob if has_ai_probs else comb_prob
    comb_ev_edge = (eff_prob * comb_odds - 1.0) * 100.0
    kelly_acc = ((comb_odds - 1.0) * eff_prob - (1.0 - eff_prob)) / max(comb_odds - 1.0, 0.01)
    acc_pct = round(max(0.5, min(2.5, max(0.0, kelly_acc * 0.25) * 100.0)), 2)
    acc_units = round(max(0.5, min(2.5, round(acc_pct * 2.0) / 2.0)), 1)
    acc_amount = round(max(1.0 if bankroll >= 10 else 0.5, bankroll * acc_pct / 100.0), 2)
    out: dict[str, Any] = {
        "legs_count": len(selected),
        "combined_odds": round(comb_odds, 2),
        "combined_model_prob_pct": round(comb_prob * 100.0, 2),
        "combined_edge_pct": round(comb_ev_edge, 2),
        "suggested_stake_pct": acc_pct,
        "suggested_stake_units": acc_units,
        "suggested_stake_amount": acc_amount,
        "potential_return": round(acc_amount * comb_odds, 2),
    }
    if has_ai_probs:
        out["combined_ai_prob_pct"] = round(comb_ai_prob * 100.0, 2)
    return out


async def generate_bet_recommendations(
    db: Session,
    user: User,
    risk_profile: str = "BILANCIATO",
    bet_mode: str = "SINGOLE",
    max_picks: int = 3,
    bankroll: float = 100.0,
    league_name: str | None = None,
    match_ids: list[int] | None = None,
    provider_override: str | None = None,
    include_btts: bool = True,
    include_multigol: bool = False,
    only_multigol: bool = False,
) -> dict[str, Any]:
    if only_multigol:
        include_multigol = True
    profile = risk_profile.strip().upper()
    if profile not in ("PRUDENTE", "BILANCIATO", "AGGRESSIVO"):
        profile = "BILANCIATO"

    mode = bet_mode.strip().upper()
    if mode not in ("SINGOLE", "MULTIPLA"):
        mode = "SINGOLE"

    explicit_ids = [int(mid) for mid in (match_ids or [])][:10]
    effective_max = len(explicit_ids) if explicit_ids else max_picks

    forced_prov = (provider_override or "").strip().lower()
    if forced_prov not in ("gemini", "openrouter", "deepseek", "openai"):
        forced_prov = ""
    avail_providers = _get_ordered_ai_providers(user=user)
    if forced_prov:
        avail_providers = [p for p in avail_providers if p["provider"] == forced_prov]
        if not avail_providers:
            lbl = PROVIDER_DISPLAY_LABELS.get(forced_prov, forced_prov)
            raise RuntimeError(f"Il provider '{lbl}' non è configurato nelle Impostazioni.")

    if include_btts or include_multigol:
        await _ensure_btts_for_ai_scope(
            db,
            user=user,
            league_name=league_name,
            explicit_ids=explicit_ids,
            max_auto=max(effective_max, 5),
            include_extra_markets=(profile == "PRUDENTE" or bool(explicit_ids) or include_multigol),
        )

    fetch_limit = 20 if avail_providers else 30
    analyzed_all, news_map, available_leagues = _collect_upcoming_analyses(
        db, limit=fetch_limit, league_name=league_name, match_ids=explicit_ids or None
    )

    pre_filtered_from: int | None = None
    if avail_providers and not explicit_ids and len(analyzed_all) > 8:
        pre_filtered_from = len(analyzed_all)
        analyzed = _pre_rank_matches_for_ai(analyzed_all, profile, news_map, max_matches=8)
    else:
        analyzed = analyzed_all

    injuries_map: dict[str, list[str]] = {}
    advanced_by_mid: dict[int, dict[str, Any]] = {}
    news_signals: dict[str, Any] = {
        "rss_matches": sum(1 for a in analyzed if news_map.get(int(a["id"]))),
        "injuries_api_used": False,
        "advanced_stats_used": False,
        "lineups_used": False,
    }
    if avail_providers and analyzed:
        news_map, injuries_map, advanced_by_mid, news_signals = _unpack_enrichment_result(
            await _enrich_news_and_injuries_for_matches(db, analyzed, news_map, user=user)
        )

    dossier, match_by_id, option_lookup, poisson_selected, dossier_signals = _build_rich_match_dossier(
        db=db,
        analyzed=analyzed,
        news_map=news_map,
        injuries_map=injuries_map,
        profile=profile,
        bankroll=bankroll,
        explicit_ids=explicit_ids,
        effective_max=effective_max,
        advanced_by_mid=advanced_by_mid,
        include_multigol=include_multigol,
        only_multigol=only_multigol,
    )
    context_signals = {**dossier_signals, **news_signals}
    if pre_filtered_from is not None:
        context_signals["pre_filtered_from"] = pre_filtered_from

    # Selezione di default dal motore statistico locale (fallback garantito se AI assente o fallisce)
    selected: list[dict[str, Any]] = [
        {k: v for k, v in p.items() if not k.startswith("_") and k != "cached_news"}
        for p in poisson_selected
    ]
    passed_matches: list[dict[str, Any]] = []
    selection_mode = "local_fallback"

    profile_desc = {
        "PRUDENTE": "profilo Prudente (priorità a probabilità più alte, quote contenute e volatilità ridotta)",
        "BILANCIATO": "profilo Bilanciato (equilibrio tra edge positivo, solidità statistica e quota)",
        "AGGRESSIVO": "profilo Aggressivo (ricerca di edge elevati e quote più alte con maggiore varianza)",
    }[profile]

    strategy_summary = ""
    risk_warning = (
        "Gioca responsabilmente (18+, bookmaker ADM): anche con edge matematico positivo la varianza sul singolo evento resta alta; "
        "non superare il budget prefissato."
    )
    provider_used = "motore-statistico-locale"

    if avail_providers and dossier:
        _check_and_log_ai_call(db, user, "RECOMMENDATIONS", avail_providers[0]["provider"])
        llm_prompt = _build_active_ai_prompt(
            username=user.username,
            profile=profile,
            bankroll=bankroll,
            dossier=dossier,
            effective_max=effective_max,
            explicit_ids=explicit_ids,
            bet_mode=mode,
            include_risk_warning=True,
            only_multigol=only_multigol,
        )
        try:
            raw, used_label = await _call_llm_with_fallback(
                ADVISORY_SYSTEM_PROMPT,
                llm_prompt,
                user=user,
                provider_override=forced_prov or None,
                expect_json=True,
            )
            decision = _parse_and_validate_ai_decision(
                raw_text=raw,
                match_by_id=match_by_id,
                option_lookup=option_lookup,
                profile=profile,
                bankroll=bankroll,
                effective_max=effective_max,
            )
            if decision["picks"] or decision["passed_matches"]:
                selected = decision["picks"]
                passed_matches = decision["passed_matches"]
                if decision["summary"]:
                    strategy_summary = decision["summary"]
                if decision["risk_warning"]:
                    risk_warning = decision["risk_warning"]
                provider_used = used_label
                selection_mode = "ai_active"
            else:
                logger.warning(
                    "Consigli AI scelta attiva: 0 pick validi e 0 pass; uso fallback statistico locale. Preview=%s",
                    decision["raw_picks_preview"],
                )
                provider_used = "motore-statistico-locale-fallback"
        except Exception as exc:
            logger.warning("Fallback consigli AI locale dopo errore LLM: %s", exc)
            provider_used = "motore-statistico-locale-fallback"

    accumulator = _compute_accumulator_summary(selected, bankroll) if mode == "MULTIPLA" else None

    if not strategy_summary:
        if not selected and passed_matches:
            strategy_summary = (
                f"Con {profile_desc} l'AI ha scelto di NON forzare giocate ({len(passed_matches)} partite scartate come NO BET "
                f"per rischio trappola o incertezza troppo alta). Controlla le motivazioni nella sezione partite scartate."
            )
        elif not selected:
            strategy_summary = (
                "Nessuna partita disponibile rispetta i filtri selezionati al momento. "
                "Prova a rimuovere il filtro campionato o sincronizzare nuove partite."
            )
        elif mode == "MULTIPLA" and accumulator:
            strategy_summary = (
                f"Multipla da {accumulator['legs_count']} selezioni costruita con {profile_desc}: "
                f"quota totale {accumulator['combined_odds']} (probabilità stimata Poisson {accumulator['combined_model_prob_pct']}%, "
                f"edge combinato {accumulator['combined_edge_pct']:+.1f}%). Stake prudente suggerito: {accumulator['suggested_stake_amount']}€ ({accumulator['suggested_stake_units']}u)."
            )
        else:
            avg_edge = round(sum(p["edge_pct"] for p in selected) / len(selected), 2)
            strategy_summary = (
                f"Selezionate {len(selected)} giocate singole con {profile_desc}, "
                f"edge medio {avg_edge:+.2f}% rispetto alle migliori quote ADM disponibili e gestione stake tramite Kelly frazionario."
            )

    result_payload = {
        "risk_profile": profile,
        "bet_mode": mode,
        "bankroll": bankroll,
        "league_filter": league_name or "ALL",
        "strategy_summary": strategy_summary,
        "risk_warning": risk_warning,
        "picks": selected,
        "passed_matches": passed_matches,
        "selection_mode": selection_mode,
        "context_signals": context_signals,
        "accumulator": accumulator,
        "available_leagues": available_leagues,
        "provider": provider_used,
    }
    picks_word = "giocata" if len(selected) == 1 else "giocate"
    lg_suffix = f" • {league_name}" if league_name and league_name.upper() != "ALL" else ""
    title_prefix = "Multigol Consigliato" if only_multigol else "Consigli"
    hist = save_ai_history(
        db=db,
        user=user,
        kind="RECOMMENDATIONS",
        title=f"{title_prefix} {profile} • {mode} ({len(selected)} {picks_word}){lg_suffix}",
        request_data={
            "risk_profile": profile,
            "bet_mode": mode,
            "max_picks": effective_max,
            "bankroll": bankroll,
            "league_name": league_name or "ALL",
            "match_ids": explicit_ids,
        },
        response_data=result_payload,
        provider=provider_used,
    )

    # Registra automaticamente i pronostici AI (e la baseline Poisson) per tracking post-partita
    try:
        if selected:
            record_ai_pick_evaluations(
                db,
                history_id=hist.id,
                user_id=user.id,
                source_kind="RECOMMENDATIONS",
                provider=provider_used,
                model_name="",
                risk_profile=profile,
                picks=selected,
            )
        if selection_mode == "ai_active" and poisson_selected:
            record_ai_pick_evaluations(
                db,
                history_id=hist.id,
                user_id=user.id,
                source_kind="POISSON_BASELINE",
                provider="poisson",
                model_name="poisson-dixon-coles",
                risk_profile=profile,
                picks=poisson_selected,
            )
    except Exception as eval_exc:
        logger.debug("Registrazione AiPickEvaluation saltata: %s", eval_exc)

    return {
        **result_payload,
        "history_id": hist.id,
        "created_at": _iso_utc(hist.created_at),
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }


async def _build_enriched_chat_context(
    db: Session,
    user: User,
    message: str,
    enrich_external: bool = True,
) -> dict[str, Any]:
    """
    Costruisce il contesto unificato per Chat AI e Confronto Chat AI:
    - individua le partite citate esplicitamente nel messaggio e le mette in cima con dossier completo;
    - arricchisce fino a 8 partite (classifica, casa/trasferta, trend+volatilità ultime 5, H2H,
      riposo/fatica, quote sharp Pinnacle, probabilità ibrida, RSS con data/snippet, infortuni API);
    - include un riepilogo leggero delle altre partite in calendario + stats utente e classifica gruppo.
    """
    analyzed_all, news_map, _ = _collect_upcoming_analyses(db, limit=25)
    msg_low = (message or "").lower()

    mentioned: list[dict[str, Any]] = []
    others: list[dict[str, Any]] = []
    for a in analyzed_all:
        h_pats = _build_team_rss_patterns(a["home_team"])
        a_pats = _build_team_rss_patterns(a["away_team"])
        if _team_matches_rss(msg_low, h_pats) or _team_matches_rss(msg_low, a_pats):
            mentioned.append(a)
        else:
            others.append(a)

    focus_matches = (mentioned + others)[:8]
    focus_ids = {int(a["id"]) for a in focus_matches}
    remaining_matches = [a for a in analyzed_all if int(a["id"]) not in focus_ids]

    injuries_map: dict[str, list[str]] = {}
    advanced_by_mid: dict[int, dict[str, Any]] = {}
    if enrich_external and focus_matches:
        news_map, injuries_map, advanced_by_mid, _ = _unpack_enrichment_result(
            await _enrich_news_and_injuries_for_matches(db, focus_matches, news_map, user=user)
        )

    rich_dossier, _, _, _, _ = _build_rich_match_dossier(
        db=db,
        analyzed=focus_matches,
        news_map=news_map,
        injuries_map=injuries_map,
        profile="BILANCIATO",
        bankroll=100.0,
        explicit_ids=[int(a["id"]) for a in focus_matches],
        effective_max=len(focus_matches) or 3,
        advanced_by_mid=advanced_by_mid,
        include_multigol=True,
    )

    user_stats = compute_user_stats(user.bets)
    leaderboard = compute_group_leaderboard(db)

    compact_all = [
        {
            "partita": f"{a['home_team']} - {a['away_team']}",
            "campionato": a["league_name"],
            "orario": a["commence_time"][:16],
            "is_derby": _is_derby_match(a["home_team"], a["away_team"]),
            "forma": {"casa": a.get("home_form", ""), "trasferta": a.get("away_form", "")},
            "gol_attesi": {"casa": a["poisson"]["lambda_home"], "trasferta": a["poisson"]["lambda_away"]},
            "poisson_1x2": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["1X2"].items()},
            "migliori_quote_1x2": a["markets"]["1X2"]["best_odds"],
            "migliori_quote_ou25": a["markets"]["OU25"]["best_odds"],
            "value_bet_modello": [
                {
                    "mercato": vb["market"],
                    "esito": vb["selection"],
                    "prob_poisson_pct": vb["model_prob_pct"],
                    "prob_ibrida_pct": vb.get("hybrid_prob_pct"),
                    "miglior_quota": vb["best_odds"],
                    "bookmaker": vb["best_bookmaker"],
                    "edge_pct": vb["edge_pct"],
                    "edge_vs_sharp_pct": vb.get("edge_vs_sharp_pct"),
                    "fiducia": vb["confidence"],
                    "kelly_quarto_pct": vb["kelly_quarter_pct"],
                }
                for vb in a["value_bets"][:3]
            ],
            "movimenti_principali": [
                {
                    "mercato": mv["market"],
                    "esito": mv["selection"],
                    "variazione_pct": mv["pct_change"],
                    "direzione": mv["direction"],
                }
                for mv in a["movements"][:2]
            ],
        }
        for a in analyzed_all
    ]

    return {
        "utente_corrente": {
            "nome": user.username,
            "giocate_totali": user_stats["total_bets"],
            "roi_pct": user_stats["roi_pct"],
            "profitto": user_stats["total_profit"],
            "win_rate_pct": user_stats["win_rate_pct"],
            "clv_medio_pct": user_stats["clv"]["avg_clv_pct"],
        },
        "classifica_gruppo": [
            {
                "pos": r["rank"],
                "nome": r["username"],
                "roi_pct": r["roi_pct"],
                "profitto": r["total_profit"],
                "serie_vincite": r["current_win_streak"],
                "clv_medio_pct": r["avg_clv_pct"],
            }
            for r in leaderboard
        ],
        "dossier_partite_principali": rich_dossier,
        "altre_partite_calendario": [
            {
                "partita": f"{a['home_team']} - {a['away_team']}",
                "campionato": a["league_name"],
                "orario": a["commence_time"][:16],
                "migliori_quote_1x2": a["markets"]["1X2"]["best_odds"],
                "top_value_bet": (
                    {
                        "mercato": a["value_bets"][0]["market"],
                        "esito": a["value_bets"][0]["selection"],
                        "quota": a["value_bets"][0]["best_odds"],
                        "edge_pct": a["value_bets"][0]["edge_pct"],
                    }
                    if a["value_bets"]
                    else None
                ),
            }
            for a in remaining_matches
        ],
        # Mantenuto per il fallback locale deterministico
        "partite_in_programma": compact_all,
    }


async def chat_with_assistant(
    db: Session,
    user: User,
    message: str,
    history: list[dict[str, str]] | None = None,
    provider_override: str | None = None,
) -> dict[str, Any]:
    forced_prov = (provider_override or "").strip().lower()
    if forced_prov not in ("gemini", "openrouter", "deepseek", "openai"):
        forced_prov = ""
    avail_providers = _get_ordered_ai_providers(user=user)
    if forced_prov:
        avail_providers = [p for p in avail_providers if p["provider"] == forced_prov]
        if not avail_providers:
            lbl = PROVIDER_DISPLAY_LABELS.get(forced_prov, forced_prov)
            raise RuntimeError(f"Il provider '{lbl}' non è configurato nelle Impostazioni.")

    context_obj = await _build_enriched_chat_context(
        db, user, message, enrich_external=bool(avail_providers)
    )
    # Per il prompt LLM omettiamo il campo duplicato 'partite_in_programma' (teniamo dossier completo + calendario compatto)
    llm_context = {k: v for k, v in context_obj.items() if k != "partite_in_programma"}

    reply: str | None = None
    provider_used = "locale"
    if avail_providers:
        _check_and_log_ai_call(db, user, "CHAT", avail_providers[0]["provider"])
        hist_text = ""
        if history:
            recent = history[-6:]
            hist_text = "\nCronologia recente:\n" + "\n".join(
                f"{h.get('role', 'user')}: {h.get('content', '')}" for h in recent
            )
        prompt = f"""DATI REALI ATTUALI DI CALCIO LAB (JSON):
{json.dumps(llm_context, ensure_ascii=False)}
{hist_text}

DOMANDA DELL'UTENTE ({user.username}):
{message}

Rispondi in italiano basandoti SOLO sui dati forniti sopra.
Hai il dossier completo (classifica, casa/trasferta, trend ultime 5, H2H, riposo, quote sharp Pinnacle, probabilità ibrida, movimenti quote, RSS con data/snippet e infortuni) sulle partite principali/richieste.
Se l'utente chiede consigli sulle giocate (singole, multiple, schedina o stake), integra tutti i segnali (non solo Poisson), rispetta l'ancoraggio al mercato sharp per evitare overconfidence, indica uno stake prudente in unità/% bankroll e segnala eventuali trappole (NO BET). Non inventare mai partite o quote assenti nel JSON."""
        try:
            reply, provider_used = await _call_llm_with_fallback(
                ADVISORY_SYSTEM_PROMPT,
                prompt,
                user=user,
                provider_override=forced_prov or None,
            )
        except Exception as exc:
            logger.warning("Errore LLM chat, uso risposta locale: %s", exc)
            if forced_prov:
                lbl = PROVIDER_DISPLAY_LABELS.get(forced_prov, forced_prov)
                raise RuntimeError(f"Errore dal provider {lbl}: {str(exc)[:180]}")

    if reply is None:
        # Risposta locale intelligente basata sui dati strutturati del DB quando non c'è chiave API
        reply = _build_local_chat_reply(message, context_obj)
        provider_used = "locale"

    clean_msg = message.strip()
    hist = save_ai_history(
        db=db,
        user=user,
        kind="CHAT",
        title=clean_msg[:140],
        request_data={"message": clean_msg},
        response_data={"message": clean_msg, "reply": reply, "provider": provider_used},
        provider=provider_used,
    )
    return {
        "reply": reply,
        "provider": provider_used,
        "history_id": hist.id,
        "created_at": _iso_utc(hist.created_at),
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }


def _build_local_chat_reply(message: str, ctx: dict[str, Any]) -> str:
    q = message.lower()
    if any(w in q for w in ("classifica", "gruppo", "primo", "chi vince", "amici", "leader")):
        lines = ["Ecco la classifica attuale del gruppo Calcio Lab (ordinata per ROI):"]
        for r in ctx["classifica_gruppo"]:
            clv_s = f", CLV {r['clv_medio_pct']:+.1f}%" if r["clv_medio_pct"] is not None else ""
            lines.append(
                f"{r['pos']}. {r['nome']} — ROI {r['roi_pct']:+.1f}%, Profitto {r['profitto']:+.2f}, Serie attiva: {r['serie_vincite']}{clv_s}"
            )
        return "\n".join(lines)

    if any(w in q for w in ("mie", "mio", "statistich", "roi", "clv", "rendimento", "profitto")):
        u = ctx["utente_corrente"]
        clv_s = f"{u['clv_medio_pct']:+.2f}%" if u["clv_medio_pct"] is not None else "n/d"
        return (
            f"Riepilogo del tuo registro personale ({u['nome']}):\n"
            f"• Giocate totali: {u['giocate_totali']} | Win Rate: {u['win_rate_pct']}%\n"
            f"• Profitto netto: {u['profitto']:+.2f} | ROI: {u['roi_pct']:+.2f}%\n"
            f"• Closing Line Value medio: {clv_s}\n"
            f"(Nota: analisi statistica del tuo storico registrato.)"
        )

    # Consigli su multipla / schedina
    if any(w in q for w in ("multipl", "schedin", "bollett", "raddoppi", "tripl")):
        best_per_match = []
        for p in ctx["partite_in_programma"]:
            if p["value_bet_modello"]:
                # Scegli la selezione più solida per partita
                top_vb = max(
                    p["value_bet_modello"],
                    key=lambda v: v["prob_poisson_pct"] * 0.7 + v["edge_pct"] * 2.0,
                )
                best_per_match.append((p["partita"], top_vb))
        best_per_match.sort(
            key=lambda x: x[1]["prob_poisson_pct"] * 0.7 + x[1]["edge_pct"] * 2.0,
            reverse=True,
        )
        legs = best_per_match[:3]
        if len(legs) < 2:
            return "Al momento non ci sono abbastanza partite con valore statistico per costruire una multipla sensata."
        comb_odds = 1.0
        comb_prob = 1.0
        lines = ["Proposta Multipla (3 selezioni con miglior equilibrio tra probabilità Poisson ed edge):"]
        for match_lbl, vb in legs:
            comb_odds *= vb["miglior_quota"]
            comb_prob *= vb["prob_poisson_pct"] / 100.0
            lines.append(
                f"• {match_lbl}: {vb['mercato']} {vb['esito']} @ {vb['miglior_quota']} ({vb['bookmaker']}) — Poisson {vb['prob_poisson_pct']}%, edge +{vb['edge_pct']}%"
            )
        lines.append(
            f"\nQuota totale: {comb_odds:.2f} | Probabilità stimata combinata: {comb_prob * 100:.1f}%\n"
            f"Stake suggerito: 0.5–1.5% del bankroll (le multiple hanno varianza alta; usa il pannello 'Consigli AI' sopra per personalizzare profilo e importo)."
        )
        return "\n".join(lines)

    # Consigli su giocate singole / cosa giocare oggi
    if any(w in q for w in ("consigl", "giocar", "puntar", "gioco", "scommess", "pick", "oggi", "value", "valore", "edge", "miglior")):
        vbs = []
        for p in ctx["partite_in_programma"]:
            if p["value_bet_modello"]:
                top_vb = max(
                    p["value_bet_modello"],
                    key=lambda v: v["edge_pct"] * 2.5 + v["prob_poisson_pct"] * 0.5,
                )
                vbs.append((p["partita"], top_vb))
        vbs.sort(key=lambda x: x[1]["edge_pct"] * 2.5 + x[1]["prob_poisson_pct"] * 0.5, reverse=True)
        if not vbs:
            return "Al momento il modello Poisson non segnala giocate con edge positivo sulle partite in cache."
        lines = ["Ecco le migliori giocate consigliate oggi in base a modello Poisson ed edge di mercato:"]
        for match_lbl, vb in vbs[:4]:
            stake_pct = max(0.5, min(4.0, vb.get("kelly_quarto_pct", 1.0)))
            lines.append(
                f"• {match_lbl}: {vb['mercato']} {vb['esito']} @ {vb['miglior_quota']} ({vb['bookmaker']}) — "
                f"Poisson {vb['prob_poisson_pct']}%, edge +{vb['edge_pct']}% [Fiducia {vb['fiducia']}] | Stake Kelly 1/4: ~{stake_pct:.1f}% bankroll"
            )
        lines.append(
            "\nTip: usa il generatore 'Consigli AI' in alto per filtrare per profilo (Prudente/Bilanciato/Aggressivo), bankroll o campionato e salvare subito nel Registro."
        )
        return "\n".join(lines)

    # Ricerca per nome squadra
    for p in ctx["partite_in_programma"]:
        tokens = [t.lower() for t in re.split(r"[\s\-]+", p["partita"]) if len(t) >= 4]
        if any(tok in q for tok in tokens):
            p1x2 = p["poisson_1x2"]
            best = p["migliori_quote_1x2"]
            b_str = ", ".join(f"{k}: {v['odds']} ({v['bookmaker']})" for k, v in best.items())
            if p["value_bet_modello"]:
                top = p["value_bet_modello"][0]
                rec_txt = (
                    f"Giocata con più valore: {top['mercato']} {top['esito']} @ {top['miglior_quota']} ({top['bookmaker']}), "
                    f"edge +{top['edge_pct']}% [Fiducia {top['fiducia']}], stake suggerito ~{max(0.5, min(4.0, top.get('kelly_quarto_pct', 1.0))):.1f}% bankroll."
                )
            else:
                rec_txt = "Nessuna value bet netta sopra soglia: meglio passare o attendere movimenti di quota."
            return (
                f"Analisi e consiglio per {p['partita']} ({p['campionato']}):\n"
                f"• Probabilità Poisson 1X2: 1={p1x2['1']}%, X={p1x2['X']}%, 2={p1x2['2']}%\n"
                f"• Migliori quote 1X2: {b_str}\n"
                f"• Consiglio: {rec_txt}\n"
                f"(Per analisi conversazionali estese con LLM inserisci la tua API Key in Gruppo → Impostazioni & API Key.)"
            )

    return (
        "Posso aiutarti con analisi e consigli basati sui dati reali di Calcio Lab:\n"
        "• Consigli del giorno ('Cosa mi consigli di giocare oggi?')\n"
        "• Proposte di multipla ('Fammi una multipla con le migliori partite')\n"
        "• Analisi singola partita ('Cosa giocare su Inter - Milan?')\n"
        "• Le tue statistiche e il tuo CLV ('Qual è il mio ROI e CLV?')\n"
        "• La classifica del gruppo ('Mostrami la classifica del gruppo')\n"
        "Puoi anche usare il generatore 'Consigli AI' qui sopra per impostare profilo di rischio e bankroll."
    )


def _regex_parse_slip_text(text: str) -> dict[str, Any]:
    """Parser locale deterministico per schedine scritte in italiano."""
    raw = text.strip()
    # Partita: "Squadra A - Squadra B" o "Squadra A vs Squadra B"
    match_re = re.search(r"([A-Za-zÀ-ÿ0-9\.\s]{2,30})\s*(?:-|vs\.?|v\.?)\s*([A-Za-zÀ-ÿ0-9\.\s]{2,30})", raw, re.IGNORECASE)
    if match_re:
        h = match_re.group(1).strip(" ,;:-")
        a = re.split(r"[,;\n|@]", match_re.group(2))[0].strip(" ,;:-")
        # Rimuovi eventuali parole di mercato rimaste attaccate
        a = re.split(r"\b(multigol|multi\s*gol|mg|over|under|gol|nogol|quota|stake|su|snai|sisal|bet365|eurobet|lottomatica|1x2)\b", a, flags=re.I)[0].strip()
        match_label = f"{h} - {a}"
    else:
        match_label = raw.splitlines()[0][:80]

    # Bookmaker ADM
    bookmaker = "Snai"
    for bm in ("Snai", "Sisal", "Bet365", "Eurobet", "Lottomatica", "GoldBet", "Betflag", "Planetwin365", "888sport", "AdmiralBet"):
        if re.search(rf"\b{bm}\b", raw, re.IGNORECASE):
            bookmaker = bm
            break

    # Mercato & Selezione
    low = raw.lower()
    market = "1X2"
    selection = "1"
    m_mg = re.search(r"\b(?:multigol|multi\s*gol|multigoal|mg)\s*(casa|home|ospite|trasferta|away)?\s*(\d+)\s*[-/]\s*(\d+)\b", low)
    if m_mg:
        side_raw = (m_mg.group(1) or "").strip()
        lo, hi = m_mg.group(2), m_mg.group(3)
        if side_raw in ("casa", "home"):
            market, selection = "MULTIGOL", f"MG Casa {lo}-{hi}"
        elif side_raw in ("ospite", "trasferta", "away"):
            market, selection = "MULTIGOL", f"MG Ospite {lo}-{hi}"
        else:
            market, selection = "MULTIGOL", f"MG {lo}-{hi}"
    elif "over 2.5" in low or "over 2,5" in low or "o2.5" in low:
        market, selection = "OU25", "Over 2.5"
    elif "under 2.5" in low or "under 2,5" in low or "u2.5" in low:
        market, selection = "OU25", "Under 2.5"
    elif "nogol" in low or "no gol" in low or "ng" in low:
        market, selection = "BTTS", "NoGol"
    elif re.search(r"\b(gol|gg|btts)\b", low):
        market, selection = "BTTS", "Gol"
    elif re.search(r"\b(1x|x2|12)\b", low):
        m_dc = re.search(r"\b(1x|x2|12)\b", low)
        market, selection = "Doppia Chance", m_dc.group(1).upper()
    else:
        m_1x2 = re.search(r"(?:esito|segno|giocata|,)\s*(1|X|2)\b", raw, re.IGNORECASE)
        if m_1x2:
            market, selection = "1X2", m_1x2.group(1).upper()

    # Quota
    odds = 1.90
    m_odds = re.search(r"(?:quota|@|a)\s*(\d+[.,]\d+)", raw, re.IGNORECASE)
    if m_odds:
        odds = float(m_odds.group(1).replace(",", "."))
    else:
        decimals = [float(x.replace(",", ".")) for x in re.findall(r"\b(\d+[.,]\d{2})\b", raw)]
        for d in decimals:
            if 1.05 <= d <= 30.0 and abs(d - 2.5) > 0.001:
                odds = d
                break

    # Stake
    stake = 10.0
    m_stake = re.search(r"(?:stake|puntata|importo|euro|€|unita|unità)\s*[:=]?\s*(\d+(?:[.,]\d+)?)", raw, re.IGNORECASE)
    if not m_stake:
        m_stake = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:€|euro|u\b|unità)", raw, re.IGNORECASE)
    if m_stake:
        stake = float(m_stake.group(1).replace(",", "."))

    # Campionato
    league = "Serie A"
    for lg in ("Serie A", "Premier League", "La Liga", "Bundesliga", "Champions League", "Europa League", "Serie B"):
        if lg.lower() in low:
            league = lg
            break

    return {
        "match_label": match_label,
        "league_name": league,
        "market": market,
        "selection": selection,
        "odds": round(odds, 2),
        "stake": round(stake, 2),
        "bookmaker": bookmaker,
        "notes": "Estratto da testo (verifica e conferma prima di salvare)",
    }


async def parse_bet_slip_text(db: Session, user: User, text: str) -> dict[str, Any]:
    avail_providers = _get_ordered_ai_providers(user=user)
    parsed: dict[str, Any] | None = None
    provider_used = "locale"
    if avail_providers:
        _check_and_log_ai_call(db, user, "PARSE_SLIP", avail_providers[0]["provider"])
        prompt = f"""Estrai i dettagli della giocata calcistica da questo testo italiano per precompilare il registro personale dell'utente (l'utente confermerà manualmente prima di salvare).
Testo:
\"\"\"{text}\"\"\"

Rispondi SOLO con un oggetto JSON valido con queste chiavi esatte:
{{
  "match_label": "Squadra Casa - Squadra Trasferta",
  "league_name": "Serie A",
  "market": "1X2 | OU25 | BTTS | DC | DNB | MULTIGOL | Altro",
  "selection": "1 | X | 2 | Over 2.5 | Under 2.5 | Gol | NoGol | 1X | MG 1-3 | MG 2-4 | MG Casa 1-3 | altro",
  "odds": 1.85,
  "stake": 20.0,
  "bookmaker": "Snai",
  "notes": "breve nota opzionale"
}}"""
        try:
            raw, used_label = await _call_llm_with_fallback(
                ADVISORY_SYSTEM_PROMPT, prompt, user=user, expect_json=True
            )
            parsed = _extract_json_object(raw)
            provider_used = used_label
        except Exception as exc:
            logger.warning("Fallback parser testo schedina: %s", exc)

    if parsed is None:
        parsed = _regex_parse_slip_text(text)
        provider_used = "locale"

    hist = save_ai_history(
        db=db,
        user=user,
        kind="PARSE_SLIP",
        title=f"Schedina da testo: {parsed.get('match_label', text[:60])}",
        request_data={"source": "text", "text": text.strip()[:400]},
        response_data={"parsed": parsed, "provider": provider_used},
        provider=provider_used,
    )
    return {
        "parsed": parsed,
        "provider": provider_used,
        "requires_confirmation": True,
        "history_id": hist.id,
        "created_at": _iso_utc(hist.created_at),
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }


async def parse_bet_slip_image(
    db: Session,
    user: User,
    image_bytes: bytes,
    content_type: str,
) -> dict[str, Any]:
    vision_chain = _get_ordered_ai_providers(user=user, require_vision=True)
    if not vision_chain:
        return {
            "parsed": None,
            "provider": "none",
            "requires_confirmation": True,
            "message": "Per leggere foto di schedine serve una chiave Gemini, OpenRouter (modello free con vision) o OpenAI (personale o di gruppo; DeepSeek supporta solo testo). In alternativa usa l'inserimento rapido da testo.",
            "quota": get_ai_quota_status(db, user=user),
        }

    _check_and_log_ai_call(db, user, "PARSE_SLIP", vision_chain[0]["provider"])
    prompt = """Leggi questa foto o screenshot di una schedina calcistica ADM italiana ed estrai la giocata principale per precompilare il registro personale (l'utente verificherà e confermerà manualmente).
Rispondi SOLO con un oggetto JSON valido con queste chiavi esatte:
{
  "match_label": "Squadra Casa - Squadra Trasferta",
  "league_name": "Serie A",
  "market": "1X2 | OU25 | BTTS | DC | DNB | MULTIGOL | Altro",
  "selection": "1 | X | 2 | Over 2.5 | Under 2.5 | Gol | NoGol | 1X | MG 1-3 | MG 2-4 | MG Casa 1-3 | altro",
  "odds": 1.85,
  "stake": 20.0,
  "bookmaker": "Snai",
  "notes": "estratto da foto schedina"
}"""
    raw, used_label = await _call_llm_with_fallback(
        ADVISORY_SYSTEM_PROMPT,
        prompt,
        image_bytes=image_bytes,
        image_mime=content_type or "image/jpeg",
        user=user,
        expect_json=True,
    )
    parsed = _extract_json_object(raw)
    hist = save_ai_history(
        db=db,
        user=user,
        kind="PARSE_SLIP",
        title=f"Schedina da foto: {parsed.get('match_label', 'Immagine')}",
        request_data={"source": "image", "content_type": content_type or "image/jpeg"},
        response_data={"parsed": parsed, "provider": used_label},
        provider=used_label,
    )
    return {
        "parsed": parsed,
        "provider": used_label,
        "requires_confirmation": True,
        "history_id": hist.id,
        "created_at": _iso_utc(hist.created_at),
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }


def _sanitize_json_candidate(raw_slice: str) -> str:
    """Escapa caratteri di controllo grezzi dentro stringhe JSON e rimuove virgole finali spurie."""
    out: list[str] = []
    in_str = False
    escaped = False
    for ch in raw_slice:
        if in_str:
            if escaped:
                out.append(ch)
                escaped = False
                continue
            if ch == "\\":
                out.append(ch)
                escaped = True
                continue
            if ch == '"':
                out.append(ch)
                in_str = False
                continue
            code = ord(ch)
            if ch == "\n":
                out.append("\\n")
            elif ch == "\r":
                out.append("\\r")
            elif ch == "\t":
                out.append("\\t")
            elif code < 0x20:
                out.append(" ")
            else:
                out.append(ch)
        else:
            if ch == '"':
                in_str = True
            out.append(ch)
    s = "".join(out)
    # Rimuovi eventuali trailing commas prima di } o ]
    s = re.sub(r",\s*([}\]])", r"\1", s)
    return s


def _extract_json_object(raw: str) -> dict[str, Any]:
    """Estrae un oggetto JSON anche se l'LLM aggiunge testo, code-fence o caratteri di controllo non escapati."""
    text = (raw or "").strip()
    cleaned = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    candidates: list[str] = [cleaned]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        sliced = cleaned[start : end + 1]
        if sliced != cleaned:
            candidates.append(sliced)

    last_err: Exception | None = None
    for cand in candidates:
        for attempt in (cand, _sanitize_json_candidate(cand)):
            try:
                obj = json.loads(attempt, strict=False)
                if isinstance(obj, dict):
                    return obj
            except Exception as exc:
                last_err = exc
    raise ValueError(f"Risposta AI non in formato JSON valido ({last_err or 'parse error'}).")


def _normalize_market_selection(
    market_raw: str,
    selection_raw: str,
    home_team: str = "",
    away_team: str = "",
) -> tuple[str, str]:
    mkt = (market_raw or "").strip().upper().replace(" ", "")
    sel = (selection_raw or "").strip()
    sel_low = sel.lower().replace(",", ".").strip()
    sel_compact = sel_low.replace(" ", "")

    if mkt in ("1X2", "ESITOFINALE", "H2H", "FINALE", "ESITO", "RISULTATOFINALE"):
        mkt = "1X2"
    elif mkt in ("OU25", "O/U2.5", "OU2.5", "OVER/UNDER2.5", "OVER/UNDER", "TOTALS", "U/O2.5", "GOLTOTALI"):
        mkt = "OU25"
    elif mkt in ("OU15", "O/U1.5", "OU1.5", "OVER/UNDER1.5", "U/O1.5"):
        mkt = "OU15"
    elif mkt in ("OU35", "O/U3.5", "OU3.5", "OVER/UNDER3.5", "U/O3.5"):
        mkt = "OU35"
    elif mkt in ("BTTS", "GOL/NOGOL", "GG/NG", "GOAL/NOGOAL", "BOTH_TEAMS_TO_SCORE", "ENTRAMBESEGNO"):
        mkt = "BTTS"
    elif mkt in ("DC", "DOPPIACHANCE", "DOUBLECHANCE", "DOUBLE_CHANCE"):
        mkt = "DC"
    elif mkt in ("DNB", "DRAWNOBET", "DRAW_NO_BET", "RIMBORSOPAREGGIO"):
        mkt = "DNB"
    elif mkt in ("MULTIGOL", "MULTIGOAL", "MG", "MULTIGOLPARTITA", "MULTIGOLCASA", "MULTIGOLOSPITE", "MULTIGOLTRASFERTA"):
        mkt = "MULTIGOL"

    # Multigol (Partita / Casa / Ospite: es. "MG 1-3", "Multigol 2-4", "MG Casa 1-3", "MG Ospite 1-2")
    mg_m = re.search(
        r"(?:multigol|multi\s*gol|multigoal|mg)?\s*(casa|home|ospite|trasferta|away)?\s*(\d+)\s*[-/–]\s*(\d+)",
        sel_low,
    )
    if mg_m and (
        mkt == "MULTIGOL"
        or bool(re.search(r"\b(multigol|multi\s*gol|multigoal|mg)\b", sel_low))
    ):
        side_tok = (mg_m.group(1) or "").strip()
        lo, hi = mg_m.group(2), mg_m.group(3)
        if not side_tok:
            if "casa" in sel_low or "home" in sel_low or "CASA" in (market_raw or "").upper():
                side_tok = "casa"
            elif "ospite" in sel_low or "trasferta" in sel_low or "away" in sel_low or "OSPITE" in (market_raw or "").upper():
                side_tok = "ospite"
        if side_tok in ("casa", "home"):
            return "MULTIGOL", f"MG Casa {lo}-{hi}"
        if side_tok in ("ospite", "trasferta", "away"):
            return "MULTIGOL", f"MG Ospite {lo}-{hi}"
        return "MULTIGOL", f"MG {lo}-{hi}"

    # Doppia Chance (1X, X2, 12)
    if sel_compact in ("1x", "x1", "casa/pareggio", "home/draw"):
        return "DC", "1X"
    if sel_compact in ("x2", "2x", "pareggio/trasferta", "draw/away", "away/draw"):
        return "DC", "X2"
    if sel_compact in ("12", "21", "casa/trasferta", "home/away"):
        return "DC", "12"

    # Draw No Bet (1 DNB, 2 DNB)
    if "dnb" in sel_low or "draw no bet" in sel_low or mkt == "DNB":
        tok = sel_low.replace("dnb", "").replace("draw no bet", "").strip()
        if tok in ("1", "casa", "home") or (home_team and len(home_team) >= 3 and home_team.lower() in tok):
            return "DNB", "1 DNB"
        if tok in ("2", "trasferta", "away") or (away_team and len(away_team) >= 3 and away_team.lower() in tok):
            return "DNB", "2 DNB"

    # Over / Under 1.5, 2.5, 3.5
    if any(k in sel_low for k in ("over 1.5", "over1.5", "o1.5", "+1.5")):
        return "OU15", "Over 1.5"
    if any(k in sel_low for k in ("under 1.5", "under1.5", "u1.5", "-1.5")):
        return "OU15", "Under 1.5"
    if any(k in sel_low for k in ("over 3.5", "over3.5", "o3.5", "+3.5")):
        return "OU35", "Over 3.5"
    if any(k in sel_low for k in ("under 3.5", "under3.5", "u3.5", "-3.5")):
        return "OU35", "Under 3.5"
    if any(k in sel_low for k in ("over 2.5", "over2.5", "o2.5", "+2.5")) or sel_low == "over":
        return "OU25", "Over 2.5"
    if any(k in sel_low for k in ("under 2.5", "under2.5", "u2.5", "-2.5")) or sel_low == "under":
        return "OU25", "Under 2.5"

    # 1X2
    if sel_low in ("1", "casa", "home", "home win", "vittoria casa", "segno 1", "esito 1"):
        return "1X2", "1"
    if sel_low in ("x", "pareggio", "draw", "segno x", "esito x"):
        return "1X2", "X"
    if sel_low in ("2", "trasferta", "away", "away win", "vittoria trasferta", "segno 2", "esito 2"):
        return "1X2", "2"

    # BTTS
    if sel_low in ("gol", "goal", "gg", "si", "sì", "yes", "btts yes", "btts sì", "entrambe segnano"):
        return "BTTS", "Gol"
    if sel_low in ("nogol", "no gol", "no goal", "nogoal", "ng", "no", "btts no", "non segnano entrambe"):
        return "BTTS", "NoGol"

    # Se l'AI ha scritto il nome della squadra (es. "Roma", "Vittoria Inter") al posto di "1" o "2"
    ht = (home_team or "").strip().lower()
    at = (away_team or "").strip().lower()
    if ht and len(ht) >= 3 and ht in sel_low and (not at or at not in sel_low):
        return "1X2", "1"
    if at and len(at) >= 3 and at in sel_low and (not ht or ht not in sel_low):
        return "1X2", "2"

    return mkt or "1X2", sel


def _resolve_target_providers(
    user: User,
    requested_providers: list[str] | None = None,
) -> list[dict[str, str]]:
    configured = get_unique_configured_providers(user=user)
    if not requested_providers:
        return configured
    wanted = [p.strip().lower() for p in requested_providers if p and p.strip()]
    if not wanted:
        return configured
    by_name = {c["provider"]: c for c in configured}
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for p in wanted:
        if p in by_name and p not in seen:
            seen.add(p)
            out.append(by_name[p])
    return out


async def compare_ai_predictions(
    db: Session,
    user: User,
    risk_profile: str = "BILANCIATO",
    max_picks: int = 3,
    bankroll: float = 100.0,
    league_name: str | None = None,
    match_ids: list[int] | None = None,
    providers: list[str] | None = None,
    include_btts: bool = True,
    include_multigol: bool = False,
    only_multigol: bool = False,
) -> dict[str, Any]:
    if only_multigol:
        include_multigol = True
    """
    Interroga IN PARALLELO tutti i provider AI configurati (o il sottoinsieme scelto)
    lasciando a ciascuna AI la scelta autonoma di partite, mercati, esiti, fiducia e stake
    a partire dallo stesso dossier reale (Poisson, quote ADM, movimenti, notizie).
    Calcola anche la baseline matematica Poisson e la matrice Consenso/Divergenze.
    """
    profile = risk_profile.strip().upper()
    if profile not in ("PRUDENTE", "BILANCIATO", "AGGRESSIVO"):
        profile = "BILANCIATO"

    explicit_ids = [int(mid) for mid in (match_ids or [])][:6]
    effective_max = len(explicit_ids) if explicit_ids else max(1, min(6, max_picks))

    if include_btts or include_multigol:
        await _ensure_btts_for_ai_scope(
            db,
            user=user,
            league_name=league_name,
            explicit_ids=explicit_ids,
            max_auto=max(effective_max, 5),
            include_extra_markets=(profile == "PRUDENTE" or bool(explicit_ids) or include_multigol),
        )

    analyzed_all, news_map, available_leagues = _collect_upcoming_analyses(
        db, limit=18, league_name=league_name, match_ids=explicit_ids or None
    )

    if not analyzed_all:
        return {
            "risk_profile": profile,
            "bankroll": bankroll,
            "league_filter": league_name or "ALL",
            "available_leagues": available_leagues,
            "matches_analyzed": 0,
            "poisson_baseline": [],
            "results": [],
            "consensus_by_match": [],
            "context_signals": {},
            "quota": get_ai_quota_status(db, user=user),
        }

    pre_filtered_from: int | None = None
    if not explicit_ids and len(analyzed_all) > 7:
        pre_filtered_from = len(analyzed_all)
        analyzed = _pre_rank_matches_for_ai(analyzed_all, profile, news_map, max_matches=7)
    else:
        analyzed = analyzed_all

    target_providers = _resolve_target_providers(user, providers)
    if not target_providers:
        raise RuntimeError(
            "Nessuna chiave AI configurata per il confronto. Inserisci almeno una chiave (Gemini, OpenRouter Free, DeepSeek o OpenAI) in Impostazioni."
        )

    # Verifica quota prima di lanciare le chiamate parallele
    quota_now = get_ai_quota_status(db, user=user)
    if quota_now["remaining_today"] < len(target_providers):
        raise RuntimeError(
            f"Quota giornaliera insufficiente: servono {len(target_providers)} chiamate per il confronto ma ne restano {quota_now['remaining_today']}. Aumenta il limite nelle Impostazioni o seleziona meno provider."
        )

    news_map, injuries_map, advanced_by_mid, news_signals = _unpack_enrichment_result(
        await _enrich_news_and_injuries_for_matches(db, analyzed, news_map, user=user)
    )
    dossier, match_by_id, option_lookup, poisson_baseline, dossier_signals = _build_rich_match_dossier(
        db=db,
        analyzed=analyzed,
        news_map=news_map,
        injuries_map=injuries_map,
        profile=profile,
        bankroll=bankroll,
        explicit_ids=explicit_ids,
        effective_max=effective_max,
        advanced_by_mid=advanced_by_mid,
        include_multigol=include_multigol,
        only_multigol=only_multigol,
    )
    poisson_baseline = [
        {k: v for k, v in p.items() if not k.startswith("_") and k != "cached_news"}
        for p in poisson_baseline
    ]
    context_signals = {**dossier_signals, **news_signals}
    if pre_filtered_from is not None:
        context_signals["pre_filtered_from"] = pre_filtered_from

    for entry in target_providers:
        db.add(AiUsageLog(user_id=user.id, feature="COMPARE_PREDICTIONS", provider=entry["provider"]))
    db.commit()

    compare_prompt = _build_active_ai_prompt(
        username=user.username,
        profile=profile,
        bankroll=bankroll,
        dossier=dossier,
        effective_max=effective_max,
        explicit_ids=explicit_ids,
        bet_mode="SINGOLE",
        include_risk_warning=False,
        only_multigol=only_multigol,
    )

    async def _run_one(entry: dict[str, str]) -> dict[str, Any]:
        t0 = time.perf_counter()
        prov = entry["provider"]
        model_name = entry["model"]
        scope = entry["scope"]
        label = entry["label"]
        try:
            raw = await _call_single_provider(
                prov,
                entry["api_key"],
                model_name,
                ADVISORY_SYSTEM_PROMPT,
                compare_prompt,
                expect_json=True,
            )
            latency_ms = int((time.perf_counter() - t0) * 1000)
            decision = _parse_and_validate_ai_decision(
                raw_text=raw,
                match_by_id=match_by_id,
                option_lookup=option_lookup,
                profile=profile,
                bankroll=bankroll,
                effective_max=effective_max,
            )
            overall_view = decision["summary"]
            validated_picks = decision["picks"]
            passed_matches = decision["passed_matches"]

            if not validated_picks and not passed_matches:
                logger.warning(
                    "Confronto Multi-AI %s (%s): 0 pick validi e 0 pass. Raw picks=%s",
                    prov,
                    model_name,
                    decision["raw_picks_preview"],
                )
                return {
                    "provider": prov,
                    "label": label,
                    "model": model_name,
                    "scope": scope,
                    "status": "error",
                    "latency_ms": latency_ms,
                    "overall_view": overall_view,
                    "picks": [],
                    "passed_matches": [],
                    "error": "L'AI ha proposto un mercato/esito non presente tra le quote reali del dossier (es. BTTS o Doppia Chance non quotati). Riprova.",
                }

            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "ok",
                "latency_ms": latency_ms,
                "overall_view": overall_view or f"Analisi generata da {label} ({model_name}).",
                "picks": validated_picks,
                "passed_matches": passed_matches,
                "error": None,
            }
        except Exception as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            clean_err = _sanitize_error_text(exc)
            logger.warning("Confronto Multi-AI errore su %s (%s): %s", prov, model_name, clean_err)
            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "error",
                "latency_ms": latency_ms,
                "overall_view": "",
                "picks": [],
                "passed_matches": [],
                "error": clean_err[:220],
            }

    results = list(await asyncio.gather(*(_run_one(e) for e in target_providers)))

    # Costruisci matrice Consenso & Divergenze per partita
    poisson_by_mid = {p["match_id"]: p for p in poisson_baseline}
    involved_mids: list[int] = []
    seen_involved: set[int] = set()
    for mid in explicit_ids:
        if mid in match_by_id and mid not in seen_involved:
            seen_involved.add(mid)
            involved_mids.append(mid)
    for res in results:
        for pk in res.get("picks", []):
            mid = pk["match_id"]
            if mid not in seen_involved:
                seen_involved.add(mid)
                involved_mids.append(mid)
        for pm in res.get("passed_matches", []):
            mid = pm["match_id"]
            if mid not in seen_involved:
                seen_involved.add(mid)
                involved_mids.append(mid)
    for pk in poisson_baseline:
        mid = pk["match_id"]
        if mid not in seen_involved:
            seen_involved.add(mid)
            involved_mids.append(mid)

    consensus_by_match: list[dict[str, Any]] = []
    ok_ai_count = sum(1 for r in results if r["status"] == "ok")
    for mid in involved_mids:
        m = match_by_id[mid]
        ai_picks_for_match: list[dict[str, Any]] = []
        passed_by_provider: dict[str, str] = {}
        vote_counts: dict[tuple[str, str], int] = {}
        for r in results:
            if r["status"] != "ok":
                continue
            found = next((p for p in r["picks"] if p["match_id"] == mid), None)
            if found:
                key = (found["market"], found["selection"])
                vote_counts[key] = vote_counts.get(key, 0) + 1
                ai_picks_for_match.append({
                    "provider": r["provider"],
                    "label": r["label"],
                    "model": r["model"],
                    "market": found["market"],
                    "selection": found["selection"],
                    "best_odds": found["best_odds"],
                    "edge_pct": found["edge_pct"],
                    "confidence": found["confidence"],
                    "ai_prob_pct": found.get("ai_prob_pct"),
                    "trap_risk": found.get("trap_risk"),
                })
            else:
                found_pass = next((pm for pm in r.get("passed_matches", []) if pm["match_id"] == mid), None)
                if found_pass:
                    passed_by_provider[r["provider"]] = found_pass["reason"]

        top_choice = None
        agreement_level = "SINGOLA"
        if vote_counts:
            best_key, best_votes = max(vote_counts.items(), key=lambda kv: kv[1])
            top_choice = {
                "market": best_key[0],
                "selection": best_key[1],
                "votes": best_votes,
                "total_ais": len(ai_picks_for_match),
            }
            if len(ai_picks_for_match) >= 2:
                if len(vote_counts) == 1:
                    agreement_level = "UNANIME"
                elif best_votes >= 2:
                    agreement_level = "MAGGIORANZA"
                else:
                    agreement_level = "DIVERGENTE"
        else:
            agreement_level = "SOLO_POISSON"

        p_base = poisson_by_mid.get(mid)
        consensus_by_match.append({
            "match_id": mid,
            "match_label": f"{m['home_team']} - {m['away_team']}",
            "league_name": m["league_name"],
            "commence_time": m["commence_time"],
            "poisson_pick": (
                {
                    "market": p_base["market"],
                    "selection": p_base["selection"],
                    "best_odds": p_base["best_odds"],
                    "edge_pct": p_base["edge_pct"],
                    "model_prob_pct": p_base["model_prob_pct"],
                }
                if p_base
                else None
            ),
            "ai_picks": ai_picks_for_match,
            "passed_by_provider": passed_by_provider,
            "agreement_level": agreement_level,
            "top_choice": top_choice,
            "responded_ais": ok_ai_count,
        })

    # Ordina prima i match con più AI coinvolte (consenso unanime/maggioranza in cima)
    consensus_by_match.sort(
        key=lambda row: (len(row["ai_picks"]), (row["top_choice"]["votes"] if row["top_choice"] else 0)),
        reverse=True,
    )

    prov_summary = ", ".join(r["provider"] for r in results)
    lg_suffix = f" • {league_name}" if league_name and league_name.upper() != "ALL" else ""
    if explicit_ids and len(analyzed) <= 2:
        match_names = ", ".join(f"{a['home_team']} - {a['away_team']}" for a in analyzed)
        scope_label = f" • {match_names}"
    else:
        p_word = "partita" if len(analyzed) == 1 else "partite"
        scope_label = f" ({len(analyzed)} {p_word}){lg_suffix}"

    payload_out = {
        "risk_profile": profile,
        "bankroll": bankroll,
        "league_filter": league_name or "ALL",
        "available_leagues": available_leagues,
        "matches_analyzed": len(analyzed),
        "poisson_baseline": poisson_baseline,
        "results": results,
        "consensus_by_match": consensus_by_match,
        "context_signals": context_signals,
    }

    # Salva nello storico solo se almeno 1 AI ha risposto con successo (evita voci vuote/in errore)
    hist_id = None
    hist_created_at = _iso_utc(datetime.now(timezone.utc))
    if any(r["status"] == "ok" for r in results):
        cmp_prefix = "Confronto Multigol" if only_multigol else "Confronto"
        hist = save_ai_history(
            db=db,
            user=user,
            kind="COMPARE_PREDICTIONS",
            title=f"{cmp_prefix} {len(results)} AI • {profile}{scope_label}",
            request_data={
                "risk_profile": profile,
                "max_picks": effective_max,
                "bankroll": bankroll,
                "league_name": league_name or "ALL",
                "match_ids": explicit_ids,
                "providers": [r["provider"] for r in results],
            },
            response_data=payload_out,
            provider=f"multi-ai: {prov_summary}",
        )
        hist_id = hist.id
        hist_created_at = _iso_utc(hist.created_at)
        # Registra automaticamente i pronostici di ciascuna AI + baseline Poisson per tracking post-partita
        try:
            for r_prov in results:
                if r_prov.get("status") == "ok" and r_prov.get("picks"):
                    record_ai_pick_evaluations(
                        db,
                        history_id=hist.id,
                        user_id=user.id,
                        source_kind="COMPARE_PREDICTIONS",
                        provider=str(r_prov["provider"]),
                        model_name=str(r_prov.get("model") or ""),
                        risk_profile=profile,
                        picks=r_prov["picks"],
                    )
            if poisson_baseline:
                record_ai_pick_evaluations(
                    db,
                    history_id=hist.id,
                    user_id=user.id,
                    source_kind="POISSON_BASELINE",
                    provider="poisson",
                    model_name="poisson-dixon-coles",
                    risk_profile=profile,
                    picks=poisson_baseline,
                )
        except Exception as eval_exc:
            logger.debug("Registrazione AiPickEvaluation compare saltata: %s", eval_exc)

    return {
        **payload_out,
        "history_id": hist_id,
        "created_at": hist_created_at,
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }


async def compare_ai_chat(
    db: Session,
    user: User,
    message: str,
    providers: list[str] | None = None,
) -> dict[str, Any]:
    """Invia la stessa domanda in parallelo a tutti i provider AI configurati con dossier arricchito."""
    target_providers = _resolve_target_providers(user, providers)
    if not target_providers:
        raise RuntimeError(
            "Nessuna chiave AI configurata per il confronto. Inserisci almeno una chiave (Gemini, OpenRouter Free, DeepSeek o OpenAI) in Impostazioni."
        )

    quota_now = get_ai_quota_status(db, user=user)
    if quota_now["remaining_today"] < len(target_providers):
        raise RuntimeError(
            f"Quota giornaliera insufficiente: servono {len(target_providers)} chiamate ma ne restano {quota_now['remaining_today']}."
        )
    for entry in target_providers:
        db.add(AiUsageLog(user_id=user.id, feature="COMPARE_CHAT", provider=entry["provider"]))
    db.commit()

    full_ctx = await _build_enriched_chat_context(db, user, message, enrich_external=True)
    context_obj = {k: v for k, v in full_ctx.items() if k != "partite_in_programma"}

    prompt = f"""DATI REALI ATTUALI DI CALCIO LAB (JSON):
{json.dumps(context_obj, ensure_ascii=False)}

DOMANDA DELL'UTENTE ({user.username}):
{message}

Rispondi in italiano in modo chiaro, strutturato e conciso basandoti SOLO sui dati forniti sopra.
Hai il dossier completo (classifica, casa/trasferta, trend ultime 5, H2H, riposo, quote sharp Pinnacle, probabilità ibrida, movimenti quote, RSS con data/snippet e infortuni) sulle partite principali/richieste.
Se l'utente chiede consigli sulle giocate (singole, multiple, schedina o stake), integra tutti i segnali (non solo Poisson), rispetta l'ancoraggio al mercato sharp per evitare overconfidence, indica uno stake prudente in unità/% bankroll e segnala eventuali trappole (NO BET). Non inventare mai partite o quote assenti nel JSON."""

    async def _run_chat_one(entry: dict[str, str]) -> dict[str, Any]:
        t0 = time.perf_counter()
        prov = entry["provider"]
        model_name = entry["model"]
        scope = entry["scope"]
        label = entry["label"]
        try:
            reply = await _call_single_provider(
                prov,
                entry["api_key"],
                model_name,
                ADVISORY_SYSTEM_PROMPT,
                prompt,
            )
            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "ok",
                "latency_ms": int((time.perf_counter() - t0) * 1000),
                "reply": reply,
                "error": None,
            }
        except Exception as exc:
            clean_err = _sanitize_error_text(exc)
            logger.warning("Confronto Chat Multi-AI errore su %s (%s): %s", prov, model_name, clean_err)
            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "error",
                "latency_ms": int((time.perf_counter() - t0) * 1000),
                "reply": "",
                "error": clean_err[:220],
            }

    results = list(await asyncio.gather(*(_run_chat_one(e) for e in target_providers)))
    clean_msg = message.strip()
    prov_summary = ", ".join(r["provider"] for r in results)

    payload_out = {
        "message": clean_msg,
        "results": results,
    }
    hist_id = None
    hist_created_at = _iso_utc(datetime.now(timezone.utc))
    if any(r["status"] == "ok" for r in results):
        hist = save_ai_history(
            db=db,
            user=user,
            kind="COMPARE_CHAT",
            title=f"Confronto {len(results)} AI: {clean_msg[:110]}",
            request_data={"message": clean_msg, "providers": [r["provider"] for r in results]},
            response_data=payload_out,
            provider=f"multi-ai: {prov_summary}",
        )
        hist_id = hist.id
        hist_created_at = _iso_utc(hist.created_at)

    return {
        **payload_out,
        "history_id": hist_id,
        "created_at": hist_created_at,
        "requested_by": {
            "id": user.id,
            "username": user.username,
            "avatar_color": user.avatar_color or "#10b981",
        },
        "quota": get_ai_quota_status(db, user=user),
    }
