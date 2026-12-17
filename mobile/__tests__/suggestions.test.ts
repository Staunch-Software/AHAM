import { expect, test } from '@jest/globals'
import {
  applyHeard, canApply, dismiss, type DraftValues, editProblem, fillForm, heardFor, othersFor, parseSuggestions, pickOther,
  pretty, readReview, type Review, show, type Suggestion, summary, undoFill, voiceHint,
} from '../src/lib/suggestions'

// made-up values only
const SUGGESTIONS: Suggestion[] = [
  { field_id: 'person_name', label: 'Contact name', value: 'Ravi Kumar', excerpt: 'my name is Ravi Kumar', status: 'suggested', reason: null, needs_check: false },
  { field_id: 'phone', label: 'Mobile number', value: '98765 43210', excerpt: 'nine eight seven six five', status: 'suggested', reason: null, needs_check: true },
  { field_id: 'purpose', label: 'Purpose of visit', value: 'Home loan to build a new house', excerpt: 'home loan to build a new house', status: 'suggested', reason: null, needs_check: false },
  { field_id: 'description', label: 'Meeting discussion', value: null, excerpt: null, status: 'blank', reason: 'missing', needs_check: false },
]
type Draft = DraftValues & { review: Review | null; other: string }
const empty: Draft = { name: '', phone: '', purpose: '', description: '', review: null, other: 'kept' }
const kinds = (d: DraftValues) => summary(SUGGESTIONS, d).rows.map((r) => [r.field, r.kind])

test('nothing is filled in by itself: the summary only lists what was heard', () => {
  const s = summary(SUGGESTIONS, empty)
  expect(kinds(empty)).toEqual([['person_name', 'fill'], ['phone', 'fill'], ['purpose', 'fill'], ['description', 'blank']])
  expect(s.rows.find((r) => r.field === 'phone')!.needsCheck).toBe(true)
  expect(s.rows.find((r) => r.field === 'description')!.reason).toBe('missing')
  expect(s).toMatchObject({ canFill: true, anyNew: true })
})

test('Fill puts the heard values into the empty fields only (the phone as 10 digits)', () => {
  const d = fillForm(empty, SUGGESTIONS, 'r1')
  expect(d).toMatchObject({ name: 'Ravi Kumar', phone: '9876543210', purpose: 'Home loan to build a new house', description: '', other: 'kept' })
  expect(d.review).toEqual({
    recordingId: 'r1', status: 'filled', kept: {}, check: ['phone'],
    filled: { person_name: 'Ravi Kumar', phone: '9876543210', purpose: 'Home loan to build a new house' },
    before: { person_name: '', phone: '', purpose: '' }, others: {},
  })
})

test('a field the agent already typed is kept, and the heard value is offered as Use', () => {
  const typed: Draft = { ...empty, name: 'R. Kumar' }
  expect(kinds(typed)[0]).toEqual(['person_name', 'kept'])
  const d = fillForm(typed, SUGGESTIONS, 'r1')
  expect(d.name).toBe('R. Kumar')
  expect(d.review!.kept).toEqual({ person_name: 'Ravi Kumar' })
  expect(heardFor(d.review, 'person_name', d.name)).toBe('Ravi Kumar')
  expect(voiceHint(d.review, 'person_name', d.name)).toBeNull()
})

test('Use puts the heard value in, and Undo puts the typed value back', () => {
  const typed: Draft = { ...empty, name: 'R. Kumar', phone: '9123456780' }
  let d = fillForm(typed, SUGGESTIONS, 'r1')
  d = applyHeard(d, 'phone')
  expect(d.phone).toBe('9876543210')
  expect(heardFor(d.review, 'phone', d.phone)).toBeNull()
  expect(voiceHint(d.review, 'phone', d.phone)).toBe('check')  // a number said in words: check it
  expect(heardFor(d.review, 'person_name', d.name)).toBe('Ravi Kumar')  // the other typed field still offers Use
  const back = undoFill(d)
  expect(back).toMatchObject({ name: 'R. Kumar', phone: '9123456780', purpose: '', review: null })
})

test('Use does nothing when there is no heard value for that field', () => {
  const d = fillForm(empty, SUGGESTIONS, 'r1')
  expect(applyHeard(d, 'person_name')).toBe(d)
  expect(applyHeard(empty, 'person_name')).toBe(empty)
})

test('the same value already in the form is left alone (formats ignored)', () => {
  const d: Draft = { ...empty, name: '  ravi   kumar ', phone: '+91 98765-43210' }
  expect(kinds(d).slice(0, 2)).toEqual([['person_name', 'same'], ['phone', 'same']])
  const filled = fillForm(d, SUGGESTIONS, 'r1')
  expect(filled).toMatchObject({ name: '  ravi   kumar ', phone: '+91 98765-43210' })
  expect(filled.review!.kept).toEqual({})
  expect(heardFor(filled.review, 'person_name', filled.name)).toBeNull()
})

test('filled fields are marked until the agent edits them; Undo keeps the agent\'s edit', () => {
  let d = fillForm(empty, SUGGESTIONS, 'r1')
  expect(voiceHint(d.review, 'person_name', d.name)).toBe('filled')
  expect(voiceHint(d.review, 'description', d.description)).toBeNull()  // nothing heard, nothing filled
  d = { ...d, name: 'Ravi Kumar S' }
  expect(voiceHint(d.review, 'person_name', d.name)).toBeNull()
  const back = undoFill(d)
  expect(back).toMatchObject({ name: 'Ravi Kumar S', phone: '', purpose: '', review: null, other: 'kept' })
})

test('Undo shows the summary again, and a second Fill works the same', () => {
  const back = undoFill(fillForm(empty, SUGGESTIONS, 'r1'))
  expect(back).toEqual(empty)
  expect(fillForm(back, SUGGESTIONS, 'r1').name).toBe('Ravi Kumar')
  expect(undoFill(empty)).toBe(empty)
})

test('Not now hides the suggestions without changing the form; Show brings them back', () => {
  const d = dismiss(empty, 'r1')
  expect(d).toMatchObject({ name: '', phone: '', review: { recordingId: 'r1', status: 'dismissed' } })
  expect(voiceHint(d.review, 'person_name', '')).toBeNull()
  expect(heardFor(d.review, 'person_name', '')).toBeNull()
  expect(show(d).review).toBeNull()
})

test('nothing new to fill: every field is blank, the same, or typed', () => {
  const blank = SUGGESTIONS.map((s) => ({ ...s, status: 'blank' as const, value: null, reason: 'missing' }))
  expect(summary(blank, empty)).toMatchObject({ canFill: false, anyNew: false })
  const same: Draft = { ...empty, name: 'Ravi Kumar', phone: '9876543210', purpose: 'home loan to build a new house' }
  expect(summary(SUGGESTIONS, same)).toMatchObject({ canFill: false, anyNew: false })
  const typed: Draft = { ...same, name: 'Someone else' }
  expect(summary(SUGGESTIONS, typed)).toMatchObject({ canFill: false, anyNew: true })  // still offered: Use under the name
})

test('a review belongs to one recording: another recording starts afresh', () => {
  const d = fillForm(empty, SUGGESTIONS, 'r1')
  const again = fillForm({ ...d, name: '', phone: '', purpose: '' }, SUGGESTIONS, 'r2')
  expect(again.review!.recordingId).toBe('r2')
  expect(dismiss(d, 'r2').review).toMatchObject({ recordingId: 'r2', status: 'dismissed', filled: {} })
})

test('a review saved by app 1.7.0 (per-field decisions) is read as none', () => {
  expect(readReview({ recordingId: 'r1', decisions: { person_name: 'accepted' } })).toBeNull()
  expect(readReview(null)).toBeNull()
  expect(readReview('junk')).toBeNull()
  const r = fillForm(empty, SUGGESTIONS, 'r1').review
  expect(readReview(JSON.parse(JSON.stringify(r)))).toEqual(r)
  expect(readReview({ recordingId: 'r1', status: 'dismissed' })).toEqual({ recordingId: 'r1', status: 'dismissed', filled: {}, before: {}, kept: {}, check: [], others: {} })
})

test('a result is applied only to its own draft, and never after that draft was submitted', () => {
  expect(canApply('draft-1', 'draft-1', 0)).toBe(true)
  expect(canApply('draft-1', 'draft-1', 1)).toBe(false)       // arrived after submit
  expect(canApply('draft-1', 'draft-2', 0)).toBe(false)       // another meeting's draft: keyed by id, never by position
})

test('suggestions from storage: bad JSON or unknown fields are dropped', () => {
  expect(parseSuggestions(null)).toEqual([])
  expect(parseSuggestions('{not json')).toEqual([])
  expect(parseSuggestions(JSON.stringify([{ field_id: 'loan_amount', value: '5' }, SUGGESTIONS[0]]))).toEqual([SUGGESTIONS[0]])
})

// ---------------------------------------------------------------- corrections, other values heard, and card edits
// The agent read the number back wrong and the customer corrected it: the server keeps the customer's number for
// checking and offers the wrong read-back as another value (made-up numbers).
const CORRECTED: Suggestion[] = [
  { ...SUGGESTIONS[0] },
  {
    field_id: 'phone', label: 'WhatsApp number', value: '9876543210', excerpt: 'no sir last digits 210', status: 'suggested',
    reason: null, needs_check: true, alternatives: ['98765 43201', '9876543210', 'not a number'],
    note: 'The customer corrected your read-back 98765 43201 to 98765 43210; confirm with the customer.',
  },
  { field_id: 'purpose', label: 'Purpose of visit', value: null, excerpt: null, status: 'blank', reason: 'missing', needs_check: false },
  { field_id: 'description', label: 'Meeting discussion', value: null, excerpt: null, status: 'blank', reason: 'missing', needs_check: false },
]
const row = (sugs: Suggestion[], d: DraftValues, field: string, edits = {}) => summary(sugs, d, edits).rows.find((r) => r.field === field)!

test('the card shows the note and the other values heard, without the value itself or junk', () => {
  const r = row(CORRECTED, empty, 'phone')
  expect(r).toMatchObject({ kind: 'fill', value: '9876543210', needsCheck: true, edited: false, replaces: false })
  expect(r.note).toMatch(/corrected your read-back/)
  expect(r.alternatives).toEqual(['9876543201'])
  expect(pretty('phone', r.value!)).toBe('98765 43210')
  expect(pretty('person_name', 'Ravi Kumar')).toBe('Ravi Kumar')
  // a result from an older server (no alternatives or note) still works
  expect(row(SUGGESTIONS, empty, 'phone')).toMatchObject({ alternatives: [], note: null })
})

test('a value picked or typed in the card is what Fill puts in, with no check, and the heard one stays a choice', () => {
  const edits = { phone: '98765 43201' }
  const r = row(CORRECTED, empty, 'phone', edits)
  expect(r).toMatchObject({ value: '98765 43201', needsCheck: false, note: null, edited: true, alternatives: ['9876543210'] })
  const d = fillForm(empty, CORRECTED, 'r1', edits)
  expect(d.phone).toBe('9876543201')
  expect(d.review!.check).toEqual([])
  expect(voiceHint(d.review, 'phone', d.phone)).toBe('filled')
  expect(othersFor(d.review, 'phone', d.phone)).toEqual(['9876543210'])
})

test('a value changed in the card replaces typed text; Undo puts the typed text back', () => {
  const typed: Draft = { ...empty, name: 'R. Kumar' }
  expect(row(CORRECTED, typed, 'person_name').kind).toBe('kept')
  const edits = { person_name: 'Ravi Kumar Selvam' }
  expect(row(CORRECTED, typed, 'person_name', edits)).toMatchObject({ kind: 'fill', replaces: true })
  const d = fillForm(typed, CORRECTED, 'r1', edits)
  expect(d.name).toBe('Ravi Kumar Selvam')
  expect(undoFill(d).name).toBe('R. Kumar')
})

test('a field can be added in the card when nothing was heard, or left out by emptying it', () => {
  const added = row(CORRECTED, empty, 'purpose', { purpose: '  Home loan for a flat ' })
  expect(added).toMatchObject({ kind: 'fill', value: 'Home loan for a flat', reason: null })
  expect(fillForm(empty, CORRECTED, 'r1', { purpose: '  Home loan for a flat ' }).purpose).toBe('Home loan for a flat')
  const left = row(CORRECTED, empty, 'person_name', { person_name: ' ' })
  expect(left).toMatchObject({ kind: 'blank', value: null, reason: 'left_out', alternatives: ['Ravi Kumar'] })
  expect(fillForm(empty, CORRECTED, 'r1', { person_name: '' }).name).toBe('')
})

test('after Fill, another heard value is one tap away under the field, and Undo still restores the start', () => {
  let d = fillForm(empty, CORRECTED, 'r1')
  expect(d.phone).toBe('9876543210')
  expect(othersFor(d.review, 'phone', d.phone)).toEqual(['9876543201'])
  d = pickOther(d, 'phone', '9876543201')
  expect(d.phone).toBe('9876543201')
  expect(othersFor(d.review, 'phone', d.phone)).toEqual(['9876543210'])  // the first value is now the choice
  expect(voiceHint(d.review, 'phone', d.phone)).toBe('check')
  // once the agent edits the field, the choices go away and a pick changes nothing
  const edited = { ...d, phone: '9000000001' }
  expect(othersFor(edited.review, 'phone', edited.phone)).toEqual([])
  expect(pickOther(edited, 'phone', '9876543210')).toBe(edited)
  expect(undoFill(d)).toMatchObject({ phone: '', name: '', review: null })
})

test('a number typed in the card must be a mobile number; other fields and an empty box are fine', () => {
  expect(editProblem('phone', '98765 4321')).toMatch(/10 digits/)
  expect(editProblem('phone', '58765 43210')).toMatch(/starts with 6, 7, 8 or 9/)
  expect(editProblem('phone', '+91 98765 43210')).toBeNull()
  expect(editProblem('phone', '')).toBeNull()
  expect(editProblem('person_name', 'Ravi 2')).toBeNull()
})

test('a review saved before the other-values change is read with no choices', () => {
  const r = readReview({ recordingId: 'r1', status: 'filled', filled: { phone: '9876543210' }, before: {}, kept: {}, check: ['phone'] })
  expect(r!.others).toEqual({})
  expect(othersFor(r, 'phone', '9876543210')).toEqual([])
})

test('Edit opens every field with the heard value: a box left as it was is no change, so its check stays', () => {
  // the card fills each edit box with the heard value, shown as 98765 43210
  const untouched = { person_name: 'Ravi Kumar', phone: '98765 43210', purpose: '', description: '' }
  const rows = summary(CORRECTED, empty, untouched).rows
  expect(rows.map((r) => [r.field, r.kind, r.edited])).toEqual([
    ['person_name', 'fill', false], ['phone', 'fill', false], ['purpose', 'blank', false], ['description', 'blank', false],
  ])
  expect(rows[1]).toMatchObject({ needsCheck: true, note: expect.stringMatching(/corrected/) })
  const d = fillForm(empty, CORRECTED, 'r1', untouched)
  expect(d.review!.check).toEqual(['phone'])
  expect(d.phone).toBe('9876543210')
})
