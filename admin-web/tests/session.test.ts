import axios, { AxiosError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, setPortal, tokens } from '../src/services/api'

const KEY = 'sankalp_refresh_admin'
const fail = (status?: number) => Object.assign(new AxiosError('failed'), status ? { response: { status } } : {})
const signedOut = vi.fn()

/** The first call of a request is refused as expired; its retry is answered. */
function expiredOnce() {
  let calls = 0
  api.defaults.adapter = async (config) => {
    if (calls++ === 0) throw Object.assign(fail(401), { config })
    return { data: 'ok', status: 200, statusText: 'OK', headers: {}, config }
  }
}

const saved = new Map<string, string>()

beforeEach(() => {
  // this Node's own localStorage hides jsdom's and is empty, so the test brings one
  saved.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => { saved.set(k, v) },
    removeItem: (k: string) => { saved.delete(k) },
  })
  setPortal('admin')
  tokens.set('access', 'first')
  signedOut.mockClear()
  window.addEventListener('fs:logout', signedOut)
  expiredOnce()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.removeEventListener('fs:logout', signedOut) })

describe('renewing the session', () => {
  it('renews and repeats the request', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'a2', refresh_token: 'second' } })
    expect((await api.get('/x')).data).toBe('ok')
    expect(localStorage.getItem(KEY)).toBe('second')
  })

  it.each([['no answer', undefined], ['a server error', 500], ['a gateway error', 502]])(
    'stays signed in on %s', async (_, status) => {
      vi.spyOn(axios, 'post').mockRejectedValue(fail(status))
      await expect(api.get('/x')).rejects.toBeTruthy()
      expect(localStorage.getItem(KEY)).toBe('first')
      expect(signedOut).not.toHaveBeenCalled()
    })

  it('signs out when the server rejects the session', async () => {
    vi.spyOn(axios, 'post').mockRejectedValue(fail(401))
    await expect(api.get('/x')).rejects.toBeTruthy()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(signedOut).toHaveBeenCalled()
  })

  it('uses the new token when another tab renewed it first', async () => {
    const post = vi.spyOn(axios, 'post')
      .mockImplementationOnce(async () => { localStorage.setItem(KEY, 'other-tab'); throw fail(401) })
      .mockResolvedValue({ data: { access_token: 'a3', refresh_token: 'third' } })
    expect((await api.get('/x')).data).toBe('ok')
    expect(post.mock.calls[1][1]).toEqual({ refresh_token: 'other-tab' })
    expect(signedOut).not.toHaveBeenCalled()
  })
})
