const API_BASE =
  window.location.protocol === "file:"
    ? "http://127.0.0.1:8000"
    : window.location.origin;

const POLL_INTERVAL_SEC = 16;
let countdown = POLL_INTERVAL_SEC;
let historyFeeds = [];
let latestLiveData = null;

let tdsChart = null;
let turbidityChart = null;
let phChart = null;

// DOM Elements
const els = {
  connectionDot: document.getElementById("connection-dot"),
  connectionText: document.getElementById("connection-text"),
  inferenceBadge: document.getElementById("inference-badge"),
  lastSync: document.getElementById("last-sync"),
  refreshBtn: document.getElementById("refresh-btn"),
  refreshIcon: document.getElementById("refresh-icon"),
  pollCountdown: document.getElementById("poll-countdown"),

  verdictCard: document.getElementById("verdict-card"),
  verdictTitle: document.getElementById("verdict-title"),
  verdictReason: document.getElementById("verdict-reason"),
  verdictIconBox: document.getElementById("verdict-icon-box"),
  verdictIcon: document.getElementById("verdict-icon"),
  dryAirPill: document.getElementById("dry-air-pill"),
  dryAirBanner: document.getElementById("dry-air-banner"),

  tdsValue: document.getElementById("tds-value"),
  tdsBadge: document.getElementById("tds-badge"),
  tdsBar: document.getElementById("tds-bar"),

  turbidityValue: document.getElementById("turbidity-value"),
  turbidityBadge: document.getElementById("turbidity-badge"),
  turbidityBar: document.getElementById("turbidity-bar"),

  phValue: document.getElementById("ph-value"),
  phSourceBadge: document.getElementById("ph-source-badge"),
  phMarker: document.getElementById("ph-marker"),

  historyBody: document.getElementById("history-table-body"),
  exportCsvBtn: document.getElementById("export-csv-btn"),
  exportReportBtn: document.getElementById("export-report-btn"),

  simTdsNum: document.getElementById("sim-tds-num"),
  simTdsRange: document.getElementById("sim-tds-range"),
  simTurbNum: document.getElementById("sim-turb-num"),
  simTurbRange: document.getElementById("sim-turb-range"),
  simPhNum: document.getElementById("sim-ph-num"),
  simPhRange: document.getElementById("sim-ph-range"),
  simSubmitBtn: document.getElementById("sim-submit-btn"),
  simResult: document.getElementById("sim-result"),
  simStatus: document.getElementById("sim-status"),
  simSource: document.getElementById("sim-source"),
  simReason: document.getElementById("sim-reason"),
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

function setBadge(el, text, tone) {
  const styles = {
    emerald: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    amber: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    rose: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    slate: "bg-slate-800 text-slate-300 border-slate-700",
  };
  el.textContent = text;
  el.className = `text-xs font-semibold px-2.5 py-1 rounded-full border ${styles[tone] || styles.slate}`;
}

function updateLiveUI(data) {
  latestLiveData = data;
  setConnectionStatus(Boolean(data.esp32_online), data.seconds_since_last_seen ?? null);
  els.inferenceBadge.textContent = data.inference_source || "--";
  els.lastSync.textContent = formatTimestamp(data.recorded_at);

  const isDryAir = data.tds_ppm === 0 && data.turbidity_ntu === 0;
  els.dryAirPill.classList.toggle("hidden", !isDryAir);
  els.dryAirBanner.classList.toggle("hidden", !isDryAir);

  // Verdict Hero Card
  if (data.suitable_to_drink) {
    els.verdictCard.className =
      "rounded-2xl p-5 sm:p-6 border transition-all duration-300 bg-emerald-950/35 border-emerald-500/40 shadow-lg shadow-emerald-950/30";
    els.verdictTitle.textContent = "POTABLE — Suitable to Drink";
    els.verdictTitle.className = "text-2xl sm:text-3xl font-extrabold tracking-tight text-emerald-300";
    els.verdictIconBox.className =
      "w-16 h-16 rounded-2xl flex items-center justify-center shrink-0 bg-emerald-500/20 border border-emerald-500/40";
    els.verdictIcon.innerHTML =
      '<path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />';
    els.verdictIcon.className = "w-8 h-8 text-emerald-300";
  } else {
    els.verdictCard.className =
      "rounded-2xl p-5 sm:p-6 border transition-all duration-300 bg-rose-950/35 border-rose-500/40 shadow-lg shadow-rose-950/30";
    els.verdictTitle.textContent = "NOT POTABLE — Unsafe to Drink";
    els.verdictTitle.className = "text-2xl sm:text-3xl font-extrabold tracking-tight text-rose-300";
    els.verdictIconBox.className =
      "w-16 h-16 rounded-2xl flex items-center justify-center shrink-0 bg-rose-500/20 border border-rose-500/40";
    els.verdictIcon.innerHTML =
      '<path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />';
    els.verdictIcon.className = "w-8 h-8 text-rose-300";
  }
  els.verdictReason.textContent = data.reason || "--";

  // TDS Metric
  const tds = Number(data.tds_ppm ?? 0);
  els.tdsValue.textContent = tds.toFixed(1);
  const tdsPct = Math.min(100, Math.max(0, (tds / 1000) * 100));
  els.tdsBar.style.width = `${tdsPct}%`;
  if (tds <= 300) {
    setBadge(els.tdsBadge, "Ideal", "emerald");
    els.tdsBar.className = "h-full rounded-full transition-all duration-500 bg-emerald-400";
  } else if (tds <= 500) {
    setBadge(els.tdsBadge, "Acceptable", "amber");
    els.tdsBar.className = "h-full rounded-full transition-all duration-500 bg-amber-400";
  } else {
    setBadge(els.tdsBadge, "High", "rose");
    els.tdsBar.className = "h-full rounded-full transition-all duration-500 bg-rose-500";
  }

  // Turbidity Metric
  const turb = Number(data.turbidity_ntu ?? 0);
  els.turbidityValue.textContent = turb.toFixed(1);
  const turbPct = Math.min(100, Math.max(0, (turb / 10) * 100));
  els.turbidityBar.style.width = `${turbPct}%`;
  if (turb <= 1.0) {
    setBadge(els.turbidityBadge, "Crystal Clear", "emerald");
    els.turbidityBar.className = "h-full rounded-full transition-all duration-500 bg-emerald-400";
  } else if (turb <= 5.0) {
    setBadge(els.turbidityBadge, "Acceptable", "amber");
    els.turbidityBar.className = "h-full rounded-full transition-all duration-500 bg-amber-400";
  } else {
    setBadge(els.turbidityBadge, "Turbid", "rose");
    els.turbidityBar.className = "h-full rounded-full transition-all duration-500 bg-rose-500";
  }

  // pH Metric
  const ph = Number(data.ph ?? 7.0);
  els.phValue.textContent = ph.toFixed(2);
  const phPct = Math.min(100, Math.max(0, (ph / 14) * 100));
  els.phMarker.style.left = `${phPct}%`;
  const phSafe = ph >= 6.5 && ph <= 8.5;
  els.phMarker.className = `absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full ring-2 ring-slate-950 shadow transition-all duration-500 ${
    phSafe ? "bg-emerald-400" : "bg-rose-400"
  }`;
  setBadge(
    els.phSourceBadge,
    data.ph_source === "sensor" ? "sensor" : "default_neutral_baseline",
    data.ph_source === "sensor" ? "emerald" : "slate"
  );
}

// Chart.js horizontal threshold line plugin
const thresholdLinePlugin = {
  id: "thresholdLine",
  afterDatasetsDraw(chart, _args, pluginOptions) {
    const lines = pluginOptions?.lines;
    if (!Array.isArray(lines) || !lines.length) return;
    const { ctx, chartArea, scales } = chart;
    if (!chartArea || !scales.y) return;

    ctx.save();
    for (const line of lines) {
      const yPixel = scales.y.getPixelForValue(line.value);
      if (yPixel < chartArea.top || yPixel > chartArea.bottom) continue;
      ctx.beginPath();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = line.color || "rgba(251, 191, 36, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.moveTo(chartArea.left, yPixel);
      ctx.lineTo(chartArea.right, yPixel);
      ctx.stroke();
    }
    ctx.restore();
  },
};

Chart.register(thresholdLinePlugin);

function buildLineChart(canvasId, label, color, thresholdLines, suggestedMax) {
  const ctx = document.getElementById(canvasId).getContext("2d");
  return new Chart(ctx, {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label,
          data: [],
          borderColor: color,
          backgroundColor: `${color}22`,
          borderWidth: 2,
          pointRadius: 2.5,
          pointHoverRadius: 5,
          tension: 0.3,
          fill: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        thresholdLine: { lines: thresholdLines },
      },
      scales: {
        x: {
          ticks: { color: "#94a3b8", maxRotation: 0, autoSkip: true, maxTicksLimit: 5, font: { size: 10 } },
          grid: { color: "rgba(51, 65, 85, 0.35)" },
        },
        y: {
          beginAtZero: true,
          suggestedMax,
          ticks: { color: "#94a3b8", font: { size: 10 } },
          grid: { color: "rgba(51, 65, 85, 0.35)" },
        },
      },
    },
  });
}

function initCharts() {
  tdsChart = buildLineChart(
    "tds-chart",
    "TDS (ppm)",
    "#22d3ee",
    [{ value: 500, color: "rgba(251, 191, 36, 0.85)" }],
    600
  );
  turbidityChart = buildLineChart(
    "turbidity-chart",
    "Turbidity (NTU)",
    "#38bdf8",
    [{ value: 5.0, color: "rgba(251, 191, 36, 0.85)" }],
    6
  );
  phChart = buildLineChart(
    "ph-chart",
    "pH",
    "#34d399",
    [
      { value: 6.5, color: "rgba(52, 211, 153, 0.7)" },
      { value: 8.5, color: "rgba(52, 211, 153, 0.7)" },
    ],
    10
  );
}

function updateChartsAndTable(feeds) {
  historyFeeds = feeds;
  const labels = feeds.map((f) => formatShortTime(f.created_at));

  tdsChart.data.labels = labels;
  tdsChart.data.datasets[0].data = feeds.map((f) => f.tds_ppm);
  tdsChart.update("none");

  turbidityChart.data.labels = labels;
  turbidityChart.data.datasets[0].data = feeds.map((f) => f.turbidity_ntu);
  turbidityChart.update("none");

  phChart.data.labels = labels;
  phChart.data.datasets[0].data = feeds.map((f) => f.ph);
  phChart.update("none");

  if (!feeds.length) {
    els.historyBody.innerHTML =
      '<tr><td colspan="5" class="px-4 py-6 text-center text-slate-500">No cloud readings found.</td></tr>';
    return;
  }

  const rows = [...feeds]
    .reverse()
    .map((f) => {
      let badgeCls = "bg-rose-500/15 text-rose-300 border-rose-500/30";
      if (f.status === "POTABLE") {
        badgeCls = "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
      } else if (f.status === "DRY AIR") {
        badgeCls = "bg-amber-500/15 text-amber-300 border-amber-500/30";
      }
      return `
        <tr class="hover:bg-slate-900/60 transition-colors">
          <td class="px-3.5 py-2.5 text-slate-300 whitespace-nowrap">${formatTimestamp(f.created_at)}</td>
          <td class="px-3.5 py-2.5 font-mono text-white">${Number(f.tds_ppm).toFixed(1)}</td>
          <td class="px-3.5 py-2.5 font-mono text-white">${Number(f.turbidity_ntu).toFixed(1)}</td>
          <td class="px-3.5 py-2.5 font-mono text-white">${Number(f.ph).toFixed(2)}</td>
          <td class="px-3.5 py-2.5">
            <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full border ${badgeCls}">${f.status}</span>
          </td>
        </tr>
      `;
    })
    .join("");

  els.historyBody.innerHTML = rows;
}

async function fetchDashboardData() {
  els.refreshIcon.classList.add("spin-slow");
  try {
    const [liveRes, histRes] = await Promise.all([
      fetch(`${API_BASE}/api/potability/live`),
      fetch(`${API_BASE}/api/history?results=20`),
    ]);

    if (!liveRes.ok) throw new Error(`Live API HTTP ${liveRes.status}`);
    const liveData = await liveRes.json();
    updateLiveUI(liveData);

    if (histRes.ok) {
      const histData = await histRes.json();
      updateChartsAndTable(histData.feeds || []);
    }
  } catch (err) {
    console.error("Dashboard fetch failed:", err);
    setConnectionStatus(false);
    els.verdictReason.textContent = `Unable to reach backend API (${err.message}). Ensure FastAPI is running.`;
  } finally {
    els.refreshIcon.classList.remove("spin-slow");
    countdown = POLL_INTERVAL_SEC;
    els.pollCountdown.textContent = `${countdown}s`;
  }
}

// Simulator sync helpers
function linkInputPair(numEl, rangeEl) {
  numEl.addEventListener("input", () => {
    rangeEl.value = numEl.value;
  });
  rangeEl.addEventListener("input", () => {
    numEl.value = rangeEl.value;
  });
}

linkInputPair(els.simTdsNum, els.simTdsRange);
linkInputPair(els.simTurbNum, els.simTurbRange);
linkInputPair(els.simPhNum, els.simPhRange);

const PRESETS = {
  tap: { tds: 145.0, turbidity: 0.4, ph: 7.2 },
  borewell: { tds: 620.0, turbidity: 1.8, ph: 7.6 },
  murky: { tds: 480.0, turbidity: 8.5, ph: 5.9 },
};

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const p = PRESETS[btn.dataset.preset];
    if (!p) return;
    els.simTdsNum.value = p.tds;
    els.simTdsRange.value = p.tds;
    els.simTurbNum.value = p.turbidity;
    els.simTurbRange.value = p.turbidity;
    els.simPhNum.value = p.ph;
    els.simPhRange.value = p.ph;
  });
});

els.simSubmitBtn.addEventListener("click", async () => {
  const payload = {
    tds_ppm: parseFloat(els.simTdsNum.value) || 0,
    turbidity_ntu: parseFloat(els.simTurbNum.value) || 0,
    ph: parseFloat(els.simPhNum.value) || 7.0,
  };

  els.simSubmitBtn.disabled = true;
  els.simSubmitBtn.textContent = "Testing with AI...";

  try {
    const res = await fetch(`${API_BASE}/api/potability/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    els.simResult.classList.remove("hidden");
    if (data.suitable_to_drink) {
      els.simResult.className =
        "rounded-xl p-4 border space-y-1.5 text-xs bg-emerald-950/40 border-emerald-500/40 text-emerald-300";
      els.simStatus.textContent = "POTABLE — Suitable to Drink";
    } else {
      els.simResult.className =
        "rounded-xl p-4 border space-y-1.5 text-xs bg-rose-950/40 border-rose-500/40 text-rose-300";
      els.simStatus.textContent = "NOT POTABLE — Unsafe to Drink";
    }
    els.simSource.textContent = data.inference_source || "--";
    els.simReason.textContent = data.reason || "--";
  } catch (err) {
    els.simResult.classList.remove("hidden");
    els.simResult.className =
      "rounded-xl p-4 border space-y-1.5 text-xs bg-rose-950/40 border-rose-500/40 text-rose-300";
    els.simStatus.textContent = "Prediction Failed";
    els.simSource.textContent = "error";
    els.simReason.textContent = err.message;
  } finally {
    els.simSubmitBtn.disabled = false;
    els.simSubmitBtn.textContent = "Test with AI";
  }
});

// CSV Export
els.exportCsvBtn.addEventListener("click", () => {
  if (!historyFeeds.length) return;
  const header = ["entry_id", "created_at", "tds_ppm", "turbidity_ntu", "ph", "ph_source", "status"];
  const lines = [
    header.join(","),
    ...historyFeeds.map((f) =>
      [f.entry_id ?? "", f.created_at ?? "", f.tds_ppm, f.turbidity_ntu, f.ph, f.ph_source, f.status].join(",")
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "aquanexis-telemetry.csv";
  a.click();
  URL.revokeObjectURL(url);
});

// Formatted HTML Report Export
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function calcStats(values) {
  if (!values.length) return { min: "--", avg: "--", max: "--" };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return { min: min.toFixed(2), avg: avg.toFixed(2), max: max.toFixed(2) };
}

els.exportReportBtn.addEventListener("click", () => {
  const generatedAt = new Date().toLocaleString();
  const live = latestLiveData || {
    tds_ppm: 0,
    turbidity_ntu: 0,
    ph: 7.0,
    ph_source: "default_neutral_baseline",
    suitable_to_drink: false,
    status: "UNAVAILABLE",
    reason: "No live telemetry captured yet.",
    inference_source: "--",
    recorded_at: null,
  };

  const tdsStats = calcStats(historyFeeds.map((f) => Number(f.tds_ppm)));
  const turbStats = calcStats(historyFeeds.map((f) => Number(f.turbidity_ntu)));
  const phStats = calcStats(historyFeeds.map((f) => Number(f.ph)));
  const compliantCount = historyFeeds.filter((f) => f.compliant).length;

  const tableRows = [...historyFeeds]
    .reverse()
    .map(
      (f) => `
      <tr>
        <td>${escapeHtml(formatTimestamp(f.created_at))}</td>
        <td>${Number(f.tds_ppm).toFixed(1)}</td>
        <td>${Number(f.turbidity_ntu).toFixed(1)}</td>
        <td>${Number(f.ph).toFixed(2)}</td>
        <td><span class="badge ${f.status === "POTABLE" ? "ok" : f.status === "DRY AIR" ? "warn" : "bad"}">${escapeHtml(f.status)}</span></td>
      </tr>`
    )
    .join("");

  const reportHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>AquaNexis Water Quality Report</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 32px; }
    .container { max-width: 920px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 32px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06); }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 24px; gap: 16px; }
    h1 { margin: 0 0 4px; font-size: 22px; color: #0369a1; }
    .sub { font-size: 13px; color: #475569; margin: 0; }
    .meta { text-align: right; font-size: 12px; color: #475569; line-height: 1.6; }
    .print-btn { margin-top: 8px; padding: 6px 12px; font-size: 12px; font-weight: 600; background: #0284c7; color: #fff; border: none; border-radius: 6px; cursor: pointer; }
    .verdict { padding: 16px 20px; border-radius: 10px; margin-bottom: 24px; border: 1px solid; }
    .verdict.ok { background: #ecfdf5; border-color: #6ee7b7; color: #065f46; }
    .verdict.bad { background: #fff1f2; border-color: #fda4af; color: #9f1239; }
    .verdict h2 { margin: 0 0 6px; font-size: 18px; }
    .verdict p { margin: 0; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 24px; }
    .card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; background: #f8fafc; }
    .card .label { font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 600; }
    .card .val { font-size: 20px; font-weight: 700; margin: 4px 0; color: #0f172a; }
    .card .limit { font-size: 11px; color: #475569; }
    h3 { font-size: 15px; margin: 24px 0 10px; color: #0f172a; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    th { background: #f1f5f9; color: #334155; font-weight: 600; text-transform: uppercase; font-size: 11px; }
    .badge { padding: 2px 8px; border-radius: 999px; font-weight: 600; font-size: 11px; }
    .badge.ok { background: #d1fae5; color: #065f46; }
    .badge.warn { background: #fef3c7; color: #92400e; }
    .badge.bad { background: #ffe4e6; color: #9f1239; }
    @media print { body { background: #fff; padding: 0; } .container { box-shadow: none; border: none; } .print-btn { display: none; } }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>AquaNexis Water Quality &amp; Potability Report</h1>
        <p class="sub">WHO &amp; BIS (IS 10500) Drinking Water Compliance Summary</p>
      </div>
      <div class="meta">
        <div><strong>Generated:</strong> ${escapeHtml(generatedAt)}</div>
        <div><strong>Cloud Sync:</strong> ${escapeHtml(formatTimestamp(live.recorded_at))}</div>
        <div><strong>AI Engine:</strong> ${escapeHtml(live.inference_source)}</div>
        <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
      </div>
    </div>

    <div class="verdict ${live.suitable_to_drink ? "ok" : "bad"}">
      <h2>${live.suitable_to_drink ? "POTABLE — Suitable to Drink" : "NOT POTABLE — Unsafe to Drink"}</h2>
      <p>${escapeHtml(live.reason)}</p>
    </div>

    <div class="grid">
      <div class="card">
        <div class="label">TDS</div>
        <div class="val">${Number(live.tds_ppm).toFixed(1)} ppm</div>
        <div class="limit">Limit: &le; 500 ppm</div>
      </div>
      <div class="card">
        <div class="label">Turbidity</div>
        <div class="val">${Number(live.turbidity_ntu).toFixed(1)} NTU</div>
        <div class="limit">Limit: &le; 5.0 NTU</div>
      </div>
      <div class="card">
        <div class="label">pH Level</div>
        <div class="val">${Number(live.ph).toFixed(2)}</div>
        <div class="limit">Safe: 6.5 – 8.5 (${escapeHtml(live.ph_source)})</div>
      </div>
      <div class="card">
        <div class="label">Temperature</div>
        <div class="val">25.0 &deg;C</div>
        <div class="limit">Fixed Compensation Baseline</div>
      </div>
    </div>

    <h3>Summary Statistics (Last ${historyFeeds.length} Cloud Readings)</h3>
    <table>
      <thead>
        <tr><th>Parameter</th><th>Min</th><th>Average</th><th>Max</th><th>WHO / BIS Limit</th></tr>
      </thead>
      <tbody>
        <tr><td>TDS (ppm)</td><td>${tdsStats.min}</td><td>${tdsStats.avg}</td><td>${tdsStats.max}</td><td>&le; 500 ppm (Ideal &le; 300)</td></tr>
        <tr><td>Turbidity (NTU)</td><td>${turbStats.min}</td><td>${turbStats.avg}</td><td>${turbStats.max}</td><td>&le; 5.0 NTU (Ideal &le; 1.0)</td></tr>
        <tr><td>pH</td><td>${phStats.min}</td><td>${phStats.avg}</td><td>${phStats.max}</td><td>6.5 – 8.5</td></tr>
        <tr><td>Compliant Readings</td><td colspan="4">${compliantCount} of ${historyFeeds.length} readings within WHO/BIS limits</td></tr>
      </tbody>
    </table>

    <h3>Recent Telemetry Log</h3>
    <table>
      <thead>
        <tr><th>Timestamp</th><th>TDS (ppm)</th><th>Turbidity (NTU)</th><th>pH</th><th>Status</th></tr>
      </thead>
      <tbody>
        ${tableRows || '<tr><td colspan="5">No telemetry records available.</td></tr>'}
      </tbody>
    </table>
  </div>
</body>
</html>`;

  const blob = new Blob([reportHtml], { type: "text/html;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `aquanexis-report-${new Date().toISOString().slice(0, 10)}.html`;
  a.click();
  URL.revokeObjectURL(url);
});

els.refreshBtn.addEventListener("click", () => {
  fetchDashboardData();
});

// Initialize
initCharts();
fetchDashboardData();

setInterval(() => {
  countdown -= 1;
  if (countdown <= 0) {
    fetchDashboardData();
  } else {
    els.pollCountdown.textContent = `${countdown}s`;
  }
}, 1000);
