import { expect, test } from '@jest/globals'
import {
  type EngineConsent, type EngineRecording, type RecStore, type RecTransport, recordingsOnce, type ServerRecording,
} from '../src/lib/recordingEngine'
import { backoffMs, OffsetMismatch, Permanent, Retryable, SignedOut } from '../src/lib/syncEngine'

type Row = EngineRecording & Record<string, unknown>

/** The phone's SQLite, as plain objects: what one pass leaves behind is what the next pass (or a restart) finds. */
function fakeStore(rows: Row[], consents: (EngineConsent & { uploaded?: boolean })[] = [], submitted: string[] = []) {
  const store: RecStore = {
    pendingConsents: async () => consents.filter((c) => !c.uploaded).map((c) => ({ id: c.id })),
    consentUploaded: async (id) => { consents.find((c) => c.id === id)!.uploaded = true },
    due: async (now, force) => rows
      .filter((r) => (['saved', 'uploading', 'delete_pending'].includes(r.state) && (force || ((r.next_attempt_at as number) ?? 0) <= now))
        || r.state === 'transcribing')
      .map((r) => ({ ...r })),
    update: async (id, f) => { Object.assign(rows.find((r) => r.id === id)!, f) },
    removed: async (id) => { rows.splice(rows.findIndex((r) => r.id === id), 1) },
    submitted: async (draftId) => submitted.includes(draftId),
  }
  return store
}

const rec = (id: string, over: Partial<Row> = {}): Row => ({ id, draft_id: `d-${id}`, size: 1000, state: 'saved', attempts: 0, next_attempt_at: 0, ...over })

/** A server that keeps what it received per recording id, like the real one: initiate and complete are idempotent. */
function fakeServer() {
  const log: string[] = []
  const srv: Record<string, { received: number; state: ServerRecording['state']; jobs: number; suggestions?: unknown[]; error_code?: string | null }> = {}
  const view = (id: string): ServerRecording => ({
    state: srv[id]!.state, received_bytes: srv[id]!.received, error_code: srv[id]!.error_code ?? null, suggestions: srv[id]!.suggestions ?? null,
  })
  const t: RecTransport = {
    postConsent: async (c) => { log.push(`consent:${c.id}`) },
    initiate: async (r) => {
      log.push(`initiate:${r.id}`)
      srv[r.id] ??= { received: 0, state: 'uploading', jobs: 0 }
      return view(r.id)
    },
    put: async (r, offset) => {
      log.push(`put:${r.id}@${offset}`)
      if (offset !== srv[r.id]!.received) throw new OffsetMismatch(srv[r.id]!.received)
      srv[r.id]!.received = r.size
      return view(r.id)
    },
    complete: async (r) => {
      log.push(`complete:${r.id}`)
      const s = srv[r.id]!
      if (s.received === r.size && s.state === 'uploading') { s.state = 'transcribing'; s.jobs++ }
      return view(r.id)
    },
    status: async (r) => { log.push(`status:${r.id}`); return view(r.id) },
    remove: async (r) => { log.push(`remove:${r.id}`); if (srv[r.id]) srv[r.id]!.state = 'deleted' },
  }
  return { t, log, srv }
}

test('consents go first, then the audio; the recording then waits for its transcription', async () => {
  const rows = [rec('a', { consent_id: 'c1' })]
  const consents: { id: string; uploaded?: boolean }[] = [{ id: 'c1' }]
  const { t, log, srv } = fakeServer()
  const r = await recordingsOnce(fakeStore(rows, consents), t, { now: 0 })
  expect(log).toEqual(['consent:c1', 'initiate:a', 'put:a@0', 'complete:a'])
  expect(consents[0]!.uploaded).toBe(true)
  expect(rows[0]).toMatchObject({ state: 'transcribing', attempts: 0 })
  expect(r).toMatchObject({ uploaded: 1, ready: 0 })
  expect(srv.a!.jobs).toBe(1)
})

test('a declined consent is sent, and no audio is', async () => {
  const consents = [{ id: 'c-no' }]
  const { t, log } = fakeServer()
  await recordingsOnce(fakeStore([], consents), t, { now: 0 })
  expect(log).toEqual(['consent:c-no'])
})

test('offline while sending a consent: no audio goes before it', async () => {
  const rows = [rec('a')]
  const { t, log } = fakeServer()
  t.postConsent = async () => { log.push('consent'); throw new Retryable('No connection to the server') }
  const r = await recordingsOnce(fakeStore(rows, [{ id: 'c1' }]), t, { now: 0 })
  expect(r.stopped).toBe('offline')
  expect(log).toEqual(['consent'])
  expect(rows[0]!.state).toBe('saved')
})

test('an interrupted upload survives a restart and resumes from what the server has', async () => {
  const rows = [rec('a')]
  const { t, log, srv } = fakeServer()
  const put = t.put
  t.put = async (r, offset) => {  // the connection drops half-way: the server kept 400 bytes
    log.push(`put:${r.id}@${offset}`)
    srv[r.id]!.received = 400
    throw new Retryable('Connection lost')
  }
  const first = await recordingsOnce(fakeStore(rows), t, { now: 1000, rand: () => 1 })
  expect(first.stopped).toBe('offline')
  expect(rows[0]).toMatchObject({ state: 'saved', attempts: 1, next_attempt_at: 1000 + backoffMs(1, 1), last_error: 'Connection lost' })

  // "restart": a new pass with only what was saved; not due yet, then due
  t.put = put
  log.length = 0
  await recordingsOnce(fakeStore(rows), t, { now: 1001 })
  expect(log).toEqual([])
  await recordingsOnce(fakeStore(rows), t, { now: 10 ** 9 })
  expect(log).toEqual(['initiate:a', 'put:a@400', 'complete:a'])
  expect(rows[0]!.state).toBe('transcribing')
  expect(srv.a!.jobs).toBe(1)
})

test('the server corrects the offset: the upload follows it', async () => {
  const rows = [rec('a')]
  const { t, log, srv } = fakeServer()
  const initiate = t.initiate
  t.initiate = async (r) => { const v = await initiate(r); srv[r.id]!.received = 300; return v }  // reply was stale
  await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(log).toEqual(['initiate:a', 'put:a@0', 'put:a@300', 'complete:a'])
  expect(rows[0]!.state).toBe('transcribing')
})

test('a retry after a lost reply is idempotent: one copy, one transcription job', async () => {
  const rows = [rec('a')]
  const { t, log, srv } = fakeServer()
  const complete = t.complete
  let lose = true
  t.complete = async (r) => { const v = await complete(r); if (lose) { lose = false; throw new Retryable('timeout after the server saved it') } return v }
  await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(rows[0]!.state).toBe('saved')
  await recordingsOnce(fakeStore(rows), t, { now: 10 ** 9 })
  expect(log.filter((l) => l.startsWith('put'))).toEqual(['put:a@0'])
  expect(rows[0]!.state).toBe('transcribing')
  expect(srv.a!.jobs).toBe(1)
})

test('ready: the suggestions are kept; a result for a draft already submitted is marked late', async () => {
  const rows = [rec('a', { state: 'transcribing' }), rec('b', { state: 'transcribing' })]
  const { t, srv } = fakeServer()
  const s = [{ field_id: 'person_name', value: 'Ravi Kumar' }]
  srv.a = { received: 1000, state: 'ready', jobs: 1, suggestions: s }
  srv.b = { received: 1000, state: 'ready', jobs: 1, suggestions: s }
  const r = await recordingsOnce(fakeStore(rows, [], ['d-b']), t, { now: 0 })
  expect(r.ready).toBe(2)
  expect(rows[0]).toMatchObject({ state: 'ready', late: 0, suggestions: JSON.stringify(s) })
  expect(rows[1]).toMatchObject({ state: 'ready', late: 1 })
})

test('the server gives up or cannot process: the phone shows it, with the reason', async () => {
  const rows = [rec('a', { state: 'transcribing' }), rec('b', { state: 'transcribing' })]
  const { t, srv } = fakeServer()
  srv.a = { received: 1000, state: 'retry_needed', jobs: 1, error_code: 'speech_unavailable' }
  srv.b = { received: 1000, state: 'needs_action', jobs: 1, error_code: 'no_speech' }
  await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(rows[0]).toMatchObject({ state: 'retry_needed', error_code: 'speech_unavailable' })
  expect(rows[1]).toMatchObject({ state: 'needs_action', error_code: 'no_speech' })
})

test('refused by the server (e.g. recording switched off): marked, and the next recording still goes', async () => {
  const rows = [rec('a'), rec('b')]
  const { t, log } = fakeServer()
  const initiate = t.initiate
  t.initiate = async (r) => { if (r.id === 'a') throw new Permanent('Recording is switched off for your company'); return initiate(r) }
  const r = await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(r.refused).toBe(1)
  expect(rows[0]).toMatchObject({ state: 'refused', last_error: 'Recording is switched off for your company' })
  expect(rows[1]!.state).toBe('transcribing')
  expect(log).toContain('complete:b')
})

test('signed out: stops, and the recording waits as saved', async () => {
  const rows = [rec('a')]
  const { t } = fakeServer()
  t.initiate = async () => { throw new SignedOut('Signed out') }
  const r = await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(r.stopped).toBe('signed_out')
  expect(rows[0]!.state).toBe('saved')
})

test('deleted on the phone: deleted on the server too, then forgotten; already gone there is fine', async () => {
  const rows = [rec('a', { state: 'delete_pending' }), rec('b', { state: 'delete_pending' })]
  const { t, log } = fakeServer()
  const remove = t.remove
  t.remove = async (r) => { if (r.id === 'b') throw new Permanent('Not found'); return remove(r) }
  const r = await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(log).toEqual(['remove:a'])
  expect(r.removed).toBe(1)
  expect(rows).toEqual([])
})

test('deleted on the server: the phone forgets it', async () => {
  const rows = [rec('a', { state: 'transcribing' })]
  const { t, srv } = fakeServer()
  srv.a = { received: 1000, state: 'deleted', jobs: 1 }
  await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(rows).toEqual([])
})

test('a status check that fails is simply asked again next pass', async () => {
  const rows = [rec('a', { state: 'transcribing' })]
  const { t } = fakeServer()
  t.status = async () => { throw new Retryable('No connection to the server') }
  const r = await recordingsOnce(fakeStore(rows), t, { now: 0 })
  expect(r.stopped).toBe('offline')
  expect(rows[0]).toMatchObject({ state: 'transcribing', attempts: 0 })
})
