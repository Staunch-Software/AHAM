/**
 * Review of the values a recording suggests for the form (pure: no React or storage; __tests__/suggestions).
 *
 * Nothing is ever filled in by itself. For each field the agent chooses Accept, Edit or Skip; replacing a value that
 * is already in the form (typed by the agent, before or after recording) needs an explicit confirmation. The
 * decisions are kept in the draft, so they survive the app closing. A result for a draft that was already
 * submitted is never applied.
 */
export type FieldId = 'person_name' | 'phone' | 'purpose' | 'description'
export type DraftField = 'name' | 'phone' | 'purpose' | 'description'
export type Decision = 'accepted' | 'edited' | 'skipped'

/** The form field each suggestion fills (the server's stable field id -> the draft's key). */
export const DRAFT_FIELD: Record<FieldId, DraftField> = { person_name: 'name', phone: 'phone', purpose: 'purpose', description: 'description' }

export interface Suggestion {
  field_id: FieldId
  label: string
  value: string | null
  excerpt: string | null
  status: 'suggested' | 'blank'
  reason: string | null
  needs_check: boolean
}

export interface Review { recordingId: string; decisions: Partial<Record<FieldId, Decision>> }
export type DraftValues = Record<DraftField, string>

export interface ReviewItem {
  field: FieldId
  draftField: DraftField
  label: string
  current: string
  suggested: string | null
  excerpt: string | null
  /** the form already holds this value: nothing to do */
  same: boolean
  /** Accept would replace a value already in the form: ask first */
  needsConfirm: boolean
  needsCheck: boolean
  reason: string | null
  decision: Decision | null
}

const digits = (s: string) => s.replace(/\D/g, '').replace(/^(?:91(?=\d{10}$)|0(?=\d{10}$))/, '')
const norm = (field: FieldId, s: string) => (field === 'phone' ? digits(s) : s.trim().replace(/\s+/g, ' ').toLowerCase())

export const REASON_TEXT: Record<string, string> = {
  missing: 'Not said in the recording',
  conflicting: 'Different values were said',
  ambiguous: 'More than one number was said',
  unsupported: 'Not clearly said',
  invalid: 'Not a valid value',
  invalid_output: 'Could not be read',
}

export function parseSuggestions(json: string | null): Suggestion[] {
  if (!json) return []
  try {
    const v = JSON.parse(json)
    return Array.isArray(v) ? v.filter((s) => s && s.field_id in DRAFT_FIELD) : []
  } catch { return [] }
}

export function reviewItems(suggestions: Suggestion[], values: DraftValues, review: Review | null, recordingId: string): ReviewItem[] {
  const decisions = review?.recordingId === recordingId ? review.decisions : {}
  return suggestions.map((s) => {
    const draftField = DRAFT_FIELD[s.field_id]
    const current = values[draftField] ?? ''
    const suggested = s.status === 'suggested' ? s.value : null
    const same = suggested != null && norm(s.field_id, current) === norm(s.field_id, suggested)
    return {
      field: s.field_id, draftField, label: s.label, current, suggested, excerpt: s.excerpt, same,
      needsConfirm: suggested != null && !same && current.trim() !== '', needsCheck: s.needs_check, reason: s.reason,
      decision: decisions[s.field_id] ?? null,
    }
  })
}

/**
 * The draft after the agent's choice for one field. Accept puts the suggested value in, Edit the agent's own text,
 * Skip changes nothing; every choice is remembered. Accept over an existing value is refused unless confirmed.
 */
export function decide<D extends DraftValues & { review?: Review | null }>(
  draft: D, item: ReviewItem, decision: Decision, recordingId: string, opts: { edited?: string; confirmed?: boolean } = {},
): D {
  if (decision === 'accepted') {
    if (item.suggested == null) return draft
    if (item.needsConfirm && !opts.confirmed) throw new Error('Confirm before replacing what is already in the form')
  }
  const decisions = draft.review?.recordingId === recordingId ? { ...draft.review.decisions } : {}
  decisions[item.field] = decision
  const next = { ...draft, review: { recordingId, decisions } }
  if (decision === 'accepted') next[item.draftField] = item.field === 'phone' ? digits(item.suggested!) : item.suggested!
  if (decision === 'edited') next[item.draftField] = opts.edited ?? ''
  return next
}

/** A ready recording is applied only to the draft it was made for, and only before that draft is submitted. */
export const canApply = (recordingDraftId: string, currentDraftId: string, late: boolean | number) =>
  !late && recordingDraftId === currentDraftId
