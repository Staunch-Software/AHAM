/**
 * Filling the form from a voice note (pure: no React or storage; __tests__/suggestions).
 *
 * Nothing is filled in by itself. When the server's result is ready the agent sees a short list of what was heard
 * and taps Fill the form once: empty fields get the heard values, fields the agent already typed are kept (the heard
 * value is offered as "Use" under that field). Filled fields are marked in the form until the agent edits them, and
 * one Undo puts back what was there. The review is kept in the draft, so it survives the app closing. A result for a
 * draft that was already submitted is never applied.
 */
export type FieldId = 'person_name' | 'phone' | 'purpose' | 'description'
export type DraftField = 'name' | 'phone' | 'purpose' | 'description'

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

type ByField = Partial<Record<FieldId, string>>
/** What the agent did with one recording's suggestions. */
export interface Review {
  recordingId: string
  status: 'filled' | 'dismissed'
  /** the value Fill (or Use) put in each field */
  filled: ByField
  /** what those fields held before, for Undo */
  before: ByField
  /** heard values for fields the agent had already typed differently: offered as "Use" under the field */
  kept: ByField
  /** fields whose heard value should be checked (a number said in words) */
  check: FieldId[]
}
export type DraftValues = Record<DraftField, string>
type ReviewDraft = DraftValues & { review?: Review | null }

/** fill: the field is empty; same: the form already has it; kept: the agent typed something else; blank: not heard */
export type RowKind = 'fill' | 'same' | 'kept' | 'blank'
export interface SummaryRow { field: FieldId; label: string; kind: RowKind; value: string | null; reason: string | null; needsCheck: boolean }

const digits = (s: string) => s.replace(/\D/g, '').replace(/^(?:91(?=\d{10}$)|0(?=\d{10}$))/, '')
const norm = (field: FieldId, s: string) => (field === 'phone' ? digits(s) : s.trim().replace(/\s+/g, ' ').toLowerCase())
/** the value that goes into the form: the phone as 10 digits */
const formValue = (field: FieldId, heard: string) => (field === 'phone' ? digits(heard) : heard)

export const REASON_TEXT: Record<string, string> = {
  missing: 'Not said',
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

/** One row per field for the list shown before filling, and whether Fill would change anything. */
export function summary(suggestions: Suggestion[], values: DraftValues): { rows: SummaryRow[]; canFill: boolean; anyNew: boolean } {
  const rows = suggestions.map((s): SummaryRow => {
    const current = values[DRAFT_FIELD[s.field_id]] ?? ''
    const value = s.status === 'suggested' && s.value?.trim() ? s.value.trim() : null
    const kind: RowKind = value == null ? 'blank'
      : norm(s.field_id, current) === norm(s.field_id, value) ? 'same'
        : current.trim() ? 'kept' : 'fill'
    return { field: s.field_id, label: s.label, kind, value, reason: value == null ? s.reason ?? 'missing' : null, needsCheck: s.needs_check }
  })
  return {
    rows,
    canFill: rows.some((r) => r.kind === 'fill'),
    anyNew: rows.some((r) => r.kind === 'fill' || r.kind === 'kept'),
  }
}

/** Fill the empty fields with what was heard; typed fields are kept and their heard value is offered as Use. */
export function fillForm<D extends ReviewDraft>(draft: D, suggestions: Suggestion[], recordingId: string): D {
  const next = { ...draft }
  const review: Review = { recordingId, status: 'filled', filled: {}, before: {}, kept: {}, check: [] }
  for (const r of summary(suggestions, draft).rows) {
    if (r.kind === 'fill') {
      const f = DRAFT_FIELD[r.field]
      const v = formValue(r.field, r.value!)
      review.before[r.field] = next[f]
      review.filled[r.field] = v
      next[f] = v
    } else if (r.kind === 'kept') {
      review.kept[r.field] = r.value!
    } else continue
    if (r.needsCheck) review.check.push(r.field)
  }
  return { ...next, review }
}

/** Use the heard value for a field the agent had typed (an explicit tap; Undo puts the typed value back). */
export function applyHeard<D extends ReviewDraft>(draft: D, field: FieldId): D {
  const r = draft.review
  const heard = r?.status === 'filled' ? r.kept[field] : undefined
  if (!r || heard == null) return draft
  const f = DRAFT_FIELD[field]
  const v = formValue(field, heard)
  const kept = { ...r.kept }
  delete kept[field]
  return { ...draft, [f]: v, review: { ...r, kept, filled: { ...r.filled, [field]: v }, before: { ...r.before, [field]: draft[f] } } }
}

/** Put back what the fields held before the fill. A field the agent changed since keeps the agent's text. */
export function undoFill<D extends ReviewDraft>(draft: D): D {
  const r = draft.review
  if (!r) return draft
  const next = { ...draft, review: null }
  for (const field of Object.keys(r.filled) as FieldId[]) {
    const f = DRAFT_FIELD[field]
    if (next[f] === r.filled[field]) next[f] = r.before[field] ?? ''
  }
  return next
}

/** Not now: the suggestions are hidden and nothing changes in the form. */
export const dismiss = <D extends ReviewDraft>(draft: D, recordingId: string): D =>
  ({ ...draft, review: { recordingId, status: 'dismissed', filled: {}, before: {}, kept: {}, check: [] } })
/** Show the suggestions again. */
export const show = <D extends ReviewDraft>(draft: D): D => ({ ...draft, review: null })

/** The mark under a form field the fill put a value in; gone once the agent edits it. */
export function voiceHint(review: Review | null | undefined, field: FieldId, value: string): 'filled' | 'check' | null {
  if (review?.status !== 'filled' || review.filled[field] == null || review.filled[field] !== value) return null
  return review.check.includes(field) ? 'check' : 'filled'
}

/** The heard value offered as Use under a field the agent typed, while it still differs from the form. */
export function heardFor(review: Review | null | undefined, field: FieldId, value: string): string | null {
  const heard = review?.status === 'filled' ? review.kept[field] : undefined
  return heard != null && norm(field, heard) !== norm(field, value) ? heard : null
}

/** A review saved in the draft; one from an older app version (per-field decisions) is read as none. */
export function readReview(v: unknown): Review | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Partial<Review>
  if (typeof r.recordingId !== 'string' || (r.status !== 'filled' && r.status !== 'dismissed')) return null
  return {
    recordingId: r.recordingId, status: r.status, filled: r.filled ?? {}, before: r.before ?? {}, kept: r.kept ?? {},
    check: Array.isArray(r.check) ? r.check : [],
  }
}

/** A ready recording is applied only to the draft it was made for, and only before that draft is submitted. */
export const canApply = (recordingDraftId: string, currentDraftId: string, late: boolean | number) =>
  !late && recordingDraftId === currentDraftId
