/**
 * Filling the form from a voice note (pure: no React or storage; __tests__/suggestions).
 *
 * Nothing is filled in by itself. When the server's result is ready the agent sees a short list of what was heard,
 * can correct values right there (one Edit opens every field, or a tap on another value that was heard), and taps
 * Fill the form once:
 * empty fields get the values, fields the agent already typed are kept (the heard value is offered as "Use" under that
 * field) unless the agent changed that value in the card. Filled fields are marked in the form until the agent edits
 * them, other values that were heard stay one tap away under the field, and one Undo puts back what was there. The
 * review is kept in the draft, so it survives the app closing. A result for a draft that was already submitted is
 * never applied.
 */
import { cleanPhone, phoneProblem } from './rules'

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
  /** other values heard for the field: a corrected read-back, a second number (servers from December 2026) */
  alternatives?: string[]
  /** one plain line for the agent about the field, e.g. that the customer corrected a number */
  note?: string | null
}

type ByField = Partial<Record<FieldId, string>>
/** Values in the card's edit boxes or picked there (an empty string leaves the field out; a value equal to the
 * heard one is no change). */
export type Edits = ByField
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
  /** fields whose heard value should be checked (a correction, a number said in words, two numbers) */
  check: FieldId[]
  /** other values heard for each filled field, offered under it with one tap */
  others: Partial<Record<FieldId, string[]>>
}
export type DraftValues = Record<DraftField, string>
type ReviewDraft = DraftValues & { review?: Review | null }

/** fill: the field is empty; same: the form already has it; kept: the agent typed something else; blank: not heard */
export type RowKind = 'fill' | 'same' | 'kept' | 'blank'
export interface SummaryRow {
  field: FieldId
  label: string
  kind: RowKind
  value: string | null
  reason: string | null
  needsCheck: boolean
  /** the server's note for the agent (none once the agent changed the value) */
  note: string | null
  /** other values that were heard, offered as one-tap choices */
  alternatives: string[]
  /** the agent typed or picked this value in the card */
  edited: boolean
  /** Fill will replace what the agent had typed in the form (only for a value changed in the card) */
  replaces: boolean
}

const digits = (s: string) => s.replace(/\D/g, '').replace(/^(?:91(?=\d{10}$)|0(?=\d{10}$))/, '')
const norm = (field: FieldId, s: string) => (field === 'phone' ? digits(s) : s.trim().replace(/\s+/g, ' ').toLowerCase())
/** the value that goes into the form: the phone as 10 digits */
const formValue = (field: FieldId, heard: string) => (field === 'phone' ? digits(heard) : heard.trim())
const MAX_ALTERNATIVES = 3

/** How a value is shown in the card: a mobile number as 98765 43210, so two numbers are easy to compare. */
export function pretty(field: FieldId, value: string): string {
  if (field !== 'phone') return value
  const d = digits(value)
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : value
}

/** The longest value each field takes (the form's own limits). */
export const MAX_LENGTH: Record<FieldId, number> = { person_name: 200, phone: 17, purpose: 150, description: 2000 }

/** Why a value typed in the card cannot be used yet, or null. Empty is fine: it leaves the field out. */
export function editProblem(field: FieldId, text: string): string | null {
  if (field !== 'phone' || !text.trim()) return null
  return phoneProblem(text)
}

/** Distinct values (by the field's own comparison), without the one shown, at most three. */
function others(field: FieldId, candidates: unknown[], shown: string | null): string[] {
  const seen = new Set(shown == null ? [] : [norm(field, shown)])
  const out: string[] = []
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim()) continue
    if (field === 'phone' && cleanPhone(c).length !== 10) continue
    const k = norm(field, c)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(field === 'phone' ? digits(c) : c.trim())
  }
  return out.slice(0, MAX_ALTERNATIVES)
}

export const REASON_TEXT: Record<string, string> = {
  missing: 'Not said',
  conflicting: 'Different values were said',
  ambiguous: 'More than one number was said',
  unsupported: 'Not clearly said',
  invalid: 'Not a valid value',
  invalid_output: 'Could not be read',
  left_out: 'Left out by you',
}

export function parseSuggestions(json: string | null): Suggestion[] {
  if (!json) return []
  try {
    const v = JSON.parse(json)
    return Array.isArray(v) ? v.filter((s) => s && s.field_id in DRAFT_FIELD) : []
  } catch { return [] }
}

/**
 * One row per field for the list shown before filling, and whether Fill would change anything. `edits` are the values
 * the agent changed in the card: they need no check, and Fill puts them in even over typed text (an explicit choice).
 */
export function summary(suggestions: Suggestion[], values: DraftValues, edits: Edits = {}): { rows: SummaryRow[]; canFill: boolean; anyNew: boolean } {
  const rows = suggestions.map((s): SummaryRow => {
    const current = values[DRAFT_FIELD[s.field_id]] ?? ''
    const heard = s.status === 'suggested' && s.value?.trim() ? s.value.trim() : null
    const edit = edits[s.field_id]
    const edited = edit != null && norm(s.field_id, edit) !== norm(s.field_id, heard ?? '')
    const value = edited ? edit.trim() || null : heard
    const kind: RowKind = value == null ? 'blank'
      : norm(s.field_id, current) === norm(s.field_id, value) ? 'same'
        : !current.trim() || edited ? 'fill' : 'kept'
    return {
      field: s.field_id, label: s.label, kind, value,
      reason: value == null ? (edited ? 'left_out' : s.reason ?? 'missing') : null,
      needsCheck: !edited && s.needs_check,
      note: edited ? null : typeof s.note === 'string' && s.note.trim() ? s.note.trim() : null,
      alternatives: others(s.field_id, [heard, ...(Array.isArray(s.alternatives) ? s.alternatives : [])], value),
      edited,
      replaces: kind === 'fill' && !!current.trim(),
    }
  })
  return {
    rows,
    canFill: rows.some((r) => r.kind === 'fill'),
    anyNew: rows.some((r) => r.kind === 'fill' || r.kind === 'kept'),
  }
}

/** Fill the empty fields (and any the agent changed in the card); other typed fields are kept and offered as Use. */
export function fillForm<D extends ReviewDraft>(draft: D, suggestions: Suggestion[], recordingId: string, edits: Edits = {}): D {
  const next = { ...draft }
  const review: Review = { recordingId, status: 'filled', filled: {}, before: {}, kept: {}, check: [], others: {} }
  for (const r of summary(suggestions, draft, edits).rows) {
    if (r.kind === 'fill') {
      const f = DRAFT_FIELD[r.field]
      const v = formValue(r.field, r.value!)
      review.before[r.field] = next[f]
      review.filled[r.field] = v
      next[f] = v
      if (r.alternatives.length) review.others[r.field] = r.alternatives
    } else if (r.kind === 'kept') {
      review.kept[r.field] = r.value!
    } else continue
    if (r.needsCheck) review.check.push(r.field)
  }
  return { ...next, review }
}

/** Put another heard value in a filled field (the one there becomes a choice instead). Undo still restores the start. */
export function pickOther<D extends ReviewDraft>(draft: D, field: FieldId, other: string): D {
  const r = draft.review
  const f = DRAFT_FIELD[field]
  if (r?.status !== 'filled' || r.filled[field] == null || draft[f] !== r.filled[field]) return draft
  const v = formValue(field, other)
  const rest = others(field, [r.filled[field], ...(r.others[field] ?? [])], v)
  return { ...draft, [f]: v, review: { ...r, filled: { ...r.filled, [field]: v }, others: { ...r.others, [field]: rest } } }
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
  ({ ...draft, review: { recordingId, status: 'dismissed', filled: {}, before: {}, kept: {}, check: [], others: {} } })
/** Show the suggestions again. */
export const show = <D extends ReviewDraft>(draft: D): D => ({ ...draft, review: null })

/** The mark under a form field the fill put a value in; gone once the agent edits it. */
export function voiceHint(review: Review | null | undefined, field: FieldId, value: string): 'filled' | 'check' | null {
  if (review?.status !== 'filled' || review.filled[field] == null || review.filled[field] !== value) return null
  return review.check.includes(field) ? 'check' : 'filled'
}

/** Other heard values offered under a filled field, while it still holds what Fill put in. */
export function othersFor(review: Review | null | undefined, field: FieldId, value: string): string[] {
  return voiceHint(review, field, value) ? review!.others[field] ?? [] : []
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
    check: Array.isArray(r.check) ? r.check : [], others: r.others && typeof r.others === 'object' ? r.others : {},
  }
}

/** A ready recording is applied only to the draft it was made for, and only before that draft is submitted. */
export const canApply = (recordingDraftId: string, currentDraftId: string, late: boolean | number) =>
  !late && recordingDraftId === currentDraftId
