import json
import logging
import os
import re
from datetime import datetime, timezone
from typing import Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from openai import OpenAI
from pydantic import BaseModel, Field

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("aquanexis")

load_dotenv()

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
CHANNEL_ID = os.getenv("THINGSPEAK_CHANNEL_ID", "")
READ_API_KEY = os.getenv("THINGSPEAK_READ_API_KEY", "")
USE_PH_SENSOR = os.getenv("USE_PH_SENSOR", "false").lower() == "true"

GROQ_MODEL = "openai/gpt-oss-20b"

app = FastAPI(
    title="AquaNexis Water Potability API",
    description="Fetches ESP32 sensor telemetry from ThingSpeak and classifies drinking water safety via Groq.",
    version="1.2.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

groq_client = (
    OpenAI(base_url="https://api.groq.com/openai/v1", api_key=GROQ_API_KEY)
    if GROQ_API_KEY
    else None
)


class SensorInput(BaseModel):
    tds_ppm: float = Field(..., ge=0, description="Total Dissolved Solids in ppm")
    turbidity_ntu: float = Field(..., ge=0, description="Turbidity in NTU")
    ph: Optional[float] = Field(default=7.0, description="pH value (0-14)")


class PotabilityResponse(BaseModel):
    tds_ppm: float
    turbidity_ntu: float
    ph: float
    ph_source: str
    suitable_to_drink: bool
    status: str
    reason: str
    inference_source: str
    recorded_at: Optional[str] = None
    esp32_online: bool = False
    seconds_since_last_seen: Optional[int] = None
    debug_error: Optional[str] = None


class CropRecommendation(BaseModel):
    name: str
    category: str
    tolerance_note: str
    irrigation_tip: str


class CropAdvisorResponse(BaseModel):
    tds_ppm: float
    ec_dsm: float
    turbidity_ntu: float
    ph: float
    ph_source: str
    irrigation_grade: str
    summary: str
    recommended_crops: list[CropRecommendation]
    crops_to_avoid: list[str]
    emitter_advisory: Optional[str] = None
    inference_source: str
    recorded_at: Optional[str] = None
    esp32_online: bool = False
    seconds_since_last_seen: Optional[int] = None
    debug_error: Optional[str] = None


def parse_llm_json(raw_text: str) -> dict:
    cleaned = re.sub(r"```(?:json)?|```", "", raw_text).strip()
    match = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if not match:
        raise ValueError(f"Unparseable model response: {raw_text}")
    return json.loads(match.group(0))


def evaluate_potability(tds: float, turbidity: float, ph: float) -> dict:
    is_dry_air = tds == 0 and turbidity == 0

    reasons = []
    if is_dry_air:
        reasons.append(
            "TDS (0.0 ppm) and turbidity (0.0 NTU) are both zero, indicating the probes may currently be in open air rather than submerged in water"
        )
    if tds > 500:
        reasons.append(f"TDS ({tds:.1f} ppm) exceeds the 500 ppm limit")
    if turbidity > 5.0:
        reasons.append(f"Turbidity ({turbidity:.1f} NTU) exceeds the 5.0 NTU limit")
    if not (6.5 <= ph <= 8.5):
        reasons.append(f"pH ({ph:.2f}) is outside the safe 6.5–8.5 range")

    rule_suitable = len(reasons) == 0
    rule_status = "POTABLE" if rule_suitable else "NOT POTABLE"
    if is_dry_air:
        rule_reason = (
            "TDS (0.0 ppm) and turbidity (0.0 NTU) are both zero; the probes may currently be in open air rather than submerged in water."
        )
    elif rule_suitable:
        rule_reason = (
            f"TDS ({tds:.1f} ppm), turbidity ({turbidity:.1f} NTU), and pH ({ph:.2f}) are all within WHO/BIS drinking water limits."
        )
    else:
        rule_reason = "Water is unsafe because " + " and ".join(reasons) + "."

    if not GROQ_API_KEY or groq_client is None:
        logger.error("GROQ_API_KEY is missing; falling back to WHO/BIS rules.")
        return {
            "suitable_to_drink": rule_suitable,
            "status": rule_status,
            "reason": rule_reason,
            "inference_source": "who_bis_fallback",
            "debug_error": "GROQ_API_KEY is missing in environment",
        }

    dry_air_note = (
        "\nNote: Both TDS and Turbidity are 0.0, which indicates the probes may currently be in open air rather than submerged in water. "
        "Mark suitable_to_drink as false, status as \"NOT POTABLE\", and mention in the reason that the probes may be in open air rather than submerged in water."
        if is_dry_air
        else ""
    )

    prompt = f"""You are a water quality safety classifier using WHO and BIS (IS 10500) drinking water limits:
- TDS: acceptable <= 500 ppm
- Turbidity: acceptable <= 5.0 NTU
- pH: acceptable 6.5 to 8.5

Live Sensor Readings:
- TDS: {tds:.1f} ppm
- Turbidity: {turbidity:.1f} NTU
- pH: {ph:.2f}{dry_air_note}

Return ONLY valid JSON with exact keys:
{{"suitable_to_drink": true or false, "status": "POTABLE" or "NOT POTABLE", "reason": "one concise sentence explaining why"}}"""

    try:
        completion = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[{"role": "user", "content": prompt}],
            max_tokens=250,
            temperature=0.1,
            response_format={"type": "json_object"},
        )
        raw_output = completion.choices[0].message.content or ""
        print(f"[Groq Raw Output] {raw_output}")
        logger.info("Groq raw output: %s", raw_output)
        result = parse_llm_json(raw_output)
        return {
            "suitable_to_drink": bool(result["suitable_to_drink"]),
            "status": str(result["status"]).upper(),
            "reason": str(result["reason"]),
            "inference_source": f"groq:{GROQ_MODEL}",
        }
    except Exception as exc:
        error_msg = f"{type(exc).__name__}: {exc}"
        print(f"[Groq Inference Error] {error_msg}")
        logger.error("Groq inference failed, falling back to WHO/BIS rules: %s", error_msg)
        return {
            "suitable_to_drink": rule_suitable,
            "status": rule_status,
            "reason": rule_reason,
            "inference_source": "who_bis_fallback",
            "debug_error": error_msg,
        }


async def fetch_latest_thingspeak() -> dict:
    if not CHANNEL_ID:
        raise HTTPException(status_code=500, detail="THINGSPEAK_CHANNEL_ID is missing in .env")

    url = f"https://api.thingspeak.com/channels/{CHANNEL_ID}/feeds/last.json"
    params = {"api_key": READ_API_KEY} if READ_API_KEY else {}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(url, params=params)
        if resp.status_code != 200:
            raise HTTPException(status_code=502, detail=f"ThingSpeak error: HTTP {resp.status_code}")
        data = resp.json()

    if not data or data.get("field1") is None:
        raise HTTPException(status_code=404, detail="No sensor entries found in ThingSpeak channel yet")

    return data


ONLINE_THRESHOLD_SECONDS = 45  # ESP32 uploads every 16s; allow ~2 missed cycles before marking offline


def check_esp32_status(created_at_iso: Optional[str]) -> dict:
    if not created_at_iso:
        return {"esp32_online": False, "seconds_since_last_seen": None}

    try:
        last_seen = datetime.fromisoformat(created_at_iso.replace("Z", "+00:00"))
    except ValueError:
        return {"esp32_online": False, "seconds_since_last_seen": None}

    now_utc = datetime.now(timezone.utc)
    age_seconds = max(0, int((now_utc - last_seen).total_seconds()))

    return {
        "esp32_online": age_seconds <= ONLINE_THRESHOLD_SECONDS,
        "seconds_since_last_seen": age_seconds,
    }


def extract_live_sensors(feed: dict) -> tuple[float, float, float, str]:
    tds = float(feed["field1"])
    turbidity = float(feed["field2"])
    raw_ph = float(feed["field3"]) if feed.get("field3") is not None else 7.0
    if USE_PH_SENSOR and 1.0 <= raw_ph <= 13.5:
        return tds, turbidity, raw_ph, "sensor"
    return tds, turbidity, 7.0, "default_neutral_baseline"


def evaluate_crops(tds: float, turbidity: float, ph: float) -> dict:
    ec_dsm = round(tds / 640.0, 2)
    is_dry_air = tds == 0 and turbidity == 0
    high_turbidity = turbidity > 20.0

    emitter_advisory = (
        f"High turbidity ({turbidity:.1f} NTU > 20 NTU) can clog drip-irrigation emitters; use sand/disc filtration or switch to furrow/flood irrigation."
        if high_turbidity
        else None
    )

    # Deterministic FAO irrigation water quality fallback
    if is_dry_air:
        fallback_grade = "UNSUITABLE"
        fallback_summary = (
            "TDS (0.0 ppm) and turbidity (0.0 NTU) are both zero; the probes appear to be in open air rather than submerged in irrigation water."
        )
        fallback_crops = []
        fallback_avoid = []
    elif tds > 3000 or ph < 5.0 or ph > 9.0:
        fallback_grade = "UNSUITABLE"
        fallback_summary = (
            f"Water is unsuitable for most irrigation (EC {ec_dsm:.2f} dS/m, pH {ph:.2f}) due to severe salinity or extreme pH."
        )
        fallback_crops = [
            {"name": "Date Palm", "category": "Fruit", "tolerance_note": "Survives high salinity when drainage is managed.", "irrigation_tip": "Use basin irrigation with periodic leaching."},
            {"name": "Barley", "category": "Cereal", "tolerance_note": "Highest salt tolerance among major cereals.", "irrigation_tip": "Apply extra leaching fraction to prevent root-zone salt buildup."},
        ]
        fallback_avoid = ["Strawberry", "French Beans", "Onion"]
    elif tds < 450:
        fallback_grade = "MODERATE" if (high_turbidity or not (6.0 <= ph <= 8.5)) else "EXCELLENT"
        fallback_summary = (
            f"Low salinity (EC {ec_dsm:.2f} dS/m, TDS {tds:.1f} ppm) and pH {ph:.2f} are safe for nearly all crops."
        )
        fallback_crops = [
            {"name": "Ragi (Finger Millet)", "category": "Cereal", "tolerance_note": "Thrives in low-salinity neutral water common in Karnataka.", "irrigation_tip": "Light supplemental irrigation during flowering and grain filling."},
            {"name": "Tomato", "category": "Vegetable", "tolerance_note": "Produces high yields with EC < 0.7 dS/m.", "irrigation_tip": "Drip irrigation at root zone minimizes foliar disease."},
            {"name": "French Beans", "category": "Vegetable", "tolerance_note": "Salt-sensitive legume well-suited to low TDS.", "irrigation_tip": "Keep soil evenly moist without waterlogging."},
            {"name": "Banana", "category": "Fruit", "tolerance_note": "Performs best with fresh, low-salinity water.", "irrigation_tip": "Frequent drip or basin irrigation with mulching."},
            {"name": "Spinach (Palak)", "category": "Vegetable", "tolerance_note": "Grows rapidly in neutral, low-TDS irrigation.", "irrigation_tip": "Shallow frequent watering works best."},
        ]
        fallback_avoid = ["Halophytes (no major crop restrictions at this salinity)"] if not high_turbidity else ["Micro-sprinkler Leafy Greens (without filtration)"]
    elif tds <= 1500:
        fallback_grade = "MODERATE"
        fallback_summary = (
            f"Moderate salinity (EC {ec_dsm:.2f} dS/m, TDS {tds:.1f} ppm) suits moderately salt-tolerant crops."
        )
        fallback_crops = [
            {"name": "Tomato", "category": "Vegetable", "tolerance_note": "Moderately tolerant up to EC ~2.5 dS/m.", "irrigation_tip": "Use drip irrigation to avoid leaf salt burn."},
            {"name": "Bell Pepper (Capsicum)", "category": "Vegetable", "tolerance_note": "Handles moderate salinity with steady moisture.", "irrigation_tip": "Maintain uniform root-zone moisture with mulching."},
            {"name": "Maize", "category": "Cereal", "tolerance_note": "Performs reliably in moderate EC 0.7–2.3 dS/m.", "irrigation_tip": "Ensure good field drainage to flush excess salts."},
            {"name": "Wheat", "category": "Cereal", "tolerance_note": "Moderately tolerant cereal crop.", "irrigation_tip": "Irrigate at crown root initiation and flowering stages."},
            {"name": "Sunflower", "category": "Cash Crop", "tolerance_note": "Adapts well to moderate borewell salinity.", "irrigation_tip": "Furrow or drip irrigation with periodic leaching."},
        ]
        fallback_avoid = ["Strawberry", "French Beans", "Carrot"]
    else:
        fallback_grade = "RESTRICTED"
        fallback_summary = (
            f"High salinity (EC {ec_dsm:.2f} dS/m, TDS {tds:.1f} ppm) restricts irrigation to salt-tolerant crops with drainage."
        )
        fallback_crops = [
            {"name": "Barley", "category": "Cereal", "tolerance_note": "Tolerates high salinity better than wheat or maize.", "irrigation_tip": "Apply 15–20% extra leaching water if soil drains well."},
            {"name": "Cotton", "category": "Cash Crop", "tolerance_note": "Deep-rooted and strongly salt-tolerant.", "irrigation_tip": "Avoid foliar sprinkler contact; use furrow or drip."},
            {"name": "Sugar Beet", "category": "Cash Crop", "tolerance_note": "High EC tolerance once established.", "irrigation_tip": "Use fresher water during germination if available."},
            {"name": "Date Palm", "category": "Fruit", "tolerance_note": "Thrives in high-TDS arid irrigation.", "irrigation_tip": "Deep basin irrigation with sandy/well-drained soil."},
            {"name": "Spinach (Palak)", "category": "Vegetable", "tolerance_note": "Moderately tolerant leafy green.", "irrigation_tip": "Irrigate in early morning to limit salt concentration."},
        ]
        fallback_avoid = ["French Beans", "Strawberry", "Onion"]

    if not GROQ_API_KEY or groq_client is None:
        logger.error("GROQ_API_KEY is missing; falling back to FAO irrigation rules.")
        return {
            "ec_dsm": ec_dsm,
            "irrigation_grade": fallback_grade,
            "summary": fallback_summary,
            "recommended_crops": fallback_crops,
            "crops_to_avoid": fallback_avoid,
            "emitter_advisory": emitter_advisory,
            "inference_source": "fao_rules_fallback",
            "debug_error": "GROQ_API_KEY is missing in environment",
        }

    dry_air_note = (
        "\nIMPORTANT: Both TDS and Turbidity are 0.0, which indicates the probes may be in open dry air rather than submerged in water. "
        "Set irrigation_grade to \"UNSUITABLE\", explain in summary that probes appear to be in dry air, set recommended_crops to [], and crops_to_avoid to []."
        if is_dry_air
        else ""
    )

    prompt = f"""You are an agricultural irrigation water specialist using FAO salinity and pH guidelines:
- EC (dS/m) ≈ TDS (ppm) / 640
- Low salinity (TDS < 450 ppm / EC < 0.7 dS/m): EXCELLENT for almost all crops (sensitive vegetables, fruits, pulses, leafy greens)
- Moderate salinity (TDS 450–1500 ppm / EC 0.7–2.3 dS/m): MODERATE, suitable for moderately tolerant crops (tomato, bell pepper, maize, wheat, cabbage, sunflower)
- High salinity (TDS > 1500 ppm / EC > 2.3 dS/m): RESTRICTED to salt-tolerant crops (barley, cotton, sugar beet, date palm, spinach)
- Extreme salinity (TDS > 3000 ppm) or extreme pH (< 5.0 or > 9.0): UNSUITABLE
- High turbidity (> 20 NTU): warn about drip-irrigation emitter clogging and recommend filtration or flood/furrow irrigation

Live Irrigation Water Readings:
- TDS: {tds:.1f} ppm (EC: {ec_dsm:.2f} dS/m)
- Turbidity: {turbidity:.1f} NTU
- pH: {ph:.2f}{dry_air_note}

Return ONLY valid JSON with exact keys:
{{
  "irrigation_grade": "EXCELLENT" or "MODERATE" or "RESTRICTED" or "UNSUITABLE",
  "summary": "one concise agronomic sentence explaining irrigation suitability",
  "recommended_crops": [
    {{"name": "Crop Name", "category": "Vegetable or Cereal or Cash Crop or Fruit", "tolerance_note": "brief reason it suits this TDS/pH", "irrigation_tip": "practical irrigation/filtration advice"}}
  ],
  "crops_to_avoid": ["Sensitive Crop 1", "Sensitive Crop 2"],
  "emitter_advisory": null or "short warning if turbidity > 20 NTU or salinity risk"
}}
Include 4 to 6 recommended_crops (including Karnataka/Indian agricultural crops where appropriate) unless probes are in dry air."""

    try:
        completion = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[{"role": "user", "content": prompt}],
            max_tokens=1500,
            temperature=0.2,
            response_format={"type": "json_object"},
        )
        raw_output = completion.choices[0].message.content or ""
        print(f"[Groq Crop Raw Output] {raw_output}")
        logger.info("Groq crop raw output: %s", raw_output)
        result = parse_llm_json(raw_output)

        crops_raw = result.get("recommended_crops") or []
        recommended_crops = [
            {
                "name": str(c.get("name", "Unknown")),
                "category": str(c.get("category", "Crop")),
                "tolerance_note": str(c.get("tolerance_note", "")),
                "irrigation_tip": str(c.get("irrigation_tip", "")),
            }
            for c in crops_raw
            if isinstance(c, dict)
        ]

        return {
            "ec_dsm": ec_dsm,
            "irrigation_grade": str(result.get("irrigation_grade", fallback_grade)).upper(),
            "summary": str(result.get("summary", fallback_summary)),
            "recommended_crops": recommended_crops,
            "crops_to_avoid": [str(x) for x in (result.get("crops_to_avoid") or [])],
            "emitter_advisory": result.get("emitter_advisory") or emitter_advisory,
            "inference_source": f"groq:{GROQ_MODEL}",
        }
    except Exception as exc:
        error_msg = f"{type(exc).__name__}: {exc}"
        print(f"[Groq Crop Inference Error] {error_msg}")
        logger.error("Groq crop inference failed, falling back to FAO rules: %s", error_msg)
        return {
            "ec_dsm": ec_dsm,
            "irrigation_grade": fallback_grade,
            "summary": fallback_summary,
            "recommended_crops": fallback_crops,
            "crops_to_avoid": fallback_avoid,
            "emitter_advisory": emitter_advisory,
            "inference_source": "fao_rules_fallback",
            "debug_error": error_msg,
        }


@app.get("/")
def health_check():
    return {
        "service": "AquaNexis Potability API",
        "model": GROQ_MODEL,
        "ph_sensor_active": USE_PH_SENSOR,
    }


@app.get("/api/potability/live", response_model=PotabilityResponse)
async def check_live_water_potability():
    feed = await fetch_latest_thingspeak()
    device_status = check_esp32_status(feed.get("created_at"))
    tds, turbidity, ph, ph_source = extract_live_sensors(feed)
    verdict = evaluate_potability(tds=tds, turbidity=turbidity, ph=ph)

    return PotabilityResponse(
        tds_ppm=round(tds, 1),
        turbidity_ntu=round(turbidity, 1),
        ph=round(ph, 2),
        ph_source=ph_source,
        suitable_to_drink=verdict["suitable_to_drink"],
        status=verdict["status"],
        reason=verdict["reason"],
        inference_source=verdict["inference_source"],
        recorded_at=feed.get("created_at"),
        esp32_online=device_status["esp32_online"],
        seconds_since_last_seen=device_status["seconds_since_last_seen"],
        debug_error=verdict.get("debug_error"),
    )


@app.get("/api/crops/live", response_model=CropAdvisorResponse)
async def check_live_crop_recommendations():
    feed = await fetch_latest_thingspeak()
    device_status = check_esp32_status(feed.get("created_at"))
    tds, turbidity, ph, ph_source = extract_live_sensors(feed)
    verdict = evaluate_crops(tds=tds, turbidity=turbidity, ph=ph)

    return CropAdvisorResponse(
        tds_ppm=round(tds, 1),
        ec_dsm=verdict["ec_dsm"],
        turbidity_ntu=round(turbidity, 1),
        ph=round(ph, 2),
        ph_source=ph_source,
        irrigation_grade=verdict["irrigation_grade"],
        summary=verdict["summary"],
        recommended_crops=verdict["recommended_crops"],
        crops_to_avoid=verdict["crops_to_avoid"],
        emitter_advisory=verdict.get("emitter_advisory"),
        inference_source=verdict["inference_source"],
        recorded_at=feed.get("created_at"),
        esp32_online=device_status["esp32_online"],
        seconds_since_last_seen=device_status["seconds_since_last_seen"],
        debug_error=verdict.get("debug_error"),
    )


@app.post("/api/crops/predict", response_model=CropAdvisorResponse)
def predict_crop_recommendations(payload: SensorInput):
    ph = payload.ph if payload.ph is not None else 7.0
    verdict = evaluate_crops(
        tds=payload.tds_ppm,
        turbidity=payload.turbidity_ntu,
        ph=ph,
    )

    return CropAdvisorResponse(
        tds_ppm=round(payload.tds_ppm, 1),
        ec_dsm=verdict["ec_dsm"],
        turbidity_ntu=round(payload.turbidity_ntu, 1),
        ph=round(ph, 2),
        ph_source="manual_input",
        irrigation_grade=verdict["irrigation_grade"],
        summary=verdict["summary"],
        recommended_crops=verdict["recommended_crops"],
        crops_to_avoid=verdict["crops_to_avoid"],
        emitter_advisory=verdict.get("emitter_advisory"),
        inference_source=verdict["inference_source"],
        debug_error=verdict.get("debug_error"),
    )


@app.post("/api/potability/predict", response_model=PotabilityResponse)
def predict_manual_values(payload: SensorInput):
    ph = payload.ph if payload.ph is not None else 7.0
    verdict = evaluate_potability(
        tds=payload.tds_ppm,
        turbidity=payload.turbidity_ntu,
        ph=ph,
    )

    return PotabilityResponse(
        tds_ppm=round(payload.tds_ppm, 1),
        turbidity_ntu=round(payload.turbidity_ntu, 1),
        ph=round(ph, 2),
        ph_source="manual_input",
        suitable_to_drink=verdict["suitable_to_drink"],
        status=verdict["status"],
        reason=verdict["reason"],
        inference_source=verdict["inference_source"],
        debug_error=verdict.get("debug_error"),
    )


@app.get("/api/history")
async def get_thingspeak_history(results: int = Query(default=20, ge=1, le=100)):
    if not CHANNEL_ID:
        raise HTTPException(status_code=500, detail="THINGSPEAK_CHANNEL_ID is missing in .env")

    url = f"https://api.thingspeak.com/channels/{CHANNEL_ID}/feeds.json"
    params = {"results": results}
    if READ_API_KEY:
        params["api_key"] = READ_API_KEY

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(url, params=params)
        if resp.status_code != 200:
            raise HTTPException(status_code=502, detail=f"ThingSpeak error: HTTP {resp.status_code}")
        data = resp.json()

    raw_feeds = data.get("feeds", [])
    entries = []
    for feed in raw_feeds:
        if feed.get("field1") is None or feed.get("field2") is None:
            continue
        try:
            tds = float(feed["field1"])
            turbidity = float(feed["field2"])
            raw_ph = float(feed["field3"]) if feed.get("field3") is not None else 7.0
        except (TypeError, ValueError):
            continue

        if USE_PH_SENSOR and 1.0 <= raw_ph <= 13.5:
            ph = raw_ph
            ph_source = "sensor"
        else:
            ph = 7.0
            ph_source = "default_neutral_baseline"

        is_dry_air = tds == 0 and turbidity == 0
        compliant = (not is_dry_air) and (tds <= 500) and (turbidity <= 5.0) and (6.5 <= ph <= 8.5)
        status = "DRY AIR" if is_dry_air else ("POTABLE" if compliant else "NOT POTABLE")

        entries.append(
            {
                "entry_id": feed.get("entry_id"),
                "created_at": feed.get("created_at"),
                "tds_ppm": round(tds, 1),
                "turbidity_ntu": round(turbidity, 1),
                "ph": round(ph, 2),
                "ph_source": ph_source,
                "compliant": compliant,
                "status": status,
            }
        )

    return {
        "channel_id": CHANNEL_ID,
        "count": len(entries),
        "feeds": entries,
    }


FRONTEND_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "frontend")


@app.get("/app/crops")
def serve_crops_dashboard():
    crops_file = os.path.join(FRONTEND_DIR, "crops.html")
    if not os.path.isfile(crops_file):
        raise HTTPException(status_code=404, detail="crops.html not found")
    return FileResponse(crops_file)


if os.path.isdir(FRONTEND_DIR):
    app.mount("/app", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")