/** What must be in order before a recording. Pure (no device calls): __tests__/readiness.test.ts. */
export interface DeviceState {
  mic: boolean
  location: boolean
  gps: boolean
  notifications: boolean
  freeBytes: number | null
  battery: number | null
  charging: boolean
  saver: boolean
  unrestricted: boolean
}
export type CheckKey = 'mic' | 'location' | 'gps' | 'notifications' | 'storage' | 'battery' | 'saver' | 'background'
/** `must`: recording or the entry's place is at risk now. Otherwise a warning. `fix` is the button's label. */
export interface Problem { key: CheckKey; text: string; must: boolean; fix: string | null }

export const LOW_BATTERY = 20
export const LOW_STORAGE_BYTES = 200 * 1024 * 1024

export function problems(d: DeviceState): Problem[] {
  const out: Problem[] = []
  const add = (bad: boolean, key: CheckKey, text: string, must: boolean, fix: string | null) => { if (bad) out.push({ key, text, must, fix }) }
  add(!d.mic, 'mic', 'Microphone is not allowed', true, 'Allow')
  add(!d.location, 'location', 'Location is not allowed', true, 'Allow')
  add(d.location && !d.gps, 'gps', 'Location (GPS) is turned off', true, 'Turn on')
  add(d.freeBytes !== null && d.freeBytes < LOW_STORAGE_BYTES, 'storage', 'Phone storage is almost full', true, 'Settings')
  add(d.battery !== null && d.battery < LOW_BATTERY && !d.charging, 'battery', `Battery is low (${d.battery}%). Charge the phone`, false, null)
  add(d.saver, 'saver', 'Battery saver is on: it can stop a recording', false, 'Settings')
  add(!d.notifications, 'notifications', 'Notifications are off: no "Recording" notice', false, 'Allow')
  add(!d.unrestricted, 'background', 'The phone may close the app to save battery. Set Battery to "Unrestricted"', false, 'Settings')
  return out
}
