import { expect, test } from '@jest/globals'
import { levelOf, type LevelSample, micCheck } from '../src/lib/micCheck'

/** One sample every 250 ms from the start, with these levels (dBFS). */
const samples = (...db: number[]): LevelSample[] => db.map((d, i) => ({ at: i * 250, db: d }))
const repeat = (n: number, db: number) => Array<number>(n).fill(db)

test('all-zero audio for 2.5 s means the mic is off or muted', () => {
  expect(micCheck(samples(...repeat(11, -160)))).toBe('off') // last sample at 2500 ms
  expect(micCheck(samples(...repeat(10, -160)))).toBe('listening') // 2250 ms: not yet
})

test('the first sample is left out: Android always reports -160 right after the start', () => {
  expect(micCheck(samples(-160))).toBe('listening')
  expect(micCheck(samples(-20))).toBe('listening') // a loud first sample does not count either
  expect(micCheck(samples(-160, -35))).toBe('ok')
})

test('any sound above -60 dB means the mic works, and the check is over', () => {
  expect(micCheck(samples(-160, -160, -45, ...repeat(20, -160)))).toBe('ok')
})

test('very quiet (never above -60 dB) for 4 s only warns', () => {
  expect(micCheck(samples(-160, ...repeat(16, -75)))).toBe('quiet') // last at 4000 ms
  expect(micCheck(samples(-160, ...repeat(15, -75)))).toBe('listening')
  // some real noise, below -60: quiet, not off
  expect(micCheck(samples(-160, ...repeat(10, -160), -90, ...repeat(5, -160)))).toBe('quiet')
})

test('no level at all (metering not reported) never alerts', () => {
  expect(micCheck([])).toBe('listening')
})

test('level bar: -60 dB and below empty, 0 dB full', () => {
  expect(levelOf(-160)).toBe(0)
  expect(levelOf(-60)).toBe(0)
  expect(levelOf(-30)).toBeCloseTo(0.5)
  expect(levelOf(0)).toBe(1)
  expect(levelOf(undefined)).toBe(0)
})
