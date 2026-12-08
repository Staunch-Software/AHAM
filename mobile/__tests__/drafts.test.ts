import { expect, test } from '@jest/globals'
import { discardTop, type DraftLike, hasContent, leftAtText, putAside, restoreTop, type Unfinished } from '../src/lib/drafts'

// made-up values only
const blank = (id: string): DraftLike => ({
  draftId: id, category: null, cpSubtype: null, name: '', phone: '', purpose: '', description: '', keka: '', photos: [],
  voice: { mode: null, consentId: null }, review: null,
})
const typed = (id: string, name = 'Ravi Kumar'): DraftLike => ({ ...blank(id), name })

test('an empty form has nothing to keep; anything the agent did does', () => {
  expect(hasContent(blank('a'))).toBe(false)
  expect(hasContent({ ...blank('a'), name: '   ' })).toBe(false)
  expect(hasContent(typed('a'))).toBe(true)
  expect(hasContent({ ...blank('a'), category: 'lead' })).toBe(true)
  expect(hasContent({ ...blank('a'), purpose: 'Home loan' })).toBe(true)
  expect(hasContent({ ...blank('a'), photos: [{}] })).toBe(true)
  expect(hasContent({ ...blank('a'), voice: { mode: 'dictation', consentId: null } })).toBe(true)
})

test('a half-filled form is put aside (once, newest first); an empty one is not', () => {
  let list: Unfinished<DraftLike>[] = []
  list = putAside(list, blank('e'), 1)
  expect(list).toEqual([])
  list = putAside(list, typed('a'), 10)
  list = putAside(list, typed('b', 'Lakshmi'), 20)
  list = putAside(list, typed('a', 'Ravi K'), 30)  // the same draft again: moved to the top, not doubled
  expect(list.map((u) => [u.draft.draftId, u.draft.name, u.leftAt])).toEqual([['a', 'Ravi K', 30], ['b', 'Lakshmi', 20]])
})

test('restore brings back the newest; what was in the form is put aside, never lost', () => {
  const list = [{ draft: typed('a'), leftAt: 10 }, { draft: typed('b'), leftAt: 5 }]
  const r1 = restoreTop(list, blank('new'), 50)!
  expect(r1.draft.draftId).toBe('a')
  expect(r1.list.map((u) => u.draft.draftId)).toEqual(['b'])  // the empty form is simply dropped
  const r2 = restoreTop(list, typed('c', 'Typed now'), 50)!
  expect(r2.draft.draftId).toBe('a')
  expect(r2.list.map((u) => u.draft.draftId)).toEqual(['c', 'b'])
  expect(restoreTop([], blank('x'), 1)).toBeNull()
})

test('discard drops only the newest and hands it back for clean-up', () => {
  const list = [{ draft: typed('a'), leftAt: 10 }, { draft: typed('b'), leftAt: 5 }]
  const r = discardTop(list)!
  expect(r.discarded.draftId).toBe('a')
  expect(r.list.map((u) => u.draft.draftId)).toEqual(['b'])
  expect(discardTop([])).toBeNull()
})

test('when it was left: the time today, else the date too', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime()
  expect(leftAtText(new Date(2026, 11, 8, 9, 5).getTime(), now)).toBe('09:05')
  expect(leftAtText(new Date(2026, 11, 7, 18, 30).getTime(), now)).toBe('7 Dec, 18:30')
})
