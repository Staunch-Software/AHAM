import { requireOptionalNativeModule } from 'expo'

/**
 * The Android side of a recording (modules/recording-guard): a tick every 250 ms that keeps coming with the screen
 * off, and the beep + vibration alarm. An app build without the module records as before, without either.
 */
export interface Power { battery: number | null; charging: boolean; saver: boolean; unrestricted: boolean }
interface Guard {
  start(): void
  stop(): void
  alarm(urgent: boolean): void
  power(): Partial<Power>
  addListener(event: 'onTick', listener: () => void): { remove(): void }
}
const native = requireOptionalNativeModule<Guard>('RecordingGuard')

export const startTicking = (onTick: () => void): (() => void) => {
  if (!native) {
    const t = setInterval(onTick, 250)
    return () => clearInterval(t)
  }
  const sub = native.addListener('onTick', onTick)
  native.start()
  return () => { sub.remove(); native.stop() }
}

export const powerState = (): Partial<Power> => { try { return native?.power() ?? {} } catch { return {} } }

export const alarm = (urgent: boolean) => { try { native?.alarm(urgent) } catch { /* never breaks a recording */ } }
