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

/** 0..1 for the level bar: -60 dB and below is empty, 0 dB is full. */
export const levelOf = (db: number | undefined) => (typeof db === 'number' && isFinite(db) ? Math.min(1, Math.max(0, (db - QUIET_DB) / -QUIET_DB)) : 0)
