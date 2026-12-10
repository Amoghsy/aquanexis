// ============================================================================
// AquaNexis Water Quality Monitoring System (Direct ESP32 ADC + Cloud Mode)
// Sensors:
//   - TDS Sensor       -> GPIO 32 (D32) | 3.3V Direct (1.0x)
//   - Turbidity Sensor -> GPIO 34 (D34) | 10k/10k Voltage Divider (2.0x)
//   - pH Sensor        -> GPIO 35 (D35) | 10k/10k Voltage Divider (2.0x)
//   - Temperature      -> Fixed at 25.0 C (DS18B20 omitted)
// Cloud:
//   - ThingSpeak HTTP POST Telemetry (Field 1: TDS, Field 2: Turbidity, Field 3: pH)
// ============================================================================

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// Wi-Fi & ThingSpeak Cloud Credentials (UPDATE THESE 3 LINES)
const char* WIFI_SSID     = "1dt24cs020";
const char* WIFI_PASSWORD = "1dt24cs020";
String apiKey             = "HZ7D011VTKCRVWXN";
const char* serverUrl     = "http://api.thingspeak.com/update";

#define TDS_PIN       32
#define TURBIDITY_PIN 34
#define PH_PIN        35

// ESP32 ADC Reference & Resolution
const float VREF = 3.3;
const float ADC_MAX = 4095.0;
const int NUM_SAMPLES = 30; // Oversampling to stabilize ESP32 ADC readings

// Calibration Constants (Adjust after testing with buffer/reference solutions)
const float FIXED_TEMP = 25.0;  // Default room temperature in Celsius
float phNeutralVoltage = 2.50;  // Expected PH-4502C voltage at pH 7.0 (adjust via potentiometer or here)
float phSlope = -5.70;          // Standard pH slope (~ -5.70 pH units per volt)

// Helper function: Reads averaged voltage at the ESP32 GPIO pin
float readAveragedPinVoltage(int pin) {
  long sum = 0;
  for (int i = 0; i < NUM_SAMPLES; i++) {
    sum += analogRead(pin);
    delay(5);
  }
  float avgRaw = (float)sum / NUM_SAMPLES;
  return (avgRaw / ADC_MAX) * VREF;
}

// Helper function: Connects or reconnects to 2.4 GHz Wi-Fi
void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  Serial.print("Connecting to Wi-Fi");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("\nWi-Fi Connected | IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWi-Fi Connection Failed (Check 2.4GHz SSID/Password)");
  }
}

void setup() {
  Serial.begin(115200);
  delay(1000);

  // Set 12-bit resolution and 11dB attenuation (0 - 3.3V full range)
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  pinMode(TDS_PIN, INPUT);
  pinMode(TURBIDITY_PIN, INPUT);
  pinMode(PH_PIN, INPUT);

  Serial.println("==========================================");
  Serial.println("   AquaNexis Cloud Telemetry Ready        ");
  Serial.println("==========================================");

  connectWiFi();
}

void loop() {
  // Keep Wi-Fi connection alive
  connectWiFi();

  // 1. Read TDS Sensor (D32 - Direct 3.3V, no voltage divider)
  float tdsVoltage = readAveragedPinVoltage(TDS_PIN);
  float tempCoeff = 1.0 + 0.02 * (FIXED_TEMP - 25.0);
  float compensatedVoltage = tdsVoltage / tempCoeff;
  float tdsValue = (133.42 * pow(compensatedVoltage, 3)
                  - 255.86 * pow(compensatedVoltage, 2)
                  + 857.39 * compensatedVoltage) * 0.5;
  if (tdsValue < 0) tdsValue = 0;

  // 2. Read Turbidity Sensor (D34 - 10k/10k divider -> multiply by 2.0)
  float turbPinVoltage = readAveragedPinVoltage(TURBIDITY_PIN);
  float turbActualVoltage = turbPinVoltage * 2.0; // Recover original 0-5V sensor output
  float ntuValue = 0.0;
  if (turbActualVoltage < 2.5) {
    ntuValue = 3000.0; // Very murky / max NTU clamp
  } else if (turbActualVoltage > 4.2) {
    ntuValue = 0.0;    // Clear water baseline
  } else {
    ntuValue = -1120.4 * sq(turbActualVoltage) + 5742.3 * turbActualVoltage - 4352.9;
  }

  // 3. Read pH Sensor (D35 - 10k/10k divider -> multiply by 2.0, clamped to 0-14)
  float phPinVoltage = readAveragedPinVoltage(PH_PIN);
  float phActualVoltage = phPinVoltage * 2.0; // Recover original 0-5V PH-4502C output
  float phValue = constrain(7.0 + ((phActualVoltage - phNeutralVoltage) * phSlope), 0.0, 14.0);

  // Print clean diagnostic output to Serial Monitor
  Serial.println("------------------------------------------");
  Serial.printf("TDS       | Pin V: %.3f V | Value: %.1f ppm\n", tdsVoltage, tdsValue);
  Serial.printf("Turbidity | Pin V: %.3f V | Actual: %.3f V | Turbidity: %.1f NTU\n",
                turbPinVoltage, turbActualVoltage, ntuValue);
  Serial.printf("pH        | Pin V: %.3f V | Actual: %.3f V | pH: %.2f\n",
                phPinVoltage, phActualVoltage, phValue);

  // 4. Upload Readings to ThingSpeak Cloud (HTTPS GET with 15s timeout)
  if (WiFi.status() == WL_CONNECTED) {
    WiFiClientSecure client;
    client.setInsecure(); // Skip root CA cert check for ThingSpeak HTTPS

    HTTPClient http;
    http.setTimeout(15000); // Increase timeout from 5s to 15s for mobile hotspots

    String url = "https://api.thingspeak.com/update?api_key=" + apiKey
               + "&field1=" + String(tdsValue, 1)
               + "&field2=" + String(ntuValue, 1)
               + "&field3=" + String(phValue, 2);

    if (http.begin(client, url)) {
      int httpResponseCode = http.GET();

      if (httpResponseCode == 200) {
        String entryId = http.getString();
        if (entryId == "0") {
          Serial.println("Cloud     | Rejected (Entry ID 0 - Check Write API Key or 15s rate limit)");
        } else {
          Serial.println("Cloud     | Upload OK (ThingSpeak Entry ID: " + entryId + ")");
        }
      } else {
        Serial.printf("Cloud     | Upload Failed (HTTP Code: %d - %s)\n", httpResponseCode, http.errorToString(httpResponseCode).c_str());
      }
      http.end();
    } else {
      Serial.println("Cloud     | Unable to connect to api.thingspeak.com");
    }
  } else {
    Serial.println("Cloud     | Skipped (Wi-Fi disconnected)");
  }
  // ThingSpeak free tier requires >= 15 seconds between updates
  delay(16000);
}