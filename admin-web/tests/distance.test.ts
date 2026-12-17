import { kmCell, kmMethodCell, kmText, outsideIndia, parseLatLng } from '../src/services/distance'

test('branch location from typed numbers', () => {
  expect(parseLatLng('')).toBeNull()
  expect(parseLatLng(' 13.0827, 80.2707 ')).toEqual({ lat: 13.0827, lng: 80.2707 })
  expect(parseLatLng('13.0827 80.2707')).toEqual({ lat: 13.0827, lng: 80.2707 })
  expect(() => parseLatLng('Nellore')).toThrow(/latitude and longitude/)
  expect(() => parseLatLng('95, 80')).toThrow(/between -90 and 90/)
})

test('branch location from a Google Maps link', () => {
  // the pin wins over the map centre
  expect(parseLatLng('https://www.google.com/maps/place/Branch/@13.08,80.27,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.0827!4d80.2707'))
    .toEqual({ lat: 13.0827, lng: 80.2707 })
  expect(parseLatLng('https://www.google.com/maps/@14.4426,79.9865,15z')).toEqual({ lat: 14.4426, lng: 79.9865 })
  expect(parseLatLng('https://maps.google.com/?q=14.4426,79.9865')).toEqual({ lat: 14.4426, lng: 79.9865 })
  expect(parseLatLng('https://www.google.com/maps/search/?api=1&query=14.4426%2C79.9865')).toEqual({ lat: 14.4426, lng: 79.9865 })
  expect(() => parseLatLng('https://maps.app.goo.gl/abc123')).toThrow(/Short links/)
})

test('a point outside India is flagged (latitude and longitude swapped)', () => {
  expect(outsideIndia({ lat: 13.08, lng: 80.27 })).toBe(false)
  expect(outsideIndia({ lat: 80.27, lng: 13.08 })).toBe(true)
})

test('km text says how it was measured, or why there is none', () => {
  expect(kmText({ branch_km: 12.35, branch_km_method: 'road', distance_status: 'done' }, 'Nellore')).toBe('12.3 km by road from Nellore branch')
  expect(kmText({ branch_km: 7.7, branch_km_method: 'straight', distance_status: 'done' })).toContain('straight line')
  expect(kmText({ distance_status: 'pending' })).toBe('Working out…')
  expect(kmText({ distance_status: 'no_branch_location' })).toContain('Branch location not set')
  expect(kmText({ distance_status: null })).toBe('—')
  expect(kmCell({ branch_km: 12.35, branch_km_method: 'road', distance_status: 'done' })).toBe(12.35)
  expect(kmCell({ distance_status: 'no_gps' })).toBeNull()
  expect(kmMethodCell({ branch_km: 3, branch_km_method: 'road', distance_status: 'done' })).toBe('By road (Google)')
  expect(kmMethodCell({ distance_status: 'no_gps' })).toBe('No GPS at Submit')
})
