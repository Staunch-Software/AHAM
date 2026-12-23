import * as Crypto from 'expo-crypto'
import {
  getRecordingPermissionsAsync, RecordingPresets, requestNotificationPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync,
  type RecordingOptions,
} from 'expo-audio'
import { Directory, File, Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { adtsDurationMs } from './adts'
import { insertConsent, insertRecording, kvDelete, kvGet, kvSet, type LocalRecording, removeRecordingRow, updateRecording } from './db'

/**
 * Voice recordings on the phone: the audio lives in app-private storage (Paths.document/recordings, not shared with
 * other apps and left out of phone backups), with its checksum, so the sync can upload it and the server can check it.
 */
export const FORM_VERSION = 'sankalp-entry-2'  // name, phone, purpose of visit, discussion
export const MAX_RECORDING_MS = 10 * 60 * 1000 // the server's limit (RECORDING_MAX_SECONDS)

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'ta-IN', label: 'Tamil' }, { code: 'en-IN', label: 'English' }, { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' }, { code: 'te-IN', label: 'Telugu' }, { code: 'hi-IN', label: 'Hindi' },
]

/**
 * AAC, 16 kHz mono: what Speech-to-Text works with, and small (~0.5 MB a minute). On Android it is raw AAC (ADTS), not
 * M4A: every part already written can be played even if the battery dies or the app is closed before Stop.
 */
export const RECORDING_OPTIONS: RecordingOptions = {
  extension: '.m4a', directory: 'document', sampleRate: 16000, numberOfChannels: 1, bitRate: 64000,
  isMeteringEnabled: true, // the level (dBFS) in the recorder state: the mic check and the level bar
  android: { extension: '.aac', outputFormat: 'aac_adts', audioEncoder: 'aac', sampleRate: 16000 },
  ios: { ...RecordingPresets.HIGH_QUALITY.ios, sampleRate: 16000 },
  web: RecordingPresets.HIGH_QUALITY.web,
}

/** The lender's recording policy, from GET /settings (cached on the phone). */
export interface RecordingPolicy {
  recording_conversation_enabled: boolean
  recording_dictation_enabled: boolean
  recording_consent_notice: string
  recording_consent_notice_version: string
}

export { levelOf, type LevelSample, micCheck, type MicState, newVoiceWatch, qualityOf, VOICE_DB, type VoiceProblem, watchVoice } from './micCheck'

export const MIC_OFF_TEXT = "We can't hear anything, so the recording was stopped and not kept. Turn on Microphone access (swipe down " +
  'from the top of the screen), end any call that is using the mic, then tap Record again.'

export class MicDenied extends Error {}

/** Asks for the microphone only when the agent starts a recording. */
export async function ensureMic(): Promise<void> {
  let perm = await getRecordingPermissionsAsync()
  if (!perm.granted && perm.canAskAgain) perm = await requestRecordingPermissionsAsync()
  if (!perm.granted) throw new MicDenied('Allow microphone access in Settings to record. You can still fill the form by hand.')
  // for the "Recording audio" notification; recording works without it
  if (Platform.OS === 'android') await requestNotificationPermissionsAsync().catch(() => {})
  // goes on with the screen off or another app open
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: true })
}

/** Deletes a recording that is not kept (the mic heard nothing). */
export function discardTemp(uri: string | null) {
  try { if (uri) { const f = new File(uri); if (f.exists) f.delete() } } catch { /* already gone */ }
}

export async function releaseMic() {
  try { await setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }) } catch { /* nothing to release */ }
}

const dir = () => {
  const d = new Directory(Paths.document, 'recordings')
  if (!d.exists) d.create({ intermediates: true })
  return d
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

/** Moves a finished recording into app storage and saves it on the phone ("Saved offline"); the sync uploads it. */
export async function keepRecording(tempUri: string, meta: { ownerId: string; draftId: string; mode: LocalRecording['mode']; language: string; consentId: string | null; durationMs: number; quality?: LocalRecording['quality'] }): Promise<LocalRecording> {
  const id = Crypto.randomUUID()
  const src = new File(tempUri)
  const aac = tempUri.endsWith('.aac')
  const target = new File(dir(), `${id}.${aac ? 'aac' : 'm4a'}`)
  await src.copy(target)
  try { src.delete() } catch { /* the recorder's own cache file */ }
  const bytes = await target.bytes()
  const rec = {
    id, owner_id: meta.ownerId, draft_id: meta.draftId, mode: meta.mode, language: meta.language, form_version: FORM_VERSION,
    path: target.uri, mime: aac ? 'audio/aac' : 'audio/mp4', duration_ms: Math.round(meta.durationMs), size: bytes.byteLength,
    sha256: hex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes)), consent_id: meta.consentId, created_at: Date.now(), quality: meta.quality ?? null,
  }
  await insertRecording(rec)
  return { ...rec, state: 'saved', attempts: 0, next_attempt_at: 0, last_error: null, error_code: null, suggestions: null, late: 0 }
}

/** The recording being made right now, noted on the phone so that it is not lost if the app never reaches Stop. */
export interface InProgress {
  uri: string; ownerId: string; draftId: string; mode: LocalRecording['mode']; language: string; consentId: string | null
}
const IN_PROGRESS = 'rec_in_progress'
/** Is a recording of this draft still running? */
export const recordingOn = async (draftId: string) => (await kvGet<InProgress>(IN_PROGRESS))?.draftId === draftId
export const noteRecording = (r: InProgress) => kvSet(IN_PROGRESS, r)
export const forgetRecording = () => kvDelete(IN_PROGRESS)

/**
 * Saves a recording that was cut off (battery died, phone switched off, app closed). Called when the app starts, so
 * nothing is being recorded then. Returns whether one was saved.
 */
export async function recoverRecording(): Promise<boolean> {
  const r = await kvGet<InProgress>(IN_PROGRESS)
  if (!r) return false
  const file = new File(r.uri)
  const durationMs = file.exists ? adtsDurationMs(await file.bytes()) : 0
  const { uri, ...meta } = r
  if (durationMs >= 1000) await keepRecording(uri, { ...meta, durationMs: Math.min(durationMs, MAX_RECORDING_MS) })
  else discardTemp(uri)
  await forgetRecording()
  return durationMs >= 1000
}

export function deleteAudioFile(path: string | null) {
  if (!path) return
  try { const f = new File(path); if (f.exists) f.delete() } catch { /* already gone */ }
}

/**
 * Deletes a recording: the audio leaves the phone at once; if the server may have a copy, the next sync deletes it
 * there too (delete_pending), otherwise the row goes now.
 */
export async function deleteRecording(r: LocalRecording) {
  deleteAudioFile(r.path)
  if (r.state === 'saved' && r.attempts === 0) await removeRecordingRow(r.id)
  else await updateRecording(r.id, { state: 'delete_pending', path: null, next_attempt_at: 0, attempts: 0 })
}

/** Saves the customer's answer to the notice (a refusal too); it is sent to the server before any audio. */
export async function recordConsent(ownerId: string, draftId: string, decision: 'agreed' | 'declined', noticeVersion: string): Promise<string> {
  const id = Crypto.randomUUID()
  await insertConsent({ id, owner_id: ownerId, draft_id: draftId, decision, purpose: 'Fill the meeting form from the conversation',
    notice_version: noticeVersion, decided_at: new Date().toISOString() })
  return id
}

export const STATE_TEXT: Record<string, string> = {
  saved: 'Saved offline', uploading: 'Uploading', transcribing: 'Transcribing', ready: 'Ready to review',
  retry_needed: 'Retry needed', needs_action: 'Record again', unavailable: 'Not available', refused: 'Not accepted',
}

/** The line an entry shows about its voice note. A result that came after Submit is never applied to the entry. */
export const voiceNoteText = (r: Pick<LocalRecording, 'state' | 'late'>) =>
  r.late ? 'Arrived after submit – not applied' : r.state === 'ready' ? 'Transcribed before submit' : (STATE_TEXT[r.state] ?? r.state)

const NOT_SET_UP = 'Transcription is not set up yet.'
const NO_SERVICE = 'The transcription service could not be reached. It is tried again.'
/** The server's error codes (backend services/recordings), in the agent's words. */
export const ERROR_TEXT: Record<string, string> = {
  no_speech: 'No speech was heard in the recording.',
  audio_unreadable: 'The recording could not be read.',
  audio_missing: 'The recording is no longer on the server. Record again.',
  speech_rejected: 'The recording was refused for this language.',
  gemini_rejected: 'The form could not be suggested from this recording.',
  not_configured: NOT_SET_UP, no_credentials: NOT_SET_UP, no_ffmpeg: NOT_SET_UP, speech_config: NOT_SET_UP, gemini_config: NOT_SET_UP,
  region_not_allowed: 'Transcription is not available in the approved region.',
  region_not_verified: 'Transcription is not switched on yet.',
  speech_unavailable: NO_SERVICE, speech_error: NO_SERVICE, gemini_unavailable: NO_SERVICE, gemini_error: NO_SERVICE, internal_error: NO_SERVICE,
}
