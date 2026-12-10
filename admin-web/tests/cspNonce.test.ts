import { cspNonce, loadGoogleMaps } from '../src/features/map/googleMaps'

// Security scan 3, V-02: no 'unsafe-inline' styles. Caddy writes a per-request nonce into index.html; the map loader
// hands it to Google Maps through a nonce-carrying <style> and <script> (the attribute, which is what Maps reads).
const NONCE = '3f2a8c1e-7b4d-4e9a-9c2f-1a2b3c4d5e6f' // made-up value

function setMeta(content: string | null) {
  document.head.querySelectorAll('meta[name="csp-nonce"], style, script').forEach((e) => e.remove())
  if (content === null) return
  const m = document.createElement('meta')
  m.name = 'csp-nonce'
  m.content = content
  document.head.appendChild(m)
}

test('the nonce is read only when the server filled it in', () => {
  setMeta(NONCE)
  expect(cspNonce()).toBe(NONCE)
  setMeta('{{placeholder `http.request.uuid`}}') // dev server: the template text as is
  expect(cspNonce()).toBeNull()
  setMeta(null)
  expect(cspNonce()).toBeNull()
})

test('the map script and an empty style carry the nonce for Google Maps', () => {
  setMeta(NONCE)
  void loadGoogleMaps('made-up-key').catch(() => {})
  const style = document.head.querySelector('style')
  const script = document.head.querySelector('script')
  expect(style?.getAttribute('nonce')).toBe(NONCE)
  expect(style?.textContent).toBe('')
  expect(script?.getAttribute('nonce')).toBe(NONCE)
  expect(script?.src).toContain('maps.googleapis.com')
})
