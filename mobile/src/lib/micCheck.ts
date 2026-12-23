/**
 * Is the mic hearing anything? From the level samples of the first seconds of a recording (dBFS, one every 250 ms,
 * `at` = ms since the recording started). Android reports exactly -160 for all-zero audio: the phone's "Microphone
 * access" switch is off, or a call holds the mic, while the permission still reads as granted. The first sample is
 * left out: Android always reports -160 right after the start. Once a sound was heard the check is over ('ok'), so
 * pauses later in the conversation never warn.
 */
export const SILENT_DB = -160
export const QUIET_DB = -60
export const MIC_OFF_AFTER_MS = 2500
export const QUIET_AFTER_MS = 4000
export type MicState = 'listening' | 'ok' | 'off' | 'quiet'
export interface LevelSample { at: number; db: number }

export function micCheck(samples: LevelSample[]): MicState {
  const usable = samples.slice(1)
  if (!usable.length) return 'listening'
  if (usable.some((x) => x.db > QUIET_DB)) return 'ok'
  const last = usable[usable.length - 1].at
  if (last >= MIC_OFF_AFTER_MS && usable.every((x) => x.db <= SILENT_DB + 0.5)) return 'off'
  if (last >= QUIET_AFTER_MS) return 'quiet'
  return 'listening'
}

/**
 * The watch over the whole recording, after the first check. 'muted': nothing but all-zero audio (a phone call holds
 * the mic, or Microphone access was switched off). 'no_voice': no sound loud enough to be speech for a while (phone
 * in a bag or too far, or nobody is talking). The thresholds are starting values, to be tuned on the officers' phones.
 */
export const VOICE_DB = -45
export const MUTED_AFTER_MS = 3000
export const NO_VOICE_AFTER_MS = 15000
export const ALARM_EVERY_MS = 5000
export type VoiceProblem = 'muted' | 'no_voice' | null
export interface VoiceWatch { lastSoundAt: number; lastVoiceAt: number; problem: VoiceProblem; alarmedAt: number | null }
export const newVoiceWatch = (): VoiceWatch => ({ lastSoundAt: 0, lastVoiceAt: 0, problem: null, alarmedAt: null })

/** One level sample in; the new state, and whether the alarm sounds now (at once, then every 5 s while it lasts). */
export function watchVoice(w: VoiceWatch, { at, db }: LevelSample): { watch: VoiceWatch; alarm: boolean } {
  const lastSoundAt = db > SILENT_DB + 0.5 ? at : w.lastSoundAt
  const lastVoiceAt = db > VOICE_DB ? at : w.lastVoiceAt
  const problem: VoiceProblem = at - lastSoundAt >= MUTED_AFTER_MS ? 'muted' : at - lastVoiceAt >= NO_VOICE_AFTER_MS ? 'no_voice' : null
  const alarm = !!problem && (w.alarmedAt === null || at - w.alarmedAt >= ALARM_EVERY_MS)
  return { watch: { lastSoundAt, lastVoiceAt, problem, alarmedAt: problem ? (alarm ? at : w.alarmedAt) : null }, alarm }
}

/**
 * How much of a whole recording was speech-loud, judged as soon as it stops, while the customer is still there.
 * Shares of the level samples above VOICE_DB; starting values, to be tuned with real meetings.
 */
export type VoiceQuality = 'good' | 'low' | 'none'
export const GOOD_SHARE = 0.2
export const SOME_SHARE = 0.03
export const qualityOf = (voiced: number, total: number): VoiceQuality | null =>
  total === 0 ? null : voiced / total >= GOOD_SHARE ? 'good' : voiced / total >= SOME_SHARE ? 'low' : 'none'

/** 0..1 for the level bar: -60 dB and below is empty, 0 dB is full. */
export const levelOf = (db: number | undefined) => (typeof db === 'number' && isFinite(db) ? Math.min(1, Math.max(0, (db - QUIET_DB) / -QUIET_DB)) : 0)
