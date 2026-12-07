/**
 * Voice-recording sync. No React, SQLite or network imports, so it is unit-tested with fakes
 * (__tests__/recordingEngine). It runs after the entries in each sync pass and never holds them up.
 *
 *  - consents go first, so the server can check a customer conversation's consent;
 *  - the audio has a stable id chosen on the phone and a resumable upload, so a retry never makes a second copy
 *    or a second transcription job;
 *  - while the server transcribes, each pass asks for the state; suggestions arrive with "ready";
 *  - a result that arrives after its draft was submitted is kept but marked late: it is never applied;
 *  - a recording deleted on the phone is deleted on the server at the next chance.
 */
import { backoffMs, OffsetMismatch, Permanent, Retryable, SignedOut } from './syncEngine'

export type RecState = 'saved' | 'uploading' | 'transcribing' | 'ready' | 'retry_needed' | 'needs_action' | 'unavailable'
  | 'refused' | 'delete_pending'

export interface EngineRecording { id: string; draft_id: string; size: number; state: RecState; attempts: number }
export interface EngineConsent { id: string }
/** What the server says about a recording (its `state` uses the phone's names). */
export interface ServerRecording {
  state: 'uploading' | 'transcribing' | 'ready' | 'retry_needed' | 'needs_action' | 'unavailable' | 'deleted'
  received_bytes: number
  error_code: string | null
  suggestions: unknown[] | null
}

export interface RecTransport {
  postConsent(c: EngineConsent): Promise<void>
  initiate(r: EngineRecording): Promise<ServerRecording>
  /** Sends the file from `offset` to its end (Content-Range). */
  put(r: EngineRecording, offset: number): Promise<ServerRecording>
  complete(r: EngineRecording): Promise<ServerRecording>
  status(r: EngineRecording): Promise<ServerRecording>
  remove(r: EngineRecording): Promise<void>
}

export interface RecStore {
  pendingConsents(): Promise<EngineConsent[]>
  consentUploaded(id: string): Promise<void>
  due(now: number, force: boolean): Promise<EngineRecording[]>
  update(id: string, fields: Record<string, unknown>): Promise<void>
  removed(id: string): Promise<void>
  submitted(draftId: string): Promise<boolean>
}

export interface RecReport { uploaded: number; ready: number; removed: number; retrying: number; refused: number; stopped?: 'offline' | 'signed_out' }

/** The phone's state for what the server reports; 'deleted' and 'uploading' are handled by the caller. */
const LOCAL: Record<string, RecState> = {
  transcribing: 'transcribing', ready: 'ready', retry_needed: 'retry_needed', needs_action: 'needs_action', unavailable: 'unavailable',
}

async function upload(t: RecTransport, r: EngineRecording): Promise<ServerRecording> {
  let st = await t.initiate(r)
  for (let round = 0; round < 4 && st.state === 'uploading'; round++) {
    try {
      if (st.received_bytes < r.size) st = await t.put(r, st.received_bytes)
      st = await t.complete(r)
    } catch (e) {
      if (e instanceof OffsetMismatch) { st = { ...st, state: 'uploading', received_bytes: e.received }; continue }
      throw e
    }
  }
  if (st.state === 'uploading') throw new Retryable('Recording upload did not finish')
  return st
}

async function settle(store: RecStore, r: EngineRecording, st: ServerRecording, report: RecReport) {
  if (st.state === 'deleted') { await store.removed(r.id); return }
  const state = LOCAL[st.state] ?? 'transcribing'
  const fields: Record<string, unknown> = { state, error_code: st.error_code, last_error: null, attempts: 0 }
  if (state === 'ready') {
    fields.suggestions = JSON.stringify(st.suggestions ?? [])
    fields.late = (await store.submitted(r.draft_id)) ? 1 : 0
    report.ready++
  }
  await store.update(r.id, fields)
}

/** One pass: consents, then each recording that has work. Stops early when offline or signed out. */
export async function recordingsOnce(store: RecStore, t: RecTransport, opts: { now?: number; force?: boolean; rand?: () => number } = {}): Promise<RecReport> {
  const now = opts.now ?? Date.now()
  const report: RecReport = { uploaded: 0, ready: 0, removed: 0, retrying: 0, refused: 0 }
  try {
    for (const c of await store.pendingConsents()) {
      await t.postConsent(c)
      await store.consentUploaded(c.id)
    }
  } catch (err) {
    if (err instanceof SignedOut) return { ...report, stopped: 'signed_out' }
    if (!(err instanceof Permanent)) return { ...report, stopped: 'offline' }
  }
  for (const r of await store.due(now, !!opts.force)) {
    try {
      if (r.state === 'delete_pending') {
        await t.remove(r)
        await store.removed(r.id)
        report.removed++
      } else if (r.state === 'saved' || r.state === 'uploading') {
        await store.update(r.id, { state: 'uploading' })
        await settle(store, r, await upload(t, r), report)
        report.uploaded++
      } else if (r.state === 'transcribing') {
        await settle(store, r, await t.status(r), report)
      }
    } catch (err) {
      if (err instanceof SignedOut) {
        if (r.state === 'saved' || r.state === 'uploading') await store.update(r.id, { state: 'saved' })
        return { ...report, stopped: 'signed_out' }
      }
      if (err instanceof Permanent) {
        if (r.state === 'delete_pending') { await store.removed(r.id); continue }  // already gone on the server
        if (r.state === 'transcribing') continue  // asked again next pass
        await store.update(r.id, { state: 'refused', last_error: err.message })
        report.refused++
        continue
      }
      const attempts = r.attempts + 1
      if (r.state !== 'transcribing') {
        await store.update(r.id, {
          state: r.state === 'delete_pending' ? 'delete_pending' : 'saved', attempts,
          next_attempt_at: now + backoffMs(attempts, opts.rand?.()), last_error: (err as Error)?.message ?? 'Upload failed',
        })
      }
      report.retrying++
      if (err instanceof Retryable) return { ...report, stopped: 'offline' }
    }
  }
  return report
}
