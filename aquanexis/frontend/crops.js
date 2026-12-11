const API_BASE =
  window.location.protocol === "file:"
    ? "http://127.0.0.1:8000"
    : window.location.origin;

const POLL_INTERVAL_SEC = 16;
let countdown = POLL_INTERVAL_SEC;
let ecChart = null;

const els = {
  connectionDot: document.getElementById("connection-dot"),
  connectionText: document.getElementById("connection-text"),
  inferenceBadge: document.getElementById("inference-badge"),
  lastSync: document.getElementById("last-sync"),
  refreshBtn: document.getElementById("refresh-btn"),
  refreshIcon: document.getElementById("refresh-icon"),
  pollCountdown: document.getElementById("poll-countdown"),

  heroCard: document.getElementById("hero-card"),
  gradeBadge: document.getElementById("grade-badge"),
  heroTitle: document.getElementById("hero-title"),
  heroSummary: document.getElementById("hero-summary"),
  dryAirPill: document.getElementById("dry-air-pill"),
  dryAirBanner: document.getElementById("dry-air-banner"),

  ecValue: document.getElementById("ec-value"),
  tdsValue: document.getElementById("tds-value"),
  turbidityValue: document.getElementById("turbidity-value"),
  phValue: document.getElementById("ph-value"),
  phSourceTag: document.getElementById("ph-source-tag"),

  cropCountBadge: document.getElementById("crop-count-badge"),
  recommendedCropsGrid: document.getElementById("recommended-crops-grid"),
  avoidCropsList: document.getElementById("avoid-crops-list"),
  emitterAdvisoryText: document.getElementById("emitter-advisory-text"),

  simTdsNum: document.getElementById("sim-tds-num"),
  simTdsRange: document.getElementById("sim-tds-range"),
  simEcPreview: document.getElementById("sim-ec-preview"),
  simTurbNum: document.getElementById("sim-turb-num"),
  simTurbRange: document.getElementById("sim-turb-range"),
  simPhNum: document.getElementById("sim-ph-num"),
  simPhRange: document.getElementById("sim-ph-range"),
  simSubmitBtn: document.getElementById("sim-submit-btn"),
  simOutput: document.getElementById("sim-output"),
  simBanner: document.getElementById("sim-banner"),
  simGrade: document.getElementById("sim-grade"),
  simSummary: document.getElementById("sim-summary"),
  simSource: document.getElementById("sim-source"),
  simCropsGrid: document.getElementById("sim-crops-grid"),
};

function formatTimestamp(isoStr) {
  if (!isoStr) return "--";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatShortTime(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function setConnectionStatus(online, secondsSinceLastSeen = null) {
  if (online) {
    els.connectionDot.className = "w-2 h-2 rounded-full bg-emerald-400";
    els.connectionText.textContent =
      secondsSinceLastSeen !== null
        ? `ESP32 Online (${secondsSinceLastSeen}s ago)`
        : "ESP32 Online";
    els.connectionText.className = "text-emerald-300";
  } else {
    els.connectionDot.className = "w-2 h-2 rounded-full bg-rose-500";
    els.connectionText.textContent =
      secondsSinceLastSeen !== null
        ? `ESP32 Offline (Last seen ${secondsSinceLastSeen}s ago)`
        : "ESP32 Offline";
    els.connectionText.className = "text-rose-300";
  }
}

const GRADE_STYLES = {
  EXCELLENT: {
    badge: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40",
    title: "Excellent Irrigation Water — Broad Crop Compatibility",
    titleCls: "text-emerald-300",
    cardBorder: "border-emerald-500/40",
  },
  MODERATE: {
    badge: "bg-amber-500/20 text-amber-300 border-amber-400/40",
    title: "Moderate Salinity — Select Tolerant Crops",
    titleCls: "text-amber-300",
    cardBorder: "border-amber-500/40",
  },
  RESTRICTED: {
    badge: "bg-orange-500/20 text-orange-300 border-orange-400/40",
    title: "Restricted Use — Salt-Tolerant Crops Only",
    titleCls: "text-orange-300",
    cardBorder: "border-orange-500/40",
  },
  UNSUITABLE: {
    badge: "bg-rose-500/20 text-rose-300 border-rose-400/40",
    title: "Unsuitable for Direct Irrigation",
    titleCls: "text-rose-300",
    cardBorder: "border-rose-500/40",
  },
};

function renderCropCard(crop) {
  const catColors = {
    Vegetable: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    Cereal: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    "Cash Crop": "bg-teal-500/15 text-teal-300 border-teal-500/30",
    Fruit: "bg-lime-500/15 text-lime-300 border-lime-500/30",
  };
  const badgeCls = catColors[crop.category] || "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";

  return `
    <div class="agro-card rounded-2xl p-4 sm:p-5 space-y-3 hover:border-emerald-400/45 transition-colors">
      <div class="flex items-start justify-between gap-2">
        <h4 class="text-base font-bold text-white">${crop.name}</h4>
        <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${badgeCls}">
          ${crop.category}
        </span>
      </div>
      <p class="text-xs text-stone-200/90 leading-relaxed">${crop.tolerance_note}</p>
      <div class="rounded-xl bg-emerald-950/70 border border-emerald-800/50 px-3 py-2 text-[11px] text-emerald-200/90">
        <span class="font-semibold text-amber-300">Irrigation Tip:</span> ${crop.irrigation_tip}
      </div>
    </div>
  `;
}

function updateLiveCropsUI(data) {
  setConnectionStatus(Boolean(data.esp32_online), data.seconds_since_last_seen ?? null);
  els.inferenceBadge.textContent = data.inference_source || "--";
  els.lastSync.textContent = formatTimestamp(data.recorded_at);

  const isDryAir = data.tds_ppm === 0 && data.turbidity_ntu === 0;
  els.dryAirPill.classList.toggle("hidden", !isDryAir);
  els.dryAirBanner.classList.toggle("hidden", !isDryAir);

  const grade = (data.irrigation_grade || "MODERATE").toUpperCase();
  const style = GRADE_STYLES[grade] || GRADE_STYLES.MODERATE;

  els.gradeBadge.textContent = grade;
  els.gradeBadge.className = `text-xs font-bold px-3 py-0.5 rounded-full border ${style.badge}`;
  els.heroTitle.textContent = isDryAir ? "Probes in Dry Air — Submerge in Water" : style.title;
  els.heroTitle.className = `text-2xl sm:text-3xl font-extrabold tracking-tight ${isDryAir ? "text-amber-300" : style.titleCls}`;
  els.heroSummary.textContent = data.summary || "--";

  els.ecValue.textContent = Number(data.ec_dsm ?? 0).toFixed(2);
  els.tdsValue.textContent = Number(data.tds_ppm ?? 0).toFixed(1);
  els.turbidityValue.textContent = Number(data.turbidity_ntu ?? 0).toFixed(1);
  els.phValue.textContent = Number(data.ph ?? 7.0).toFixed(2);
  els.phSourceTag.textContent = data.ph_source === "sensor" ? "(sensor)" : "(baseline)";

  const crops = data.recommended_crops || [];
  els.cropCountBadge.textContent = `${crops.length} crop${crops.length === 1 ? "" : "s"}`;

  if (crops.length) {
    els.recommendedCropsGrid.innerHTML = crops.map(renderCropCard).join("");
  } else {
    els.recommendedCropsGrid.innerHTML =
      '<div class="agro-card rounded-2xl p-5 text-xs text-stone-300 sm:col-span-2">No crop recommendations available for current probe state. Submerge sensors in water or use the simulator below.</div>';
  }

  const avoid = data.crops_to_avoid || [];
  if (avoid.length) {
    els.avoidCropsList.innerHTML = avoid
      .map(
        (name) =>
          `<li class="px-3 py-2 rounded-xl bg-rose-950/35 border border-rose-500/25 text-rose-200 flex items-center gap-2">
            <span class="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0"></span>
            <span>${name}</span>
          </li>`
      )
      .join("");
  } else {
    els.avoidCropsList.innerHTML =
      '<li class="px-3 py-2 rounded-xl bg-emerald-950/60 border border-emerald-800/40 text-stone-400">No specific crop exclusions right now.</li>';
  }

  if (data.emitter_advisory) {
    els.emitterAdvisoryText.textContent = data.emitter_advisory;
    els.emitterAdvisoryText.className =
      "text-xs leading-relaxed text-amber-200 rounded-xl bg-amber-500/10 border border-amber-500/35 p-3";
  } else {
    els.emitterAdvisoryText.textContent =
      "Turbidity is low and salinity hazards are minimal; standard drip or sprinkler irrigation is safe.";
    els.emitterAdvisoryText.className =
      "text-xs leading-relaxed text-stone-300 rounded-xl bg-emerald-950/60 border border-emerald-800/40 p-3";
  }
}

function initEcChart() {
  const ctx = document.getElementById("ec-chart").getContext("2d");
  ecChart = new Chart(ctx, {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label: "EC (dS/m)",
          data: [],
          borderColor: "#34d399",
          backgroundColor: "rgba(52, 211, 153, 0.16)",
          borderWidth: 2,
          pointRadius: 2.5,
          tension: 0.3,
          fill: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: {
          ticks: { color: "#a7f3d0", maxRotation: 0, autoSkip: true, maxTicksLimit: 4, font: { size: 10 } },
          grid: { color: "rgba(16, 185, 129, 0.15)" },
        },
        y: {
          beginAtZero: true,
          suggestedMax: 2.5,
          ticks: { color: "#a7f3d0", font: { size: 10 } },
          grid: { color: "rgba(16, 185, 129, 0.15)" },
        },
      },
    },
  });
}

async function fetchCropsDashboard() {
  els.refreshIcon.classList.add("spin-slow");
  try {
    const [cropRes, histRes] = await Promise.all([
      fetch(`${API_BASE}/api/crops/live`),
      fetch(`${API_BASE}/api/history?results=20`),
    ]);

    if (!cropRes.ok) throw new Error(`Crops API HTTP ${cropRes.status}`);
    const cropData = await cropRes.json();
    updateLiveCropsUI(cropData);

    if (histRes.ok && ecChart) {
      const histData = await histRes.json();
      const feeds = histData.feeds || [];
      ecChart.data.labels = feeds.map((f) => formatShortTime(f.created_at));
      ecChart.data.datasets[0].data = feeds.map((f) => Number((f.tds_ppm / 640).toFixed(2)));
      ecChart.update("none");
    }
  } catch (err) {
    console.error("Crop advisor fetch failed:", err);
    setConnectionStatus(false);
    els.heroSummary.textContent = `Unable to reach backend API (${err.message}).`;
  } finally {
    els.refreshIcon.classList.remove("spin-slow");
    countdown = POLL_INTERVAL_SEC;
    els.pollCountdown.textContent = `${countdown}s`;
  }
}

// Simulator Controls
function updateEcPreview() {
  const tds = parseFloat(els.simTdsNum.value) || 0;
  els.simEcPreview.textContent = `(EC ${(tds / 640).toFixed(2)} dS/m)`;
}

function linkPair(numEl, rangeEl, onChange) {
  numEl.addEventListener("input", () => {
    rangeEl.value = numEl.value;
    if (onChange) onChange();
  });
  rangeEl.addEventListener("input", () => {
    numEl.value = rangeEl.value;
    if (onChange) onChange();
  });
}

linkPair(els.simTdsNum, els.simTdsRange, updateEcPreview);
linkPair(els.simTurbNum, els.simTurbRange);
linkPair(els.simPhNum, els.simPhRange);

const CROP_PRESETS = {
  canal: { tds: 180, turbidity: 1.5, ph: 7.1 },
  borewell: { tds: 920, turbidity: 4.5, ph: 7.7 },
  saline: { tds: 2150, turbidity: 24.0, ph: 8.2 },
};

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const p = CROP_PRESETS[btn.dataset.preset];
    if (!p) return;
    els.simTdsNum.value = p.tds;
    els.simTdsRange.value = p.tds;
    els.simTurbNum.value = p.turbidity;
    els.simTurbRange.value = p.turbidity;
    els.simPhNum.value = p.ph;
    els.simPhRange.value = p.ph;
    updateEcPreview();
  });
});

els.simSubmitBtn.addEventListener("click", async () => {
  const payload = {
    tds_ppm: parseFloat(els.simTdsNum.value) || 0,
    turbidity_ntu: parseFloat(els.simTurbNum.value) || 0,
    ph: parseFloat(els.simPhNum.value) || 7.0,
  };

  els.simSubmitBtn.disabled = true;
  els.simSubmitBtn.textContent = "Analyzing Crops with AI...";

  try {
    const res = await fetch(`${API_BASE}/api/crops/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const grade = (data.irrigation_grade || "MODERATE").toUpperCase();
    const style = GRADE_STYLES[grade] || GRADE_STYLES.MODERATE;

    els.simOutput.classList.remove("hidden");
    els.simBanner.className = `rounded-xl p-4 border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-emerald-950/60 ${style.cardBorder}`;
    els.simGrade.textContent = `${grade} — EC ${Number(data.ec_dsm).toFixed(2)} dS/m`;
    els.simGrade.className = `font-bold text-sm uppercase tracking-wide ${style.titleCls}`;
    els.simSummary.textContent = data.summary || "--";
    els.simSource.textContent = data.inference_source || "--";

    const crops = data.recommended_crops || [];
    els.simCropsGrid.innerHTML = crops.length
      ? crops.map(renderCropCard).join("")
      : '<p class="text-xs text-stone-400">No crops recommended for these readings.</p>';
  } catch (err) {
    els.simOutput.classList.remove("hidden");
    els.simGrade.textContent = "Simulation Failed";
    els.simSummary.textContent = err.message;
    els.simCropsGrid.innerHTML = "";
  } finally {
    els.simSubmitBtn.disabled = false;
    els.simSubmitBtn.textContent = "Simulate Crop Recommendations";
  }
});

els.refreshBtn.addEventListener("click", () => {
  fetchCropsDashboard();
});

// Initialize
initEcChart();
updateEcPreview();
fetchCropsDashboard();

setInterval(() => {
  countdown -= 1;
  if (countdown <= 0) {
    fetchCropsDashboard();
  } else {
    els.pollCountdown.textContent = `${countdown}s`;
  }
}, 1000);
