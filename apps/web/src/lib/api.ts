// Default to same-origin '/api/v1'; next.config.mjs proxies it to the API server
// (API_ORIGIN). Set NEXT_PUBLIC_API_URL only to call an API directly.
function resolveApiUrl(): string {
  const configured = (process.env.NEXT_PUBLIC_API_URL ?? '').trim().replace(/\/+$/, '');
  if (!configured) return '/api/v1';
  // Accept a bare origin (e.g. https://example.com) as well as a full .../api/v1 URL.
  return configured.endsWith('/api/v1') ? configured : `${configured}/api/v1`;
}

export const API_URL = resolveApiUrl();

const TOKEN_COOKIE = 'attendiq_token';
const REFRESH_COOKIE = 'attendiq_refresh';

export function getToken(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${TOKEN_COOKIE}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export function setTokens(accessToken: string, refreshToken: string): void {
  const secure = window.location.protocol === 'https:' ? ';secure' : '';
  document.cookie = `${TOKEN_COOKIE}=${encodeURIComponent(accessToken)};path=/;max-age=3600;samesite=lax${secure}`;
  document.cookie = `${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)};path=/;max-age=2592000;samesite=lax${secure}`;
}

export function clearTokens(): void {
  document.cookie = `${TOKEN_COOKIE}=;path=/;max-age=0`;
  document.cookie = `${REFRESH_COOKIE}=;path=/;max-age=0`;
}

export class ApiError extends Error {
  status: number;
  code: string;
  fieldErrors?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, fieldErrors?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

/** Ends the session on the server too, so the 30-day refresh token stops working. */
export async function signOut(): Promise<void> {
  const match = document.cookie.match(new RegExp(`(?:^|; )${REFRESH_COOKIE}=([^;]+)`));
  if (match) await api('/auth/logout', { method: 'POST', body: { refreshToken: decodeURIComponent(match[1]) } }).catch(() => {});
  clearTokens();
}

let refreshing: Promise<boolean> | null = null;

/** Swaps the refresh token for a new sign-in. Parallel requests share one attempt. */
function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const match = document.cookie.match(new RegExp(`(?:^|; )${REFRESH_COOKIE}=([^;]*)`));
    if (!match) return false;
    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: decodeURIComponent(match[1]) }),
      });
      if (!res.ok) return false;
      const { data } = (await res.json()) as { data: { accessToken: string; refreshToken: string } };
      setTokens(data.accessToken, data.refreshToken);
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Sends a request; when the 15-minute access token has expired, renews it and tries once more. */
async function send(path: string, options: RequestOptions): Promise<Response> {
  const attempt = (): Promise<Response> => {
    const token = getToken();
    // Only announce JSON when there is a body: the API rejects an empty JSON request (e.g. DELETE).
    const headers: Record<string, string> = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    };
    if (token && !headers.Authorization) headers.Authorization = `Bearer ${token}`;
    return fetch(`${API_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  };
  const res = await attempt();
  if (res.status !== 401 || path.startsWith('/auth/') || !(await refreshSession())) return res;
  return attempt();
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await send(path, options);

  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!res.ok) {
    const envelope = payload as { code?: string; message?: string; fieldErrors?: Record<string, unknown> } | null;
    throw new ApiError(res.status, envelope?.code ?? 'ERROR', envelope?.message ?? 'Request failed', envelope?.fieldErrors);
  }

  const data = (payload as { data?: T })?.data;
  return data as T;
}

export async function apiEnvelope<T>(path: string, options: RequestOptions = {}): Promise<{ data: T } & Record<string, unknown>> {
  const res = await send(path, options);

  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!res.ok) {
    const envelope = payload as { code?: string; message?: string; fieldErrors?: Record<string, unknown> } | null;
    throw new ApiError(res.status, envelope?.code ?? 'ERROR', envelope?.message ?? 'Request failed', envelope?.fieldErrors);
  }

  return (payload ?? {}) as { data: T } & Record<string, unknown>;
}
