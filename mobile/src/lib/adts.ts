/**
 * How long raw AAC (ADTS) audio plays: each frame says its own length and holds 1024 samples. Used for a recording
 * that was cut off (battery died, app closed), where no recorder is left to ask. A cut last frame is not counted.
 */
const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

export function adtsDurationMs(b: Uint8Array): number {
  let at = 0
  let ms = 0
  while (at + 7 <= b.length) {
    if (b[at] !== 0xff || (b[at + 1]! & 0xf6) !== 0xf0) break
    const rate = RATES[(b[at + 2]! >> 2) & 0x0f]
    const length = ((b[at + 3]! & 0x03) << 11) | (b[at + 4]! << 3) | (b[at + 5]! >> 5)
    if (!rate || length < 7 || at + length > b.length) break
    ms += (1024 * 1000) / rate
    at += length
  }
  return Math.round(ms)
}
