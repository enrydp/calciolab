import { handleLocalApi } from './local/browserBackend';

const TOKEN_KEY = 'calciolab_token';

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export const IS_STATIC_MODE =
  !API_BASE_URL &&
  (import.meta.env.VITE_STATIC_MODE === 'true' ||
    (typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')));

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (IS_STATIC_MODE) {
    try {
      return await handleLocalApi<T>(path, options, getToken());
    } catch (err: any) {
      if (err?.status === 401) {
        setToken(null);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const targetUrl = API_BASE_URL ? `${API_BASE_URL}${path}` : path;
  let resp: Response;
  try {
    resp = await fetch(targetUrl, { ...options, headers });
  } catch {
    throw new Error(
      API_BASE_URL
        ? 'Server backend non raggiungibile o in fase di risveglio (su Render Free attende ~30-50s al primo accesso). Riprova tra pochi secondi.'
        : 'Impossibile contattare il server backend.'
    );
  }

  if (resp.status === 401) {
    setToken(null);
  }
  if (!resp.ok) {
    let detail = `Errore HTTP ${resp.status}`;
    try {
      const data = await resp.json();
      if (data?.detail) {
        detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
      }
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return resp.json();
}
