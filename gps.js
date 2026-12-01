export const TELEMETRY_MAX_AGE_MS = 20_000
const DEVICE_GPS_FIX_MAX_AGE_MS = 10_000
const GPS_FIX_MAX_AGE_MS = TELEMETRY_MAX_AGE_MS + DEVICE_GPS_FIX_MAX_AGE_MS

export function hasFreshGpsFix(fix, now = Date.now()) {
  if (fix?.gps_valid !== true) return false
  const latitude = Number(fix.latitude)
  const longitude = Number(fix.longitude)
  const recordedAt = Date.parse(fix.created_at)
  const gpsAge = fix.gps_age_ms == null ? 0 : Number(fix.gps_age_ms)
  const age = now - recordedAt + gpsAge

  return Number.isFinite(latitude) &&
    latitude >= -90 && latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 && longitude <= 180 &&
    Number.isFinite(recordedAt) &&
    Number.isFinite(gpsAge) && gpsAge >= 0 &&
    (fix.gps_age_ms == null || gpsAge < DEVICE_GPS_FIX_MAX_AGE_MS) &&
    age >= -5000 && age <= GPS_FIX_MAX_AGE_MS
}
