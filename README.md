# Assistive Mobility Aid for the Blind

A smart navigation platform that combines an ESP32 wearable/navigation unit, ultrasonic obstacle detection, GPS positioning, spoken walking instructions, and a secure cloud dashboard.

The system uses an ESP32 with a NEO-6M GPS module and HC-SR04 ultrasonic sensor to detect nearby obstacles and report live telemetry. It retrieves walking routes and ElevenLabs-generated audio guidance through Supabase, while a React dashboard provides monitoring, destination planning, route status, and device management.

> **Safety notice:** This project is a prototype and must not replace a white cane, guide dog, human guide, or another established mobility aid. Test only under close supervision in a controlled environment.

## Features

- Live GPS position and satellite reporting
- HC-SR04 obstacle detection with a 50 cm alert threshold
- Audible local warning tones through ESP32 GPIO25 and an LM386 amplifier
- ElevenLabs text-to-speech walking instructions
- Walking route calculation from an OpenStreetMap location and destination
- Supabase authentication, telemetry, events, device registry, and real-time updates
- React dashboard with overview, live map, obstacle history, event history, and device views
- Web Speech API support for voice destination entry
- Firmware polling for up to 32 route steps
- Local obstacle detection without cloud connectivity

## System Overview

```text
React + Vite Dashboard
        |
        | Supabase Auth / Database / Edge Functions
        v
Supabase Cloud  <---->  ESP32 Navigation Unit
                               |
                               +-- NEO-6M GPS
                               +-- HC-SR04 ultrasonic sensor
                               +-- LM386 / GPIO25 audio output
```

The dashboard signs users into Supabase Auth, displays live GPS and obstacle telemetry, shows routes on a Leaflet/OpenStreetMap map, and queues voice instructions for an ESP32 device.

The firmware reads GPS and ultrasonic sensor data, sends telemetry and events to the cloud, continues detecting obstacles without Wi-Fi, interrupts spoken guidance for nearby obstacles, and announces route maneuvers as it approaches each route step.

## Hardware

| Component | Purpose |
|---|---|
| ESP32 | Main controller, Wi-Fi, telemetry, and audio output |
| NEO-6M GPS | Latitude, longitude, and satellite information |
| HC-SR04 | Obstacle distance measurements |
| LM386 amplifier | Amplifies the ESP32 audio signal |
| Speaker | Obstacle warnings and spoken route guidance |

### ESP32 Wiring

| Module | Module pin | ESP32 pin |
|---|---|---|
| NEO-6M GPS | TX | GPIO16 (RX) |
| NEO-6M GPS | RX | GPIO17 (TX) |
| HC-SR04 | TRIG | GPIO5 |
| HC-SR04 | ECHO | GPIO18 |
| LM386 | Audio input | GPIO25 (DAC) |

> The HC-SR04 ECHO output is 5 V. Use a resistor voltage divider or level shifter before connecting it to ESP32 GPIO18.

## Software Stack

- React and Vite
- JavaScript/JSX
- Supabase JS SDK
- React Leaflet and Leaflet
- Recharts
- Lucide React
- OpenStreetMap/Nominatim
- Arduino framework for ESP32
- TinyGPSPlus and ArduinoJson

## Repository Structure

```text
.
├── App.jsx                              # Main React dashboard
├── main.jsx                             # React entry point
├── index.html                           # Vite HTML entry point
├── styles.css                           # Dashboard styles
├── supabase.js                          # Supabase client configuration
├── gps.js                               # GPS validation utilities
├── gps.test.js                          # GPS utility tests
├── ingest.js                            # Telemetry ingestion logic
├── index.cjs                            # CommonJS entry/support module
├── Smart_Navigation_ESP32_Cloud.ino     # ESP32 firmware
├── package-lock.json                    # npm dependency lockfile
├── app-shot.png                         # Dashboard screenshot
├── .env                                 # Local environment variables
└── vercel.json                          # Vercel deployment configuration
```

## Prerequisites

- Node.js 18 or newer
- npm
- A Supabase project
- An ESP32 development board
- Arduino IDE or Arduino CLI with ESP32 board support
- ElevenLabs and Supabase Edge Function configuration
- A Vercel deployment for ingest/routing endpoints, if using cloud ingestion

## Dashboard Setup

1. Clone the repository:

```bash
git clone https://github.com/fabinh265-dot/assistive-mobility-aid-for-the-blind.git
cd assistive-mobility-aid-for-the-blind
```

2. Install dependencies:

```bash
npm install
```

3. Create or update `.env`:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_OR_PUBLISHABLE_KEY
```

4. Start the development server:

```bash
npm run dev
```

5. Open the local URL shown by Vite.

### Supabase Requirements

The dashboard and firmware expect these resources:

- `navigation_telemetry` — GPS, obstacle, and hardware telemetry
- `navigation_events` — obstacle and device events
- `navigation_devices` — registered ESP32 devices
- `navigation_guidance_routes` — queued route instructions and progress
- `enqueue_navigation_guidance` — RPC for adding a route

The application invokes these Supabase Edge Functions:

- `walking-route` — calculates a walking route
- `dynamic-endpoint` — generates ElevenLabs speech audio
- `guidance` — reads and updates route guidance

Configure Row Level Security to allow only authenticated users and devices that need access. Restrict access to the smallest set of users and roles required.

## ESP32 Firmware Setup

1. Open `Smart_Navigation_ESP32_Cloud.ino` in Arduino IDE.
2. Install TinyGPSPlus and ArduinoJson.
3. Select an ESP32 board in **Tools > Board**.
4. Update the placeholder values:

```cpp
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

String supabaseUrl = "https://YOUR_PROJECT_ID.supabase.co";
const char* VERCEL_INGEST_URL = "https://YOUR_VERCEL_DOMAIN/api/ingest";
const char* DEVICE_INGEST_TOKEN = "YOUR_LONG_RANDOM_DEVICE_TOKEN";

const char* DEVICE_ID = "ESP32-NAV-001";
```

5. Select the correct serial port and upload the sketch.
6. Open the Serial Monitor at `115200` baud.
7. Wait for Wi-Fi and GPS status messages.

## Cloud and API Security

Do not commit real credentials, Supabase service-role keys, private API keys, or device ingest tokens.

- Use `VITE_SUPABASE_ANON_KEY` or a publishable key in the browser.
- Never expose a Supabase service-role key in React code or firmware.
- Keep ElevenLabs credentials in server-side Edge Functions.
- Keep device ingestion protected by a separate random device token.
- Use HTTPS for firmware endpoints.
- Configure Supabase policies and function authentication before deployment.

## Running a Production Build

```bash
npm run build
```

Deploy the generated `dist` directory with Vite-compatible hosting. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as environment variables in the hosting provider.

## Testing

Run the GPS tests with:

```bash
node --test gps.test.js
```

Test the dashboard with a configured Supabase project and test the firmware with a stable Wi-Fi connection, an outdoor GPS environment, a safe obstacle test area, and supervised speaker/LM386 setup.

## Deployment Notes

- Enable Supabase Realtime for relevant tables if live dashboard updates are required.
- The ESP32 polls guidance every five seconds and telemetry every two seconds.
- The route system supports up to 32 guidance steps.
- The firmware requests English instruction strings for ElevenLabs synthesis.
- Map tiles and geocoding rely on external OpenStreetMap services and may be subject to their usage policies.

## Contributing

1. Fork the repository.
2. Create a feature branch.
3. Make focused changes.
4. Test dashboard and firmware behavior where applicable.
5. Open a pull request with setup instructions and safety considerations.

## License

`LICENSE.md` contains third-party Vite license notices. Review it before redistribution. The repository does not include a separate project-wide license, so rights to the original project code should be clarified before commercial or public reuse.

## Disclaimer

No visual, GPS, ultrasonic, network, or speech-based system can guarantee obstacle-free or accurate navigation. This project is for research and educational use and requires appropriate testing, accessibility review, and supervised real-world validation.