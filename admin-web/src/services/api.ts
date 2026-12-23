import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios'

let accessToken: string | null = null
let portal = 'admin'
const refreshKey = () => `sankalp_refresh_${portal}`

export function getActivePortal(): string | null {
  try {
    const saved = localStorage.getItem('sankalp_active_portal')
    if (saved && localStorage.getItem(`sankalp_refresh_${saved}`)) return saved
    for (const p of ['manage', 'callcentre', 'admin']) {
      if (localStorage.getItem(`sankalp_refresh_${p}`)) return p
    }
  } catch {}
  return null
}

/** Each portal keeps its own session (refresh token), so a browser can be signed in to two portals in two tabs. */
export function setPortal(p: string) {
  if (p !== portal) accessToken = null
  portal = p
  try { localStorage.setItem('sankalp_active_portal', p) } catch {}
}

// Access token lives in memory only; the refresh token is kept in localStorage so a reload keeps the session.
export const tokens = {
  get access() { return accessToken },
  get refresh() { try { return localStorage.getItem(refreshKey()) } catch { return null } },
  set(access: string, refresh: string) {
    accessToken = access
    try {
      localStorage.setItem(refreshKey(), refresh)
      localStorage.setItem('sankalp_active_portal', portal)
    } catch { /* storage unavailable */ }
  },
  clear() {
    accessToken = null
    try {
      localStorage.removeItem(refreshKey())
      localStorage.removeItem('sankalp_active_portal')
    } catch { /* ignore */ }
  },
}

export const API_BASE = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`
export const api = axios.create({ baseURL: API_BASE })

api.interceptors.request.use((cfg) => {
  if (tokens.access) cfg.headers.Authorization = `Bearer ${tokens.access}`
  return cfg
})

/** The server has ended the session (or there is none): the only reason to sign out. */
export class SignedOutError extends Error {}

async function renew(): Promise<void> {
  for (;;) {
    const refresh = tokens.refresh
    if (!refresh) throw new SignedOutError('no refresh token')
    try {
      const { data } = await axios.post(`${API_BASE}/auth/refresh`, { refresh_token: refresh }, { timeout: 15_000 })
      tokens.set(data.access_token, data.refresh_token)
      return
    } catch (e) {
      // no answer, or a server error (restart, network): the session may well be fine, so it is kept
      if ((e as AxiosError).response?.status !== 401) throw e
      // a refresh token works once: if another tab has renewed it meanwhile, go again with the new one
      const now = tokens.refresh
      if (!now || now === refresh) throw new SignedOutError('session ended')
    }
  }
}

let refreshing: Promise<void> | null = null
export function refreshSession(): Promise<void> {
  if (!refreshing) {
    // one tab at a time, so two tabs never send the same refresh token (not every browser context has locks)
    const run = navigator.locks ? navigator.locks.request(refreshKey(), renew) : renew()
    refreshing = Promise.resolve(run).finally(() => { refreshing = null })
  }
  return refreshing
}

api.interceptors.response.use(undefined, async (err: AxiosError) => {
  const cfg = err.config as (InternalAxiosRequestConfig & { _retried?: boolean }) | undefined
  if (err.response?.status === 401 && cfg && !cfg._retried && !cfg.url?.startsWith('/auth/login')) {
    cfg._retried = true
    try {
      await refreshSession()
    } catch (e) {
      if (!(e instanceof SignedOutError)) return Promise.reject(e)
      tokens.clear()
      window.dispatchEvent(new Event('fs:logout'))
      return Promise.reject(err)
    }
    return api(cfg)
  }
  return Promise.reject(err)
})

export function errorMessage(e: unknown): string {
  const d = (e as AxiosError<any>)?.response?.data?.detail
  if (typeof d === 'string') return d
  if (d?.message) return d.message
  if (d?.errors?.[0]?.message) return d.errors.map((x: any) => x.message).join('; ')
  if (Array.isArray(d) && d[0]?.msg) return d.map((x: any) => String(x.msg).replace(/^Value error, /, '')).join('; ')
  if (Array.isArray(d) && d[0]?.message) return d.map((x: any) => x.message).join('; ')
  return (e as Error)?.message ?? 'Something went wrong'
}

/** Saves a file returned by an authenticated GET (CSV exports, templates). */
export async function download(url: string, params: Record<string, unknown>, filename: string) {
  const res = await api.get(url, { params, responseType: 'blob' })
  const href = URL.createObjectURL(res.data as Blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}
