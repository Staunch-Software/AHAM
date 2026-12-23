import { expect, test } from '@jest/globals'
import { adtsDurationMs } from '../src/lib/adts'
import { newVoiceWatch, qualityOf, type VoiceProblem, watchVoice } from '../src/lib/micCheck'

/** Feeds `seconds` of one level, a sample every 250 ms, and notes when the alarm sounded. */
function run(parts: [seconds: number, db: number][]) {
  let watch = newVoiceWatch()
  let at = 0
  const alarms: number[] = []
  const problems: VoiceProblem[] = []
  for (const [seconds, db] of parts) {
    for (let i = 0; i < seconds * 4; i++) {
      at += 250
      const r = watchVoice(watch, { at, db })
      watch = r.watch
      if (r.alarm) alarms.push(at)
    }
    problems.push(watch.problem)
  }
  return { alarms, problems }
}

test('talking never alarms, and ordinary pauses do not either', () => {
  expect(run([[30, -25], [14, -55], [5, -30]]).alarms).toEqual([])
})

test('the mic going silent mid-recording (a call, the mic switch) alarms after 3 s, then every 5 s', () => {
  const r = run([[10, -25], [14, -160]])
  expect(r.alarms).toEqual([13000, 18000, 23000])
  expect(r.problems).toEqual([null, 'muted'])
})

test('only room noise for 15 s: no voice', () => {
  const r = run([[10, -25], [16, -55]])
  expect(r.alarms).toEqual([25000])
  expect(r.problems[1]).toBe('no_voice')
})

test('the problem clears when the voice is back, and a new one alarms at once', () => {
  const r = run([[5, -160], [2, -25], [3, -160]])
  expect(r.problems).toEqual(['muted', null, 'muted'])
  expect(r.alarms).toEqual([3000, 10000])
})

/** One ADTS frame at 16 kHz mono with `n` bytes in all. */
const frame = (n: number) => {
  const b = new Uint8Array(n)
  b.set([0xff, 0xf1, 0x60, 0x40 | ((n >> 11) & 3), (n >> 3) & 0xff, ((n & 7) << 5) | 0x1f, 0xfc])
  return b
}

test('duration of a cut-off AAC file counts only whole frames', () => {
  const whole = Array.from({ length: 100 }, () => [...frame(200)]).flat()
  expect(adtsDurationMs(Uint8Array.from(whole))).toBe(6400)
  expect(adtsDurationMs(Uint8Array.from([...whole, ...frame(200).slice(0, 90)]))).toBe(6400)
  expect(adtsDurationMs(new Uint8Array(50))).toBe(0)
})

test('quality of a whole recording: how much of it was speech-loud', () => {
  expect(qualityOf(0, 0)).toBeNull() // the phone reported no levels
  expect(qualityOf(30, 100)).toBe('good')
  expect(qualityOf(10, 100)).toBe('low')
  expect(qualityOf(1, 100)).toBe('none')
})
