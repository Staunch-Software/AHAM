import { getRecordingPermissionsAsync, requestNotificationPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio'
import { Paths } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import * as Location from 'expo-location'
import { Linking, PermissionsAndroid, Platform } from 'react-native'
import type { CheckKey, DeviceState } from './readiness'
import { powerState } from './recordingGuard'

const notificationsAllowed = async () => Platform.OS !== 'android' || Number(Platform.Version) < 33
  || PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS!)

/** Reads the phone's state without asking for anything. */
export async function readDevice(): Promise<DeviceState> {
  const [mic, location, gps, notifications] = await Promise.all([
    getRecordingPermissionsAsync().then((p) => p.granted).catch(() => false),
    Location.getForegroundPermissionsAsync().then((p) => p.granted).catch(() => false),
    Location.hasServicesEnabledAsync().catch(() => true),
    notificationsAllowed().catch(() => true),
  ])
  let freeBytes: number | null = null
  try { freeBytes = Paths.availableDiskSpace } catch { /* not reported */ }
  const power = powerState()
  return {
    mic, location, gps, notifications, freeBytes,
    battery: power.battery ?? null, charging: !!power.charging, saver: !!power.saver, unrestricted: power.unrestricted ?? true,
  }
}

const openSettings = () => Linking.openSettings().catch(() => {})

/** The Fix button of one problem: asks where Android still allows asking, else opens Settings. */
export async function fix(key: CheckKey): Promise<void> {
  if (key === 'mic') {
    const p = await requestRecordingPermissionsAsync()
    if (!p.granted && !p.canAskAgain) await openSettings()
  } else if (key === 'location') {
    const p = await Location.requestForegroundPermissionsAsync()
    if (!p.granted && !p.canAskAgain) await openSettings()
  } else if (key === 'gps') {
    await Location.enableNetworkProviderAsync().catch(() => {})  // Android's own "Turn on location" dialog
  } else if (key === 'notifications') {
    const p = await requestNotificationPermissionsAsync()
    if (!p.granted && !p.canAskAgain) await openSettings()
  } else await openSettings()
}

/** Every permission the app uses, one after another (first sign-in). A refusal just moves on. */
export async function askAllPermissions(): Promise<void> {
  await requestRecordingPermissionsAsync().catch(() => {})
  await requestNotificationPermissionsAsync().catch(() => {})
  await Location.requestForegroundPermissionsAsync().catch(() => {})
  await ImagePicker.requestCameraPermissionsAsync().catch(() => {})
}
