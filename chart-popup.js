/* chart-popup.js — Standalone chart window for Live Market Dashboard
   Receives config via URL params, syncs live data via BroadcastChannel */

// ChartCore is loaded via chart-core.js script tag (not ES module)
const {
  ema,
  vwap,
  detectStrategySignals,
  getThemeColors,
  drawGrid: coreDrawGrid,
  drawCandles: coreDrawCandles,
  drawLine: coreDrawLine,
  drawEMA: coreDrawEMA,
  drawEMALabels: coreDrawEMALabels,
  drawVWAP: coreDrawVWAP,
  drawVWAPLabel: coreDrawVWAPLabel,
  drawStrategySignals: coreDrawStrategySignals,
  drawVolume: coreDrawVolume,
  drawLivePriceLine: coreDrawLivePriceLine
} = window.ChartCore || {};

const SYMBOL = new URLSearchParams(location.search).get("symbol") || "";
const RANGE = new URLSearchParams(location.search).get("range") || "1D";
const SHOW_CANDLES = new URLSearchParams(location.search).get("candles") === "true";
const SHOW_VOLUME = new URLSearchParams(location.search).get("volume") === "true";
const SHOW_EMA9 = new URLSearchParams(location.search).get("ema9") === "true";
const SHOW_EMA20 = new URLSearchParams(location.search).get("ema20") === "true";
const SHOW_EMA50 = new URLSearchParams(location.search).get("ema50") === "true";
const SHOW_VWAP = new URLSearchParams(location.search).get("vwap") === "true";
const SHOW_STRATEGY = new URLSearchParams(location.search).get("strategy") === "true";

let chartConfig = {
  symbol: SYMBOL,
  range: RANGE,
  candles: SHOW_CANDLES,
  volume: SHOW_VOLUME,
  ema9: SHOW_EMA9,
  ema20: SHOW_EMA20,
  ema50: SHOW_EMA50,
  vwap: SHOW_VWAP,
  strategy: SHOW_STRATEGY
};

let livePrice = null;
let liveChange = null;
let liveChangePct = null;
let historyData = null;
let metaData = null;

// Aligned chart data (populated by drawChart for crosshair/tooltip)
let alignedCloses = [];
let alignedOpens = [];
let alignedHighs = [];
let alignedLows = [];
let alignedVolumes = [];
let alignedTimestamps = [];
let currentXFn = null;

// Crosshair state
let crosshairActive = false;
let crosshairIndex = -1;

const canvas = document.getElementById("chartCanvas");
const ctx = canvas.getContext("2d");
const dpr = window.devicePixelRatio || 1;

const crosshairEl = document.getElementById("crosshair");
const crosshairV = crosshairEl.querySelector(".crosshair-v");
const crosshairH = crosshairEl.querySelector(".crosshair-h");
const crosshairYLabel = crosshairEl.querySelector(".crosshair-y-label");
const crosshairXLabel = crosshairEl.querySelector(".crosshair-x-label");
const tooltipEl = document.getElementById("tooltip");
const chartWrap = document.getElementById("chartWrap");

// BroadcastChannel for sync with main window
let channel = null;
try {
  channel = new BroadcastChannel("live-market-dashboard");
} catch (e) {
  console.warn("BroadcastChannel not available in popup:", e);
}
if (channel) {
  channel.onmessage = (e) => {
    if (e.data.type === "priceUpdate" && e.data.symbol === chartConfig.symbol) {
      livePrice = e.data.price;
      liveChange = e.data.change;
      liveChangePct = e.data.changePct;
      updatePriceDisplay();
      drawChart();
    }
    if (e.data.type === "configUpdate" && e.data.symbol === chartConfig.symbol) {
      Object.assign(chartConfig, e.data.config);
      updateRangeButtons();
      updateIndicatorButtons();
      drawChart();
    }
    if (e.data.type === "historyUpdate" && e.data.symbol === chartConfig.symbol) {
      historyData = e.data.history;
      metaData = e.data.meta;
      drawChart();
      renderStats();
    }
  };
}

// Request initial data from main window
function requestSync() {
  if (!channel) { showToast("BroadcastChannel not available"); return; }
  channel.postMessage({ type: "requestSync", symbol: chartConfig.symbol });
  showToast("Requesting data from main window…");
}
document.getElementById("syncBtn").addEventListener("click", requestSync);

// Close handling
window.addEventListener("beforeunload", () => channel?.close());
document.getElementById("closePopupBtn").addEventListener("click", () => window.close());
window.addEventListener("keydown", (e) => { if (e.key === "Escape") window.close(); });

// Crosshair interactions
chartWrap.addEventListener("pointermove", (e) => {
  if (!historyData) return;
  crosshairActive = true;
  const rect = chartWrap.getBoundingClientRect();
  const x = e.clientX - rect.left;
  updateCrosshair(x);
  drawChart();
});
chartWrap.addEventListener("pointerleave", () => {
  crosshairActive = false;
  hideCrosshair();
  drawChart();
});

// Range buttons
const RANGES = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y"];
function updateRangeButtons() {
  const wrap = document.getElementById("rangeBtns");
  wrap.innerHTML = RANGES.map(r => `
    <button class="range-btn ${r === chartConfig.range ? "active" : ""}" data-range="${r}" title="${r}">${r}</button>
  `).join("");
  wrap.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => {
      chartConfig.range = btn.dataset.range;
      updateRangeButtons();
      loadHistory();
      saveConfigToUrl();
    });
  });
}

// Indicator buttons
function updateIndicatorButtons() {
  const wrap = document.getElementById("indicatorBtns");
  const btns = [
    { id: "ema9", label: "EMA 9", active: chartConfig.ema9, class: "ema9" },
    { id: "ema20", label: "EMA 20", active: chartConfig.ema20, class: "ema20" },
    { id: "ema50", label: "EMA 50", active: chartConfig.ema50, class: "ema50" },
    { id: "vwap", label: "VWAP", active: chartConfig.vwap, class: "vwap" },
    { id: "strategy", label: "Strategy", active: chartConfig.strategy, class: "strategy" },
    { id: "candles", label: "Candles", active: chartConfig.candles, class: "" },
    { id: "volume", label: "Volume", active: chartConfig.volume, class: "" }
  ];
  wrap.innerHTML = btns.map(b => `
    <button class="indicator-btn ${b.class} ${b.active ? "active" : ""}" data-ind="${b.id}" title="${b.label}">${b.label}</button>
  `).join("");
  wrap.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.ind;
      chartConfig[id] = !chartConfig[id];
      updateIndicatorButtons();
      drawChart();
      saveConfigToUrl();
    });
  });
}

// Save config to URL (for refresh persistence)
function saveConfigToUrl() {
  const params = new URLSearchParams();
  params.set("symbol", chartConfig.symbol);
  params.set("range", chartConfig.range);
  params.set("candles", chartConfig.candles);
  params.set("volume", chartConfig.volume);
  params.set("ema9", chartConfig.ema9);
  params.set("ema20", chartConfig.ema20);
  params.set("ema50", chartConfig.ema50);
  params.set("vwap", chartConfig.vwap);
  params.set("strategy", chartConfig.strategy);
  history.replaceState(null, "", "?" + params.toString());
}

// Load history from main window via channel (or fetch directly)
async function loadHistory() {
  showToast(`Loading ${chartConfig.symbol} ${chartConfig.range}…`);
  try {
    // Try to get from main window first
    if (channel) {
      channel.postMessage({ type: "requestHistory", symbol: chartConfig.symbol, range: chartConfig.range });
    }
    // Fallback: fetch directly after short delay
    setTimeout(async () => {
      if (!historyData) await fetchHistoryDirect();
    }, 800);
  } catch (e) {
    await fetchHistoryDirect();
  }
}

async function fetchHistoryDirect() {
  try {
    const intervalMap = { "1D": "1m", "5D": "30m", "1M": "30m", "6M": "1d", "YTD": "1d", "1Y": "1d", "5Y": "1wk" };
    const interval = intervalMap[chartConfig.range] || "1d";
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(chartConfig.symbol)}?interval=${interval}&range=${chartConfig.range}&includePrePost=false`;
    const res = await fetch(url);
    const data = await res.json();
    const result = data.chart?.result?.[0];
    if (!result) throw new Error("No data");
    historyData = result;
    metaData = result.meta;
    drawChart();
    updatePriceDisplay();
    renderStats();
  } catch (e) {
    showToast("Failed to load chart data");
    console.error(e);
  }
}

// Price display
function updatePriceDisplay() {
  if (livePrice == null && metaData?.regularMarketPrice != null) {
    livePrice = metaData.regularMarketPrice;
    liveChange = metaData.regularMarketChange;
    liveChangePct = metaData.regularMarketChangePercent;
  }
  document.getElementById("popupTitle").textContent = `${chartConfig.symbol} · ${chartConfig.range}`;
  if (Number.isFinite(livePrice)) {
    const prev = metaData?.chartPreviousClose;
    const chg = Number.isFinite(liveChange) ? liveChange : (Number.isFinite(prev) ? livePrice - prev : 0);
    const pct = Number.isFinite(liveChangePct) ? liveChangePct : (Number.isFinite(prev) && prev > 0 ? (chg / prev) * 100 : 0);
    const sign = chg >= 0 ? "+" : "";

    document.getElementById("priceMain").textContent = livePrice.toFixed(2);
    const changeEl = document.getElementById("priceChange");
    changeEl.textContent = `${sign}${chg.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
    changeEl.className = "price-change " + (chg >= 0 ? "positive" : "negative");
    document.title = `${chartConfig.symbol} ${livePrice.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
  }
}

// Stats bar rendering
function renderStats() {
  if (!metaData) return;
  const statsRow = document.getElementById("statsRow");
  const stats = [];
  if (metaData.regularMarketVolume != null) stats.push({ label: "Vol", value: compact(metaData.regularMarketVolume) });
  if (metaData.marketCap != null) stats.push({ label: "Mkt Cap", value: compact(metaData.marketCap) });
  statsRow.innerHTML = stats.map(s => `
    <div class="stat"><span class="stat-label">${s.label}</span><span class="stat-value">${s.value}</span></div>
  `).join("");

  // 52-week track
  if (metaData.fiftyTwoWeekHigh != null && metaData.fiftyTwoWeekLow != null) {
    const low = metaData.fiftyTwoWeekLow, high = metaData.fiftyTwoWeekHigh;
    const pos = livePrice != null ? Math.max(0, Math.min(1, (livePrice - low) / (high - low))) : 0.5;
    document.getElementById("week52Low").textContent = low.toFixed(2);
    document.getElementById("week52High").textContent = high.toFixed(2);
    document.getElementById("week52Fill").style.width = `${pos * 100}%`;
    document.getElementById("week52Marker").style.left = `${pos * 100}%`;
  }
}

function compact(n) {
  if (n >= 1e12) return (n/1e12).toFixed(2) + "T";
  if (n >= 1e9) return (n/1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n/1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n/1e3).toFixed(1) + "K";
  return n.toLocaleString();
}

// Chart drawing
function drawChart() {
  if (!historyData) return drawEmptyState();
  const quotes = historyData.indicators?.quote?.[0];
  if (!quotes) return drawEmptyState();

  // Build aligned points like dashboard.js extractPoints - iterate by index
  const timestamps = historyData.timestamp || [];
  const closes = quotes.close || [];
  const opens = quotes.open || [];
  const highs = quotes.high || [];
  const lows = quotes.low || [];
  const volumes = quotes.volume || [];

  const points = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = Number(closes[i]);
    if (!Number.isFinite(close)) continue;
    const pt = { t: Number(timestamps[i]), p: close };
    const o = Number(opens[i]);
    const h = Number(highs[i]);
    const l = Number(lows[i]);
    const v = Number(volumes[i]);
    if (opens[i] != null && Number.isFinite(o) && o > 0) pt.o = o;
    if (highs[i] != null && Number.isFinite(h) && h > 0) pt.h = h;
    if (lows[i] != null && Number.isFinite(l) && l > 0) pt.l = l;
    if (volumes[i] != null && Number.isFinite(v) && v >= 0) pt.v = v;
    points.push(pt);
  }

  if (!points.length) return drawEmptyState();

  // Extract aligned arrays for local drawing functions and crosshair
  alignedCloses = points.map(pt => pt.p);
  alignedOpens = points.map(pt => pt.o ?? pt.p);
  alignedHighs = points.map(pt => pt.h ?? pt.p);
  alignedLows = points.map(pt => pt.l ?? pt.p);
  alignedVolumes = points.map(pt => pt.v ?? 0);
  alignedTimestamps = points.map(pt => pt.t);

  // Resize canvas
  const rect = chartWrap.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  canvas.style.width = rect.width + "px";
  canvas.style.height = rect.height + "px";
  ctx.scale(dpr, dpr);

  const width = rect.width;
  const height = rect.height;
  const volumeH = chartConfig.volume && alignedVolumes.length ? 70 : 0;
  const padding = { top: 16, right: 72, bottom: volumeH + 36, left: 72 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom - volumeH;

  const minPrice = Math.min(...alignedLows);
  const maxPrice = Math.max(...alignedHighs);
  const priceRange = maxPrice - minPrice || 1;

  // Time-based x scaling for 1D, index-based for other ranges
  let x;
  if (chartConfig.range === "1D" && metaData && Number.isFinite(metaData.regStart) && Number.isFinite(metaData.regEnd)) {
    const tMin = metaData.regStart;
    const tMax = metaData.regEnd;
    const timeRange = tMax - tMin;
    if (timeRange > 0) {
      x = (t) => padding.left + ((t - tMin) / timeRange) * plotW;
    } else {
      x = (i) => padding.left + (i / (alignedCloses.length - 1)) * plotW;
    }
  } else {
    x = (i) => padding.left + (i / (alignedCloses.length - 1)) * plotW;
  }
  const y = (price) => padding.top + (1 - (price - minPrice) / priceRange) * plotH;

  // Store x function for crosshair
  currentXFn = x;

  // Clear
  ctx.clearRect(0, 0, width, height);

  const col = getThemeColors();
  const isTimeBased = chartConfig.range === "1D" && metaData && Number.isFinite(metaData.regStart) && Number.isFinite(metaData.regEnd) && metaData.regEnd > metaData.regStart;
  const xAtIdx = isTimeBased ? (i) => x(alignedTimestamps[i]) : x;
  const pad = { t: padding.top, r: padding.right, b: padding.bottom, l: padding.left };

  try {
    // Subtle background grid
    coreDrawGrid(ctx, width, height, pad, plotW, plotH, col);

    // 1D previous-close reference line
    const prevClose = metaData?.chartPreviousClose;
    if (chartConfig.range === "1D" && Number.isFinite(prevClose) && prevClose >= minPrice && prevClose <= maxPrice) {
      const pyPrev = y(prevClose);
      ctx.save();
      ctx.strokeStyle = col.base;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(padding.left, pyPrev);
      ctx.lineTo(width - padding.right + 4, pyPrev);
      ctx.stroke();
      ctx.restore();
    }

    // Volume area (drawn first so it's behind)
    if (chartConfig.volume && alignedVolumes.length) {
      let vmax = 0;
      const volItems = points.map((pt, i) => {
        const v = Number.isFinite(pt.v) ? pt.v : 0;
        if (v > vmax) vmax = v;
        const o = pt.o ?? pt.p;
        return { xx: xAtIdx(i), v, up: pt.p >= o };
      });
      coreDrawVolume(ctx, volItems, vmax, Math.max(1, volumeH - 12), height - padding.bottom + volumeH, plotW, col, compact);
    }

    // Candlesticks or line
    if (chartConfig.candles) {
      const candles = points.map(pt => ({
        t: pt.t,
        o: pt.o ?? pt.p,
        h: pt.h ?? pt.p,
        l: pt.l ?? pt.p,
        c: pt.p
      }));
      coreDrawCandles(ctx, candles, xAtIdx, y, col);
    } else {
      const prev = prevClose ?? alignedCloses[0];
      const positive = alignedCloses[alignedCloses.length - 1] >= prev;
      coreDrawLine(ctx, points, xAtIdx, y, padding.top, plotH, positive, col);

      // Glowing live endpoint dot on 1D line charts
      if (chartConfig.range === "1D" && points.length) {
        const lxEnd = xAtIdx(points.length - 1);
        const lyEnd = y(alignedCloses[alignedCloses.length - 1]);
        ctx.save();
        ctx.fillStyle = `rgba(${positive ? col.upRgb : col.downRgb}, .24)`;
        ctx.beginPath();
        ctx.arc(lxEnd, lyEnd, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = positive ? col.up : col.down;
        ctx.beginPath();
        ctx.arc(lxEnd, lyEnd, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Indicators + top-left legend labels
    const fmtPrice = (v, h = 2) => Number(v).toFixed(h);
    let lx = padding.left + 8;
    const emaSet = new Set();
    if (chartConfig.ema9) emaSet.add(9);
    if (chartConfig.ema20) emaSet.add(20);
    if (chartConfig.ema50) emaSet.add(50);
    if (emaSet.size) {
      const emaInfo = coreDrawEMA(ctx, alignedCloses, null, xAtIdx, y, emaSet, col);
      lx = coreDrawEMALabels(ctx, emaInfo, lx, padding.top + 8, 2, col, fmtPrice);
    }

    if (chartConfig.vwap && chartConfig.range === "1D" && alignedVolumes.length) {
      const vwapInfo = coreDrawVWAP(ctx, points, null, xAtIdx, y, col);
      coreDrawVWAPLabel(ctx, vwapInfo.line, lx, padding.top + 8, 2, col, fmtPrice);
    }

    if (chartConfig.strategy && chartConfig.ema9 && chartConfig.vwap && chartConfig.range === "1D") {
      const ema9Line = ema(alignedCloses, 9);
      const vwapPts = points.map(pt => ({ p: pt.p, v: Number.isFinite(pt.v) ? pt.v : 0 }));
      const signals = detectStrategySignals(ema9Line, vwap(vwapPts));
      coreDrawStrategySignals(ctx, signals, null, xAtIdx, y, col);
    }

    // Live price line + right-axis price pill on 1D
    const activePrice = Number.isFinite(livePrice) ? livePrice : alignedCloses[alignedCloses.length - 1];
    if (Number.isFinite(activePrice) && activePrice >= minPrice && activePrice <= maxPrice) {
      if (livePrice != null) {
        coreDrawLivePriceLine(ctx, livePrice, y, padding.left, padding.right, width, col, 2, fmtPrice);
      }
      if (chartConfig.range === "1D") {
        const py = y(activePrice);
        const positive = !(activePrice < (prevClose ?? alignedCloses[0]));
        const label = activePrice.toFixed(2);
        ctx.save();
        ctx.font = "600 10px system-ui, sans-serif";
        const pw = ctx.measureText(label).width + 10;
        const ph = 16;
        const px = width - padding.right + 5;
        ctx.fillStyle = positive ? col.up : col.down;
        ctx.beginPath();
        ctx.roundRect(px, py - ph / 2, pw, ph, 3);
        ctx.fill();
        ctx.fillStyle = "#0b0e13";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, px + 5, py + 0.5);
        ctx.restore();
      }
    }

    // Crosshair overlay
    if (crosshairActive && crosshairIndex >= 0) {
      drawCrosshair(crosshairIndex, xAtIdx, y, width, height, padding, alignedCloses, alignedOpens, alignedHighs, alignedLows, alignedVolumes, alignedTimestamps);
    }

    // Axis labels
    drawYAxis(minPrice, maxPrice, priceRange, padding, plotH);
    drawXAxis(alignedTimestamps, x, width, height, padding, plotH, volumeH);
  } catch (err) {
    console.error("Chart draw error:", err);
    // Don't clear canvas on error - leave previous frame visible
  }
}

function drawEmptyState() {
  const rect = chartWrap.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  canvas.style.width = rect.width + "px";
  canvas.style.height = rect.height + "px";
  ctx.scale(dpr, dpr);
  ctx.fillStyle = getColor("--muted");
  ctx.font = "14px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Loading chart…", rect.width / 2, rect.height / 2);
}

function drawCrosshair(index, x, y, width, height, padding, closes, opens, highs, lows, volumes, timestamps) {
  const px = x(index);
  const py = y(closes[index]);

  // Crosshair lines
  crosshairV.style.left = `${px}px`;
  crosshairV.style.top = `${padding.top}px`;
  crosshairV.style.height = `${height - padding.top - padding.bottom}px`;

  crosshairH.style.left = `${padding.left}px`;
  crosshairH.style.top = `${py}px`;
  crosshairH.style.width = `${width - padding.left - padding.right}px`;

  // Y-axis label (price)
  crosshairYLabel.style.top = `${py - 10}px`;
  crosshairYLabel.textContent = closes[index].toFixed(2);

  // X-axis label (time)
  crosshairXLabel.style.left = `${px - 30}px`;
  const ts = timestamps[index] * 1000;
  const label = chartConfig.range === "1D"
    ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
  crosshairXLabel.textContent = label;

  // Tooltip
  const change = closes[index] - opens[index];
  const changePct = opens[index] ? (change / opens[index]) * 100 : 0;
  tooltipEl.style.left = `${Math.min(px + 16, width - 200)}px`;
  tooltipEl.style.top = `${Math.max(py - 80, padding.top + 8)}px`;
  tooltipEl.innerHTML = `
    <div class="tooltip-row"><strong>${label}</strong></div>
    <div class="tooltip-row">O ${opens[index].toFixed(2)}  H ${highs[index].toFixed(2)}  L ${lows[index].toFixed(2)}  C ${closes[index].toFixed(2)}</div>
    <div class="tooltip-row ${change >= 0 ? "positive" : "negative"}">${change >= 0 ? "+" : ""}${change.toFixed(2)} (${change >= 0 ? "+" : ""}${changePct.toFixed(2)}%)</div>
    ${volumes[index] != null ? `<div class="tooltip-row">Vol ${compact(volumes[index])}</div>` : ""}
  `;
  tooltipEl.style.opacity = "1";

  crosshairEl.style.opacity = "1";
}

function hideCrosshair() {
  crosshairEl.style.opacity = "0";
  tooltipEl.style.opacity = "0";
}

function updateCrosshair(clientX) {
  if (!alignedCloses.length || !currentXFn) return;

  // Use the stored currentXFn which is time-based for 1D, index-based for others
  const x = currentXFn;

  // Find closest point
  let bestIdx = 0;
  let bestDist = Infinity;
  if (alignedTimestamps.length > 0 && typeof alignedTimestamps[0] === 'number' && x(alignedTimestamps[0]) !== x(0)) {
    // Time-based x
    for (let i = 0; i < alignedCloses.length; i++) {
      const dist = Math.abs(x(alignedTimestamps[i]) - clientX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  } else {
    // Index-based x
    for (let i = 0; i < alignedCloses.length; i++) {
      const dist = Math.abs(x(i) - clientX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }
  crosshairIndex = bestIdx;
}

function drawYAxis(minPrice, maxPrice, priceRange, padding, plotH) {
  ctx.fillStyle = getColor("--chart-axis");
  ctx.font = "10px ui-monospace, SFMono-Regular, 'SF Mono', Consolas, monospace";
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const price = maxPrice - (i / 4) * priceRange;
    const py = padding.top + (i / 4) * plotH;
    ctx.fillText(price.toFixed(2), padding.left - 10, py + 3);
  }
}

function drawXAxis(timestamps, x, width, height, padding, plotH, volumeH) {
  ctx.fillStyle = getColor("--chart-axis");
  ctx.font = "10px ui-monospace, SFMono-Regular, 'SF Mono', Consolas, monospace";
  ctx.textAlign = "center";
  const numLabels = 5;
  const labelY = height - padding.bottom + (volumeH ? 22 : 16);
  const isTimeBased = timestamps.length > 0 && typeof timestamps[0] === 'number' && x(timestamps[0]) !== x(0);
  for (let i = 0; i < numLabels; i++) {
    const idx = Math.floor((i / (numLabels - 1)) * (timestamps.length - 1));
    const ts = timestamps[idx] * 1000;
    const label = chartConfig.range === "1D"
      ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
    const xx = isTimeBased ? x(timestamps[idx]) : x(idx);
    ctx.fillText(label, xx, labelY);
  }
}

function getColor(varName) {
  return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || "#888";
}

// Toast
function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 3000);
}

// Init
updateRangeButtons();
updateIndicatorButtons();
loadHistory();
requestSync();

// Periodic sync request
setInterval(requestSync, 30000);