/**
 * New entry always opens empty (1.6.0). A form left half-filled is never lost: when the agent comes back to New
 * entry, or the app starts again, it is put aside as "unfinished" and a banner offers Restore or Discard.
 * Pure (no React or storage): __tests__/drafts.test.ts.
 */
export interface DraftLike {
  draftId: string
  category: string | null
  cpSubtype: string | null
  name: string
  phone: string
  purpose: string
  description: string
  keka?: string // drafts saved before 1.9.0 (the Keka photo time field was removed)
  photos: unknown[]
  voice: { mode: string | null; consentId: string | null }
  review: unknown
}

export interface Unfinished<D> { draft: D; leftAt: number }

/** Anything the agent did to the form: a choice, a typed field, a photo, a recording mode or consent. */
export function hasContent(d: DraftLike): boolean {
  return !!(d.category || d.cpSubtype || d.photos.length || d.voice.mode || d.voice.consentId || d.review
    || [d.name, d.phone, d.purpose, d.description].some((v) => (v ?? '').trim() !== ''))
}

/** The form goes to the top of the unfinished list (once), unless it is empty. */
export function putAside<D extends DraftLike>(list: Unfinished<D>[], d: D, now: number): Unfinished<D>[] {
  if (!hasContent(d)) return list
  return [{ draft: d, leftAt: now }, ...list.filter((u) => u.draft.draftId !== d.draftId)]
}

/** Restore the newest unfinished form; whatever is in the form now is put aside in its place (nothing is lost). */
export function restoreTop<D extends DraftLike>(list: Unfinished<D>[], current: D, now: number): { draft: D; list: Unfinished<D>[] } | null {
  const [top, ...rest] = list
  if (!top) return null
  return { draft: top.draft, list: putAside(rest, current, now) }
}

/** Drop the newest unfinished form (the caller deletes its photos and recordings). */
export function discardTop<D>(list: Unfinished<D>[]): { discarded: D; list: Unfinished<D>[] } | null {
  const [top, ...rest] = list
  return top ? { discarded: top.draft, list: rest } : null
}

/** "14:05" today, else "7 Dec, 14:05" (phone's local time). */
export function leftAtText(leftAt: number, now = Date.now()): string {
  const t = new Date(leftAt)
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  if (t.toDateString() === new Date(now).toDateString()) return hm
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][t.getMonth()]
  return `${t.getDate()} ${month}, ${hm}`
}
