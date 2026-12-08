import { expect, test } from '@jest/globals'
import { canApply, decide, type DraftValues, parseSuggestions, type Review, reviewItems, type Suggestion } from '../src/lib/suggestions'

// made-up values only
const SUGGESTIONS: Suggestion[] = [
  { field_id: 'person_name', label: 'Contact name', value: 'Ravi Kumar', excerpt: 'my name is Ravi Kumar', status: 'suggested', reason: null, needs_check: false },
  { field_id: 'phone', label: 'Mobile number', value: '98765 43210', excerpt: '98765 43210', status: 'suggested', reason: null, needs_check: true },
  { field_id: 'purpose', label: 'Purpose of visit', value: 'Home loan to build a new house', excerpt: 'home loan to build a new house', status: 'suggested', reason: null, needs_check: false },
  { field_id: 'description', label: 'Meeting discussion', value: null, excerpt: null, status: 'blank', reason: 'missing', needs_check: false },
]
type Draft = DraftValues & { review: Review | null; other: string }
const empty: Draft = { name: '', phone: '', purpose: '', description: '', review: null, other: 'kept' }
const items = (d: Draft, rid = 'r1') => reviewItems(SUGGESTIONS, d, d.review, rid)
const item = (d: Draft, field: string, rid = 'r1') => items(d, rid).find((i) => i.field === field)!

test('nothing is filled in by itself: each field waits for a decision', () => {
  const list = items(empty)
  expect(list.map((i) => [i.field, i.suggested, i.decision])).toEqual([
    ['person_name', 'Ravi Kumar', null], ['phone', '98765 43210', null], ['purpose', 'Home loan to build a new house', null],
    ['description', null, null],
  ])
  expect(list.every((i) => !i.needsConfirm)).toBe(true)
  expect(item(empty, 'phone').needsCheck).toBe(true)
  expect(item(empty, 'description').reason).toBe('missing')
})

test('accept puts the suggestion in (the phone as 10 digits); edit puts the agent\'s text; skip changes nothing', () => {
  let d = decide(empty, item(empty, 'person_name'), 'accepted', 'r1')
  d = decide(d, item(d, 'phone'), 'accepted', 'r1')
  d = decide(d, item(d, 'purpose'), 'accepted', 'r1')  // the purpose of visit fills in from the recording too
  expect(d).toMatchObject({ name: 'Ravi Kumar', phone: '9876543210', purpose: 'Home loan to build a new house', other: 'kept' })
  d = decide(d, item(d, 'description'), 'edited', 'r1', { edited: 'Needs a home loan' })
  expect(d.description).toBe('Needs a home loan')
  const skipped = decide(empty, item(empty, 'person_name'), 'skipped', 'r1')
  expect(skipped.name).toBe('')
  expect(skipped.review).toEqual({ recordingId: 'r1', decisions: { person_name: 'skipped' } })
  expect(d.review!.decisions).toEqual({ person_name: 'accepted', phone: 'accepted', purpose: 'accepted', description: 'edited' })
})

test('replacing a value already in the form needs a confirmation', () => {
  const typed: Draft = { ...empty, name: 'R. Kumar' }
  const it = item(typed, 'person_name')
  expect(it.needsConfirm).toBe(true)
  expect(() => decide(typed, it, 'accepted', 'r1')).toThrow(/Confirm/)
  expect(decide(typed, it, 'accepted', 'r1', { confirmed: true }).name).toBe('Ravi Kumar')
})

test('a field the agent typed after the recording is protected the same way', () => {
  let d = decide(empty, item(empty, 'person_name'), 'skipped', 'r1')
  d = { ...d, name: 'Typed later' }
  const it = item(d, 'person_name')
  expect(it.decision).toBe('skipped')
  expect(it.needsConfirm).toBe(true)
  expect(() => decide(d, it, 'accepted', 'r1')).toThrow()
})

test('the same value already in the form needs nothing (formats ignored)', () => {
  const d: Draft = { ...empty, name: '  ravi   kumar ', phone: '+91 98765-43210' }
  expect(item(d, 'person_name')).toMatchObject({ same: true, needsConfirm: false })
  expect(item(d, 'phone')).toMatchObject({ same: true, needsConfirm: false })
})

test('accepting a blank field does nothing', () => {
  expect(decide(empty, item(empty, 'description'), 'accepted', 'r1')).toBe(empty)
})

test('decisions belong to one recording: another recording starts its review afresh', () => {
  const d = decide(empty, item(empty, 'person_name'), 'skipped', 'r1')
  expect(item(d, 'person_name', 'r2').decision).toBeNull()
  const d2 = decide(d, item(d, 'phone', 'r2'), 'skipped', 'r2')
  expect(d2.review).toEqual({ recordingId: 'r2', decisions: { phone: 'skipped' } })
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
