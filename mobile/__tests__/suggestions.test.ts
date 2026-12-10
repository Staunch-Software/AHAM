import { expect, test } from '@jest/globals'
import {
  applyHeard, canApply, dismiss, type DraftValues, fillForm, heardFor, parseSuggestions, readReview, type Review, show,
  type Suggestion, summary, undoFill, voiceHint,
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
    before: { person_name: '', phone: '', purpose: '' },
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
  expect(readReview({ recordingId: 'r1', status: 'dismissed' })).toEqual({ recordingId: 'r1', status: 'dismissed', filled: {}, before: {}, kept: {}, check: [] })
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
