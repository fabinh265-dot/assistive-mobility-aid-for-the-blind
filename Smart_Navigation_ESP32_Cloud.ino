/*
  SMART NAVIGATION SYSTEM
  ESP32 + Supabase + NEO-6M GPS + HC-SR04 + LM386

  Hardware:
    NEO-6M TX -> ESP32 GPIO16
    NEO-6M RX <- ESP32 GPIO17
    HC-SR04 TRIG -> ESP32 GPIO5
    HC-SR04 ECHO -> ESP32 GPIO18
    LM386 audio input <- ESP32 DAC GPIO25

  Notes:
    - Obstacle threshold: 50 cm
    - LM386 produces audible warning tones
    - Wi-Fi/cloud failure does not disable obstacle detection
    - HC-SR04 ECHO is 5 V; use a resistor divider or level shifter
*/

#include <WiFi.h>
#include <TinyGPSPlus.h>
#include <HardwareSerial.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <driver/i2s.h>
#include <freertos/semphr.h>
#include <math.h>
#include <string.h>

// Replace these values before uploading.
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

String supabaseUrl = "https://YOUR_PROJECT_ID.supabase.co";
const char* VERCEL_INGEST_URL = "https://YOUR_VERCEL_DOMAIN/api/ingest";
const char* DEVICE_INGEST_TOKEN = "YOUR_LONG_RANDOM_DEVICE_TOKEN";

const char* DEVICE_ID = "ESP32-NAV-001";

#define GPS_RX_PIN 16
#define GPS_TX_PIN 17
#define TRIG_PIN 5
#define ECHO_PIN 18
#define AUDIO_PIN 25
#define GPS_BAUD 9600

#define OBSTACLE_THRESHOLD_CM 50.0f
#define TELEMETRY_INTERVAL_MS 2000
#define OBSTACLE_AUDIO_INTERVAL_MS 3000
#define GUIDANCE_POLL_INTERVAL_MS 5000
#define MANEUVER_ANNOUNCEMENT_RADIUS_M 25.0
#define MAX_GUIDANCE_STEPS 32
#define MAX_INSTRUCTION_LENGTH 255

const char* SUPABASE_ROOT_CA = R"PEM(-----BEGIN CERTIFICATE-----
MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD
VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG
A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw
WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz
IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi
AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi
QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR
HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW
BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D
9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8
p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD
-----END CERTIFICATE-----)PEM";

TinyGPSPlus gps;
HardwareSerial GPSSerial(1);
float distanceCM = -1.0f;
volatile bool obstacleDetected = false;
bool previousObstacleState = false;
bool supabaseReady = false;
bool audioReady = false;

unsigned long lastTelemetryTime = 0;
unsigned long lastObstacleAudioTime = 0;
unsigned long lastWiFiAttempt = 0;
unsigned long lastGuidancePollTime = 0;

struct GuidanceStep {
  char instruction[MAX_INSTRUCTION_LENGTH + 1];
  double latitude;
  double longitude;
};

struct GuidanceRoute {
  char id[37];
  GuidanceStep steps[MAX_GUIDANCE_STEPS];
  uint8_t stepCount;
  uint8_t currentStep;
  bool active;
};

GuidanceRoute guidanceRoute = {};
GuidanceRoute parsedGuidanceRoute = {};
SemaphoreHandle_t audioMutex = nullptr;
portMUX_TYPE gpsSnapshotMux = portMUX_INITIALIZER_UNLOCKED;
double latestLatitude = 0;
double latestLongitude = 0;
bool latestGpsValid = false;

bool initializeAudio() {
  i2s_config_t config = {};
  config.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX | I2S_MODE_DAC_BUILT_IN);
  config.sample_rate = 8000;
  config.bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT;
  config.channel_format = I2S_CHANNEL_FMT_ONLY_RIGHT;
  config.communication_format = I2S_COMM_FORMAT_STAND_MSB;
  config.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
  config.dma_buf_count = 8;
  config.dma_buf_len = 256;
  config.use_apll = false;
  config.tx_desc_auto_clear = true;
  config.fixed_mclk = 0;

  if (i2s_driver_install(I2S_NUM_0, &config, 0, nullptr) != ESP_OK) return false;
  if (i2s_set_pin(I2S_NUM_0, nullptr) != ESP_OK) return false;
  return i2s_set_dac_mode(I2S_DAC_CHANNEL_RIGHT_EN) == ESP_OK;
}

void playTone(unsigned long durationMs) {
  if (!audioReady || !audioMutex) return;

  const uint8_t waveform[8] = {
    128, 178, 199, 178,
    128, 78, 57, 78
  };

  uint16_t samples[256];
  unsigned long remainingSamples = durationMs * 8;
  unsigned long sampleIndex = 0;
  xSemaphoreTake(audioMutex, portMAX_DELAY);
  i2s_zero_dma_buffer(I2S_NUM_0);

  while (remainingSamples > 0) {
    size_t count = remainingSamples < 256 ? remainingSamples : 256;
    for (size_t i = 0; i < count; i++) {
      samples[i] = (uint16_t)waveform[(sampleIndex + i) % 8] << 8;
    }

    size_t written = 0;
    if (i2s_write(I2S_NUM_0, samples, count * sizeof(uint16_t), &written, portMAX_DELAY) != ESP_OK) break;
    sampleIndex += count;
    remainingSamples -= count;
  }

  xSemaphoreGive(audioMutex);
}

void playObstacleWarning() {
  playTone(150);
  delay(100);
  playTone(150);
}

float readDistance() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(3);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 25000UL);
  if (duration == 0) return -1.0f;

  return duration * 0.0343f / 2.0f;
}

void readGPS() {
  while (GPSSerial.available() > 0) {
    gps.encode(GPSSerial.read());
  }
}

bool isGPSValid() {
  return gps.location.isValid() && gps.location.age() < 10000;
}

void updateGpsSnapshot() {
  bool valid = isGPSValid();
  portENTER_CRITICAL(&gpsSnapshotMux);
  latestGpsValid = valid;
  if (valid) {
    latestLatitude = gps.location.lat();
    latestLongitude = gps.location.lng();
  }
  portEXIT_CRITICAL(&gpsSnapshotMux);
}

String functionsUrl(const char* functionName) {
  String base = supabaseUrl;
  while (base.endsWith("/")) base.remove(base.length() - 1);
  return base + "/functions/v1/" + functionName;
}

void addDeviceAuth(HTTPClient& http) {
  http.addHeader("x-device-token", DEVICE_INGEST_TOKEN);
}

bool readHttpBytes(HTTPClient& http, uint8_t* output, size_t length) {
  Stream* stream = http.getStreamPtr();
  if (!stream) return false;

  size_t offset = 0;
  unsigned long startedAt = millis();
  while (offset < length && millis() - startedAt < 15000) {
    int available = stream->available();
    if (available > 0) {
      size_t count = (size_t)available;
      if (count > length - offset) count = length - offset;
      offset += stream->readBytes(output + offset, count);
    } else if (!http.connected()) {
      break;
    } else {
      delay(1);
    }
  }
  return offset == length;
}

uint16_t readLittleEndian16(const uint8_t* bytes) {
  return (uint16_t)bytes[0] | ((uint16_t)bytes[1] << 8);
}

uint32_t readLittleEndian32(const uint8_t* bytes) {
  return (uint32_t)bytes[0] |
    ((uint32_t)bytes[1] << 8) |
    ((uint32_t)bytes[2] << 16) |
    ((uint32_t)bytes[3] << 24);
}

constexpr uint8_t SPEECH_PLAYED = 0;
constexpr uint8_t SPEECH_INTERRUPTED = 1;
constexpr uint8_t SPEECH_FAILED = 2;

uint8_t requestAndPlaySpeech(const char* text) {
  if (!text || !text[0] || WiFi.status() != WL_CONNECTED) return SPEECH_FAILED;

  WiFiClientSecure secureClient;
  secureClient.setCACert(SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(secureClient, functionsUrl("dynamic-endpoint"))) return SPEECH_FAILED;
  http.setConnectTimeout(15000);
  http.setTimeout(30000);
  addDeviceAuth(http);
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<768> request;
  request["text"] = text;
  String requestBody;
  serializeJson(request, requestBody);
  int responseCode = http.POST(requestBody);
  if (responseCode != HTTP_CODE_OK) {
    Serial.print("TTS HTTP response: ");
    Serial.println(responseCode);
    http.end();
    return SPEECH_FAILED;
  }

  int contentLength = http.getSize();
  uint8_t header[44];
  if (contentLength < 44 || contentLength > 1_000_044 ||
      !readHttpBytes(http, header, sizeof(header)) ||
      memcmp(header, "RIFF", 4) != 0 ||
      memcmp(header + 8, "WAVE", 4) != 0 ||
      memcmp(header + 36, "data", 4) != 0 ||
      readLittleEndian16(header + 20) != 1 ||
      readLittleEndian16(header + 22) != 1 ||
      readLittleEndian32(header + 24) != 8000 ||
      readLittleEndian16(header + 34) != 16) {
    http.end();
    return SPEECH_FAILED;
  }

  uint32_t audioLength = readLittleEndian32(header + 40);
  if (audioLength == 0 || contentLength != (int)(44 + audioLength) || audioLength % 2 != 0) {
    http.end();
    return SPEECH_FAILED;
  }

  uint8_t pcm[1024];
  uint16_t dacSamples[512];
  uint32_t remaining = audioLength;
  while (remaining > 0) {
    if (obstacleDetected) {
      http.end();
      return SPEECH_INTERRUPTED;
    }

    size_t byteCount = remaining < sizeof(pcm) ? remaining : sizeof(pcm);
    if (!readHttpBytes(http, pcm, byteCount)) {
      http.end();
      return SPEECH_FAILED;
    }

    size_t sampleCount = byteCount / 2;
    for (size_t i = 0; i < sampleCount; i++) {
      int16_t sample = (int16_t)readLittleEndian16(pcm + i * 2);
      int32_t unsignedSample = ((int32_t)sample >> 8) + 128;
      if (unsignedSample < 0) unsignedSample = 0;
      if (unsignedSample > 255) unsignedSample = 255;
      dacSamples[i] = (uint16_t)unsignedSample << 8;
    }

    xSemaphoreTake(audioMutex, portMAX_DELAY);
    if (obstacleDetected) {
      i2s_zero_dma_buffer(I2S_NUM_0);
      xSemaphoreGive(audioMutex);
      http.end();
      return SPEECH_INTERRUPTED;
    }

    size_t written = 0;
    esp_err_t audioError = i2s_write(
      I2S_NUM_0,
      dacSamples,
      sampleCount * sizeof(uint16_t),
      &written,
      portMAX_DELAY
    );
    xSemaphoreGive(audioMutex);
    if (audioError != ESP_OK || written != sampleCount * sizeof(uint16_t)) {
      http.end();
      return SPEECH_FAILED;
    }
    remaining -= byteCount;
  }

  http.end();
  return SPEECH_PLAYED;
}

bool updateGuidanceStatus(const char* status, uint8_t currentStep) {
  WiFiClientSecure secureClient;
  secureClient.setCACert(SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(secureClient, functionsUrl("guidance"))) return false;
  http.setConnectTimeout(15000);
  http.setTimeout(15000);
  addDeviceAuth(http);
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<256> request;
  request["device_id"] = DEVICE_ID;
  request["id"] = guidanceRoute.id;
  request["status"] = status;
  request["current_step"] = currentStep;
  String requestBody;
  serializeJson(request, requestBody);
  int responseCode = http.POST(requestBody);
  http.end();
  return responseCode >= HTTP_CODE_OK && responseCode < 300;
}

bool fetchPendingGuidance() {
  WiFiClientSecure secureClient;
  secureClient.setCACert(SUPABASE_ROOT_CA);
  HTTPClient http;
  String url = functionsUrl("guidance") + "?device_id=" + DEVICE_ID;
  if (!http.begin(secureClient, url)) return false;
  http.setConnectTimeout(15000);
  http.setTimeout(15000);
  addDeviceAuth(http);

  int responseCode = http.GET();
  if (responseCode == HTTP_CODE_NO_CONTENT) {
    http.end();
    return false;
  }
  if (responseCode != HTTP_CODE_OK) {
    Serial.print("Guidance HTTP response: ");
    Serial.println(responseCode);
    http.end();
    return false;
  }

  String responseBody = http.getString();
  http.end();

  DynamicJsonDocument response(32768);
  DeserializationError parseError = deserializeJson(response, responseBody);
  if (parseError) {
    Serial.print("Could not parse route guidance: ");
    Serial.println(parseError.c_str());
    return false;
  }

  const char* routeId = response["id"] | "";
  JsonArray steps = response["steps"].as<JsonArray>();
  if (strlen(routeId) != 36 || steps.isNull() || steps.size() == 0 ||
      steps.size() > MAX_GUIDANCE_STEPS) {
    Serial.println("Received invalid route guidance.");
    return false;
  }

  parsedGuidanceRoute = {};
  strlcpy(parsedGuidanceRoute.id, routeId, sizeof(parsedGuidanceRoute.id));
  parsedGuidanceRoute.stepCount = (uint8_t)steps.size();
  parsedGuidanceRoute.currentStep = 0;
  parsedGuidanceRoute.active = true;

  uint8_t index = 0;
  for (JsonObject step : steps) {
    const char* instruction = step["instruction"] | "";
    JsonArray location = step["location"].as<JsonArray>();
    if (!instruction[0] || strlen(instruction) > MAX_INSTRUCTION_LENGTH ||
        location.isNull() || location.size() != 2) {
      Serial.println("Received an invalid route step.");
      return false;
    }

    double latitude = location[0].as<double>();
    double longitude = location[1].as<double>();
    if (!isfinite(latitude) || latitude < -90 || latitude > 90 ||
        !isfinite(longitude) || longitude < -180 || longitude > 180) {
      Serial.println("Route step contains invalid coordinates.");
      return false;
    }

    strlcpy(parsedGuidanceRoute.steps[index].instruction, instruction, sizeof(parsedGuidanceRoute.steps[index].instruction));
    parsedGuidanceRoute.steps[index].latitude = latitude;
    parsedGuidanceRoute.steps[index].longitude = longitude;
    index++;
  }

  guidanceRoute = parsedGuidanceRoute;
  Serial.print("Route received for: ");
  Serial.println(response["destination"] | "destination");
  return true;
}

double distanceBetweenMeters(double latitude1, double longitude1, double latitude2, double longitude2) {
  const double radians = 0.017453292519943295;
  double lat1 = latitude1 * radians;
  double lat2 = latitude2 * radians;
  double deltaLat = (latitude2 - latitude1) * radians;
  double deltaLon = (longitude2 - longitude1) * radians;
  double a = sin(deltaLat / 2) * sin(deltaLat / 2) +
    cos(lat1) * cos(lat2) * sin(deltaLon / 2) * sin(deltaLon / 2);
  return 6371000.0 * 2 * atan2(sqrt(a), sqrt(1 - a));
}

bool speakGuidanceStep(uint8_t index) {
  const GuidanceStep& step = guidanceRoute.steps[index];
  String speech = index == 0 ? "Start walking. " : "";
  speech += step.instruction;

  uint8_t result = requestAndPlaySpeech(speech.c_str());
  if (result == SPEECH_INTERRUPTED) return false;
  if (result == SPEECH_FAILED) {
    Serial.println("Could not synthesize or play route instruction.");
    updateGuidanceStatus("failed", guidannceRoute.currentStep);
    guidanceRoute.active = false;
    return false;
  }

  guidanceRoute.currentStep++;
  if (guidanceRoute.currentStep >= guidanceRoute.stepCount) {
    updateGuidanceStatus("completed", guidanceRoute.currentStep);
    guidanceRoute.active = false;
    Serial.println("Route guidance completed.");
  } else if (!updateGuidanceStatus("in_progress", guidanceRoute.currentStep)) {
    Serial.println("Could not update route progress.");
  }
  return true;
}

void guidanceTask(void*) {
  for (;;) {
    if (WiFi.status() == WL_CONNECTED && !obstacleDetected) {
      if (!guidanceRoute.active) {
        unsigned long now = millis();
        if (now - lastGuidancePollTime >= GUIDANCE_POLL_INTERVAL_MS) {
          lastGuidancePollTime = now;
          fetchPendingGuidance();
        }
      } else {
        uint8_t index = guidanceRoute.currentStep;
        if (index == 0) {
          speakGuidanceStep(index);
        } else {
          double latitude;
          double longitude;
          bool gpsValid;
          portENTER_CRITICAL(&gpsSnapshotMux);
          latitude = latestLatitude;
          longitude = latestLongitude;
          gpsValid = latestGpsValid;
          portEXIT_CRITICAL(&gpsSnapshotMux);

          if (gpsValid &&
              distanceBetweenMeters(
                latitude,
                longitude,
                guidanceRoute.steps[index].latitude,
                guidanceRoute.steps[index].longitude
              ) <= MANEUVER_ANNOUNCEMENT_RADIUS_M) {
            speakGuidanceStep(index);
          }
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(250));
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  unsigned long now = millis();
  if (now - lastWiFiAttempt < 10000) return;
  lastWiFiAttempt = now;

  Serial.println("Connecting to Wi-Fi...");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

bool connectSupabase() {
  if (WiFi.status() != WL_CONNECTED) {
    supabaseReady = false;
    return false;
  }

  supabaseReady = true;
  return supabaseReady;
}

bool insertRow(const char* table, const String& json) {
  if (!supabaseReady || WiFi.status() != WL_CONNECTED ||
      !table || strcmp(table, "navigation_telemetry") != 0 &&
      strcmp(table, "navigation_events") != 0) {
    return false;
  }

  WiFiClientSecure secureClient;
  secureClient.setCACert(SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(secureClient, VERCEL_INGEST_URL)) return false;
  http.setConnectTimeout(15000);
  http.setTimeout(15000);
  addDeviceAuth(http);
  http.addHeader("Content-Type", "application/json");

  int response = http.POST(json);
  String responseBody = http.getString();
  http.end();

  Serial.println(strcmp(table, "navigation_telemetry") == 0
    ? "Telemetry ingest"
    : "Event ingest");
  Serial.print("HTTP response: ");
  Serial.println(response);
  if (response < 200 || response >= 300) {
    Serial.println(responseBody);
  }
  return response >= 200 && response < 300;
}

void sendTelemetry() {
  bool gpsValid = isGPSValid();

  String json = "{";
  json += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  json += "\"gps_valid\":" + String(gpsValid ? "true" : "false") + ",";
  json += "\"latitude\":" + (gpsValid ? String(gps.location.lat(), 7) : String("null")) + ",";
  json += "\"longitude\":" + (gpsValid ? String(gps.location.lng(), 7) : String("null")) + ",";
  json += "\"satellites\":" + String(gps.satellites.isValid() ? gps.satellites.value() : 0) + ",";
  json += "\"gps_age_ms\":" + (gps.location.isValid() ? String(gps.location.age()) : String("null")) + ",";
  json += "\"distance_cm\":" + (distanceCM >= 0 ? String(distanceCM, 2) : String("null")) + ",";
  json += "\"obstacle_detected\":" + String(obstacleDetected ? "true" : "false") + ",";
  json += "\"player_ready\":" + String(audioReady ? "true" : "false") + ",";
  json += "\"speech_ready\":" + String(audioReady ? "true" : "false") + ",";
  json += "\"wifi_rssi\":" + String(WiFi.RSSI());
  json += "}";

  insertRow("navigation_telemetry", json);
}

void sendNavigationEvent(const char* eventType, const char* message) {
  bool gpsValid = isGPSValid();

  String json = "{";
  json += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  json += "\"event_type\":\"" + String(eventType) + "\",";
  json += "\"message\":\"" + String(message) + "\",";
  json += "\"distance_cm\":" + (distanceCM >= 0 ? String(distanceCM, 2) : String("null")) + ",";
  json += "\"latitude\":" + (gpsValid ? String(gps.location.lat(), 7) : String("null")) + ",";
  json += "\"longitude\":" + (gpsValid ? String(gps.location.lng(), 7) : String("null"));
  json += "}";

  insertRow("navigation_events", json);
}

void displayStatus() {
  Serial.println("\n========== SMART NAVIGATION ==========");
  Serial.print("Device: ");
  Serial.println(DEVICE_ID);
  Serial.print("GPS: ");
  Serial.println(isGPSValid() ? "VALID" : "SEARCHING");

  if (isGPSValid()) {
    Serial.print("Latitude: ");
    Serial.println(gps.location.lat(), 7);
    Serial.print("Longitude: ");
    Serial.println(gps.location.lng(), 7);
  }

  Serial.print("Satellites: ");
  Serial.println(gps.satellites.isValid() ? gps.satellites.value() : 0);
  Serial.print("Distance: ");
  if (distanceCM >= 0) {
    Serial.print(distanceCM, 1);
    Serial.println(" cm");
  } else {
    Serial.println("No echo");
  }
  Serial.print("Obstacle: ");
  Serial.println(obstacleDetected ? "DETECTED" : "CLEAR");
  Serial.print("Wi-Fi: ");
  Serial.println(WiFi.status() == WL_CONNECTED ? "CONNECTED" : "DISCONNECTED");
  Serial.print("Supabase: ");
  Serial.println(supabaseReady ? "READY" : "NOT READY");
  Serial.println(audioReady ? "Audio: ElevenLabs TTS and LM386 alerts" : "Audio: NOT READY");
  Serial.println("======================================");
}

void setup() {
  Serial.begin(115200);

  GPSSerial.setRxBufferSize(2048);
  GPSSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  digitalWrite(TRIG_PIN, LOW);

  audioMutex = xSemaphoreCreateMutex();
  audioReady = audioMutex && initializeAudio();
  if (!audioReady) {
    Serial.println("Audio initialization failed; route speech is unavailable.");
  }

  Serial.println();
  Serial.println("SMART NAVIGATION SYSTEM STARTING");
  Serial.println("ESP32 + GPS + HC-SR04 + LM386");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWiFiAttempt = millis();

  playTone(200);
  xTaskCreatePinnedToCore(guidanceTask, "guidance", 12288, nullptr, 1, nullptr, 0);
  Serial.println("System ready.");
}

void loop() {
  unsigned long now = millis();

  readGPS();
  updateGpsSnapshot();
  distanceCM = readDistance();
  obstacleDetected =
    distanceCM > 0 &&
    distanceCM <= OBSTACLE_THRESHOLD_CM;

  if (obstacleDetected != previousObstacleState) {
    if (obstacleDetected) {
      Serial.println("OBSTACLE DETECTED!");
      sendNavigationEvent(
        "obstacle_detected",
        "Obstacle detected within 50 cm"
      );
    } else {
      Serial.println("OBSTACLE CLEARED!");
      sendNavigationEvent(
        "obstacle_cleared",
        "Obstacle is no longer detected"
      );
    }
    previousObstacleState = obstacleDetected;
  }

  if (obstacleDetected &&
      now - lastObstacleAudioTime >= OBSTACLE_AUDIO_INTERVAL_MS) {
    playObstacleWarning();
    lastObstacleAudioTime = millis();
  }

  connectWiFi();

  if (WiFi.status() == WL_CONNECTED && !supabaseReady) {
    connectSupabase();
  }

  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryTime = now;
    sendTelemetry();
  }

  static unsigned long lastDisplayTime = 0;
  if (now - lastDisplayTime >= 1000) {
    displayStatus();
    lastDisplayTime = now;
  }

  delay(20);
}
