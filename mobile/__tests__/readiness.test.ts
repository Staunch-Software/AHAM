import { expect, test } from '@jest/globals'
import { type DeviceState, problems } from '../src/lib/readiness'

const good: DeviceState = {
  mic: true, location: true, gps: true, notifications: true, freeBytes: 5e9, battery: 80, charging: false, saver: false, unrestricted: true,
}
const keys = (d: Partial<DeviceState>) => problems({ ...good, ...d }).map((p) => p.key)

test('a phone in order has no problems', () => {
  expect(problems(good)).toEqual([])
})

test('missing permissions and GPS off must be fixed', () => {
  expect(problems({ ...good, mic: false, gps: false }).map((p) => [p.key, p.must])).toEqual([['mic', true], ['gps', true]])
  // without the permission the GPS switch is not mentioned yet
  expect(keys({ location: false, gps: false })).toEqual(['location'])
})

test('battery, storage and power saving', () => {
  expect(keys({ battery: 10 })).toEqual(['battery'])
  expect(keys({ battery: 10, charging: true })).toEqual([])
  expect(keys({ freeBytes: 1e6, saver: true, unrestricted: false, notifications: false })).toEqual(['storage', 'saver', 'notifications', 'background'])
})

test('a value the phone does not report is not a problem', () => {
  expect(keys({ battery: null, freeBytes: null })).toEqual([])
})
