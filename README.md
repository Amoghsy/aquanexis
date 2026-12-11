# AquaNexis

IoT water quality monitoring system combining an ESP32 sensor node, ThingSpeak cloud telemetry, a FastAPI backend with Groq LLM classification (plus deterministic WHO/BIS and FAO fallbacks), and a web dashboard for drinking-water potability and crop irrigation advisory.

## Project Structure

```text
.
├── aquanexis.ino              # ESP32 firmware (TDS, Turbidity, pH -> ThingSpeak)
└── aquanexis/
    ├── main.py                # FastAPI backend & ThingSpeak/Groq integration
    ├── .env                   # Environment configuration (ignored by git)
    └── frontend/              # Web dashboards served at /app and /app/crops
        ├── index.html         # Live potability & history dashboard
        ├── app.js
        ├── crops.html         # Irrigation & crop recommendation dashboard
        ├── crops.js
        └── style.css
```

## System Design & Connection Diagram

### System Architecture

![AquaNexis System Design](./Aquanexis%20System%20Design%20Image.png)

### Hardware Connection Diagram

![AquaNexis Connection Diagram](./Aquanexis%20Connection%20diagram.png)

## Hardware & Firmware (`aquanexis.ino`)

- **Microcontroller:** ESP32 (12-bit ADC, `ADC_11db` attenuation)
- **Sensors:**
  - **TDS Sensor:** `GPIO 32` (3.3V direct)
  - **Turbidity Sensor:** `GPIO 34` (10k/10k voltage divider, 2.0x scaling)
  - **pH Sensor (PH-4502C):** `GPIO 35` (10k/10k voltage divider, 2.0x scaling)
  - **Temperature:** Fixed at `25.0 °C`
- **Cloud Telemetry:** Uploads readings every 16 seconds to ThingSpeak (`field1`: TDS ppm, `field2`: Turbidity NTU, `field3`: pH).

Before flashing `aquanexis.ino` with the Arduino IDE, update `WIFI_SSID`, `WIFI_PASSWORD`, and `apiKey` (ThingSpeak Write API Key) at the top of the sketch.

## Backend Setup (`aquanexis/main.py`)

### 1. Create and activate a virtual environment

```powershell
cd aquanexis
python -m venv venv
.\venv\Scripts\Activate.ps1
```

### 2. Install dependencies

```powershell
pip install fastapi uvicorn httpx openai python-dotenv pydantic
```

### 3. Configure environment variables

Create `aquanexis/.env`:

```env
THINGSPEAK_CHANNEL_ID=your_channel_id
THINGSPEAK_READ_API_KEY=your_read_api_key
GROQ_API_KEY=your_groq_api_key
USE_PH_SENSOR=false
```

> When `USE_PH_SENSOR` is `false` (or the reading is outside `1.0–13.5`), the backend uses a `7.0` neutral baseline for pH.

### 4. Run the server

```powershell
uvicorn main:app --reload
```

- **Potability Dashboard:** `http://127.0.0.1:8000/app`
- **Crop Advisor Dashboard:** `http://127.0.0.1:8000/app/crops`
- **API Docs (Swagger):** `http://127.0.0.1:8000/docs`

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Health check and active configuration |
| `GET` | `/api/potability/live` | Evaluate latest ThingSpeak reading against WHO/BIS (IS 10500) limits |
| `POST` | `/api/potability/predict` | Evaluate manual `tds_ppm`, `turbidity_ntu`, and `ph` values |
| `GET` | `/api/crops/live` | Irrigation grade and crop recommendations from latest ThingSpeak reading |
| `POST` | `/api/crops/predict` | Irrigation grade and crop recommendations from manual input |
| `GET` | `/api/history?results=20` | Recent ThingSpeak feed history (`1–100` entries) |
