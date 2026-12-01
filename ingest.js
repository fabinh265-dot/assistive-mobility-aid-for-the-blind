
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      error: "POST only"
    });
  }

  // 1. Authenticate device
  const incomingToken = req.headers["x-device-token"];
  const expectedToken = process.env.DEVICE_INGEST_TOKEN || process.env.DEVICE_TOKEN;

  if (!expectedToken || incomingToken !== expectedToken) {
    return res.status(401).json({
      success: false,
      error: "Invalid device token"
    });
  }

  // 2. Validate payload
  const data = req.body;

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return res.status(400).json({
      success: false,
      error: "Invalid JSON payload"
    });
  }

  // 3. Identify table from firmware payload
  const table = data.event_type
    ? "navigation_events"
    : "navigation_telemetry";

  // 4. Ensure required configuration exists
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({
      success: false,
      error: "Supabase configuration missing"
    });
  }

  // 5. Basic device ID validation
  if (!data.device_id || typeof data.device_id !== "string") {
    return res.status(400).json({
      success: false,
      error: "Missing device_id"
    });
  }

  // 6. Prevent unexpected fields and select appropriate table
  let payload;

  if (table === "navigation_telemetry") {
    payload = {
      device_id: data.device_id,
      gps_valid: data.gps_valid ?? false,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      satellites: data.satellites ?? 0,
      gps_age_ms: data.gps_age_ms ?? null,
      distance_cm: data.distance_cm ?? null,
      obstacle_detected: data.obstacle_detected ?? false,
      player_ready: data.player_ready ?? false,
      speech_ready: data.speech_ready ?? false,
      wifi_rssi: data.wifi_rssi ?? null
    };
  } else {
    if (
      typeof data.event_type !== "string" ||
      typeof data.message !== "string"
    ) {
      return res.status(400).json({
        success: false,
        error: "Invalid navigation event"
      });
    }

    payload = {
      device_id: data.device_id,
      event_type: data.event_type,
      message: data.message,
      distance_cm: data.distance_cm ?? null,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null
    };
  }

  // 7. Insert into Supabase
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/${table}`,
      {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=representation"
        },
        body: JSON.stringify(payload)
      }
    );

    const result = await response.text();

    if (!response.ok) {
      return res.status(response.status).json({
        success: false,
        table,
        error: "Supabase database insertion failed",
        details: result
      });
    }

    return res.status(200).json({
      success: true,
      table,
      message: "Device data successfully stored",
      data: result ? JSON.parse(result) : null
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
