import * as SQLite from 'expo-sqlite'

/**
 * The on-phone database. An entry is saved here first (one transaction: the entry, its photos, the draft cleared),
 * so nothing is lost when there is no signal; the sync engine then delivers it. Entries belong to the SO who made
 * them: signing out keeps them, and another user's sign-in never sends them.
 */
export type EntryState = 'queued' | 'uploading' | 'sync_pending' | 'accepted' | 'failed'

export interface LocalEntry {
  local_id: string
  owner_id: string
  idempotency_key: string
  entry_code: string
  body: string // the exact JSON sent on every retry (byte-identical, for idempotency)
  person_name: string
  phone: string
  category: string
  submitted_at: string
  entry_day: string // IST date of the Submit press
  state: EntryState
  attempts: number
  next_attempt_at: number
  last_error: string | null
  server_id: string | null
  server_code: string | null
  received_at: string | null
  created_at: number
}

export interface LocalPhoto {
  id: string
  local_id: string
  path: string
  sha256: string
  size: number
  mime: string
  captured_at: string
  latitude: number | null
  longitude: number | null
  accuracy: number | null
  fix_at: string | null
  location_status: string
  uploaded: number
}

/**
 * A voice recording of a draft (keyed by the draft's id, which becomes the entry's local_id at Submit, never by its
 * position in a list). state: saved (on this phone, waiting to upload) -> uploading -> transcribing -> ready, or
 * retry_needed / needs_action / unavailable / refused; delete_pending until the server copy is gone.
 */
export type RecState = 'saved' | 'uploading' | 'transcribing' | 'ready' | 'retry_needed' | 'needs_action' | 'unavailable'
  | 'refused' | 'delete_pending'

export interface LocalRecording {
  id: string
  owner_id: string
  draft_id: string
  mode: 'conversation' | 'dictation'
  language: string
  form_version: string
  path: string | null // null once the audio has been removed from the phone
  mime: string
  duration_ms: number
  size: number
  sha256: string
  consent_id: string | null
  state: RecState
  attempts: number
  next_attempt_at: number
  last_error: string | null
  error_code: string | null
  suggestions: string | null // JSON from the server, once ready
  late: number // 1 = the result arrived after the draft was submitted: shown, never applied
  quality: 'good' | 'low' | 'none' | null // how much voice the phone heard; null when it could not judge
  created_at: number
}

export interface LocalConsent {
  id: string
  owner_id: string
  draft_id: string
  decision: 'agreed' | 'declined'
  purpose: string
  notice_version: string
  decided_at: string
  uploaded: number
}

const VERSION = 3
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  dbPromise ??= (async () => {
    const db = await SQLite.openDatabaseAsync('sankalp.db')
    await migrate(db)
    return db
  })()
  return dbPromise
}

async function migrate(db: SQLite.SQLiteDatabase) {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version')
  const version = row?.user_version ?? 0
  if (version >= VERSION) return
  // step by step, so a phone on any older version reaches the newest without losing data
  if (version < 1) await db.execAsync(V1)
  if (version < 2) await db.execAsync(V2)
  if (version < 3) await db.execAsync('ALTER TABLE recordings ADD COLUMN quality TEXT; PRAGMA user_version = 3;')
}

const V1 = `
    CREATE TABLE IF NOT EXISTS entries (
      local_id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE,
      entry_code TEXT NOT NULL, body TEXT NOT NULL, person_name TEXT NOT NULL, phone TEXT NOT NULL, category TEXT NOT NULL,
      submitted_at TEXT NOT NULL, entry_day TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, server_id TEXT, server_code TEXT, received_at TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_entries_owner ON entries(owner_id, state);
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY NOT NULL, local_id TEXT NOT NULL REFERENCES entries(local_id) ON DELETE CASCADE, path TEXT NOT NULL,
      sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, captured_at TEXT NOT NULL, latitude REAL, longitude REAL,
      accuracy REAL, fix_at TEXT, location_status TEXT NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS ix_photos_entry ON photos(local_id);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    PRAGMA user_version = 1;
  `

const V2 = `
    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, draft_id TEXT NOT NULL, mode TEXT NOT NULL, language TEXT NOT NULL,
      form_version TEXT NOT NULL, path TEXT, mime TEXT NOT NULL, duration_ms INTEGER NOT NULL, size INTEGER NOT NULL,
      sha256 TEXT NOT NULL, consent_id TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0, last_error TEXT, error_code TEXT, suggestions TEXT,
      late INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_recordings_owner ON recordings(owner_id, state);
    CREATE INDEX IF NOT EXISTS ix_recordings_draft ON recordings(draft_id);
    CREATE TABLE IF NOT EXISTS consents (
      id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, draft_id TEXT NOT NULL, decision TEXT NOT NULL,
      purpose TEXT NOT NULL, notice_version TEXT NOT NULL, decided_at TEXT NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0
    );
    PRAGMA user_version = 2;
  `

// ---------------------------------------------------------------- key/value cache (profile, lists, summary, draft)
export async function kvGet<T>(key: string): Promise<T | null> {
  const row = await (await getDb()).getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)
  return row ? (JSON.parse(row.value) as T) : null
}
export async function kvSet(key: string, value: unknown) {
  await (await getDb()).runAsync('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
}
export async function kvDelete(key: string) {
  await (await getDb()).runAsync('DELETE FROM kv WHERE key = ?', key)
}

// ---------------------------------------------------------------- entries
/** Saves an entry and its photos and clears the draft, all or nothing. */
export async function saveEntry(e: Omit<LocalEntry, 'attempts' | 'next_attempt_at' | 'last_error' | 'server_id' | 'server_code' | 'received_at' | 'state'>, photos: Omit<LocalPhoto, 'uploaded' | 'local_id'>[], draftKey: string) {
  const db = await getDb()
  await db.withExclusiveTransactionAsync(async (tx) => {
    await tx.runAsync(
      `INSERT INTO entries (local_id, owner_id, idempotency_key, entry_code, body, person_name, phone, category, submitted_at, entry_day, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
      e.local_id, e.owner_id, e.idempotency_key, e.entry_code, e.body, e.person_name, e.phone, e.category, e.submitted_at, e.entry_day, e.created_at)
    for (const p of photos) {
      await tx.runAsync(
        `INSERT INTO photos (id, local_id, path, sha256, size, mime, captured_at, latitude, longitude, accuracy, fix_at, location_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        p.id, e.local_id, p.path, p.sha256, p.size, p.mime, p.captured_at, p.latitude, p.longitude, p.accuracy, p.fix_at, p.location_status)
    }
    await tx.runAsync('DELETE FROM kv WHERE key = ?', draftKey)
  })
}

export async function listEntries(ownerId: string, limit = 200): Promise<LocalEntry[]> {
  return (await getDb()).getAllAsync<LocalEntry>('SELECT * FROM entries WHERE owner_id = ? ORDER BY submitted_at DESC LIMIT ?', ownerId, limit)
}

export async function getEntry(localId: string): Promise<LocalEntry | null> {
  return (await getDb()).getFirstAsync<LocalEntry>('SELECT * FROM entries WHERE local_id = ?', localId)
}

export async function dueEntries(ownerId: string, now: number, force: boolean): Promise<LocalEntry[]> {
  return (await getDb()).getAllAsync<LocalEntry>(
    `SELECT * FROM entries WHERE owner_id = ? AND state IN ('queued', 'uploading', 'sync_pending'${force ? ", 'failed'" : ''})
     AND (? OR next_attempt_at <= ?) ORDER BY submitted_at`, ownerId, force ? 1 : 0, now)
}

export async function countPending(ownerId: string): Promise<{ pending: number; failed: number }> {
  const r = await (await getDb()).getFirstAsync<{ pending: number; failed: number }>(
    `SELECT SUM(state IN ('queued','uploading','sync_pending')) AS pending, SUM(state = 'failed') AS failed FROM entries WHERE owner_id = ?`, ownerId)
  return { pending: r?.pending ?? 0, failed: r?.failed ?? 0 }
}

export async function photosOf(localId: string): Promise<LocalPhoto[]> {
  return (await getDb()).getAllAsync<LocalPhoto>('SELECT * FROM photos WHERE local_id = ? ORDER BY captured_at', localId)
}

export async function markPhotoUploaded(id: string) {
  await (await getDb()).runAsync('UPDATE photos SET uploaded = 1 WHERE id = ?', id)
}

export async function updateEntry(localId: string, fields: Partial<LocalEntry>) {
  const keys = Object.keys(fields)
  if (!keys.length) return
  await (await getDb()).runAsync(`UPDATE entries SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE local_id = ?`,
    ...keys.map((k) => (fields as any)[k]), localId)
}

export interface DayCount { entry_day: string; category: string; unsent: number; n: number }

/** Entries on this phone since a day, per day and category, split into sent / not yet sent (for the count date). */
export async function localDayCounts(ownerId: string, sinceDay: string): Promise<DayCount[]> {
  return (await getDb()).getAllAsync<DayCount>(
    `SELECT entry_day, category, (state != 'accepted') AS unsent, COUNT(*) AS n FROM entries
     WHERE owner_id = ? AND entry_day >= ? GROUP BY entry_day, category, unsent`, ownerId, sinceDay)
}

// ---------------------------------------------------------------- voice recordings and consents
export async function insertRecording(r: Omit<LocalRecording, 'attempts' | 'next_attempt_at' | 'last_error' | 'error_code' | 'suggestions' | 'late' | 'state'>) {
  await (await getDb()).runAsync(
    `INSERT INTO recordings (id, owner_id, draft_id, mode, language, form_version, path, mime, duration_ms, size, sha256, consent_id, state, created_at, quality)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'saved', ?, ?)`,
    r.id, r.owner_id, r.draft_id, r.mode, r.language, r.form_version, r.path, r.mime, r.duration_ms, r.size, r.sha256, r.consent_id, r.created_at, r.quality)
}

export async function getRecording(id: string): Promise<LocalRecording | null> {
  return (await getDb()).getFirstAsync<LocalRecording>('SELECT * FROM recordings WHERE id = ?', id)
}

/** The recordings of one draft (or of the entry it became), newest first; deleted ones are left out. */
export async function recordingsOfDraft(draftId: string): Promise<LocalRecording[]> {
  return (await getDb()).getAllAsync<LocalRecording>(
    "SELECT * FROM recordings WHERE draft_id = ? AND state != 'delete_pending' ORDER BY created_at DESC", draftId)
}

/** Recordings the sync pass has work for: upload, follow the transcription, or remove from the server. */
export async function dueRecordings(ownerId: string, now: number, force: boolean): Promise<LocalRecording[]> {
  return (await getDb()).getAllAsync<LocalRecording>(
    `SELECT * FROM recordings WHERE owner_id = ? AND (
       (state IN ('saved', 'uploading', 'delete_pending') AND (? OR next_attempt_at <= ?)) OR state = 'transcribing')
     ORDER BY created_at`, ownerId, force ? 1 : 0, now)
}

export async function updateRecording(id: string, fields: Partial<LocalRecording>) {
  const keys = Object.keys(fields)
  if (!keys.length) return
  await (await getDb()).runAsync(`UPDATE recordings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map((k) => (fields as any)[k]), id)
}

export async function removeRecordingRow(id: string) {
  await (await getDb()).runAsync('DELETE FROM recordings WHERE id = ?', id)
}

/** Is this draft already a saved entry (submitted on this phone)? */
export async function draftSubmitted(draftId: string): Promise<boolean> {
  return !!(await (await getDb()).getFirstAsync<{ n: number }>('SELECT 1 AS n FROM entries WHERE local_id = ?', draftId))
}

/** Audio no longer needed on the phone: the server has it and the entry was accepted. */
export async function recordingsToForget(ownerId: string): Promise<LocalRecording[]> {
  return (await getDb()).getAllAsync<LocalRecording>(
    `SELECT r.* FROM recordings r JOIN entries e ON e.local_id = r.draft_id
     WHERE r.owner_id = ? AND r.path IS NOT NULL AND e.state = 'accepted' AND r.state NOT IN ('saved', 'uploading')`, ownerId)
}

export async function insertConsent(c: Omit<LocalConsent, 'uploaded'>) {
  await (await getDb()).runAsync(
    'INSERT INTO consents (id, owner_id, draft_id, decision, purpose, notice_version, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    c.id, c.owner_id, c.draft_id, c.decision, c.purpose, c.notice_version, c.decided_at)
}

export async function pendingConsents(ownerId: string): Promise<LocalConsent[]> {
  return (await getDb()).getAllAsync<LocalConsent>('SELECT * FROM consents WHERE owner_id = ? AND uploaded = 0', ownerId)
}

export async function markConsentUploaded(id: string) {
  await (await getDb()).runAsync('UPDATE consents SET uploaded = 1 WHERE id = ?', id)
}
