import * as Network from 'expo-network'
import { File } from 'expo-file-system'
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { api, ApiError, AuthError, NetworkError } from './api'
import { SYNC_INTERVAL_MS, UPLOAD_TIMEOUT_MS } from './config'
import {
  countPending, draftSubmitted, dueEntries, dueRecordings, getRecording, type LocalPhoto, type LocalRecording, markConsentUploaded,
  markPhotoUploaded, pendingConsents, photosOf, recordingsToForget, removeRecordingRow, updateEntry, updateRecording,
} from './db'
import { recordingsOnce, type RecStore, type RecTransport } from './recordingEngine'
import { deleteAudioFile } from './recordings'
import { OffsetMismatch, Permanent, type Report, Retryable, SignedOut, type Store, syncOnce, type Transport } from './syncEngine'

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof NetworkError) throw new Retryable(e.message)
    if (e instanceof AuthError) throw new SignedOut(e.message)
    if (e instanceof ApiError) {
      const received = e.detail?.received_bytes
      if (e.status === 409 && typeof received === 'number') throw new OffsetMismatch(received)
      if (e.status === 422 && /checksum/i.test(e.message)) throw new Retryable(e.message) // discarded: upload again from 0
      throw new Permanent(e.message)
    }
    throw new Retryable((e as Error)?.message ?? 'Sync failed')
  }
}

const transport: Transport = {
  initiate: (p) => wrap(() => {
    const ph = p as LocalPhoto
    return api('POST', '/uploads/initiate', {
      body: {
        photo_id: ph.id, mime_type: ph.mime, size_bytes: ph.size, sha256: ph.sha256, filename: `${ph.id}.jpg`,
        photo_captured_at_device: ph.captured_at, latitude: ph.latitude, longitude: ph.longitude, accuracy_m: ph.accuracy,
        location_fix_at_device: ph.fix_at, location_status: ph.location_status, location_source: ph.latitude != null ? 'gps' : null,
      },
    })
  }),
  put: (p, offset) => wrap(async () => {
    const ph = p as LocalPhoto
    const bytes = await new File(ph.path).bytes()
    return api('PUT', `/uploads/${ph.id}`, {
      rawBody: bytes.slice(offset) as Uint8Array<ArrayBuffer>, timeoutMs: UPLOAD_TIMEOUT_MS,
      headers: { 'Content-Type': ph.mime, 'Content-Range': `bytes ${offset}-${ph.size - 1}/${ph.size}` },
    })
  }),
  complete: (p) => wrap(() => api('POST', `/uploads/${p.id}/complete`)),
  postEntry: (body) => wrap(() => api('POST', '/entries', { rawBody: body, headers: { 'Content-Type': 'application/json' } })),
}

const recTransport: RecTransport = {
  postConsent: (c) => wrap(async () => {
    const x = c as any
    await api('POST', '/recordings/consents', { body: {
      id: x.id, draft_id: x.draft_id, decision: x.decision, purpose: x.purpose, notice_version: x.notice_version, decided_at_device: x.decided_at } })
  }),
  initiate: (r) => wrap(() => {
    const x = r as LocalRecording
    return api('POST', '/recordings/initiate', { body: {
      recording_id: x.id, draft_id: x.draft_id, mode: x.mode, language: x.language, form_version: x.form_version,
      consent_id: x.consent_id, mime_type: x.mime, size_bytes: x.size, sha256: x.sha256, duration_ms: x.duration_ms, voice_quality: x.quality } })
  }),
  put: (r, offset) => wrap(async () => {
    const x = r as LocalRecording
    if (!x.path) throw new Permanent('The recording is no longer on this phone')
    const bytes = await new File(x.path).bytes()
    return api('PUT', `/recordings/${x.id}`, {
      rawBody: bytes.slice(offset) as Uint8Array<ArrayBuffer>, timeoutMs: UPLOAD_TIMEOUT_MS,
      headers: { 'Content-Type': x.mime, 'Content-Range': `bytes ${offset}-${x.size - 1}/${x.size}` },
    })
  }),
  complete: (r) => wrap(() => api('POST', `/recordings/${r.id}/complete`)),
  status: (r) => wrap(() => api('GET', `/recordings/${r.id}`)),
  remove: (r) => wrap(async () => { await api('DELETE', `/recordings/${r.id}`) }),
}

const recStoreFor = (ownerId: string): RecStore => ({
  pendingConsents: () => pendingConsents(ownerId),
  consentUploaded: (id) => markConsentUploaded(id),
  due: (now, force) => dueRecordings(ownerId, now, force),
  update: (id, fields) => updateRecording(id, fields),
  removed: async (id) => { deleteAudioFile((await getRecording(id))?.path ?? null); await removeRecordingRow(id) },
  submitted: (draftId) => draftSubmitted(draftId),
})

/** Ask the server to try a failed or unavailable recording again (same recording: never a second job). */
export async function retryRecording(id: string) {
  const st = await api<{ state: LocalRecording['state']; error_code: string | null }>('POST', `/recordings/${id}/retry`)
  await updateRecording(id, { state: st.state, error_code: st.error_code })
}

const storeFor = (ownerId: string): Store => ({
  due: (now, force) => dueEntries(ownerId, now, force),
  photos: (localId) => photosOf(localId),
  photoUploaded: (id) => markPhotoUploaded(id),
  update: (localId, fields) => updateEntry(localId, fields),
})

// ---------------------------------------------------------------- runner + status for the screens
export interface SyncStatus { running: boolean; lastRunAt: number | null; lastReport: Report | null; pending: number; failed: number; error: string | null }
let status: SyncStatus = { running: false, lastRunAt: null, lastReport: null, pending: 0, failed: 0, error: null }
const listeners = new Set<(s: SyncStatus) => void>()
const publish = (s: Partial<SyncStatus>) => { status = { ...status, ...s }; listeners.forEach((l) => l(status)) }
let inFlight: Promise<Report | null> | null = null

export async function refreshCounts(ownerId: string) {
  publish(await countPending(ownerId))
}

/** One sync pass for this SO's entries; concurrent calls share the pass already running. */
export function runSync(ownerId: string, force = false): Promise<Report | null> {
  inFlight ??= (async () => {
    publish({ running: true, error: null })
    try {
      const report = await syncOnce(storeFor(ownerId), transport, { force })
      // recordings after the entries, and never in their way
      if (!report.stopped) {
        try {
          await recordingsOnce(recStoreFor(ownerId), recTransport, { force })
          for (const r of await recordingsToForget(ownerId)) { deleteAudioFile(r.path); await updateRecording(r.id, { path: null }) }
        } catch { /* tried again next pass */ }
      }
      publish({ lastReport: report, lastRunAt: Date.now(), error: report.stopped === 'signed_out' ? 'Signed out: sign in to send your entries' : null })
      return report
    } catch (e) {
      publish({ error: (e as Error)?.message ?? 'Sync failed' })
      return null
    } finally {
      publish({ running: false, ...(await countPending(ownerId)) })
    }
  })().finally(() => { inFlight = null })
  return inFlight
}

export function useSyncStatus(): SyncStatus {
  const [s, setS] = useState(status)
  useEffect(() => { listeners.add(setS); return () => { listeners.delete(setS) } }, [])
  return s
}

/** Sync when the app starts, when the network comes back, when the app returns to the front, and every minute. */
export function startSyncTriggers(ownerId: string): () => void {
  refreshCounts(ownerId).catch(() => {})
  runSync(ownerId).catch(() => {})
  const net = Network.addNetworkStateListener((st) => { if (st.isConnected && st.isInternetReachable !== false) runSync(ownerId).catch(() => {}) })
  const app = AppState.addEventListener('change', (st) => { if (st === 'active') runSync(ownerId).catch(() => {}) })
  const timer = setInterval(() => { if (AppState.currentState === 'active') runSync(ownerId).catch(() => {}) }, SYNC_INTERVAL_MS)
  return () => { net.remove(); app.remove(); clearInterval(timer) }
}
