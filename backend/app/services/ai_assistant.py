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
from app.models import AiNewsSummary, AiRequestHistory, AiUsageLog, Match, OddsSnapshot, TeamStats, User
from app.services.analytics import compute_group_leaderboard, compute_user_stats
from app.services.data_sync import build_match_analysis, sync_btts_odds_for_matches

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


async def _call_single_provider(
    provider: str,
    api_key: str,
    model: str,
    system_prompt: str,
    user_prompt: str,
    image_bytes: bytes | None = None,
    image_mime: str = "image/jpeg",
) -> str:
    if provider == "gemini":
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        is_gemma = "gemma" in model.lower()
        text_prompt = f"{system_prompt}\n\n{user_prompt}" if is_gemma else user_prompt
        parts: list[dict[str, Any]] = [{"text": text_prompt}]
        if image_bytes:
            parts.append({
                "inline_data": {
                    "mime_type": image_mime,
                    "data": base64.b64encode(image_bytes).decode("ascii"),
                }
            })
        payload: dict[str, Any] = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"temperature": 0.2, "maxOutputTokens": 2500},
        }
        if not is_gemma:
            payload["system_instruction"] = {"parts": [{"text": system_prompt}]}
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(url, params={"key": api_key}, json=payload)
            resp.raise_for_status()
            data = resp.json()
            cands = data.get("candidates") or []
            if not cands:
                raise RuntimeError("Gemini ha restituito una risposta vuota.")
            resp_parts = ((cands[0].get("content") or {}).get("parts")) or []
            # Escludi eventuali parti interne 'thought' di Gemini 2.5
            non_thought = [p.get("text", "") for p in resp_parts if isinstance(p, dict) and p.get("text") and not p.get("thought")]
            all_txt = non_thought or [p.get("text", "") for p in resp_parts if isinstance(p, dict) and p.get("text")]
            out_txt = "\n".join(all_txt).strip()
            if not out_txt:
                raise RuntimeError("Gemini ha restituito testo vuoto.")
            return out_txt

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
            "max_tokens": 2048,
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
            "max_tokens": 2048,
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


async def fetch_match_news_rss(home_team: str, away_team: str) -> list[dict[str, str]]:
    """
    Recupera notizie recenti su infortuni, squalifiche e probabili formazioni
    da fonti sportive affidabili via feed RSS pubblici.
    """
    home_tokens = [t.lower() for t in re.split(r"\s+", home_team) if len(t) >= 4] or [home_team.lower()]
    away_tokens = [t.lower() for t in re.split(r"\s+", away_team) if len(t) >= 4] or [away_team.lower()]
    articles: list[dict[str, str]] = []

    async with httpx.AsyncClient(timeout=7.0, follow_redirects=True) as client:
        for source_name, feed_url in RSS_FEEDS:
            try:
                resp = await client.get(feed_url, headers={"User-Agent": "CalcioLab/1.0"})
                if resp.status_code != 200:
                    continue
                root = ET.fromstring(resp.text)
                for item in root.findall(".//item")[:40]:
                    title = (item.findtext("title") or "").strip()
                    desc = re.sub(r"<[^>]+>", " ", (item.findtext("description") or "")).strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    haystack = f"{title} {desc}".lower()

                    matches_team = any(tok in haystack for tok in home_tokens + away_tokens)
                    if not matches_team:
                        continue

                    relevance = 2 if any(kw in haystack for kw in INJURY_KEYWORDS) else 1
                    articles.append({
                        "title": title[:180],
                        "snippet": desc[:260],
                        "source": source_name,
                        "published_at": pub[:31] if pub else datetime.now(timezone.utc).strftime("%d/%m/%Y"),
                        "url": link,
                        "relevance": str(relevance),
                    })
            except Exception as exc:
                logger.debug("RSS %s non raggiungibile: %s", source_name, exc)
                continue

    articles.sort(key=lambda a: int(a.get("relevance", "1")), reverse=True)
    return articles[:6]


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

    for m in selected_matches:
        snaps = db.query(OddsSnapshot).filter(OddsSnapshot.match_id == m.id).all()
        analyzed.append(build_match_analysis(m, snaps, team_stats))

    return analyzed, news_map, available_leagues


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
) -> dict[str, Any]:
    """Scarica on-demand (con cache adattiva 6h / 90m pre-match) le quote reali BTTS solo per le partite nel perimetro della richiesta AI."""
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
        return await sync_btts_odds_for_matches(db, target_matches, user=user, force=False)
    except Exception as exc:
        logger.warning("Sincronizzazione BTTS on-demand saltata: %s", exc)
        return {"status": "error", "fetched_matches": 0, "cached_matches": 0}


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
) -> dict[str, Any]:
    profile = risk_profile.strip().upper()
    if profile not in ("PRUDENTE", "BILANCIATO", "AGGRESSIVO"):
        profile = "BILANCIATO"

    mode = bet_mode.strip().upper()
    if mode not in ("SINGOLE", "MULTIPLA"):
        mode = "SINGOLE"

    explicit_ids = [int(mid) for mid in (match_ids or [])][:10]
    effective_max = len(explicit_ids) if explicit_ids else max_picks

    if include_btts:
        await _ensure_btts_for_ai_scope(
            db, user=user, league_name=league_name, explicit_ids=explicit_ids, max_auto=max(effective_max, 5)
        )

    analyzed, news_map, available_leagues = _collect_upcoming_analyses(
        db, limit=30, league_name=league_name, match_ids=explicit_ids or None
    )

    # Costruisci pool candidati (max 1 selezione migliore per partita per evitare correlazioni)
    candidates: list[dict[str, Any]] = []
    for a in analyzed:
        match_label = f"{a['home_team']} - {a['away_team']}"
        movements_by_key = {
            (mv["market"], mv["selection"]): mv for mv in a.get("movements", [])
        }
        pool: list[dict[str, Any]] = list(a.get("value_bets", []))

        # Se mancano value bet pure (o la partita è stata scelta manualmente dall'utente),
        # aggiungi le selezioni migliori disponibili dai mercati con quote
        if not pool:
            fallback_items: list[dict[str, Any]] = []
            for mkt_code, sels in a["poisson"]["markets"].items():
                cons_map = a["markets"].get(mkt_code, {}).get("consensus", {})
                for sel, p_info in sels.items():
                    if sel not in cons_map:
                        continue
                    c = cons_map[sel]
                    prob = float(p_info["prob"])
                    best_odd = float(c["best_odds"])
                    edge_pct = round((prob * best_odd - 1.0) * 100.0, 2)
                    kelly_full = ((best_odd - 1.0) * prob - (1.0 - prob)) / max(best_odd - 1.0, 0.01)
                    item = {
                        "market": mkt_code,
                        "selection": sel,
                        "model_prob_pct": round(prob * 100.0, 2),
                        "model_fair_odds": p_info["fair_odds"],
                        "market_fair_prob_pct": c["fair_prob_pct"],
                        "market_fair_odds": c["fair_odds"],
                        "best_odds": best_odd,
                        "best_bookmaker": c["best_bookmaker"],
                        "ev_product": round(prob * best_odd, 4),
                        "edge_pct": edge_pct,
                        "confidence": "Medio" if prob >= 0.55 and edge_pct >= -1.5 else "Basso",
                        "confidence_score": 58 if prob >= 0.55 and edge_pct >= -1.5 else 40,
                        "kelly_quarter_pct": round(max(0.0, kelly_full * 0.25) * 100.0, 2),
                    }
                    if explicit_ids or (prob >= 0.48 and edge_pct >= -2.5):
                        fallback_items.append(item)
            if fallback_items:
                fallback_items.sort(key=lambda x: (x["edge_pct"], x["model_prob_pct"]), reverse=True)
                pool.extend(fallback_items[:3])

        for vb in pool:
            odds = float(vb["best_odds"])
            prob_pct = float(vb["model_prob_pct"])
            edge_pct = float(vb["edge_pct"])
            conf_score = float(vb["confidence_score"])

            if profile == "PRUDENTE":
                in_band = 1.25 <= odds <= 2.25 and prob_pct >= 44.0 and edge_pct >= 0.0
                score = (prob_pct * 1.15) + (conf_score * 0.85) + (edge_pct * 2.2) - max(0.0, odds - 2.2) * 18.0
            elif profile == "AGGRESSIVO":
                in_band = odds >= 1.95 and edge_pct >= 3.0
                score = (edge_pct * 3.8) + (odds * 11.0) + (conf_score * 0.4)
            else:  # BILANCIATO
                in_band = 1.45 <= odds <= 3.15 and edge_pct >= 2.0
                score = (edge_pct * 2.8) + (conf_score * 0.85) + (prob_pct * 0.55)

            if in_band:
                score += 25.0

            mv = movements_by_key.get((vb["market"], vb["selection"]))
            if mv and mv.get("direction") == "CALO":
                score += 6.0

            stake_pct, stake_units, stake_amount = _compute_stake_sizing(
                float(vb["kelly_quarter_pct"]), profile, bankroll
            )

            candidates.append({
                "match_id": a["id"],
                "league_name": a["league_name"],
                "match_label": match_label,
                "commence_time": a["commence_time"],
                "market": vb["market"],
                "selection": vb["selection"],
                "best_odds": round(odds, 2),
                "best_bookmaker": vb["best_bookmaker"],
                "model_prob_pct": prob_pct,
                "model_fair_odds": vb["model_fair_odds"],
                "market_fair_prob_pct": vb["market_fair_prob_pct"],
                "edge_pct": edge_pct,
                "confidence": vb["confidence"],
                "confidence_score": int(conf_score),
                "kelly_quarter_pct": float(vb["kelly_quarter_pct"]),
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
                "cached_news": news_map.get(a["id"]),
                "_rank_score": score,
                "_in_band": in_band,
            })

    candidates.sort(key=lambda c: (c["_in_band"], c["_rank_score"]), reverse=True)

    # Seleziona massimo 1 giocata per partita
    selected: list[dict[str, Any]] = []
    used_matches: set[int] = set()
    for c in candidates:
        if c["match_id"] in used_matches:
            continue
        used_matches.add(c["match_id"])
        selected.append(c)
        if len(selected) >= effective_max:
            break

    accumulator: dict[str, Any] | None = None
    if mode == "MULTIPLA" and len(selected) >= 2:
        comb_odds = 1.0
        comb_prob = 1.0
        for p in selected:
            comb_odds *= p["best_odds"]
            comb_prob *= p["model_prob_pct"] / 100.0
        comb_ev_edge = (comb_prob * comb_odds - 1.0) * 100.0
        kelly_acc = ((comb_odds - 1.0) * comb_prob - (1.0 - comb_prob)) / max(comb_odds - 1.0, 0.01)
        acc_pct = round(max(0.5, min(2.5, max(0.0, kelly_acc * 0.25) * 100.0)), 2)
        acc_units = round(max(0.5, min(2.5, round(acc_pct * 2.0) / 2.0)), 1)
        acc_amount = round(max(1.0 if bankroll >= 10 else 0.5, bankroll * acc_pct / 100.0), 2)
        accumulator = {
            "legs_count": len(selected),
            "combined_odds": round(comb_odds, 2),
            "combined_model_prob_pct": round(comb_prob * 100.0, 2),
            "combined_edge_pct": round(comb_ev_edge, 2),
            "suggested_stake_pct": acc_pct,
            "suggested_stake_units": acc_units,
            "suggested_stake_amount": acc_amount,
            "potential_return": round(acc_amount * comb_odds, 2),
        }

    # Prepara motivazioni locali di default
    for p in selected:
        p["rationale"] = _build_local_pick_rationale(p)

    profile_desc = {
        "PRUDENTE": "profilo Prudente (priorità a probabilità più alte, quote contenute e volatilità ridotta)",
        "BILANCIATO": "profilo Bilanciato (equilibrio tra edge positivo, solidità statistica e quota)",
        "AGGRESSIVO": "profilo Aggressivo (ricerca di edge elevati e quote più alte con maggiore varianza)",
    }[profile]

    if not selected:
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
            f"edge medio +{avg_edge}% rispetto alle migliori quote ADM disponibili e gestione stake tramite Kelly frazionario."
        )

    risk_warning = (
        "Gioca responsabilmente (18+, bookmaker ADM): anche con edge matematico positivo la varianza sul singolo evento resta alta; "
        "non superare il budget prefissato."
    )

    provider_used = "motore-statistico-locale"
    forced_prov = (provider_override or "").strip().lower()
    if forced_prov not in ("gemini", "openrouter", "deepseek", "openai"):
        forced_prov = ""
    avail_providers = _get_ordered_ai_providers(user=user)
    if forced_prov:
        avail_providers = [p for p in avail_providers if p["provider"] == forced_prov]
        if not avail_providers:
            lbl = PROVIDER_DISPLAY_LABELS.get(forced_prov, forced_prov)
            raise RuntimeError(f"Il provider '{lbl}' non è configurato nelle Impostazioni.")
    if avail_providers and selected:
        _check_and_log_ai_call(db, user, "RECOMMENDATIONS", avail_providers[0]["provider"])
        compact_picks = [
            {
                "match_id": p["match_id"],
                "partita": p["match_label"],
                "campionato": p["league_name"],
                "mercato": p["market"],
                "esito": p["selection"],
                "miglior_quota": p["best_odds"],
                "bookmaker": p["best_bookmaker"],
                "prob_poisson_pct": p["model_prob_pct"],
                "prob_mercato_fair_pct": p["market_fair_prob_pct"],
                "edge_pct": p["edge_pct"],
                "fiducia": p["confidence"],
                "stake_suggerito_euro": p["suggested_stake_amount"],
                "stake_unita": p["suggested_stake_units"],
                "movimento_quota": p["movement"],
                "notizie_cache": (p["cached_news"][:260] if p.get("cached_news") else None),
            }
            for p in selected
        ]
        llm_prompt = f"""L'utente {user.username} ha richiesto consigli sulle giocate con:
- Profilo rischio: {profile}
- Modalità: {mode}
- Bankroll di riferimento: {bankroll}€

GIOCATE GIÀ SELEZIONATE E VERIFICATE DAL MODELLO POISSON/DE-VIG (NON cambiare numeri o quote):
{json.dumps(compact_picks, ensure_ascii=False)}
{f"RIEPILOGO MULTIPLA: {json.dumps(accumulator, ensure_ascii=False)}" if accumulator else ""}

COMPITO:
Rispondi SOLO con un oggetto JSON valido (senza markdown extra) con questa struttura esatta:
{{
  "strategy_summary": "2-3 frasi chiare in italiano che riassumono la strategia e il valore complessivo delle giocate selezionate",
  "risk_warning": "1 breve frase di gestione del rischio e gioco responsabile",
  "pick_rationales": [
    {{"match_id": 123, "rationale": "1-2 frasi concrete in italiano che spiegano perché questa giocata ha valore citando edge, probabilità, bookmaker e (se presenti) movimento quote o news"}}
  ]
}}"""
        try:
            raw, used_label = await _call_llm_with_fallback(
                ADVISORY_SYSTEM_PROMPT,
                llm_prompt,
                user=user,
                provider_override=forced_prov or None,
            )
            cleaned = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.MULTILINE).strip()
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                if parsed.get("strategy_summary"):
                    strategy_summary = str(parsed["strategy_summary"]).strip()
                if parsed.get("risk_warning"):
                    risk_warning = str(parsed["risk_warning"]).strip()
                rat_map = {
                    int(item["match_id"]): str(item["rationale"]).strip()
                    for item in parsed.get("pick_rationales", [])
                    if isinstance(item, dict) and item.get("match_id") is not None and item.get("rationale")
                }
                for p in selected:
                    if p["match_id"] in rat_map:
                        p["rationale"] = rat_map[p["match_id"]]
                provider_used = used_label
        except Exception as exc:
            logger.warning("Fallback consigli AI locale dopo errore LLM: %s", exc)
            provider_used = "motore-statistico-locale-fallback"

    # Rimuovi campi interni prima della risposta
    clean_picks = []
    for p in selected:
        item = {k: v for k, v in p.items() if not k.startswith("_") and k != "cached_news"}
        clean_picks.append(item)

    result_payload = {
        "risk_profile": profile,
        "bet_mode": mode,
        "bankroll": bankroll,
        "league_filter": league_name or "ALL",
        "strategy_summary": strategy_summary,
        "risk_warning": risk_warning,
        "picks": clean_picks,
        "accumulator": accumulator,
        "available_leagues": available_leagues,
        "provider": provider_used,
    }
    picks_word = "giocata" if len(clean_picks) == 1 else "giocate"
    lg_suffix = f" • {league_name}" if league_name and league_name.upper() != "ALL" else ""
    hist = save_ai_history(
        db=db,
        user=user,
        kind="RECOMMENDATIONS",
        title=f"Consigli {profile} • {mode} ({len(clean_picks)} {picks_word}){lg_suffix}",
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


async def chat_with_assistant(
    db: Session,
    user: User,
    message: str,
    history: list[dict[str, str]] | None = None,
    provider_override: str | None = None,
) -> dict[str, Any]:
    # Raccogli dati strutturati reali dal DB
    analyzed, news_map, _ = _collect_upcoming_analyses(db, limit=30)

    user_stats = compute_user_stats(user.bets)
    leaderboard = compute_group_leaderboard(db)

    context_obj = {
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
        "partite_in_programma": [
            {
                "partita": f"{a['home_team']} - {a['away_team']}",
                "campionato": a["league_name"],
                "orario": a["commence_time"][:16],
                "gol_attesi": {"casa": a["poisson"]["lambda_home"], "trasferta": a["poisson"]["lambda_away"]},
                "poisson_1x2": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["1X2"].items()},
                "poisson_ou25": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["OU25"].items()},
                "poisson_btts": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["BTTS"].items()},
                "migliori_quote_1x2": a["markets"]["1X2"]["best_odds"],
                "migliori_quote_ou25": a["markets"]["OU25"]["best_odds"],
                "migliori_quote_btts": a["markets"]["BTTS"]["best_odds"],
                "value_bet_modello": [
                    {
                        "mercato": vb["market"],
                        "esito": vb["selection"],
                        "prob_poisson_pct": vb["model_prob_pct"],
                        "miglior_quota": vb["best_odds"],
                        "bookmaker": vb["best_bookmaker"],
                        "edge_pct": vb["edge_pct"],
                        "fiducia": vb["confidence"],
                        "kelly_quarto_pct": vb["kelly_quarter_pct"],
                    }
                    for vb in a["value_bets"][:4]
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
                "notizie_cache": (news_map[a["id"]][:220] if a["id"] in news_map else None),
            }
            for a in analyzed
        ],
    }

    forced_prov = (provider_override or "").strip().lower()
    if forced_prov not in ("gemini", "openrouter", "deepseek", "openai"):
        forced_prov = ""
    avail_providers = _get_ordered_ai_providers(user=user)
    if forced_prov:
        avail_providers = [p for p in avail_providers if p["provider"] == forced_prov]
        if not avail_providers:
            lbl = PROVIDER_DISPLAY_LABELS.get(forced_prov, forced_prov)
            raise RuntimeError(f"Il provider '{lbl}' non è configurato nelle Impostazioni.")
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
{json.dumps(context_obj, ensure_ascii=False)}
{hist_text}

DOMANDA DELL'UTENTE ({user.username}):
{message}

Rispondi in italiano basandoti SOLO sui dati forniti sopra.
Se l'utente chiede consigli sulle giocate (singole, multiple, schedina o stake), proponi selezioni motivate dai dati (probabilità Poisson, edge %, miglior quota bookmaker, movimenti quote e notizie), indicando uno stake prudente in unità/% bankroll (es. basato su kelly_quarto_pct) e un breve promemoria di gestione del rischio. Non inventare mai partite o quote assenti nel JSON."""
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
        a = re.split(r"\b(over|under|gol|nogol|quota|stake|su|snai|sisal|bet365|eurobet|lottomatica|1x2)\b", a, flags=re.I)[0].strip()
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
    if "over 2.5" in low or "over 2,5" in low or "o2.5" in low:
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
  "market": "1X2 | OU25 | BTTS | Doppia Chance | Altro",
  "selection": "1 | X | 2 | Over 2.5 | Under 2.5 | Gol | NoGol | altro",
  "odds": 1.85,
  "stake": 20.0,
  "bookmaker": "Snai",
  "notes": "breve nota opzionale"
}}"""
        try:
            raw, used_label = await _call_llm_with_fallback(ADVISORY_SYSTEM_PROMPT, prompt, user=user)
            cleaned = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.MULTILINE).strip()
            parsed = json.loads(cleaned)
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
  "market": "1X2 | OU25 | BTTS | Doppia Chance | Altro",
  "selection": "1 | X | 2 | Over 2.5 | Under 2.5 | Gol | NoGol | altro",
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
    )
    cleaned = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.MULTILINE).strip()
    parsed = json.loads(cleaned)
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


def _extract_json_object(raw: str) -> dict[str, Any]:
    """Estrae un oggetto JSON anche se l'LLM aggiunge testo o code-fence attorno."""
    text = (raw or "").strip()
    cleaned = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        obj = json.loads(cleaned[start : end + 1])
        if isinstance(obj, dict):
            return obj
    raise ValueError("Risposta AI non in formato JSON valido.")


def _normalize_market_selection(
    market_raw: str,
    selection_raw: str,
    home_team: str = "",
    away_team: str = "",
) -> tuple[str, str]:
    mkt = (market_raw or "").strip().upper().replace(" ", "")
    sel = (selection_raw or "").strip()
    sel_low = sel.lower().replace(",", ".").strip()

    if mkt in ("1X2", "ESITOFINALE", "H2H", "FINALE", "ESITO", "RISULTATOFINALE"):
        mkt = "1X2"
    elif mkt in ("OU25", "O/U2.5", "OU2.5", "OVER/UNDER2.5", "OVER/UNDER", "TOTALS", "U/O2.5", "GOLTOTALI"):
        mkt = "OU25"
    elif mkt in ("BTTS", "GOL/NOGOL", "GG/NG", "GOAL/NOGOAL", "BOTH_TEAMS_TO_SCORE", "ENTRAMBESEGNO"):
        mkt = "BTTS"

    if sel_low in ("1", "casa", "home", "home win", "vittoria casa", "segno 1", "esito 1"):
        return "1X2", "1"
    if sel_low in ("x", "pareggio", "draw", "segno x", "esito x"):
        return "1X2", "X"
    if sel_low in ("2", "trasferta", "away", "away win", "vittoria trasferta", "segno 2", "esito 2"):
        return "1X2", "2"
    if any(k in sel_low for k in ("over 2.5", "over2.5", "o2.5", "+2.5")) or sel_low == "over":
        return "OU25", "Over 2.5"
    if any(k in sel_low for k in ("under 2.5", "under2.5", "u2.5", "-2.5")) or sel_low == "under":
        return "OU25", "Under 2.5"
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
) -> dict[str, Any]:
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

    if include_btts:
        await _ensure_btts_for_ai_scope(
            db, user=user, league_name=league_name, explicit_ids=explicit_ids, max_auto=max(effective_max, 5)
        )

    analyzed, news_map, available_leagues = _collect_upcoming_analyses(
        db, limit=12, league_name=league_name, match_ids=explicit_ids or None
    )

    if not analyzed:
        return {
            "risk_profile": profile,
            "bankroll": bankroll,
            "league_filter": league_name or "ALL",
            "available_leagues": available_leagues,
            "matches_analyzed": 0,
            "poisson_baseline": [],
            "results": [],
            "consensus_by_match": [],
            "quota": get_ai_quota_status(db, user=user),
        }

    # Costruisci lookup completo (match_id, market, selection) -> dati reali verificati
    match_by_id: dict[int, dict[str, Any]] = {}
    option_lookup: dict[tuple[int, str, str], dict[str, Any]] = {}
    dossier: list[dict[str, Any]] = []
    poisson_candidates: list[dict[str, Any]] = []

    for a in analyzed:
        mid = int(a["id"])
        match_by_id[mid] = a
        match_label = f"{a['home_team']} - {a['away_team']}"
        movements_by_key = {(mv["market"], mv["selection"]): mv for mv in a.get("movements", [])}

        markets_dossier: dict[str, list[dict[str, Any]]] = {}
        for mkt_code in ("1X2", "OU25", "BTTS"):
            p_sels = a["poisson"]["markets"].get(mkt_code, {})
            cons_map = a["markets"].get(mkt_code, {}).get("consensus", {})
            mkt_rows: list[dict[str, Any]] = []
            for sel, p_info in p_sels.items():
                if sel not in cons_map:
                    continue
                c = cons_map[sel]
                prob = float(p_info["prob"])
                prob_pct = round(prob * 100.0, 2)
                best_odd = round(float(c["best_odds"]), 2)
                edge_pct = round((prob * best_odd - 1.0) * 100.0, 2)
                kelly_full = ((best_odd - 1.0) * prob - (1.0 - prob)) / max(best_odd - 1.0, 0.01)
                kelly_q_pct = round(max(0.0, kelly_full * 0.25) * 100.0, 2)
                mv = movements_by_key.get((mkt_code, sel))
                conf_score = int(min(95, max(30, round(prob_pct * 0.7 + max(0.0, edge_pct) * 3.5 + 15))))
                conf_label = "Alto" if (edge_pct >= 5.0 and prob_pct >= 45.0) else ("Medio" if edge_pct >= 1.5 else "Basso")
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
                }
                option_lookup[(mid, mkt_code, sel)] = opt_info
                mkt_rows.append({
                    "esito": sel,
                    "prob_poisson_pct": prob_pct,
                    "prob_mercato_fair_pct": c["fair_prob_pct"],
                    "miglior_quota": best_odd,
                    "bookmaker": c["best_bookmaker"],
                    "edge_pct": edge_pct,
                })

                # Ranking per baseline Poisson
                if profile == "PRUDENTE":
                    in_band = 1.25 <= best_odd <= 2.25 and prob_pct >= 44.0 and edge_pct >= 0.0
                    score = (prob_pct * 1.15) + (conf_score * 0.85) + (edge_pct * 2.2) - max(0.0, best_odd - 2.2) * 18.0
                elif profile == "AGGRESSIVO":
                    in_band = best_odd >= 1.95 and edge_pct >= 3.0
                    score = (edge_pct * 3.8) + (best_odd * 11.0) + (conf_score * 0.4)
                else:
                    in_band = 1.45 <= best_odd <= 3.15 and edge_pct >= 2.0
                    score = (edge_pct * 2.8) + (conf_score * 0.85) + (prob_pct * 0.55)
                if in_band:
                    score += 25.0
                if mv and mv.get("direction") == "CALO":
                    score += 6.0
                poisson_candidates.append({**opt_info, "_score": score, "_in_band": in_band})
            if mkt_rows:
                markets_dossier[mkt_code] = mkt_rows

        dossier.append({
            "match_id": mid,
            "partita": match_label,
            "campionato": a["league_name"],
            "orario": a["commence_time"][:16],
            "forma": {"casa": a.get("home_form", ""), "trasferta": a.get("away_form", "")},
            "gol_attesi_poisson": {
                "casa": a["poisson"]["lambda_home"],
                "trasferta": a["poisson"]["lambda_away"],
            },
            "mercati": markets_dossier,
            "movimenti_quote": [
                {
                    "mercato": mv["market"],
                    "esito": mv["selection"],
                    "variazione_pct": mv["pct_change"],
                    "direzione": mv["direction"],
                }
                for mv in a.get("movements", [])[:3]
            ],
            "notizie_cache": (news_map[mid][:220] if mid in news_map else None),
        })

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
    for entry in target_providers:
        db.add(AiUsageLog(user_id=user.id, feature="COMPARE_PREDICTIONS", provider=entry["provider"]))
    db.commit()

    profile_rules = {
        "PRUDENTE": "privilegia alta probabilità e stabilità (quote ~1.25–2.25), evitando giocate troppo speculative",
        "BILANCIATO": "cerca il miglior compromesso tra valore matematico (edge %), solidità statistica, forma e movimenti quote",
        "AGGRESSIVO": "punta su quote più alte (>= 1.90) ed edge interessanti accettando maggiore varianza",
    }[profile]

    selection_rule = (
        f"Devi formulare ESATTAMENTE 1 pronostico indipendente per ciascuna delle {len(dossier)} partite fornite."
        if explicit_ids
        else f"Scegli autonomamente le {effective_max} partite/giocate migliori dal dossier (massimo 1 giocata per partita)."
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
    sels_hint = " | ".join(allowed_sels) if allowed_sels else "1 | X | 2 | Over 2.5 | Under 2.5"

    compare_prompt = f"""Agisci come analista calcistico indipendente per Calcio Lab.
Profilo richiesto dall'utente ({user.username}): {profile} ({profile_rules}).
Bankroll di riferimento: {bankroll}€.
{selection_rule}

IMPORTANTE:
- Non limitarti a copiare ciecamente l'edge più alto: valuta nell'insieme forma recente, gol attesi Poisson, probabilità di mercato, movimenti delle quote e notizie.
- Usa ESCLUSIVAMENTE match_id, mercati ({markets_hint}) ed esiti ({sels_hint}) realmente presenti dentro "mercati" di quella partita nel dossier JSON qui sotto.
- NON inventare quote, mercati assenti (es. non proporre BTTS se non è presente in "mercati" della partita) o partite.

DOSSIER PARTITE REALI (JSON):
{json.dumps(dossier, ensure_ascii=False)}

Rispondi SOLO con un oggetto JSON valido (nessun testo extra, nessun markdown) con questa struttura esatta:
{{
  "overall_view": "2-3 frasi in italiano che sintetizzano la tua lettura personale e il criterio seguito",
  "picks": [
    {{
      "match_id": 123,
      "market": "{markets_hint}",
      "selection": "{sels_hint}",
      "confidence": "Alto | Medio | Basso",
      "stake_units": 1.5,
      "rationale": "2 frasi concrete in italiano che spiegano perché hai scelto proprio questo esito rispetto alle alternative"
    }}
  ]
}}"""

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
            )
            latency_ms = int((time.perf_counter() - t0) * 1000)
            parsed = _extract_json_object(raw)
            overall_view = str(
                parsed.get("overall_view")
                or parsed.get("strategy_summary")
                or parsed.get("sintesi")
                or ""
            ).strip()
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
            seen_mids: set[int] = set()
            for rp in raw_picks:
                if not isinstance(rp, dict):
                    continue
                mid: int | None = None
                raw_mid = rp.get("match_id") if rp.get("match_id") is not None else rp.get("id")
                if raw_mid is not None:
                    try:
                        mid = int(raw_mid)
                    except Exception:
                        m_num = re.search(r"\d+", str(raw_mid))
                        if m_num:
                            mid = int(m_num.group(0))
                if mid not in match_by_id:
                    # Prova a risolvere dal nome partita (es. "Roma - Torino")
                    p_lbl = str(rp.get("partita") or rp.get("match_label") or rp.get("match") or "").lower()
                    if p_lbl:
                        for cand_id, cand_m in match_by_id.items():
                            if (
                                cand_m["home_team"].lower() in p_lbl
                                and cand_m["away_team"].lower() in p_lbl
                            ):
                                mid = cand_id
                                break
                if mid not in match_by_id and len(match_by_id) == 1:
                    mid = next(iter(match_by_id.keys()))
                if mid is None or mid not in match_by_id or mid in seen_mids:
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
                mkt_norm, sel_norm = _normalize_market_selection(
                    raw_mkt,
                    raw_sel,
                    home_team=m_obj.get("home_team", ""),
                    away_team=m_obj.get("away_team", ""),
                )
                opt = option_lookup.get((mid, mkt_norm, sel_norm))
                if not opt:
                    # Prova a trovare corrispondenza case-insensitive sullo stesso match
                    for (k_mid, k_mkt, k_sel), val in option_lookup.items():
                        if k_mid == mid and k_sel.lower() == sel_norm.lower():
                            opt = val
                            break
                if not opt:
                    continue
                seen_mids.add(mid)

                conf_raw = str(rp.get("confidence") or rp.get("fiducia") or "").strip().capitalize()
                conf = conf_raw if conf_raw in ("Alto", "Medio", "Basso") else opt["confidence"]
                try:
                    su_val = rp.get("stake_units") if rp.get("stake_units") is not None else rp.get("stake", opt["suggested_stake_units"])
                    su = float(su_val)
                    su = round(max(0.5, min(5.0, su)), 1)
                except Exception:
                    su = opt["suggested_stake_units"]
                stake_pct = round(max(0.5, min(7.0, su)), 2)
                stake_amt = round(max(1.0 if bankroll >= 10 else 0.5, bankroll * stake_pct / 100.0), 2)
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
                    **opt,
                    "confidence": conf,
                    "suggested_stake_units": su,
                    "suggested_stake_pct": stake_pct,
                    "suggested_stake_amount": stake_amt,
                    "rationale": rationale,
                })
                if len(validated_picks) >= effective_max:
                    break

            if not validated_picks:
                logger.warning(
                    "Confronto Multi-AI %s (%s): 0 pick validi. Raw picks=%s",
                    prov,
                    model_name,
                    str(raw_picks)[:300],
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
                "error": None,
            }
        except Exception as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            logger.warning("Confronto Multi-AI errore su %s (%s): %s", prov, model_name, exc)
            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "error",
                "latency_ms": latency_ms,
                "overall_view": "",
                "picks": [],
                "error": str(exc)[:220],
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
                })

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
    }

    # Salva nello storico solo se almeno 1 AI ha risposto con successo (evita voci vuote/in errore)
    hist_id = None
    hist_created_at = _iso_utc(datetime.now(timezone.utc))
    if any(r["status"] == "ok" for r in results):
        hist = save_ai_history(
            db=db,
            user=user,
            kind="COMPARE_PREDICTIONS",
            title=f"Confronto {len(results)} AI • {profile}{scope_label}",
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
    """Invia la stessa domanda in parallelo a tutti i provider AI configurati e restituisce le risposte affiancate."""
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

    analyzed, news_map, _ = _collect_upcoming_analyses(db, limit=25)
    user_stats = compute_user_stats(user.bets)
    leaderboard = compute_group_leaderboard(db)

    context_obj = {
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
        "partite_in_programma": [
            {
                "partita": f"{a['home_team']} - {a['away_team']}",
                "campionato": a["league_name"],
                "orario": a["commence_time"][:16],
                "gol_attesi": {"casa": a["poisson"]["lambda_home"], "trasferta": a["poisson"]["lambda_away"]},
                "poisson_1x2": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["1X2"].items()},
                "poisson_ou25": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["OU25"].items()},
                "poisson_btts": {k: v["prob_pct"] for k, v in a["poisson"]["markets"]["BTTS"].items()},
                "migliori_quote_1x2": a["markets"]["1X2"]["best_odds"],
                "migliori_quote_ou25": a["markets"]["OU25"]["best_odds"],
                "migliori_quote_btts": a["markets"]["BTTS"]["best_odds"],
                "value_bet_modello": [
                    {
                        "mercato": vb["market"],
                        "esito": vb["selection"],
                        "prob_poisson_pct": vb["model_prob_pct"],
                        "miglior_quota": vb["best_odds"],
                        "bookmaker": vb["best_bookmaker"],
                        "edge_pct": vb["edge_pct"],
                        "fiducia": vb["confidence"],
                        "kelly_quarto_pct": vb["kelly_quarter_pct"],
                    }
                    for vb in a["value_bets"][:4]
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
                "notizie_cache": (news_map[a["id"]][:220] if a["id"] in news_map else None),
            }
            for a in analyzed
        ],
    }

    prompt = f"""DATI REALI ATTUALI DI CALCIO LAB (JSON):
{json.dumps(context_obj, ensure_ascii=False)}

DOMANDA DELL'UTENTE ({user.username}):
{message}

Rispondi in italiano in modo chiaro, strutturato e conciso basandoti SOLO sui dati forniti sopra.
Se l'utente chiede consigli sulle giocate (singole, multiple, schedina o stake), proponi le tue selezioni motivate dai dati (probabilità Poisson, edge %, miglior quota bookmaker, movimenti quote e notizie), indicando uno stake prudente in unità/% bankroll e un breve promemoria di gestione del rischio. Non inventare mai partite o quote assenti nel JSON."""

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
            logger.warning("Confronto Chat Multi-AI errore su %s (%s): %s", prov, model_name, exc)
            return {
                "provider": prov,
                "label": label,
                "model": model_name,
                "scope": scope,
                "status": "error",
                "latency_ms": int((time.perf_counter() - t0) * 1000),
                "reply": "",
                "error": str(exc)[:220],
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
