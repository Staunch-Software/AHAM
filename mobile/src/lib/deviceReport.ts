import Constants from 'expo-constants'
import { AppState } from 'react-native'
import { api } from './api'
import { kvGet, kvSet } from './db'
import { readDevice } from './device'

const KEY = 'device_reported'
const AGAIN_MS = 6 * 3600_000

/**
 * Tells the server which of the things a recording needs are on, for the manager's report: when something changed,
 * else every few hours. Offline or an older server: tried again the next time the app is opened.
 */
async function reportDevice(ownerId: string) {
  const d = await readDevice()
  const body = {
    mic: d.mic, location: d.location, gps: d.gps, notifications: d.notifications, battery_saver: d.saver,
    unrestricted: d.unrestricted, app_version: Constants.expoConfig?.version ?? '?',
  }
  const state = JSON.stringify([ownerId, body])
  const last = await kvGet<{ state: string; at: number }>(KEY)
  if (last && last.state === state && Date.now() - last.at < AGAIN_MS) return
  await api('POST', '/me/device-status', { body })
  await kvSet(KEY, { state, at: Date.now() })
}

export function startDeviceReports(ownerId: string): () => void {
  const report = () => { reportDevice(ownerId).catch(() => {}) }
  report()
  const sub = AppState.addEventListener('change', (s) => { if (s === 'active') report() })
  return () => sub.remove()
}
