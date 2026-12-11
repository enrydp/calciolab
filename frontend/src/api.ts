import { handleLocalApi } from './local/browserBackend';

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export const IS_STATIC_MODE =
  !API_BASE_URL &&
  (import.meta.env.VITE_STATIC_MODE === 'true' ||
    (typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')));

const TOKEN_KEY = IS_STATIC_MODE ? 'calciolab_static_token' : 'calciolab_server_token';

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

function handleUnauthorized(path: string, sentToken: string | null) {
  if (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/register') ||
    path.startsWith('/api/auth/password-reset') ||
    path.startsWith('/api/auth/recovery-question')
  ) {
    return;
  }
  // Cancella il token solo se corrisponde a quello inviato (evita di cancellare un login più recente)
  if (!sentToken || getToken() === sentToken) {
    setToken(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('calciolab:auth-expired'));
    }
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();

  if (IS_STATIC_MODE) {
    try {
      return await handleLocalApi<T>(path, options, token);
    } catch (err: any) {
      if (err?.status === 401) {
        handleUnauthorized(path, token);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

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
    handleUnauthorized(path, token);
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
