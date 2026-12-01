import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasFreshGpsFix } from './gps.js'

const now = Date.parse('2026-11-25T04:35:48.970Z')

function fix({ recordAge = 0, gpsAge = 0, gpsValid = true } = {}) {
  return {
    gps_valid: gpsValid,
    latitude: -13.9626,
    longitude: 33.7741,
    created_at: new Date(now - recordAge).toISOString(),
    gps_age_ms: gpsAge
  }
}

test('accepts a GPS fix within the telemetry and device freshness windows', () => {
  assert.equal(hasFreshGpsFix(fix({ recordAge: 20_000, gpsAge: 9_999 }), now), true)
})

test('rejects GPS fixes older than the combined freshness window', () => {
  assert.equal(hasFreshGpsFix(fix({ recordAge: 20_002, gpsAge: 9_999 }), now), false)
  assert.equal(hasFreshGpsFix(fix({ gpsAge: 10_000 }), now), false)
})

test('rejects invalid GPS status and out-of-range coordinates', () => {
  assert.equal(hasFreshGpsFix(fix({ gpsValid: false }), now), false)
  assert.equal(hasFreshGpsFix({ ...fix(), latitude: 91 }, now), false)
})
