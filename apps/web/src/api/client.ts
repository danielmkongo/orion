import axios from 'axios';
import { useAuthStore } from '@/store/auth.store';

const BASE_URL = import.meta.env.VITE_API_URL ?? '/api/v1';

export const apiClient = axios.create({
  baseURL: BASE_URL,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use(config => {
  const token = useAuthStore.getState().accessToken;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

let refreshing: Promise<string | null> | null = null;

/**
 * Get a fresh access token. Refresh tokens can be used once, so requests that fail together must share a
 * single refresh, and so must other tabs: the lock lets one tab refresh while the rest pick up its result.
 */
export function refreshSession(staleToken = useAuthStore.getState().accessToken): Promise<string | null> {
  refreshing ??= withLock(async () => {
    await useAuthStore.persist.rehydrate();
    const { accessToken, refreshToken, setTokens, logout } = useAuthStore.getState();
    if (accessToken && accessToken !== staleToken) return accessToken; // another tab already did it
    if (!refreshToken) { logout(); return null; }
    try {
      const { data } = await axios.post(`${BASE_URL}/auth/refresh`, { refreshToken }, { timeout: 20_000 });
      setTokens(data.accessToken, data.refreshToken);
      return data.accessToken as string;
    } catch (err: any) {
      // Only a refusal ends the session. A dropped connection or a restarting server must not sign people out.
      const status = err.response?.status;
      if (status === 400 || status === 401 || status === 403) logout();
      return null;
    }
  }).finally(() => { refreshing = null; });
  return refreshing;
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return (locks ? locks.request('orion-refresh', fn) : fn()) as Promise<T>;
}

const NO_REFRESH = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/demo', '/auth/config'];

apiClient.interceptors.response.use(
  res => res,
  async err => {
    const request = err.config;
    const isAuthCall = NO_REFRESH.some(path => request?.url?.startsWith(path));
    if (err.response?.status === 401 && request && !request._retry && !isAuthCall) {
      request._retry = true;
      const used = String(request.headers?.Authorization ?? '').replace(/^Bearer /, '') || null;
      const token = await refreshSession(used);
      if (token) {
        request.headers.Authorization = `Bearer ${token}`;
        return apiClient(request);
      }
    }
    return Promise.reject(err);
  },
);

/** Readable message for a failed request. */
export function errorMessage(err: any, fallback = 'Something went wrong'): string {
  if (err?.response?.status === 429) return 'Too many requests. Wait a moment and try again.';
  return err?.response?.data?.error ?? (err?.response ? fallback : 'Cannot reach the server');
}

export default apiClient;
