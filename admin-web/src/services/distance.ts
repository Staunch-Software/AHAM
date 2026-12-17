/** Branch office locations and the km from the branch office to the meeting point (backend workers/distance.py). */

export interface LatLng { lat: number; lng: number }

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)'
const PAIR = new RegExp(`^\\s*${NUM}\\s*[,\\s]\\s*${NUM}\\s*$`)

/**
 * Reads a branch office location typed as "13.0827, 80.2707" or pasted as a Google Maps link. Returns null for an
 * empty box; throws an Error with a plain message when it cannot be read.
 */
export function parseLatLng(raw: string): LatLng | null {
  const v = raw.trim()
  if (!v) return null
  let m = PAIR.exec(v)
  if (!m && /^https?:\/\//i.test(v)) {
    if (/goo\.gl|maps\.app/i.test(v)) {
      throw new Error('Short links cannot be read. Open the link, then copy the full address from the browser bar, or type the two numbers.')
    }
    let url = v
    try { url = decodeURIComponent(v) } catch { /* keep as typed */ }
    // the pin (!3d…!4d…) first, then ?q= / query= / ll=, then the map centre (@lat,lng)
    m = new RegExp(`!3d${NUM}!4d${NUM}`).exec(url)
      ?? new RegExp(`[?&](?:q|query|ll|destination)=(?:loc:)?${NUM},\\s*${NUM}`).exec(url)
      ?? new RegExp(`@${NUM},${NUM}`).exec(url)
  }
  if (!m) throw new Error('Type the latitude and longitude, for example 13.0827, 80.2707, or paste a Google Maps link.')
  const lat = Number(m[1]), lng = Number(m[2])
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) throw new Error('Latitude must be between -90 and 90 and longitude between -180 and 180.')
  return { lat, lng }
}

/** India's box, roughly: a point outside it is usually latitude and longitude typed the wrong way round. */
export const outsideIndia = (p: LatLng) => p.lat < 6 || p.lat > 37.5 || p.lng < 68 || p.lng > 97.5

export const latLngText = (lat: number | null | undefined, lng: number | null | undefined) =>
  lat != null && lng != null ? `${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}` : ''

export const mapsLink = (p: LatLng) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`

export interface KmFields { branch_km?: number | null; branch_km_method?: string | null; distance_status?: string | null }

/** "12.4 km by road", or why there is no number. */
export function kmText(r: KmFields, branch?: string | null): string {
  const from = branch ? ` from ${branch} branch` : ' from the branch'
  switch (r.distance_status) {
    case 'done':
      if (r.branch_km == null) return '—'
      return r.branch_km_method === 'road'
        ? `${r.branch_km.toFixed(1)} km by road${from}`
        : `${r.branch_km.toFixed(1)} km in a straight line${from} (no road distance)`
    case 'pending': return 'Working out…'
    case 'no_gps': return 'No GPS at Submit'
    case 'no_branch_location': return 'Branch location not set (HR & Admin > Organization)'
    case 'off': return 'Not worked out (turned off on the server)'
    default: return '—'
  }
}

/** For exports: the number alone, and how it was measured. */
export const kmCell = (r: KmFields) => (r.distance_status === 'done' && r.branch_km != null ? r.branch_km : null)
export const kmMethodCell = (r: KmFields) =>
  r.distance_status === 'done' ? (r.branch_km_method === 'road' ? 'By road (Google)' : 'Straight line') : kmText(r).replace('—', '')
