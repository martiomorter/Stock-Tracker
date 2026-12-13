"use strict";

import { decodePricingData } from "./yahoo-protobuf.js";

// Live Market Dashboard v2.5
// ChartCore is loaded via chart-core.js script tag (not ES module)
const {
  EMA_PERIODS,
  RANGE_CONFIG,
  getThemeColors,
  invalidateThemeColors,
  getBarSeconds,
  ema,
  vwap,
  detectStrategySignals,
  buildCandles,
  lineBars,
  lastIndexAtOrBefore,
  sanitizeOneDayPoints,
  drawGrid,
  drawCandles,
  drawLine,
  drawEMA,
  drawEMALabels,
  drawVWAP,
  drawVWAPLabel,
  drawStrategySignals,
  drawVolume,
  drawLivePriceLine
} = window.ChartCore || {};

// Live Market Dashboard v2.4

const APP_NAME = "Live Market Dashboard";

const MARKET_DEFAULTS = [
  { symbol: "^GSPC", label: "S&P 500" },
  { symbol: "^GSPTSE", label: "S&P/TSX Composite" },
  { symbol: "^DJI", label: "Dow 30" },
  { symbol: "^IXIC", label: "Nasdaq" },
  { symbol: "^RUT", label: "Russell 2000" },
  { symbol: "^VIX", label: "VIX" },
  { symbol: "CAD=X", label: "USD/CAD" },
  { symbol: "GC=F", label: "Gold" }
];

const MAX_CARDS = 24;
const MAX_MARKETS = 16;
const MAX_LISTS = 12;

const DEFAULTS = [
  { exchange: "TSX", ticker: "SHOP", range: "1D" },
  { exchange: "TSX", ticker: "RY", range: "1D" },
  { exchange: "US", ticker: "NVDA", range: "1D" },
  { exchange: "US", ticker: "AAPL", range: "1D" }
];

const cards = [];
const marketItems = [];
const positions = [];
const state = {
  ws: null,
  reconnectTimer: null,
  heartbeatTimer: null,
  reconnectAttempt: 0,
  subscribed: new Set(),
  lastTickAt: 0,
  fallbackTimer: null,
  dayTimer: null,
  freshTimer: null,
  cacheTimer: null,
  watchRaf: null,
  tickRaf: null,
  resizeRaf: null,
  dirtyTickCards: new Set(),
  dirtyTickMarkets: new Set(),
  dirtyTickPositions: new Set(),
  portfolioSummaryDirty: false,
  view: "charts",
  sort: { key: null, dir: 1 },
  dataFailures: 0,
  lastFetchError: "",
  lastFetchOkAt: 0,
  exHtml: null,
  dragMarket: null,
  infoItem: null,
  dailyAt: 0,
  watchlists: [],
  activeId: null,
  dragCard: null,
  armed: null,
  restoring: false,
  lastBackupAt: 0,
  colourMode: "default",
  portfolioCurrency: "separate",
  showExtendedHours: true,
  priceAlerts: [],  // Array of { id, symbol, type, value, enabled, triggeredAt, sound }
  alertHistory: []  // Array of { symbol, type, value, price, message, time, webhookSent }
};

const HIST_CACHE_PREFIX = "histCache:";
let histCache = {};
const dirtyHistKeys = new Set();
const removedHistKeys = new Set();
let legacyHistCachePresent = false;

function money(v, hint = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const decimals = n >= 1000 ? Math.min(hint, 2) : Math.max(2, Math.min(hint, 4));
  return n.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function compact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1
  }).format(n);
}

function rawInputToYahoo(exchange, raw) {
  const ticker = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");

  if (!ticker) return "";
  if (ticker.includes(".") || ticker.startsWith("^") || ticker.includes("=") || ticker.includes("-")) {
    return ticker;
  }
  if (exchange === "TSX") return `${ticker}.TO`;
  if (exchange === "TSXV") return `${ticker}.V`;
  return ticker;
}

function inferInputSymbol(symbol) {
  const s = String(symbol || "").toUpperCase();
  if (s.endsWith(".TO")) return { exchange: "TSX", ticker: s.slice(0, -3) };
  if (s.endsWith(".V")) return { exchange: "TSXV", ticker: s.slice(0, -2) };
  return { exchange: "US", ticker: s };
}

function getStoredConfig() {
  return new Promise(resolve => {
    chrome.storage.local.get(null, data => {
      const cols = Number(data.gridCols);
      const loadedCache = {};
      if (data.histCache && typeof data.histCache === "object") {
        Object.assign(loadedCache, data.histCache);
        legacyHistCachePresent = true;
      }
      for (const [k, v] of Object.entries(data)) {
        if (k.startsWith(HIST_CACHE_PREFIX) && v && typeof v === "object") {
          loadedCache[k.slice(HIST_CACHE_PREFIX.length)] = v;
        }
      }
      resolve({
        watchlists: sanitizeWatchlists(data.watchlists, data.cards),
        activeWatchlist: typeof data.activeWatchlist === "string" ? data.activeWatchlist : null,
        positions: Array.isArray(data.positions) ? data.positions : [],
        portfolioHidden: Boolean(data.portfolioHidden),
        gridCols: cols >= 1 && cols <= 4 ? cols : 2,
        viewMode: data.viewMode === "list" || data.viewMode === "heatmap" ? data.viewMode : "charts",
        marketList: Array.isArray(data.marketList)
          ? data.marketList.filter(m => m && typeof m.symbol === "string" && m.symbol)
          : MARKET_DEFAULTS.map(m => ({ ...m })),
        histCache: loadedCache,
        lastBackupAt: Number(data.lastBackupAt) || 0,
        colourMode: data.colourMode === "cb" ? "cb" : "default",
        portfolioCurrency: data.portfolioCurrency === "CAD" || data.portfolioCurrency === "USD" ? data.portfolioCurrency : "separate",
        showExtendedHours: data.showExtendedHours !== false,
        priceAlerts: Array.isArray(data.priceAlerts) ? data.priceAlerts : [],
        alertHistory: Array.isArray(data.alertHistory) ? data.alertHistory : []
      });
    });
  });
}

// Everything the extension persists, in one place. Used for saving and for backups.
function buildSettings() {
  return {
    ...(state.watchlists.length
      ? { watchlists: (syncActiveList(), state.watchlists), activeWatchlist: state.activeId }
      : {}),
    gridCols: Number(document.getElementById("colsSelect")?.value) || 2,
    viewMode: state.view,
    colourMode: state.colourMode,
    portfolioCurrency: state.portfolioCurrency,
    showExtendedHours: state.showExtendedHours,
    marketList: marketItems.map(m => ({ symbol: m.symbol, label: m.label })),
    positions: positions.map(p => ({
      symbol: p.symbolInput.value.trim().toUpperCase(),
      shares: p.sharesInput.value,
      avgCost: p.costInput.value
    })).filter(p => p.symbol || p.shares || p.avgCost),
    portfolioHidden: document.querySelector(".portfolio-panel")?.classList.contains("portfolio-hidden") || false,
    priceAlerts: state.priceAlerts.filter(a => a.enabled),
    alertHistory: state.alertHistory.slice(-100)  // Keep last 100 entries
  };
}

function saveConfig() {
  if (state.restoring) return;          // a restore is replacing storage; don't write the old state back
  chrome.storage.local.set(buildSettings());
}

function buildCards(config) {
  config.forEach(initial => createCard(initial));
}

function createCard(initial = {}) {
  const host = document.createElement("article");
  host.className = "stock-card";
  document.getElementById("grid").appendChild(host);
  host.appendChild(document.getElementById("cardTemplate").content.cloneNode(true));

  const c = {
    host,
    exchange: host.querySelector(".exchange"),
    ticker: host.querySelector(".ticker"),
    loadBtn: host.querySelector(".load-btn"),
    removeBtn: host.querySelector(".remove-card-btn"),
    alertBtn: host.querySelector(".alert-btn"),
    optionsBtn: host.querySelector(".options-btn"),
    popoutBtn: host.querySelector(".popout-btn"),
    statusBadge: host.querySelector(".status-badge"),
    company: host.querySelector(".company"),
    symbolName: host.querySelector(".symbol-name"),
    strategyBadge: host.querySelector(".strategy-badge"),
    price: host.querySelector(".price"),
    change: host.querySelector(".change"),
    marketLabel: host.querySelector(".market-label"),
    tickLight: host.querySelector(".tick-light"),
    canvas: host.querySelector(".chart"),
    chartWrap: host.querySelector(".chart-wrap"),
    crosshair: host.querySelector(".crosshair"),
    tooltip: host.querySelector(".tooltip"),
    message: host.querySelector(".chart-message"),
    statOpen: host.querySelector(".stat-open"),
    statHigh: host.querySelector(".stat-high"),
    statLow: host.querySelector(".stat-low"),
    statPrev: host.querySelector(".stat-prev"),
    statVolume: host.querySelector(".stat-volume"),
    statBid: host.querySelector(".stat-bid"),
    statAsk: host.querySelector(".stat-ask"),
    statTime: host.querySelector(".stat-time"),
    rangeButtons: [...host.querySelectorAll(".rangebar button")],
    resolutionLabel: host.querySelector(".resolution-label"),
    range: initial.range || "1D",
    chartType: initial.chart === "candle" ? "candle" : "line",
    showVolume: initial.vol !== false,
    emaSet: new Set((Array.isArray(initial.ema) ? initial.ema : []).map(Number).filter(p => EMA_PERIODS.includes(p))),
    showVwap: initial.vwap !== false,
    showStrategy: initial.strategy !== false,
    year: null,
    yearAt: 0,
    rangeChangeEl: host.querySelector(".range-change"),
    r52Wrap: host.querySelector(".range52"),
    r52Low: host.querySelector(".r52-low"),
    r52High: host.querySelector(".r52-high"),
    r52Dot: host.querySelector(".r52-dot"),
    symbol: "",
    points: [],
    meta: {},
    dayMeta: {},
    derivedPrev: NaN,
    regPrice: NaN,
    regTime: NaN,
    extPrice: NaN,
    session: "",
    live: {},
    dayPoints: [],
    lastOk: 0,
    fetchError: null,
    cachedAt: null,
    loadedRange: null,
    row: null,
    rowRefs: null,
    searchUi: null,
    rowDirty: true,
    loadToken: 0,
    resizeObserver: null
  };

  c.exchange.value = initial.exchange || "US";
  c.ticker.value = initial.ticker || "";
  setRangeActive(c, c.range);

  if (!c.ticker.value) {
    c.company.textContent = "Enter a ticker";
    c.marketLabel.textContent = "—";
    c.resolutionLabel.textContent = "—";
    showMessage(c, "Type a symbol above and press Load.");
  }

  c.searchUi = attachSearch(c.ticker, {
    anchor: c.ticker,
    onPick: res => {
      const inferred = inferInputSymbol(res.symbol);
      c.exchange.value = inferred.exchange;
      c.ticker.value = inferred.ticker;
      loadCard(c);
    }
  });
  c.loadBtn.addEventListener("click", () => loadCard(c));
  c.removeBtn.addEventListener("click", () => removeCard(c));
  c.alertBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openAlertModal(c);
  });
  c.optionsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openOptionsModal(c.symbol);
  });
  c.popoutBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openChartPopup(c);
  });
  c.ticker.addEventListener("keydown", e => {
    if (e.key === "Enter") loadCard(c);
  });
  c.ticker.addEventListener("input", () => {
    c.ticker.value = c.ticker.value.toUpperCase();
  });

  c.rangeButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      c.range = btn.dataset.range;
      setRangeActive(c, c.range);
      saveConfig();
      loadHistory(c, false);
      broadcastConfigUpdate(c);
    });
  });

  c.chartButtons = [...host.querySelectorAll(".chart-opts [data-chart]")];
  c.volBtn = host.querySelector(".chart-opts [data-vol]");
  c.emaButtons = [...host.querySelectorAll(".ema-opts [data-ema]")];
  c.vwapBtn = host.querySelector(".chart-opts [data-vwap]");
  c.strategyBtn = host.querySelector(".chart-opts [data-strategy]");
  setChartControls(c);
  c.emaButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const period = Number(btn.dataset.ema);
      if (c.emaSet.has(period)) c.emaSet.delete(period);
      else c.emaSet.add(period);
      setChartControls(c);
      saveConfig();
      drawChart(c);
      broadcastConfigUpdate(c);
    });
  });
  c.vwapBtn?.addEventListener("click", () => {
    c.showVwap = !c.showVwap;
    setChartControls(c);
    saveConfig();
    drawChart(c);
    broadcastConfigUpdate(c);
  });
  c.strategyBtn?.addEventListener("click", () => {
    const enabling = !c.showStrategy;
    if (enabling) {
      // Auto-enable EMA9 and VWAP when enabling Strategy
      c.emaSet.add(9);
      c.showVwap = true;
    }
    c.showStrategy = enabling;
    setChartControls(c);
    saveConfig();
    drawChart(c);
    broadcastConfigUpdate(c);
  });
  c.chartButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      c.chartType = btn.dataset.chart === "candle" ? "candle" : "line";
      setChartControls(c);
      saveConfig();
      drawChart(c);
      broadcastConfigUpdate(c);
    });
  });
  c.volBtn.addEventListener("click", () => {
    c.showVolume = !c.showVolume;
    setChartControls(c);
    saveConfig();
    drawChart(c);
    broadcastConfigUpdate(c);
  });

  // Drag to reorder: the card only becomes draggable while its handle is held, so text selection
  // inside the ticker box and chart hover keep working.
  host.querySelector(".card-handle").addEventListener("pointerdown", () => {
    host.draggable = true;
    state.armed = c;
  });
  host.addEventListener("dragstart", e => {
    if (!host.draggable) return;
    state.dragCard = c;
    host.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", c.symbol || "");
  });
  host.addEventListener("dragend", () => {
    host.draggable = false;
    host.classList.remove("dragging");
    state.dragCard = null;
    state.armed = null;
    clearDragMarks();
  });
  host.addEventListener("dragover", e => {
    if (!state.dragCard || state.dragCard === c) return;
    e.preventDefault();
    host.classList.add("drag-over");
  });
  host.addEventListener("dragleave", () => host.classList.remove("drag-over"));
  host.addEventListener("drop", e => {
    e.preventDefault();
    host.classList.remove("drag-over");
    const dragged = state.dragCard;
    if (dragged && dragged !== c) reorderCards(cards.indexOf(dragged), cards.indexOf(c));
  });

  c.canvas.addEventListener("pointermove", e => showTooltip(c, e));
  c.canvas.addEventListener("pointerleave", () => hideTooltip(c));

  c.resizeObserver = new ResizeObserver(() => drawChart(c));
  c.resizeObserver.observe(c.chartWrap);

  cards.push(c);
  markRowDirty(c);
  return c;
}

function addCard() {
  if (cards.length >= MAX_CARDS) return;
  const c = createCard({ exchange: "US", ticker: "", range: "1D" });
  updateCardControls();
  saveConfig();
  c.host.scrollIntoView({ behavior: "smooth", block: "center" });
  c.ticker.focus();
}

function destroyCard(c) {
  c.loadToken++;
  c.resizeObserver?.disconnect();
  c.host.remove();
  c.row?.remove();
  c.searchUi?.destroy();
}

function removeCard(c) {
  if (cards.length <= 1) return;
  const index = cards.indexOf(c);
  if (index >= 0) cards.splice(index, 1);
  destroyCard(c);
  updateCardControls();
  saveConfig();
  subscribeCurrentSymbols();
}

/* ---------- Chart Popup (Pop-out) ---------- */
let popupChannel = null;

function initPopupChannel() {
  if (popupChannel) return;
  try {
    popupChannel = new BroadcastChannel("live-market-dashboard");
  } catch (e) {
    console.warn("BroadcastChannel not available:", e);
    popupChannel = null;
    return;
  }
  popupChannel.onmessage = (e) => {
    if (e.data.type === "requestSync") {
      const c = cards.find(c => c.symbol === e.data.symbol);
      if (c) sendPopupUpdate(c);
    }
    if (e.data.type === "requestHistory") {
      const c = cards.find(c => c.symbol === e.data.symbol);
      if (c && c.points?.length) {
        popupChannel.postMessage({
          type: "historyUpdate",
          symbol: c.symbol,
          history: c.historyData,
          meta: { ...c.meta, regStart: c.regStart, regEnd: c.regEnd }
        });
      }
    }
    if (e.data.type === "configUpdate") {
      const c = cards.find(c => c.symbol === e.data.symbol);
      if (c) {
        Object.assign(c, e.data.config);
        setChartControls(c);
        drawChart(c);
        saveConfig();
      }
    }
  };
}

function openChartPopup(c) {
  if (!c.symbol) { showToast("Load a symbol first"); return; }
  initPopupChannel();

  const params = new URLSearchParams();
  params.set("symbol", c.symbol);
  params.set("range", c.range);
  params.set("candles", c.chartType === "candle");
  params.set("volume", c.showVolume);
  params.set("ema9", c.emaSet.has(9));
  params.set("ema20", c.emaSet.has(20));
  params.set("ema50", c.emaSet.has(50));
  params.set("vwap", c.showVwap);
  params.set("strategy", c.showStrategy);
  // Pass current theme for consistent colors
  params.set("theme", document.documentElement.dataset.theme || "terminal");
  params.set("colours", document.documentElement.dataset.colours || "default");

  const url = `chart-popup.html?${params.toString()}`;
  window.open(url, `chart-${c.symbol}`, "width=1000,height=700,noopener,noreferrer");
  showToast(`Opened ${c.symbol} chart in new window`);
}

function sendPopupUpdate(c) {
  if (!popupChannel || !c.symbol) return;
  popupChannel.postMessage({
    type: "priceUpdate",
    symbol: c.symbol,
    price: c.live?.price ?? c.regPrice,
    change: c.live?.change ?? (c.regPrice - c.dayMeta?.previousClose),
    changePct: c.live?.changePercent ?? c.meta?.regularMarketChangePercent
  });
}

// Call sendPopupUpdate when price updates - add to updateLivePrice or similar
function broadcastPriceUpdate(c) {
  sendPopupUpdate(c);
}

function broadcastConfigUpdate(c) {
  if (!popupChannel || !c.symbol) return;
  popupChannel.postMessage({
    type: "configUpdate",
    symbol: c.symbol,
    config: {
      range: c.range,
      chartType: c.chartType,
      showVolume: c.showVolume,
      emaSet: Array.from(c.emaSet),
      showVwap: c.showVwap,
      showStrategy: c.showStrategy
    }
  });
}

function broadcastHistoryUpdate(c) {
  if (!popupChannel || !c.symbol || !c.points?.length) return;
  popupChannel.postMessage({
    type: "historyUpdate",
    symbol: c.symbol,
    history: c.historyData,
    meta: c.meta
  });
}

function clearDragMarks() {
  document.querySelectorAll(".drag-over").forEach(n => n.classList.remove("drag-over"));
}

function reorderCards(from, to) {
  if (from === to || from < 0 || to < 0) return;
  moveItem(cards, from, to);
  const grid = document.getElementById("grid");
  cards.forEach(c => grid.appendChild(c.host));
  const body = document.getElementById("watchBody");
  if (state.sort.key) sortWatchRows();
  else cards.filter(c => c.row).forEach(c => body.appendChild(c.row));
  saveConfig();
}

function updateCardControls() {
  cards.forEach(c => { c.removeBtn.disabled = cards.length <= 1; });
  const addBtn = document.getElementById("addCardBtn");
  if (addBtn) {
    addBtn.disabled = cards.length >= MAX_CARDS;
    addBtn.title = cards.length >= MAX_CARDS ? `Maximum of ${MAX_CARDS} charts` : "Add another chart";
  }
}

function applyGridCols(n) {
  const cols = Math.min(4, Math.max(1, Number(n) || 2));
  const grid = document.getElementById("grid");
  grid.classList.remove("cols-1", "cols-2", "cols-3", "cols-4");
  grid.classList.add(`cols-${cols}`);
  const select = document.getElementById("colsSelect");
  if (select) select.value = String(cols);
}

function setRangeActive(c, range) {
  c.rangeButtons.forEach(btn => btn.classList.toggle("active", btn.dataset.range === range));
}

async function loadCard(c) {
  const nextSymbol = rawInputToYahoo(c.exchange.value, c.ticker.value);
  if (!nextSymbol) return;

  if (c.symbol && state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ unsubscribe: [c.symbol] }));
    state.subscribed.delete(c.symbol);
  }

  c.symbol = nextSymbol;
  c.symbolName.textContent = c.symbol;
  updateAlertButton(c);
  c.company.textContent = "Loading…";
  c.price.textContent = "—";
  c.change.textContent = "—";
  c.live = {};
  c.points = [];
  c.dayPoints = [];
  c.meta = {};
  c.dayMeta = {};
  c.lastOk = 0;
  c.fetchError = null;
  c.cachedAt = null;
  c.loadedRange = null;
  c.year = null;
  c.yearAt = 0;
  c.derivedPrev = NaN;
  c.regPrice = NaN;
  c.regTime = NaN;
  c.extPrice = NaN;
  c.session = "";
  c.statBid.textContent = "—";
  c.statAsk.textContent = "—";
  c.marketLabel.textContent = "Loading";
  saveConfig();

  await loadHistory(c, true);
  subscribeCurrentSymbols();
  // Ensure chart renders after DOM layout settles
  requestAnimationFrame(() => drawChart(c));
}

/* Network layer: at most NET.max requests in flight (24 cards would otherwise fire ~50
   requests at once and trigger HTTP 429), retry with exponential backoff on transient
   failures, and a shared pause when Yahoo says "slow down". */
const NET = { active: 0, max: 6, queue: [], pausedUntil: 0 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

function withNetSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      NET.active++;
      fn().then(resolve, reject).finally(() => {
        NET.active--;
        const next = NET.queue.shift();
        if (next) next();
      });
    };
    if (NET.active < NET.max) run();
    else NET.queue.push(run);
  });
}

function flaggedError(message, flags) {
  return Object.assign(new Error(message), flags);
}

async function fetchChartOnce(host, symbol, query) {
  const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;
  let response;
  try {
    response = await fetch(url, { cache: "no-store" });
  } catch {
    throw flaggedError("Network error reaching the market data service", { retryable: true });
  }

  if (response.status === 429) {
    const retryAfter = Number(response.headers?.get?.("Retry-After"));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 15) * 1000 : 4000;
    NET.pausedUntil = Math.max(NET.pausedUntil, Date.now() + waitMs);
    throw flaggedError("The market data service is rate limiting requests (HTTP 429)", { retryable: true });
  }
  if (response.status >= 500) {
    throw flaggedError(`Market data server error (HTTP ${response.status})`, { retryable: true });
  }
  if (response.status === 404) {
    throw flaggedError("Symbol not found (HTTP 404)", { fatal: true });
  }
  if (!response.ok) {
    throw flaggedError(`Market data service returned HTTP ${response.status}`, { retryable: true });
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw flaggedError("Unreadable response from the market data service", { retryable: true });
  }
  const result = payload?.chart?.result?.[0];
  if (!result) {
    throw flaggedError(payload?.chart?.error?.description || "No chart data returned", {});
  }
  return result;
}

function noteFetchOk() {
  state.dataFailures = 0;
  state.lastFetchOkAt = Date.now();
  updateDataHealth();
}

function noteFetchFailure(err) {
  state.dataFailures += 1;
  state.lastFetchError = err?.message || "Request to the market data service failed";
  updateDataHealth();
}

async function fetchYahooChart(symbol, params) {
  const query = params instanceof URLSearchParams ? params : new URLSearchParams(params);
  const MAX_ATTEMPTS = 3;
  let lastError = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(600 * 3 ** (attempt - 1) + Math.random() * 300); // ~0.6s, ~1.8s
    let retryable = false;

    for (const host of YAHOO_HOSTS) {
      const wait = NET.pausedUntil - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        const result = await withNetSlot(() => fetchChartOnce(host, symbol, query));
        noteFetchOk();
        return result;
      } catch (err) {
        lastError = err;
        if (err.fatal) { noteFetchOk(); throw err; }   // Yahoo answered; the symbol is the problem
        if (err.retryable) retryable = true;
      }
    }

    if (!retryable) { noteFetchOk(); break; }          // Yahoo answered, just without data
  }

  if (lastError?.retryable) noteFetchFailure(lastError);
  throw lastError || new Error("Request to the market data service failed");
}

function extractPoints(result) {
  const timestamps = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] || {};
  const closes = quote.close || [];
  const opens = quote.open || [];
  const highs = quote.high || [];
  const lows = quote.low || [];
  const vols = quote.volume || [];
  const points = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = Number(closes[i]);
    if (!Number.isFinite(close)) continue;
    const pt = { t: Number(timestamps[i]), p: close };
    const o = Number(opens[i]);
    const h = Number(highs[i]);
    const l = Number(lows[i]);
    const v = Number(vols[i]);
    if (opens[i] != null && Number.isFinite(o) && o > 0) pt.o = o;
    if (highs[i] != null && Number.isFinite(h) && h > 0) pt.h = h;
    if (lows[i] != null && Number.isFinite(l) && l > 0) pt.l = l;
    if (vols[i] != null && Number.isFinite(v) && v >= 0) pt.v = v;
    points.push(pt);
  }
  return { points, quote };
}

function localSessionKey(ts, tz) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date(Number(ts) * 1000));
    const get = type => parts.find(p => p.type === type)?.value || "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return new Date(Number(ts) * 1000).toISOString().slice(0, 10);
  }
}

function latestSessionPoints(points, tz) {
  if (!points.length) return points;
  const groups = new Map();
  for (const pt of points) {
    const key = localSessionKey(pt.t, tz);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pt);
  }
  const keys = [...groups.keys()].sort();
  return groups.get(keys.at(-1)) || points;
}

function median(values) {
  const a = values.filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/* HELPERS START
   Daily-change maths.

   Yahoo's chart API reports chartPreviousClose as the close BEFORE THE FIRST BAR
   OF THE REQUESTED RANGE. A 5d / 1mo / 5y request therefore returns a close from
   days, weeks or years ago, not yesterday's close. The daily % must be anchored to
   chartPreviousClose from a dedicated range=1d request ("dayMeta"), never from the
   meta of whatever range the chart happens to be showing.

   Live ticks are classified as regular-session or extended-hours per tick. Only
   regular-session prices feed the headline price / daily %. Extended-hours prices
   are shown separately in the card header. */

function normTs(v) {
  let n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  if (n > 10_000_000_000) n /= 1000;
  return n;
}

function positiveNumber(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return NaN;
}

// Cards carry a separate dayMeta; market items and positions only ever fetch range=1d,
// so their meta already is day meta.
function dayMetaOf(e) { return e.dayMeta || e.meta || {}; }

function prevCloseOf(e) {
  const m = dayMetaOf(e);
  return positiveNumber(m.chartPreviousClose, m.regularMarketPreviousClose, m.previousClose, e.derivedPrev);
}

function regularPriceOf(e) {
  const m = dayMetaOf(e);
  return positiveNumber(e.regPrice, m.regularMarketPrice, e.points?.at(-1)?.p);
}

// Adopt the regular price from a fresh chart meta if it is newer than what we hold.
function absorbMeta(e, meta) {
  if (!meta) return;
  const p = Number(meta.regularMarketPrice);
  const t = Number(meta.regularMarketTime);
  if (!Number.isFinite(p) || p <= 0) return;
  if (!Number.isFinite(e.regTime) || !(t < e.regTime)) {
    e.regPrice = p;
    e.regTime = Number.isFinite(t) ? t : e.regTime;
  }
}

function isRegularTick(e, tick) {
  if (tick.market_hours === 1) return true;
  // Protobuf omits enum value 0, so "no market_hours" can mean pre-market. Fall back
  // to the exchange's regular trading window from the chart meta.
  const meta = dayMetaOf(e);
  const reg = meta.currentTradingPeriod?.regular;
  // For 24/7 assets (crypto, forex), there's no regular session - treat all ticks as regular.
  if (!reg) return true;
  const ts = normTs(tick.time);
  return Boolean(Number.isFinite(ts) && ts >= Number(reg.start) && ts <= Number(reg.end));
}

function getEffectiveShowExtendedHours() {
  if (state.showExtendedHours !== "auto") return state.showExtendedHours;
  // Auto mode: hide extended hours when market is in regular session
  // 1. Check live session from ticks
  if (cards.some(c => c.session === "Regular")) return false;
  // 2. Check chart meta trading periods (works at load time before ticks)
  const now = Date.now() / 1000;
  for (const c of cards) {
    const reg = c.meta?.currentTradingPeriod?.regular;
    if (reg && Number.isFinite(reg.start) && Number.isFinite(reg.end)) {
      if (now >= Number(reg.start) && now <= Number(reg.end)) return false;
    }
    // Also check dayMeta for 1D charts
    const dayReg = c.dayMeta?.currentTradingPeriod?.regular;
    if (dayReg && Number.isFinite(dayReg.start) && Number.isFinite(dayReg.end)) {
      if (now >= Number(dayReg.start) && now <= Number(dayReg.end)) return false;
    }
  }
  return true;
}

function sessionName(e, tick) {
  if (isRegularTick(e, tick)) return "Regular";
  const reg = dayMetaOf(e).currentTradingPeriod?.regular;
  const ts = normTs(tick.time);
  if (reg && Number.isFinite(ts)) return ts < Number(reg.start) ? "Pre" : "Post";
  if (tick.market_hours === 3) return "Extended";
  return tick.market_hours === 2 ? "Post" : "Pre";
}

// Record a stream tick on a card / market item / position.
function recordTick(e, tick) {
  e.live = { ...(e.live || {}), ...tick };
  const regular = isRegularTick(e, tick);
  e.session = sessionName(e, tick);

  const price = Number(tick.price);
  if (!Number.isFinite(price) || price <= 0) return { regular, accepted: false };

  // Corruption guard only (malformed 0.x ticks), not a volatility limiter.
  const ref = positiveNumber(prevCloseOf(e), e.regPrice);
  if (Number.isFinite(ref) && (price < ref * 0.1 || price > ref * 10)) {
    return { regular, accepted: false };
  }

  if (regular) {
    const ts = normTs(tick.time);
    e.regPrice = price;
    e.regTime = Number.isFinite(ts) ? ts : Date.now() / 1000;
    e.extPrice = NaN;
  } else {
    e.extPrice = price;
  }
  return { regular, accepted: true };
}

function previousSessionClose(points, tz) {
  const lastOfDay = new Map();
  for (const pt of points) lastOfDay.set(localSessionKey(pt.t, tz), pt);
  const keys = [...lastOfDay.keys()].sort();
  return keys.length >= 2 ? lastOfDay.get(keys.at(-2)).p : NaN;
}
/* HELPERS END */



function isPlausibleOneDayTick(c, price) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return false;

  const recent = (c.points || []).slice(-240).map(pt => Number(pt.p)).filter(v => Number.isFinite(v) && v > 0);
  const ref = median(recent) || Number(c.meta?.regularMarketPrice);
  if (!Number.isFinite(ref) || ref <= 0) return true;

  // This is only a corruption guard, not a volatility limiter. A legitimate
  // stock can still move dramatically; an isolated 0.x tick against a $10/$50/$100
  // series cannot pass this test.
  return p >= ref * 0.20 && p <= ref * 5.0;
}

function dayBundle(result, includePrePost) {
  const meta = result.meta || {};
  const { points } = extractPoints(result);
  // When includePrePost is false, filter to only the latest regular session
  // When true, keep all sessions from the most recent trading day
  const latest = includePrePost ? points : latestSessionPoints(points, meta.exchangeTimezoneName);
  const sanitized = sanitizeOneDayPoints(latest, meta);
  return { meta, points: sanitized.points, regStart: sanitized.regStart, regEnd: sanitized.regEnd };
}

async function loadHistory(c, showLoading = true) {
  const symbol = c.symbol || rawInputToYahoo(c.exchange.value, c.ticker.value);
  if (!symbol) return;
  c.symbol = symbol;

  const token = ++c.loadToken;
  const extendedHours = getEffectiveShowExtendedHours();

  // Paint saved data instantly when the chart on screen is not for this range yet.
  if (c.loadedRange !== c.range) applyCachedHistory(c);
  updateRangeChange(c);
  if (showLoading && !c.cachedAt) showMessage(c, "Loading chart…");

  // Dedicated range=1d request: its chartPreviousClose is the true previous
  // session close regardless of which chart range is displayed. It also provides
  // the intraday points used by the watchlist sparklines.
  const dayPromise = fetchYahooChart(symbol, new URLSearchParams({
    range: "1d", interval: "1m", includePrePost: extendedHours ? "true" : "false"
  })).then(r => dayBundle(r, extendedHours)).catch(() => null);

  try {
    let result;
    let points;
    let quote;
    let derivedPrev = NaN;

    if (c.range === "1D") {
      // Yahoo exposes 1-minute data for recent sessions. Pulling 5 days and selecting
      // the newest exchange-local session is more reliable than relying on a sparse 1d response.
      // For crypto/forex, 1m may not be available; fall back to 5m.
      const tryIntervals = ["1m", "5m"];
      // Assign to the outer result/points/quote (declared above) rather than
      // shadowing them with new `let`s, otherwise `result` is still undefined
      // after this block and `result.meta` below throws.
      points = [];
      quote = {};
      let tz = "";
      result = null;

      for (const interval of tryIntervals) {
        result = await fetchYahooChart(symbol, new URLSearchParams({
          range: "5d",
          interval,
          includePrePost: extendedHours ? "true" : "false",
          events: "div,splits"
        }));
        ({ points, quote } = extractPoints(result));
        if (points.length > 0) {
          c.resolutionLabel.textContent = `${interval} ${extendedHours ? "extended" : "regular"} · ${points.length} points`;
          break;
        }
      }

      if (!points.length && result) {
        // Both intervals failed; use whatever we got (may be empty)
        ({ points, quote } = extractPoints(result));
        tz = result.meta?.exchangeTimezoneName;
      } else if (points.length) {
        tz = result.meta?.exchangeTimezoneName;
      }

      derivedPrev = previousSessionClose(points, tz);
      // When extended hours enabled, keep all sessions from the most recent trading day
      // (latestSessionPoints groups by local session date; we want the last day's all sessions)
      if (!extendedHours) {
        points = latestSessionPoints(points, tz);
      } else {
        // Keep only the most recent trading day (all its sessions)
        const groups = new Map();
        for (const pt of points) {
          const key = localSessionKey(pt.t, tz);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(pt);
        }
        const keys = [...groups.keys()].sort();
        points = groups.get(keys.at(-1)) || points;
      }
      const sanitized = sanitizeOneDayPoints(points, result?.meta || {});
      points = sanitized.points;
      c.regStart = sanitized.regStart;
      c.regEnd = sanitized.regEnd;
    } else {
      const cfg = RANGE_CONFIG[c.range] || RANGE_CONFIG["1D"];
      result = await fetchYahooChart(symbol, new URLSearchParams({
        range: cfg.range,
        interval: cfg.interval,
        includePrePost: String(cfg.prepost),
        events: "div,splits"
      }));
      ({ points, quote } = extractPoints(result));
      c.resolutionLabel.textContent = `${cfg.interval} · ${points.length} points`;
    }

    const day = await dayPromise;
    if (token !== c.loadToken) return;

    c.points = points;
    c.meta = result.meta || {};
    c.derivedPrev = derivedPrev;
    if (day) {
      c.dayMeta = day.meta;
      c.dayPoints = day.points;
      absorbMeta(c, day.meta);
    }
    c.loadedRange = c.range;
    c.cachedAt = null;
    c.fetchError = null;
    c.lastOk = Date.now();
    hydrateFromMeta(c, quote);
    hideMessage(c);
    drawChart(c);
    cacheStoreHistory(c);
    ensureYearRange(c);
    broadcastHistoryUpdate(c);
  } catch (err) {
    if (token !== c.loadToken) return;
    c.fetchError = err?.message || "Request to the market data service failed";
    if (c.cachedAt && c.points?.length) {          // keep showing saved data, flagged as cached
      updateCardBadge(c);
      markRowDirty(c);
      return;
    }
    showMessage(c, `Could not load ${symbol}. ${c.fetchError}`);
    c.company.textContent = symbol;
    c.marketLabel.textContent = "Data error";
    c.resolutionLabel.textContent = "No data";
    updateCardBadge(c);
    markRowDirty(c);
  }
}

/* ---------- History cache (chrome.storage.local) ---------- */
const CACHE_MAX_ENTRIES = 100;
const CACHE_MAX_AGE_MS = 7 * 86400e3;
const META_KEEP = [
  "symbol", "currency", "exchangeName", "fullExchangeName", "instrumentType", "longName",
  "shortName", "priceHint", "exchangeTimezoneName", "regularMarketPrice", "regularMarketTime",
  "regularMarketDayHigh", "regularMarketDayLow", "regularMarketVolume", "chartPreviousClose",
  "previousClose", "currentTradingPeriod", "fiftyTwoWeekHigh", "fiftyTwoWeekLow"
];

function slimMeta(meta) {
  const out = {};
  for (const key of META_KEEP) if (meta?.[key] !== undefined) out[key] = meta[key];
  return out;
}

const finiteOrNull = v => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
const round4 = v => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);
const pointToTuple = pt => [pt.t, round4(pt.p), round4(pt.o), round4(pt.h), round4(pt.l), Number.isFinite(pt.v) ? pt.v : null];
const tuplesToPoints = arr => (Array.isArray(arr) ? arr : []).map(([t, p, o, h, l, v]) => {
  const pt = { t, p };
  if (o != null) pt.o = o;
  if (h != null) pt.h = h;
  if (l != null) pt.l = l;
  if (v != null) pt.v = v;
  return pt;
});

function cacheStoreHistory(c) {
  if (!c.symbol || c.points.length < 2) return;
  const extendedHours = getEffectiveShowExtendedHours();
  const cacheKey = `${c.symbol}|${c.range}|${extendedHours ? "ext" : "reg"}`;
  histCache[cacheKey] = {
    t: Date.now(),
    points: c.points.map(pointToTuple),
    dayPoints: c.dayPoints.map(pt => [pt.t, round4(pt.p)]),
    meta: slimMeta(c.meta),
    dayMeta: slimMeta(c.dayMeta),
    derivedPrev: finiteOrNull(c.derivedPrev),
    regPrice: finiteOrNull(c.regPrice),
    regTime: finiteOrNull(c.regTime)
  };
  dirtyHistKeys.add(cacheKey);
  removedHistKeys.delete(cacheKey);
  clearTimeout(state.cacheTimer);
  state.cacheTimer = setTimeout(flushHistCache, 2000);
}

function flushHistCache() {
  state.cacheTimer = null;
  const now = Date.now();
  const wanted = allWatchlistSymbols();
  let keys = Object.keys(histCache).filter(key => {
    const entry = histCache[key];
    if (!entry || now - entry.t > CACHE_MAX_AGE_MS || !wanted.has(key.split("|")[0])) {
      delete histCache[key];
      dirtyHistKeys.delete(key);
      removedHistKeys.add(key);
      return false;
    }
    return true;
  });
  if (keys.length > CACHE_MAX_ENTRIES) {
    keys.sort((a, b) => histCache[a].t - histCache[b].t)
      .slice(0, keys.length - CACHE_MAX_ENTRIES)
      .forEach(key => {
        delete histCache[key];
        dirtyHistKeys.delete(key);
        removedHistKeys.add(key);
      });
  }

  const toWrite = {};
  for (const key of dirtyHistKeys) {
    if (histCache[key]) toWrite[HIST_CACHE_PREFIX + key] = histCache[key];
  }
  const toRemove = [...removedHistKeys].map(key => HIST_CACHE_PREFIX + key);
  if (legacyHistCachePresent) {
    toRemove.push("histCache");
    for (const [key, val] of Object.entries(histCache)) {
      if (val) toWrite[HIST_CACHE_PREFIX + key] = val;
    }
  }
  dirtyHistKeys.clear();
  removedHistKeys.clear();

  try {
    if (Object.keys(toWrite).length) {
      chrome.storage.local.set(toWrite, () => {
        if (chrome.runtime.lastError) Object.keys(histCache).forEach(key => delete histCache[key]);
        else legacyHistCachePresent = false;
      });
    }
    if (toRemove.length) {
      chrome.storage.local.remove(toRemove, () => {
        if (!chrome.runtime.lastError) legacyHistCachePresent = false;
      });
    }
  } catch {}
}

function applyCachedHistory(c) {
  const extendedHours = getEffectiveShowExtendedHours();
  const cacheKey = `${c.symbol}|${c.range}|${extendedHours ? "ext" : "reg"}`;
  const entry = histCache[cacheKey];
  if (!entry || !Array.isArray(entry.points) || entry.points.length < 2) return false;
  const ttl = c.range === "1D" ? 18 * 3600e3 : CACHE_MAX_AGE_MS;
  if (Date.now() - entry.t > ttl) return false;

  c.points = tuplesToPoints(entry.points);
  c.dayPoints = tuplesToPoints(entry.dayPoints);
  c.meta = entry.meta || {};
  c.dayMeta = entry.dayMeta || {};
  c.derivedPrev = entry.derivedPrev ?? NaN;
  if (entry.regPrice) {
    c.regPrice = entry.regPrice;
    c.regTime = entry.regTime ?? NaN;
  }
  c.cachedAt = entry.t;
  c.loadedRange = c.range;
  c.resolutionLabel.textContent = `cached · ${c.points.length} points`;
  hydrateFromMeta(c, {});
  hideMessage(c);
  drawChart(c);
  return true;
}

/* ---------- Freshness / status ---------- */
function fmtAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function fmtDuration(sec) {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return m > 0 ? `${m}m` : "<1m";
}

function isMarketOpen(e, now = Date.now() / 1000) {
  const reg = dayMetaOf(e).currentTradingPeriod?.regular;
  return Boolean(reg && now >= Number(reg.start) && now <= Number(reg.end));
}

function cardStatus(c) {
  if (!c.symbol) return { kind: "empty", text: "" };
  if (c.cachedAt) {
    return {
      kind: "cached",
      text: `Cached · ${fmtAge(Date.now() - c.cachedAt)}`,
      title: "Showing saved data until fresh data arrives" + (c.fetchError ? ` (${c.fetchError})` : "")
    };
  }
  if (c.fetchError && !c.points?.length) return { kind: "error", text: "Error", title: c.fetchError };
  const ageText = c.lastOk ? ` · ${fmtAge(Date.now() - c.lastOk)}` : "";
  if (c.fetchError) return { kind: "stale", text: `Stale${ageText}`, title: `Last update failed: ${c.fetchError}` };
  if (isMarketOpen(c)) {
    if (state.ws?.readyState !== WebSocket.OPEN && c.lastOk && Date.now() - c.lastOk > 60000) {
      return { kind: "stale", text: `Stale${ageText}`, title: "Live feed is down and the last successful update is old" };
    }
    return { kind: "live", text: "Live" };
  }
  return { kind: "closed", text: "Closed" };
}

function updateCardBadge(c) {
  if (!c.statusBadge) return;
  const s = cardStatus(c);
  const show = s.kind === "cached" || s.kind === "stale" || s.kind === "error";
  c.statusBadge.className = `status-badge ${show ? s.kind : "hidden"}`;
  if (show) {
    c.statusBadge.textContent = s.text;
    c.statusBadge.title = s.title || "";
  }
}

function updateDataHealth() {
  const el = document.getElementById("dataHealth");
  if (!el) return;
  if (state.dataFailures > 0) {
    el.textContent = `· Data delayed: ${state.lastFetchError}`;
    el.classList.remove("hidden");
  } else {
    el.classList.add("hidden");
  }
}

/* ---------- Exchange open / closed pills ---------- */
const EXCHANGE_LABELS = {
  NMS: "US", NGM: "US", NCM: "US", NYQ: "US", PCX: "US", ASE: "US", BTS: "US", PNK: "OTC",
  TOR: "TSX", VAN: "TSXV", CNQ: "CSE", NEO: "NEO"
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function formatWhen(ts, tz) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz || undefined, weekday: "short", hour: "numeric", minute: "2-digit"
    }).format(new Date(ts * 1000));
  } catch {
    return new Date(ts * 1000).toLocaleString();
  }
}

function exchangePhase(g, now) {
  const { regular, pre, post } = g.ctp;
  const start = Number(regular.start);
  const end = Number(regular.end);
  if (now >= start && now <= end) return { kind: "open", text: `Open · closes in ${fmtDuration(end - now)}` };
  if (now < start) {
    const when = start - now < 18 * 3600 ? `in ${fmtDuration(start - now)}` : formatWhen(start, g.tz);
    const inPre = Boolean(pre && now >= Number(pre.start));
    return { kind: inPre ? "pre" : "closed", text: `${inPre ? "Pre-market" : "Closed"} · opens ${when}` };
  }
  const inPost = Boolean(post && now <= Number(post.end));
  return { kind: inPost ? "post" : "closed", text: inPost ? "After hours" : "Closed" };
}

function updateExchangeStatus() {
  const host = document.getElementById("exchangeStatus");
  if (!host) return;
  const groups = new Map();
  for (const e of [...cards, ...positions]) {
    const m = dayMetaOf(e);
    const label = EXCHANGE_LABELS[m.exchangeName] || m.fullExchangeName || m.exchangeName;
    if (!label || !m.currentTradingPeriod?.regular) continue;
    if (!groups.has(label)) groups.set(label, { label, ctp: m.currentTradingPeriod, tz: m.exchangeTimezoneName });
  }
  const now = Date.now() / 1000;
  const html = [...groups.values()]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(g => {
      const phase = exchangePhase(g, now);
      return `<span class="ex-pill ${phase.kind}" title="${escapeHtml(g.label)} regular session"><i></i><b>${escapeHtml(g.label)}</b> ${escapeHtml(phase.text)}</span>`;
    })
    .join("");
  if (html !== state.exHtml) {
    state.exHtml = html;
    host.innerHTML = html;
  }
}

function tickFreshness() {
  cards.forEach(updateCardBadge);
  marketItems.forEach(updateMarketChip);
  if (state.view === "list") cards.forEach(markRowDirty);
  updateExchangeStatus();
  updateDataHealth();
  updateBackupNudge();
}

/* ---------- Watchlist view ---------- */
function pushDayPoint(c, ts, price) {
  if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) return;
  const last = c.dayPoints.at(-1);
  if (last && ts < last.t) return;
  if (last && Math.abs(ts - last.t) < 1) { last.p = price; return; }
  c.dayPoints.push({ t: ts, p: price });
  if (c.dayPoints.length > 1800) c.dayPoints.splice(0, c.dayPoints.length - 1800);
}

function ensureRow(c) {
  if (c.row) return c.row;
  const tr = document.createElement("tr");
  tr.className = "watch-row";
  tr.innerHTML = `
    <td class="wl-symbol"><strong></strong><span class="wl-sub"></span></td>
    <td class="wl-name"></td>
    <td class="wl-price"><span class="wl-main"></span><span class="wl-ext hidden"></span></td>
    <td class="wl-change"></td>
    <td class="wl-pct"></td>
    <td class="wl-range"></td>
    <td class="wl-volume"></td>
    <td class="wl-spark"><canvas></canvas></td>
    <td class="wl-status"></td>
    <td class="wl-actions"><button class="remove-card-btn" title="Remove from watchlist" aria-label="Remove">×</button></td>`;
  tr.draggable = true;
  tr.addEventListener("dragstart", e => {
    if (state.sort.key) {
      e.preventDefault();
      showToast("Click the sorted column heading until sorting is off to reorder rows.");
      return;
    }
    state.dragCard = c;
    tr.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", c.symbol || "");
  });
  tr.addEventListener("dragend", () => {
    tr.classList.remove("dragging");
    state.dragCard = null;
    clearDragMarks();
  });
  tr.addEventListener("dragover", e => {
    if (!state.dragCard || state.dragCard === c) return;
    e.preventDefault();
    tr.classList.add("drag-over");
  });
  tr.addEventListener("dragleave", () => tr.classList.remove("drag-over"));
  tr.addEventListener("drop", e => {
    e.preventDefault();
    tr.classList.remove("drag-over");
    const dragged = state.dragCard;
    if (dragged && dragged !== c) reorderCards(cards.indexOf(dragged), cards.indexOf(c));
  });
  c.row = tr;
  c.rowRefs = {
    symbol: tr.querySelector(".wl-symbol strong"),
    sub: tr.querySelector(".wl-sub"),
    name: tr.querySelector(".wl-name"),
    price: tr.querySelector(".wl-main"),
    extPrice: tr.querySelector(".wl-ext"),
    change: tr.querySelector(".wl-change"),
    pct: tr.querySelector(".wl-pct"),
    range: tr.querySelector(".wl-range"),
    volume: tr.querySelector(".wl-volume"),
    canvas: tr.querySelector(".wl-spark canvas"),
    status: tr.querySelector(".wl-status"),
    removeBtn: tr.querySelector(".remove-card-btn")
  };
  tr.addEventListener("click", e => {
    if (!e.target.closest(".remove-card-btn")) openCardFromList(c);
  });
  c.rowRefs.removeBtn.addEventListener("click", () => removeCard(c));
  document.getElementById("watchBody").appendChild(tr);
  return tr;
}

function drawRowSpark(c, positive, prev) {
  const canvas = c.rowRefs.canvas;
  const w = 110;
  const h = 28;
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  if (canvas.width !== Math.floor(w * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pts = sanitizeSparklinePoints(c.dayPoints);
  if (pts.length < 2) return;

  let min = Math.min(...pts.map(pt => pt.p));
  let max = Math.max(...pts.map(pt => pt.p));
  if (Number.isFinite(prev)) { min = Math.min(min, prev); max = Math.max(max, prev); }
  if (max === min) { const tiny = Math.max(Math.abs(max) * 0.001, 0.001); min -= tiny; max += tiny; }

  const pad = 3;
  const x = i => pad + (i / Math.max(1, pts.length - 1)) * (w - pad * 2);
  const y = p => pad + ((max - p) / (max - min)) * (h - pad * 2);

  const col = getThemeColors();
  if (Number.isFinite(prev)) {                       // dotted previous-close baseline
    ctx.beginPath();
    ctx.setLineDash([2, 3]);
    ctx.moveTo(pad, y(prev));
    ctx.lineTo(w - pad, y(prev));
    ctx.strokeStyle = col.base;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(x(i), y(pt.p)) : ctx.lineTo(x(i), y(pt.p))));
  ctx.lineWidth = 1.35;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = positive ? col.up : col.down;
  ctx.stroke();
}

function updateWatchRow(c) {
  const tr = ensureRow(c);
  const r = c.rowRefs;
  tr.hidden = !c.symbol;
  if (!c.symbol) return;

  const m = c.meta || {};
  const hint = Number(m.priceHint ?? c.live?.price_hint ?? 2);
  const current = regularPriceOf(c);
  const prev = prevCloseOf(c);
  const change = Number.isFinite(current) && Number.isFinite(prev) ? current - prev : NaN;
  const pct = Number.isFinite(change) && prev ? (change / prev) * 100 : NaN;

  const name = m.longName || m.shortName || "";
  r.symbol.textContent = c.symbol;
  r.sub.textContent = m.currency || "";
  r.name.textContent = name || "—";
  r.name.title = name;
  r.price.textContent = money(current, hint);

  // Extended hours price in watchlist
  if (r.extPrice && c.session && c.session !== "Regular" && Number.isFinite(c.extPrice) && Number.isFinite(current) && current > 0) {
    const extChange = c.extPrice - current;
    const extPct = (extChange / current) * 100;
    r.extPrice.textContent = `${extChange >= 0 ? "+" : ""}${money(c.extPrice, hint)} (${extPct >= 0 ? "+" : ""}${extPct.toFixed(2)}%)`;
    setDirectionClass(r.extPrice, extChange);
    r.extPrice.classList.remove("hidden");
  } else if (r.extPrice) {
    r.extPrice.classList.add("hidden");
  }

  r.change.textContent = Number.isFinite(change) ? `${change >= 0 ? "+" : ""}${money(change, hint)}` : "—";
  r.pct.textContent = Number.isFinite(pct) ? `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%` : "—";
  setDirectionClass(r.change, change);
  setDirectionClass(r.pct, change);

  const dm = c.dayMeta || {};
  const low = c.live?.day_low ?? dm.regularMarketDayLow ?? m.regularMarketDayLow;
  const high = c.live?.day_high ?? dm.regularMarketDayHigh ?? m.regularMarketDayHigh;
  r.range.textContent = Number.isFinite(Number(low)) && Number.isFinite(Number(high))
    ? `${money(low, hint)} – ${money(high, hint)}` : "—";
  const volume = c.live?.day_volume ?? dm.regularMarketVolume ?? m.regularMarketVolume;
  r.volume.textContent = compact(volume);

  const s = cardStatus(c);
  r.status.textContent = s.text;
  r.status.className = `wl-status ${s.kind}`;
  r.status.title = s.title || "";

  c.sortVals = {
    symbol: c.symbol, name, price: current, change, pct, volume: Number(volume)
  };
  drawRowSpark(c, !(change < 0), prev);
}

function markRowDirty(c) {
  c.rowDirty = true;
  if (state.view !== "list" || state.watchRaf) return;
  state.watchRaf = requestAnimationFrame(paintWatchlist);
}

function paintWatchlist() {
  state.watchRaf = null;
  if (state.view !== "list") return;
  let any = false;
  for (const c of cards) {
    if (!c.rowDirty) continue;
    c.rowDirty = false;
    updateWatchRow(c);
    any = true;
  }
  if (any) sortWatchRows();
}

function sortWatchRows() {
  const body = document.getElementById("watchBody");
  if (!body) return;
  const list = cards.filter(c => c.row);
  const { key, dir } = state.sort;
  if (key) {
    list.sort((a, b) => {
      const x = a.sortVals?.[key];
      const y = b.sortVals?.[key];
      if (typeof x === "string" || typeof y === "string") {
        return dir * String(x ?? "").localeCompare(String(y ?? ""));
      }
      const xf = Number.isFinite(x);
      const yf = Number.isFinite(y);
      if (!xf && !yf) return 0;
      if (!xf) return 1;                    // missing values always last
      if (!yf) return -1;
      return dir * (x - y);
    });
  }
  const rows = list.map(c => c.row);
  if (rows.some((row, i) => body.children[i] !== row)) rows.forEach(row => body.appendChild(row));
}

function setSortKey(key) {
  const textual = key === "symbol" || key === "name";
  const first = textual ? 1 : -1;               // text A→Z, numbers high→low
  if (state.sort.key !== key) state.sort = { key, dir: first };
  else if (state.sort.dir === first) state.sort = { key, dir: -first };
  else state.sort = { key: null, dir: 1 };      // third click: back to card order
  document.querySelectorAll(".watchlist-table th[data-sort]").forEach(th => {
    th.classList.remove("sorted-asc", "sorted-desc");
    if (th.dataset.sort === state.sort.key) th.classList.add(state.sort.dir === 1 ? "sorted-asc" : "sorted-desc");
  });
  if (state.sort.key) sortWatchRows();
  else {
    const body = document.getElementById("watchBody");
    cards.filter(c => c.row).forEach(c => body.appendChild(c.row));
  }
}

function renderHeatmap() {
  const grid = document.getElementById("heatmapGrid");
  if (!grid) return;

  const items = cards
    .filter(c => c.symbol)
    .map(c => {
      const price = regularPriceOf(c);
      const prev = prevCloseOf(c);
      const pct = Number.isFinite(price) && Number.isFinite(prev) && prev > 0
        ? ((price - prev) / prev) * 100
        : NaN;
      return { c, price, pct };
    })
    .sort((a, b) => {
      const ap = Number.isFinite(a.pct) ? Math.abs(a.pct) : -1;
      const bp = Number.isFinite(b.pct) ? Math.abs(b.pct) : -1;
      return bp - ap;
    });

  grid.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "summary-empty";
    empty.textContent = "Add stocks to your watchlist to view the heatmap.";
    grid.appendChild(empty);
    return;
  }

  for (const { c, price, pct } of items) {
    const tile = document.createElement("button");
    tile.type = "button";
    const hasPct = Number.isFinite(pct);
    const up = !hasPct || pct >= 0;
    const strength = hasPct ? Math.min(1, Math.abs(pct) / 5) : 0;
    const alpha = hasPct ? (0.10 + strength * 0.28).toFixed(2) : "0.06";
    const rgbVar = up ? "var(--up-rgb)" : "var(--down-rgb)";

    tile.className = `heatmap-tile ${hasPct ? (up ? "positive" : "negative") : ""}`;
    tile.style.background = `rgba(${rgbVar}, ${alpha})`;
    tile.style.borderColor = `rgba(${rgbVar}, ${hasPct ? (0.25 + strength * 0.35).toFixed(2) : "0.18"})`;

    const company = c.company?.textContent && c.company.textContent !== "Loading…" ? c.company.textContent : "";
    const hint = c.meta?.priceHint ?? 2;
    tile.innerHTML = `
      <div class="hm-top">
        <span class="hm-symbol">${escapeHtml(c.symbol)}</span>
        <span class="hm-pct">${hasPct ? `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%` : "—"}</span>
      </div>
      <div class="hm-name">${escapeHtml(company || "—")}</div>
      <div class="hm-price">${Number.isFinite(price) ? money(price, hint) : "—"}</div>`;
    tile.addEventListener("click", () => openCardFromList(c));
    grid.appendChild(tile);
  }
}

function setView(mode, { save = true } = {}) {
  state.view = mode === "list" || mode === "heatmap" ? mode : "charts";
  const isCharts = state.view === "charts";
  const isList = state.view === "list";
  const isHeatmap = state.view === "heatmap";

  document.body.classList.toggle("view-list", isList);
  document.body.classList.toggle("view-heatmap", isHeatmap);
  document.getElementById("grid").classList.toggle("hidden", !isCharts);
  document.getElementById("watchlistPanel").classList.toggle("hidden", !isList);
  document.getElementById("heatmapPanel")?.classList.toggle("hidden", !isHeatmap);

  const chartsBtn = document.getElementById("viewChartsBtn");
  const listBtn = document.getElementById("viewListBtn");
  const heatBtn = document.getElementById("viewHeatmapBtn");
  chartsBtn.classList.toggle("active", isCharts);
  listBtn.classList.toggle("active", isList);
  heatBtn?.classList.toggle("active", isHeatmap);
  chartsBtn.setAttribute("aria-pressed", String(isCharts));
  listBtn.setAttribute("aria-pressed", String(isList));
  heatBtn?.setAttribute("aria-pressed", String(isHeatmap));

  if (isList) cards.forEach(markRowDirty);
  else if (isHeatmap) renderHeatmap();
  else requestAnimationFrame(drawAll);
  if (save) saveConfig();
}

function openCardFromList(c) {
  setView("charts");
  requestAnimationFrame(() => {
    drawAll();
    c.host.scrollIntoView({ behavior: "smooth", block: "center" });
    c.host.classList.add("flash");
    setTimeout(() => c.host.classList.remove("flash"), 1400);
  });
}

function watchlistAdd() {
  const input = document.getElementById("wlTicker");
  const symbol = rawInputToYahoo(document.getElementById("wlExchange").value, input.value);
  if (!symbol) return;
  const existing = cards.find(c => c.symbol === symbol);
  if (existing) {
    input.value = "";
    existing.row?.classList.add("flash");
    setTimeout(() => existing.row?.classList.remove("flash"), 1400);
    return;
  }
  if (cards.length >= MAX_CARDS && !cards.some(c => !c.symbol && !c.ticker.value.trim())) return;

  const inferred = inferInputSymbol(symbol);
  const c = cards.find(x => !x.symbol && !x.ticker.value.trim()) || createCard({ range: "1D" });
  c.exchange.value = inferred.exchange;
  c.ticker.value = inferred.ticker;
  input.value = "";
  updateCardControls();
  loadCard(c);
}

function initWatchlist() {
  document.getElementById("viewChartsBtn").addEventListener("click", () => setView("charts"));
  document.getElementById("viewListBtn").addEventListener("click", () => setView("list"));
  document.getElementById("viewHeatmapBtn")?.addEventListener("click", () => setView("heatmap"));
  document.getElementById("wlAddBtn").addEventListener("click", watchlistAdd);
  document.getElementById("exportWatchlistBtn").addEventListener("click", exportWatchlistToCSV);
  attachSearch(document.getElementById("wlTicker"), {
    onPick: res => {
      const inferred = inferInputSymbol(res.symbol);
      document.getElementById("wlExchange").value = inferred.exchange;
      document.getElementById("wlTicker").value = inferred.ticker;
      watchlistAdd();
    }
  });
  document.getElementById("wlTicker").addEventListener("keydown", e => {
    if (e.key === "Enter") watchlistAdd();
  });
  document.getElementById("wlTicker").addEventListener("input", e => {
    e.target.value = e.target.value.toUpperCase();
  });
  document.querySelectorAll(".watchlist-table th[data-sort]").forEach(th => {
    th.addEventListener("click", () => setSortKey(th.dataset.sort));
  });
}

function hydrateFromMeta(c, quote) {
  const m = c.meta || {};
  const hint = Number(m.priceHint ?? c.live?.price_hint ?? 2);

  // Regular-session price vs the true previous regular close (see HELPERS).
  // Stream previous_close / change_percent fields are ignored on purpose.
  const current = regularPriceOf(c);
  const prev = prevCloseOf(c);

  const change = Number.isFinite(current) && Number.isFinite(prev) ? current - prev : NaN;
  const pct = Number.isFinite(change) && prev !== 0 ? (change / prev) * 100 : NaN;

  c.company.textContent = m.longName || m.shortName || c.symbol;
  c.symbolName.textContent = `${c.symbol} · ${m.currency || ""}`.replace(/\s+·\s*$/, "");
  c.price.textContent = money(current, hint);

  if (Number.isFinite(change) && Number.isFinite(pct)) {
    c.change.textContent =
      `${change >= 0 ? "+" : ""}${money(change, hint)}  ` +
      `(${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
    setDirectionClass(c.change, change);
  } else {
    c.change.textContent = "—";
    setDirectionClass(c.change, 0);
  }

  // Strategy signal badge (VWAP + EMA9)
  if (c.strategyBadge && c.showStrategy && c.showVwap && c.emaSet.has(9) && c.range === "1D" && c.vwapLine && c.emaLines?.size) {
    const vwap = c.vwapLine[c.vwapLine.length - 1];
    const ema9 = c.emaLines.get(9)?.[c.emaLines.get(9).length - 1];
    if (Number.isFinite(vwap) && Number.isFinite(ema9)) {
      const signal = ema9 > vwap ? 'bullish' : 'bearish';
      c.strategyBadge.textContent = signal === 'bullish' ? '▲ Strategy: Bullish' : '▼ Strategy: Bearish';
      c.strategyBadge.className = 'strategy-badge ' + signal;
      c.strategyBadge.classList.remove('hidden');
    } else {
      c.strategyBadge.classList.add('hidden');
    }
  } else if (c.strategyBadge) {
    c.strategyBadge.classList.add('hidden');
  }

  // Extended hours price display (pre-market / after-hours)
  const extPriceEl = c.host.querySelector(".ext-price");
  if (extPriceEl && c.session && c.session !== "Regular" && Number.isFinite(c.extPrice) && Number.isFinite(current) && current > 0) {
    const extChange = c.extPrice - current;
    const extPct = (extChange / current) * 100;
    extPriceEl.textContent = `${extChange >= 0 ? "+" : ""}${money(c.extPrice, hint)} (${extPct >= 0 ? "+" : ""}${extPct.toFixed(2)}%)`;
    setDirectionClass(extPriceEl, extChange);
    extPriceEl.classList.remove("hidden");
  } else if (extPriceEl) {
    extPriceEl.classList.add("hidden");
  }

  c.statPrev.textContent = money(prev, hint);

  quote = quote || {};
  const opens = (quote.open || []).filter(Number.isFinite);
  const highs = (quote.high || []).filter(Number.isFinite);
  const lows = (quote.low || []).filter(Number.isFinite);
  const volumes = (quote.volume || []).filter(Number.isFinite);

  c.statOpen.textContent = money(c.live.open_price ?? opens.at(-1) ?? m.regularMarketOpen, hint);
  c.statHigh.textContent = money(c.live.day_high ?? m.regularMarketDayHigh ?? (highs.length ? Math.max(...highs) : NaN), hint);
  c.statLow.textContent = money(c.live.day_low ?? m.regularMarketDayLow ?? (lows.length ? Math.min(...lows) : NaN), hint);
  c.statVolume.textContent = compact(c.live.day_volume ?? m.regularMarketVolume ?? volumes.at(-1));
  c.statBid.textContent = money(c.live.bid, hint);
  c.statAsk.textContent = money(c.live.ask, hint);

  const ts = Number(c.live.time || m.regularMarketTime || c.points.at(-1)?.t);
  c.statTime.textContent = formatClock(ts, m.exchangeTimezoneName);

  const full = m.fullExchangeName || m.exchangeName || m.exchange || "";
  let label = c.session ? `${full || "Market"} · ${c.session}` : (full || "Market data");
  if (c.session && c.session !== "Regular" && Number.isFinite(c.extPrice) && Number.isFinite(current) && current > 0) {
    const extPct = (c.extPrice - current) / current * 100;
    label += ` · ${money(c.extPrice, hint)} (${extPct >= 0 ? "+" : ""}${extPct.toFixed(2)}%)`;
  }
  c.marketLabel.textContent = label;
  c.marketLabel.title = label;
  updateRangeChange(c);
  updateRange52(c);
  updateCardBadge(c);
  markRowDirty(c);
}



function setDirectionClass(el, delta) {
  el.classList.remove("positive", "negative");
  if (delta > 0) el.classList.add("positive");
  if (delta < 0) el.classList.add("negative");
}

function showMessage(c, text) {
  c.message.textContent = text;
  c.message.classList.remove("hidden");
}

function hideMessage(c) {
  c.message.classList.add("hidden");
}

function formatClock(ts, tz) {
  if (!Number.isFinite(Number(ts))) return "—";
  let value = Number(ts);
  if (value > 10_000_000_000) value /= 1000;
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz || undefined,
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit"
    }).format(new Date(value * 1000));
  } catch {
    return new Date(value * 1000).toLocaleTimeString();
  }
}

function formatAxisTime(ts, tz, range) {
  let value = Number(ts);
  if (value > 10_000_000_000) value /= 1000;
  const date = new Date(value * 1000);
  const intraday = range === "1D" || range === "5D";
  try {
    return new Intl.DateTimeFormat(undefined, intraday
      ? { timeZone: tz || undefined, hour: "numeric", minute: "2-digit" }
      : { timeZone: tz || undefined, month: "short", day: "numeric" }
    ).format(date);
  } catch {
    return intraday ? date.toLocaleTimeString() : date.toLocaleDateString();
  }
}

function formatTooltipTime(ts, tz) {
  let value = Number(ts);
  if (value > 10_000_000_000) value /= 1000;
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz || undefined,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit"
    }).format(new Date(value * 1000));
  } catch {
    return new Date(value * 1000).toLocaleString();
  }
}

function intervalSeconds(interval) {
  const m = String(interval || "").match(/^(\d+)(m|h|d|wk|mo)$/);
  if (!m) return 86400;
  return Number(m[1]) * { m: 60, h: 3600, d: 86400, wk: 604800, mo: 2592000 }[m[2]];
}

/* ---------- Change over the selected range ---------- */
// The price a chart range is measured from: the close just before its first bar (what Yahoo reports as the
// range's previous close). On 1D that is yesterday's close, i.e. the daily move. If the feed's figure looks
// implausibly far from the first bar it is ignored and the first bar's close is used instead.
function rangeAnchor(c) {
  if (c.range === "1D") return prevCloseOf(c);
  const first = Number(c.points?.[0]?.p);
  const fromFeed = positiveNumber(c.meta?.chartPreviousClose);
  if (Number.isFinite(fromFeed) && Number.isFinite(first) && first > 0 && Math.abs(fromFeed - first) / first > 0.35) {
    return first > 0 ? first : NaN;
  }
  return positiveNumber(fromFeed, first);
}

function rangeChange(c) {
  const current = regularPriceOf(c);
  const base = rangeAnchor(c);
  if (!Number.isFinite(current) || !Number.isFinite(base) || base <= 0) return null;
  return { current, base, change: current - base, pct: ((current - base) / base) * 100 };
}

function updateRangeChange(c) {
  const el = c.rangeChangeEl;
  if (!el) return;
  const stale = c.loadedRange !== c.range || !c.points?.length;     // the chart on screen is for another range
  const info = c.range === "1D" || stale ? null : rangeChange(c);
  if (c.range === "1D") { el.classList.add("hidden"); return; }    // on 1D it is the daily move already shown above
  el.classList.remove("hidden");
  if (!info) {
    el.textContent = `${c.range} —`;
    el.title = "";
    setDirectionClass(el, 0);
    return;
  }
  const hint = Number(c.meta?.priceHint ?? 2);
  el.textContent = `${c.range} ${info.pct >= 0 ? "+" : ""}${info.pct.toFixed(2)}%`;
  el.title = `Change over ${c.range}: from ${money(info.base, hint)} to ${money(info.current, hint)} ` +
    `(${info.change >= 0 ? "+" : ""}${money(info.change, hint)})`;
  setDirectionClass(el, info.change);
}

// Hover text: how far the hovered price is from the range's starting point.
function rangeTooltip(c, price) {
  if (c.loadedRange !== c.range) return "";
  const base = rangeAnchor(c);
  if (!Number.isFinite(price) || !Number.isFinite(base) || base <= 0) return "";
  const pct = ((price - base) / base) * 100;
  const pctClass = pct > 0 ? "positive" : pct < 0 ? "negative" : "muted";
  return `<span class="${pctClass}">${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%</span> ` +
    `<span class="muted">${c.range === "1D" ? "vs prev close" : "since range start"}</span>`;
}

function maTooltip(g, idx) {
  if (!g.ma && !g.ema && !g.vwap && !g.strategy) return "";
  const k = (g.ema?.barIdx ?? g.ma?.barIdx) ? lastIndexAtOrBefore((g.ema?.barIdx ?? g.ma?.barIdx), idx) : idx;
  if (k < 0) return "";
  let out = "";
  if (g.ema) {
    for (const p of EMA_PERIODS) {
      const v = g.ema.lines[p]?.[k];
      if (Number.isFinite(v)) out += `<span class="ma-${p}">EMA${p}</span> ${money(v, g.hint)}<br>`;
    }
  }
  if (g.vwap && g.vwap.line) {
    const v = g.vwap.line[k];
    if (Number.isFinite(v)) out += `<span class="ma-vwap">VWAP</span> ${money(v, g.hint)}<br>`;
  }
  // Strategy signal at this bar
  if (g.strategy && g.strategy.signals) {
    const sig = g.strategy.signals.find(s => s.idx === k);
    if (sig) {
      const label = sig.type === 'bullish' ? '▲ Bullish Signal' : '▼ Bearish Signal';
      const colorClass = sig.type === 'bullish' ? 'ma-bullish' : 'ma-bearish';
      out += `<span class="${colorClass}">${label}</span> ${money(sig.price, g.hint)}<br>`;
    }
  }
  return out;
}

// 52-week high / low: Yahoo's own figures when the feed provides them, otherwise taken from a one-year
// daily request. A new high or low made today moves the range immediately.
function week52(c) {
  const m = c.dayMeta || {};
  const mm = c.meta || {};
  let high = positiveNumber(m.fiftyTwoWeekHigh, mm.fiftyTwoWeekHigh, c.year?.high);
  let low = positiveNumber(m.fiftyTwoWeekLow, mm.fiftyTwoWeekLow, c.year?.low);
  const price = regularPriceOf(c);
  if (Number.isFinite(price) && Number.isFinite(high) && price > high) high = price;
  if (Number.isFinite(price) && Number.isFinite(low) && price < low) low = price;
  if (!(high > low)) return { high: NaN, low: NaN, price };
  return { high, low, price };
}

function updateRange52(c) {
  if (!c.r52Wrap) return;
  const w = week52(c);
  const hint = Number(c.meta?.priceHint ?? 2);
  if (!Number.isFinite(w.high) || !Number.isFinite(w.low) || !Number.isFinite(w.price)) {
    c.r52Low.textContent = "—";
    c.r52High.textContent = "—";
    c.r52Dot.classList.add("hidden");
    c.r52Wrap.title = "52-week range not available yet";
    return;
  }
  const pos = Math.max(0, Math.min(1, (w.price - w.low) / (w.high - w.low)));
  c.r52Low.textContent = money(w.low, hint);
  c.r52High.textContent = money(w.high, hint);
  c.r52Dot.classList.remove("hidden");
  c.r52Dot.style.left = `${(pos * 100).toFixed(1)}%`;
  const belowHigh = ((w.high - w.price) / w.high) * 100;
  const aboveLow = ((w.price - w.low) / w.low) * 100;
  c.r52Wrap.title = `${belowHigh.toFixed(1)}% below the 52-week high · ${aboveLow.toFixed(1)}% above the 52-week low`;
}

async function loadYearRange(c) {
  const symbol = c.symbol;
  if (!symbol) return;
  c.yearAt = Date.now();                 // marked first so concurrent loads don't duplicate the request
  try {
    const result = await fetchYahooChart(symbol, new URLSearchParams({
      range: "1y", interval: "1d", includePrePost: "false"
    }));
    if (symbol !== c.symbol) return;
    const q = result.indicators?.quote?.[0] || {};
    const highs = (q.high || []).map(Number).filter(v => Number.isFinite(v) && v > 0);
    const lows = (q.low || []).map(Number).filter(v => Number.isFinite(v) && v > 0);
    if (highs.length >= 20 && lows.length >= 20) {
      c.year = { high: Math.max(...highs), low: Math.min(...lows) };
      updateRange52(c);
    }
  } catch {
    c.yearAt = 0;                        // allow another attempt on the next load
  }
}

function ensureYearRange(c) {
  const m = c.dayMeta || {};
  const mm = c.meta || {};
  const have = Number.isFinite(positiveNumber(m.fiftyTwoWeekHigh, mm.fiftyTwoWeekHigh)) &&
               Number.isFinite(positiveNumber(m.fiftyTwoWeekLow, mm.fiftyTwoWeekLow));
  if (have) return;
  if (c.yearAt && Date.now() - c.yearAt < 6 * 3600e3) return;
  loadYearRange(c);
}

function setChartControls(c) {
  c.chartButtons.forEach(btn => btn.classList.toggle("active", btn.dataset.chart === c.chartType));
  c.volBtn?.classList.toggle("active", c.showVolume !== false);
  c.emaButtons?.forEach(btn => btn.classList.toggle("active", c.emaSet.has(Number(btn.dataset.ema))));
  c.vwapBtn?.classList.toggle("active", c.showVwap !== false);
  c.strategyBtn?.classList.toggle("active", c.showStrategy !== false);
}

/* ---------- Named watchlists ---------- */
const LIST_EXCHANGES = ["US", "TSX", "TSXV"];

function uid() {
  return `wl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function cleanListName(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, 24);
}

function cleanCardDef(d) {
  const ranges = (window.ChartCore?.RANGE_CONFIG) ? Object.keys(window.ChartCore.RANGE_CONFIG) : ["1D","5D","1M","6M","YTD","1Y","5Y"];
  return {
    exchange: LIST_EXCHANGES.includes(d?.exchange) ? d.exchange : "US",
    ticker: String(d?.ticker || "").trim().toUpperCase().slice(0, 18),
    range: ranges.includes(d?.range) ? d.range : "1D",
    chart: d?.chart === "candle" ? "candle" : "line",
    vol: d?.vol !== false,
    ema: Array.isArray(d?.ema) ? EMA_PERIODS.filter(p => d.ema.map(Number).includes(p)) : [],
    vwap: d?.vwap !== false,
    strategy: d?.strategy !== false
  };
}

// Builds the watchlist set from storage. Anything saved by v1.8 and earlier (a single "cards" list)
// becomes the first list, "Main"; the old key is left untouched as a backup.
function sanitizeWatchlists(raw, legacyCards) {
  let lists = (Array.isArray(raw) ? raw : [])
    .filter(l => l && typeof l === "object")
    .slice(0, MAX_LISTS)
    .map(l => ({
      id: typeof l.id === "string" && l.id ? l.id.slice(0, 40) : uid(),
      name: cleanListName(l.name) || "Watchlist",
      cards: (Array.isArray(l.cards) ? l.cards : []).map(cleanCardDef).filter(d => d.ticker)
    }));
  if (!lists.length) {
    const legacy = Array.isArray(legacyCards) && legacyCards.length ? legacyCards : DEFAULTS;
    lists = [{ id: "main", name: "Main", cards: legacy.map(cleanCardDef).filter(d => d.ticker) }];
  }
  const seen = new Set();
  for (const l of lists) {
    while (seen.has(l.id)) l.id = uid();
    seen.add(l.id);
  }
  return lists;
}

function activeList() {
  return state.watchlists.find(l => l.id === state.activeId);
}

function cardDef(c) {
  return {
    exchange: c.exchange.value,
    ticker: c.ticker.value.trim().toUpperCase(),
    range: c.range,
    chart: c.chartType,
    vol: c.showVolume !== false,
    ema: [...c.emaSet].sort((a, b) => a - b),
    vwap: c.showVwap !== false,
    strategy: c.showStrategy !== false
  };
}

function syncActiveList() {
  const list = activeList();
  if (list) list.cards = cards.map(cardDef).filter(d => d.ticker);
}

function allWatchlistSymbols() {
  syncActiveList();
  const set = new Set();
  for (const l of state.watchlists) {
    for (const d of l.cards) {
      const s = rawInputToYahoo(d.exchange, d.ticker);
      if (s) set.add(s);
    }
  }
  cards.forEach(c => c.symbol && set.add(c.symbol));
  return set;
}

function uniqueListName(name, ignoreId) {
  let candidate = name;
  let n = 2;
  while (state.watchlists.some(l => l.id !== ignoreId && l.name.toLowerCase() === candidate.toLowerCase())) {
    candidate = `${name.slice(0, 20)} ${n++}`;
  }
  return candidate;
}

function resetSort() {
  state.sort = { key: null, dir: 1 };
  document.querySelectorAll(".watchlist-table th[data-sort]").forEach(th => th.classList.remove("sorted-asc", "sorted-desc"));
}

function renderWatchlistTabs() {
  const host = document.getElementById("wlTabList");
  if (!host) return;
  host.replaceChildren();
  state.watchlists.forEach(l => {
    const btn = document.createElement("button");
    btn.className = `wl-tab${l.id === state.activeId ? " active" : ""}`;
    btn.textContent = l.name;
    btn.setAttribute("aria-pressed", String(l.id === state.activeId));
    btn.addEventListener("click", () => switchWatchlist(l.id));
    host.appendChild(btn);
  });
  const del = document.getElementById("wlDelBtn");
  if (del) del.disabled = state.watchlists.length <= 1;
  const add = document.getElementById("wlNewBtn");
  if (add) add.disabled = state.watchlists.length >= MAX_LISTS;
  const dup = document.getElementById("wlDupBtn");
  if (dup) dup.disabled = state.watchlists.length >= MAX_LISTS;
}

async function switchWatchlist(id, { force = false } = {}) {
  if (!force && id === state.activeId) return;
  const target = state.watchlists.find(l => l.id === id);
  if (!target) return;

  syncActiveList();                                   // remember the list we are leaving
  [...cards].forEach(destroyCard);
  cards.length = 0;
  state.activeId = id;
  resetSort();

  target.cards.forEach(def => createCard(def));
  if (!cards.length) createCard({ range: "1D" });
  for (const c of cards) c.symbol = rawInputToYahoo(c.exchange.value, c.ticker.value);

  updateCardControls();
  renderWatchlistTabs();
  saveConfig();
  subscribeCurrentSymbols();
  if (state.view === "list") cards.forEach(markRowDirty);
  else requestAnimationFrame(drawAll);

  await Promise.all(cards.filter(c => c.symbol).map(c => loadHistory(c, true)));
  subscribeCurrentSymbols();
  updateExchangeStatus();
}

function newWatchlist() {
  if (state.watchlists.length >= MAX_LISTS) { showToast(`Up to ${MAX_LISTS} watchlists.`); return; }
  const name = cleanListName(window.prompt("Name for the new watchlist:", ""));
  if (!name) return;
  syncActiveList();
  const list = { id: uid(), name: uniqueListName(name), cards: [] };
  state.watchlists.push(list);
  switchWatchlist(list.id);
}

function renameWatchlist() {
  const list = activeList();
  if (!list) return;
  const name = cleanListName(window.prompt("Rename watchlist:", list.name));
  if (!name) return;
  list.name = uniqueListName(name, list.id);
  renderWatchlistTabs();
  saveConfig();
}

function duplicateWatchlist() {
  if (state.watchlists.length >= MAX_LISTS) { showToast(`Up to ${MAX_LISTS} watchlists.`); return; }
  syncActiveList();
  const source = activeList();
  if (!source) return;
  const copy = {
    id: uid(),
    name: uniqueListName(`${source.name.slice(0, 18)} copy`),
    cards: source.cards.map(d => ({ ...d }))
  };
  state.watchlists.splice(state.watchlists.indexOf(source) + 1, 0, copy);
  switchWatchlist(copy.id);
}

function deleteWatchlist() {
  if (state.watchlists.length <= 1) { showToast("You need at least one watchlist."); return; }
  const list = activeList();
  if (!list) return;
  if (!window.confirm(`Delete the watchlist "${list.name}"? This can't be undone.`)) return;
  const index = state.watchlists.indexOf(list);
  state.watchlists.splice(index, 1);
  const next = state.watchlists[Math.min(index, state.watchlists.length - 1)];
  switchWatchlist(next.id, { force: true });
}

function initWatchlistTabs() {
  renderWatchlistTabs();
  document.getElementById("wlNewBtn").addEventListener("click", newWatchlist);
  document.getElementById("wlRenameBtn").addEventListener("click", renameWatchlist);
  document.getElementById("wlDupBtn").addEventListener("click", duplicateWatchlist);
  document.getElementById("wlDelBtn").addEventListener("click", deleteWatchlist);
  document.addEventListener("pointerup", () => {
    if (state.armed) {
      state.armed.host.draggable = false;
      state.armed = null;
    }
  });
}

// Draw pre-market and after-hours session bands for 1D charts
function drawSessionBands(ctx, c, pts, pad, plotW, priceH, col) {
  // Use computed session bounds (from chart-core.js) instead of corrupted Yahoo meta
  if (!(c.range === "1D" && Number.isFinite(c.regStart) && Number.isFinite(c.regEnd))) return;

  const tz = c.meta.exchangeTimezoneName;
  if (!tz) return;

  // For 1D charts, we use time-based x scaling
  const tMin = c.regStart;
  const tMax = c.regEnd;
  const timeRange = tMax - tMin;
  if (timeRange <= 0) return;
  const x = t => pad.l + ((t - tMin) / timeRange) * plotW;

  // Draw pre-market band (if exists and has data points)
  // Pre-market is before regStart
  const preStart = pts.length > 0 ? pts[0].t : tMin;
  if (preStart < tMin) {
    const x0 = x(preStart);
    const x1 = x(tMin);
    ctx.fillStyle = col.preBand || "rgba(90, 167, 255, 0.06)";  // Light blue for pre-market
    ctx.fillRect(x0, pad.t, x1 - x0, priceH);
    // Draw "PRE" label
    ctx.fillStyle = col.muted || "#8d99a8";
    ctx.font = "9px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("PRE", (x0 + x1) / 2, pad.t + 10);
  }

  // Draw after-hours band (if exists and has data points)
  // After-hours is after regEnd
  const postEnd = pts.length > 0 ? pts[pts.length - 1].t : tMax;
  if (postEnd > tMax) {
    const x0 = x(tMax);
    const x1 = x(postEnd);
    ctx.fillStyle = col.postBand || "rgba(255, 102, 117, 0.06)";  // Light red for after-hours
    ctx.fillRect(x0, pad.t, x1 - x0, priceH);
    // Draw "POST" label
    ctx.fillStyle = col.muted || "#8d99a8";
    ctx.font = "9px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("POST", (x0 + x1) / 2, pad.t + 10);
  }

  // Draw vertical separator lines at session boundaries
  ctx.strokeStyle = col.muted || "#8d99a8";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);

  // Regular session start line
  const xRegStart = x(tMin);
  ctx.beginPath();
  ctx.moveTo(xRegStart, pad.t);
  ctx.lineTo(xRegStart, pad.t + priceH);
  ctx.stroke();

  // Regular session end line
  const xRegEnd = x(tMax);
  ctx.beginPath();
  ctx.moveTo(xRegEnd, pad.t);
  ctx.lineTo(xRegEnd, pad.t + priceH);
  ctx.stroke();

  ctx.setLineDash([]);
}

function drawChart(c) {
  const canvas = c.canvas;
  const rect = c.chartWrap.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return;

  // Sanitize 1D points before checking length — use dayMeta (dedicated 1D fetch) for correct session times
  if (c.range === "1D") {
    const sanitized = sanitizeOneDayPoints(c.points, c.dayMeta || c.meta);
    c.points = sanitized.points;
    c.regStart = sanitized.regStart;
    c.regEnd = sanitized.regEnd;
  }
  const pts = c.points;
  if (!pts.length) return;

  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const width = Math.floor(rect.width);
  const height = Math.floor(rect.height);

  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  try {
    ctx.clearRect(0, 0, width, height);
    const hint = c.meta.priceHint ?? 2;
    const col = getThemeColors();
    const candleMode = c.chartType === "candle";
    const pad = { l: 8, r: 56, t: 10, b: 23 };
    const plotW = Math.max(1, width - pad.l - pad.r);
    const plotH = Math.max(1, height - pad.t - pad.b);

    // Volume panel sits under the price area; hidden when the data has no volume (indices, FX).
    const volumeOn = c.showVolume !== false && pts.some(pt => Number.isFinite(pt.v) && pt.v > 0);
    const volH = volumeOn ? Math.max(26, Math.floor(plotH * 0.2)) : 0;
    const priceH = Math.max(20, plotH - (volH ? volH + 6 : 0));

    // For 1D candle mode: build candles only from regular session for proper 1-min sizing
    let candlePts = pts;
    if (c.range === "1D" && candleMode && Number.isFinite(c.regStart) && Number.isFinite(c.regEnd)) {
      const inSession = pts.filter(p => p.t >= c.regStart && p.t < c.regEnd);
      // Never go blank: if the session window matched nothing, draw every point instead.
      if (inSession.length) candlePts = inSession;
    }

    const candles = candleMode
      ? buildCandles(candlePts, getBarSeconds(c.range), Math.max(10, Math.floor(plotW / 6)))
      : null;

    let min = Infinity, max = -Infinity;
    if (candles) {
      for (const k of candles) {
        if (k.l < min) min = k.l;
        if (k.h > max) max = k.h;
      }
    } else {
      for (const pt of pts) {
        if (pt.p < min) min = pt.p;
        if (pt.p > max) max = pt.p;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;

    if (max === min) {
      const tiny = Math.max(Math.abs(max), 1) * 0.001;
      max += tiny;
      min -= tiny;
    } else if (candleMode) {
      const extra = (max - min) * 0.06;
      max += extra;
      min -= extra;
    } else if (c.range === "1D") {
      // Exact floor: the bottom y-axis value IS the lowest valid regular-session
      // price of the day. Do not add padding below it.
      const span = max - min;
      max += Math.max(span * 0.015, Math.abs(max) * 0.00005);
    } else {
      const extra = (max - min) * 0.08;
      max += extra;
      min -= extra;
    }

    const y = p => pad.t + ((max - p) / (max - min)) * priceH;
    // Index-based x scaling for ALL ranges (matching V6 working version).
    // Time-based x breaks with downsampled candles because timestamps don't align.
    const x = i => pad.l + (pts.length === 1 ? 0 : i / (pts.length - 1)) * plotW;
    const xc = candles ? (i => pad.l + ((i + 0.5) / candles.length) * plotW) : null;

    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "middle";

  for (let i = 0; i <= 4; i++) {
    const yy = pad.t + (priceH * i / 4);
    const val = max - ((max - min) * i / 4);

    ctx.strokeStyle = col.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, yy);
    ctx.lineTo(width - pad.r + 4, yy);
    ctx.stroke();

    ctx.fillStyle = col.axis;
    ctx.textAlign = "left";
    ctx.fillText(money(val, hint), width - pad.r + 9, yy);
  }

  // Draw session bands (pre-market / after-hours) for 1D charts with extended hours
  if (c.range === "1D" && getEffectiveShowExtendedHours()) {
    drawSessionBands(ctx, c, pts, pad, plotW, priceH, col);
  }

  // 1D previous-close reference line
  if (c.range === "1D") {
    const prev = prevCloseOf(c);
    if (Number.isFinite(prev) && prev >= min && prev <= max) {
      const py = y(prev);
      ctx.save();
      ctx.strokeStyle = col.base;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(width - pad.r + 4, py);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (candles) {
    // Index-based positioning (V6 approach): candles evenly spaced via xc(i)
    // This avoids timestamp alignment issues with downsampled candles.
    const slot = plotW / candles.length;
    const candleW = Math.max(1, Math.min(14, slot * 0.7));
    candles.forEach((k, i) => {
      const colour = k.c >= k.o ? col.up : col.down;
      const cx = xc(i);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, y(k.h));
      ctx.lineTo(cx, y(k.l));
      ctx.stroke();
      const top = y(Math.max(k.o, k.c));
      const bottom = y(Math.min(k.o, k.c));
      const bodyH = Math.max(1, bottom - top);
      if (col.hollow && k.c >= k.o) {
        ctx.fillStyle = col.panel;
        ctx.fillRect(cx - candleW / 2, top, candleW, bodyH);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - candleW / 2 + 0.5, top + 0.5, Math.max(1, candleW - 1), Math.max(1, bodyH - 1));
      } else {
        ctx.fillStyle = colour;
        ctx.fillRect(cx - candleW / 2, top, candleW, bodyH);
      }
    });
  } else {
    // 1D: colour by today's move vs yesterday's close. Other ranges: colour by the range's own move.
    const positive = c.range === "1D"
      ? !(regularPriceOf(c) < prevCloseOf(c))
      : pts.at(-1).p >= pts[0].p;
    const stroke = positive ? col.up : col.down;

    const gradient = ctx.createLinearGradient(0, pad.t, 0, pad.t + priceH);
    gradient.addColorStop(0, `rgba(${positive ? col.upRgb : col.downRgb}, .20)`);
    gradient.addColorStop(1, `rgba(${positive ? col.upRgb : col.downRgb}, 0)`);

    ctx.beginPath();
    pts.forEach((pt, i) => {
      const xx = x(i);
      const yy = y(pt.p);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });

    ctx.lineWidth = 1.65;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = stroke;
    ctx.stroke();

    const lastX = x(pts.length - 1);
    const lastY = y(pts.at(-1).p);
    const firstX = x(0);
    ctx.lineTo(lastX, pad.t + priceH);
    ctx.lineTo(firstX, pad.t + priceH);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    // Glowing live endpoint dot on 1D line charts
    if (c.range === "1D") {
      ctx.save();
      ctx.fillStyle = `rgba(${positive ? col.upRgb : col.downRgb}, .24)`;
      ctx.beginPath();
      ctx.arc(lastX, lastY, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = stroke;
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Right-axis current price pill on 1D charts
  if (c.range === "1D" && pts.length) {
    const curPrice = regularPriceOf(c);
    const lastP = Number.isFinite(curPrice) ? curPrice : pts.at(-1).p;
    if (Number.isFinite(lastP) && lastP >= min && lastP <= max) {
      const py = y(lastP);
      const positive = !(lastP < prevCloseOf(c));
      const pillBg = positive ? col.up : col.down;
      const label = money(lastP, hint);
      ctx.save();
      ctx.font = "600 10px system-ui, sans-serif";
      const tw = ctx.measureText(label).width;
      const pw = tw + 10;
      const ph = 16;
      const px = width - pad.r + 5;
      ctx.fillStyle = pillBg;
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

  // EMA: exponential moving average of the closes of the bars on screen (candles, or line-chart bars).
  let emaInfo = null;
  // Label x position (shared by EMA and VWAP labels)
  let lx = pad.l + 6;
  if (c.emaSet && c.emaSet.size) {
    const bars = candles ? null : lineBars(pts, getBarSeconds(c.range));
    const closes = candles ? candles.map(k => k.c) : bars.map(b => b.c);
    // Index-based positioning (V6 approach): xc for candles, x for lines
    const xAtBar = candles ? k => xc(k) : k => x(bars[k].i);
    emaInfo = { lines: {} };

    ctx.save();
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    for (const period of EMA_PERIODS) {
      if (!c.emaSet.has(period)) continue;
      const line = ema(closes, period);
      emaInfo.lines[period] = line;
      ctx.beginPath();
      let started = false;
      for (let k = 0; k < line.length; k++) {
        if (!Number.isFinite(line[k])) continue;
        if (!started) { ctx.moveTo(xAtBar(k), y(line[k])); started = true; }
        else ctx.lineTo(xAtBar(k), y(line[k]));
      }
      ctx.strokeStyle = col.ma[period];
      ctx.setLineDash(col.maDash[period] || []);
      if (started) ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const period of EMA_PERIODS) {
      const line = emaInfo.lines[period];
      if (!line) continue;
      let lastValue = NaN;
      for (let k = line.length - 1; k >= 0; k--) {
        if (Number.isFinite(line[k])) { lastValue = line[k]; break; }
      }
      const label = Number.isFinite(lastValue) ? `EMA${period} ${money(lastValue, hint)}` : `EMA${period} n/a`;
      ctx.beginPath();
      ctx.moveTo(lx, pad.t + 8);
      ctx.lineTo(lx + 16, pad.t + 8);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = col.ma[period];
      ctx.setLineDash(col.maDash[period] || []);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.ma[period];
      ctx.fillText(label, lx + 21, pad.t + 8);
      lx += 21 + ctx.measureText(label).width + 12;
    }
    ctx.restore();

    // Store EMA lines for strategy badge
    c.emaLines = emaInfo?.lines ? new Map(Object.entries(emaInfo.lines).map(([k, v]) => [Number(k), v])) : new Map();
  } else {
    c.emaLines = new Map();
  }

  // VWAP: volume weighted average price (cumulative from session start). 1D only.
  let vwapInfo = null;
  if (c.showVwap && c.range === "1D" && pts.some(pt => Number.isFinite(pt.v) && pt.v > 0)) {
    // Candle mode: one VWAP value per candle. Line mode: one value per data point
    // (vwap(pts)), so it is positioned by point index, not by minute-bar index.
    const xAtBar = candles ? k => xc(k) : k => x(k);
    const vwapPts = candles
      ? vwap(candles.map((k, i) => ({ p: k.c, v: k.v })))
      : vwap(pts);

    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.setLineDash(col.maVwapDash);
    ctx.strokeStyle = col.maVwap;
    ctx.beginPath();
    let started = false;
    for (let k = 0; k < vwapPts.length; k++) {
      if (!Number.isFinite(vwapPts[k])) continue;
      if (!started) { ctx.moveTo(xAtBar(k), y(vwapPts[k])); started = true; }
      else ctx.lineTo(xAtBar(k), y(vwapPts[k]));
    }
    if (started) ctx.stroke();
    ctx.restore();

    // VWAP label
    ctx.save();
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let lastVwap = NaN;
    for (let k = vwapPts.length - 1; k >= 0; k--) {
      if (Number.isFinite(vwapPts[k])) { lastVwap = vwapPts[k]; break; }
    }
    if (Number.isFinite(lastVwap)) {
      const label = `VWAP ${money(lastVwap, hint)}`;
      ctx.beginPath();
      ctx.moveTo(lx, pad.t + 8);
      ctx.lineTo(lx + 16, pad.t + 8);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = col.maVwap;
      ctx.setLineDash(col.maVwapDash);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.maVwap;
      ctx.fillText(label, lx + 21, pad.t + 8);
    }
    ctx.restore();
    // Store VWAP line for strategy badge
    c.vwapLine = vwapPts;
  } else {
    c.vwapLine = null;
  }

  // Strategy: VWAP + EMA9 crossover signals (1D only, requires both enabled)
  let strategyInfo = null;
  if (c.showStrategy && c.showVwap && c.emaSet.has(9) && c.range === "1D" && pts.some(pt => Number.isFinite(pt.v) && pt.v > 0)) {
    const bars = candles ? null : lineBars(pts, getBarSeconds(c.range));
    // Index-based positioning (V6 approach): xc for candles, x for lines
    const xAtBar = candles ? k => xc(k) : k => x(bars[k].i);
    const closes = candles ? candles.map(k => k.c) : bars.map(b => b.c);
    const ema9Line = ema(closes, 9);
    // EMA9 is computed per bar, so VWAP must be per bar too for the arrays to line up.
    const vwapPts = candles
      ? vwap(candles.map((k, i) => ({ p: k.c, v: k.v })))
      : vwap(bars.map(b => ({ p: b.c, v: b.v })));
    const signals = detectStrategySignals(ema9Line, vwapPts);

    if (signals.length > 0) {
      strategyInfo = { signals };

      // Draw signal markers
      ctx.save();
      ctx.font = "14px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (const sig of signals) {
        const xx = xAtBar(sig.idx);
        const yy = y(sig.price);

        if (sig.type === 'bullish') {
          // Green triangle up
          ctx.fillStyle = col.up;
          ctx.beginPath();
          ctx.moveTo(xx, yy - 6);
          ctx.lineTo(xx - 6, yy + 4);
          ctx.lineTo(xx + 6, yy + 4);
          ctx.closePath();
          ctx.fill();
          // White border for visibility
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else {
          // Red triangle down
          ctx.fillStyle = col.down;
          ctx.beginPath();
          ctx.moveTo(xx, yy + 6);
          ctx.lineTo(xx - 6, yy - 4);
          ctx.lineTo(xx + 6, yy - 4);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  if (volumeOn) {
    const items = candles
      ? candles.map((k, i) => ({ t: k.t, v: k.v, up: k.c >= k.o }))
      : pts.map((pt, i) => ({ t: pt.t, v: Number.isFinite(pt.v) ? pt.v : 0, up: i === 0 || pt.p >= pts[i - 1].p }));
    const vmax = Math.max(...items.map(it => it.v));
    if (vmax > 0) {
      const barW = Math.max(1, Math.min(14, (plotW / items.length) * 0.7));
      const base = pad.t + plotH;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!(it.v > 0)) continue;
        const h = Math.max(1, (it.v / vmax) * volH);
        const xx = candles ? xc(i) : x(i);
        ctx.fillStyle = `rgba(${it.up ? col.upRgb : col.downRgb}, .38)`;
        ctx.fillRect(xx - barW / 2, base - h, barW, h);
      }
      ctx.font = "9px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = col.axisDim;
      ctx.fillText(compact(vmax), width - pad.r + 9, base - volH + 6);
    }
  }

  const count = candles ? candles.length : pts.length;
  const timeAt = i => (candles ? candles[i].t : pts[i].t);
  // Index-based positioning (V6 approach): xc for candles, x for lines
  const xAt = i => (candles ? xc(i) : x(i));
  const labels = Math.min(4, count);
  ctx.font = "10px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = col.axis;

  for (let i = 0; i < labels; i++) {
    const idx = Math.round((count - 1) * (i / Math.max(1, labels - 1)));
    ctx.fillText(
      formatAxisTime(timeAt(idx), c.meta.exchangeTimezoneName, c.range),
      xAt(idx),
      height - 2
    );
  }

  c._chartGeometry = { pad, plotW, plotH, priceH, width, height, min, max, candles, hint, ema: emaInfo, vwap: vwapInfo, strategy: strategyInfo };
  } catch (err) {
    console.error("Chart draw error:", err);
    // Don't clear canvas on error - leave previous frame visible
  }
}

function showTooltip(c, event) {
  const g = c._chartGeometry;
  if (!g || !c.points?.length) return;

  const rect = c.canvas.getBoundingClientRect();
  const px = event.clientX - rect.left;
  if (px < g.pad.l || px > g.pad.l + g.plotW) {
    hideTooltip(c);
    return;
  }

  const ratio = (px - g.pad.l) / g.plotW;
  const hint = c.meta.priceHint ?? 2;
  const tz = c.meta.exchangeTimezoneName;
  let xx;
  let html;

  if (g.candles && g.candles.length) {
    const n = g.candles.length;
    const idx = Math.max(0, Math.min(n - 1, Math.floor(ratio * n)));
    const k = g.candles[idx];
    // Index-based positioning (V6 approach) for all ranges
    xx = g.pad.l + ((idx + 0.5) / n) * g.plotW;
    html =
      `<strong>${money(k.c, hint)}</strong> ${rangeTooltip(c, k.c)}<br>` +
      `O ${money(k.o, hint)} · H ${money(k.h, hint)}<br>` +
      `L ${money(k.l, hint)} · C ${money(k.c, hint)}<br>` +
      (k.v > 0 ? `Vol ${compact(k.v)}<br>` : "") +
      maTooltip(g, idx) +
      formatTooltipTime(k.t, tz);
  } else {
    const idx = Math.max(0, Math.min(c.points.length - 1,
      Math.round(ratio * (c.points.length - 1))));
    const point = c.points[idx];
    xx = g.pad.l + (idx / Math.max(1, c.points.length - 1)) * g.plotW;
    html =
      `<strong>${money(point.p, hint)}</strong> ${rangeTooltip(c, point.p)}<br>` +
      (Number.isFinite(point.v) && point.v > 0 ? `Vol ${compact(point.v)}<br>` : "") +
      maTooltip(g, idx) +
      formatTooltipTime(point.t, tz);
  }

  c.crosshair.style.left = `${xx}px`;
  c.crosshair.classList.remove("hidden");
  c.tooltip.innerHTML = html;

  c.tooltip.classList.remove("hidden");
  const tipWidth = c.tooltip.offsetWidth || 120;
  c.tooltip.style.left = `${Math.min(g.width - tipWidth - 8, Math.max(8, xx + 9))}px`;
}

function hideTooltip(c) {
  c.crosshair.classList.add("hidden");
  c.tooltip.classList.add("hidden");
}

/* ---------- Backup & restore ---------- */
const BACKUP_APP_ID = "live-market-dashboard";
const BACKUP_FORMAT = 1;
const BACKUP_MAX_CHARS = 1024 * 1024;
const BACKUP_NUDGE_MS = 60 * 86400e3;

function cleanNumberText(v) {
  const text = String(v ?? "").trim().slice(0, 24);
  if (!text) return "";
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) && Math.abs(n) < 1e12 ? text : "";
}

// Validates a backup file's text and returns only clean, known fields. Sections missing from the file
// are left out so a restore never touches them. Nothing from the file is trusted as-is.
function parseBackup(text) {
  if (typeof text !== "string" || !text.trim()) return { ok: false, error: "The file is empty." };
  if (text.length > BACKUP_MAX_CHARS) return { ok: false, error: "That file is too large to be a backup." };

  let raw;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: "That file isn't valid JSON, so it can't be a backup." }; }
  if (!raw || typeof raw !== "object" || raw.app !== BACKUP_APP_ID) {
    return { ok: false, error: "That doesn't look like a Live Market Dashboard backup." };
  }
  if (!Number.isInteger(raw.format) || raw.format < 1) return { ok: false, error: "That backup's format isn't recognised." };
  if (raw.format > BACKUP_FORMAT) return { ok: false, error: "That backup was made by a newer version. Update the extension and try again." };
  const d = raw.data;
  if (!d || typeof d !== "object" || Array.isArray(d)) return { ok: false, error: "The backup has no data in it." };

  const out = {};

  if (Array.isArray(d.watchlists)) {
    if (!d.watchlists.some(l => l && typeof l === "object")) return { ok: false, error: "The backup has no usable watchlists." };
    const lists = sanitizeWatchlists(d.watchlists, null);
    out.watchlists = lists;
    out.activeWatchlist = lists.some(l => l.id === d.activeWatchlist) ? d.activeWatchlist : lists[0].id;
  }

  if (Array.isArray(d.marketList)) {
    const seen = new Set();
    out.marketList = [];
    for (const m of d.marketList) {
      if (!m || typeof m.symbol !== "string") continue;
      const symbol = m.symbol.toUpperCase().replace(/\s+/g, "").slice(0, 24);
      if (!symbol || seen.has(symbol)) continue;
      seen.add(symbol);
      out.marketList.push({ symbol, label: shortLabel(typeof m.label === "string" && m.label ? m.label : symbol) });
      if (out.marketList.length >= MAX_MARKETS) break;
    }
  }

  if (Array.isArray(d.positions)) {
    out.positions = d.positions
      .filter(p => p && typeof p === "object")
      .slice(0, 200)
      .map(p => ({
        symbol: typeof p.symbol === "string" ? p.symbol.trim().toUpperCase().slice(0, 18) : "",
        shares: cleanNumberText(p.shares),
        avgCost: cleanNumberText(p.avgCost)
      }))
      .filter(p => p.symbol || p.shares || p.avgCost);
  }

  if (typeof d.portfolioHidden === "boolean") out.portfolioHidden = d.portfolioHidden;
  const cols = Number(d.gridCols);
  if (Number.isInteger(cols) && cols >= 1 && cols <= 4) out.gridCols = cols;
  if (d.viewMode === "list" || d.viewMode === "charts" || d.viewMode === "heatmap") out.viewMode = d.viewMode;

  if (THEME_CHOICES.includes(d.theme)) out.theme = d.theme;
  if (d.colourMode === "cb" || d.colourMode === "default") out.colourMode = d.colourMode;
  if (Array.isArray(d.alertHistory)) {
    out.alertHistory = d.alertHistory
      .filter(h => h && typeof h === "object" && typeof h.symbol === "string" && typeof h.time === "number")
      .slice(-100);
  }

  if (!Object.keys(out).length) return { ok: false, error: "There is nothing in that backup to restore." };

  const exported = new Date(raw.exportedAt);
  return {
    ok: true,
    data: out,
    summary: {
      lists: out.watchlists ? out.watchlists.length : null,
      stocks: out.watchlists ? out.watchlists.reduce((n, l) => n + l.cards.length, 0) : null,
      strip: out.marketList ? out.marketList.length : null,
      positions: out.positions ? out.positions.filter(p => p.symbol).length : null,
      exportedAt: Number.isNaN(exported.getTime()) ? null : exported.getTime()
    }
  };
}

function buildBackup() {
  return {
    app: BACKUP_APP_ID,
    format: BACKUP_FORMAT,
    version: appVersion(),
    exportedAt: new Date().toISOString(),
    data: buildSettings()
  };
}

function backupFilename(tag) {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `live-market-dashboard-${tag}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

function downloadText(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function exportBackup(tag = "backup") {
  const text = JSON.stringify(buildBackup(), null, 2);
  downloadText(backupFilename(tag), text, "application/json");
  state.lastBackupAt = Date.now();
  try { chrome.storage.local.set({ lastBackupAt: state.lastBackupAt }); } catch {}
  refreshBackupInfo();
  return text;
}

function backupNudgeNeeded(now = Date.now()) {
  const hasData = state.watchlists.length >= 2 || positions.some(p => p.symbolInput.value.trim());
  return hasData && (!state.lastBackupAt || now - state.lastBackupAt > BACKUP_NUDGE_MS);
}

function updateBackupNudge() {
  document.getElementById("aboutBtn")?.classList.toggle("nudge", backupNudgeNeeded());
}

function refreshBackupInfo() {
  const el = document.getElementById("backupLast");
  if (el) {
    el.textContent = state.lastBackupAt
      ? `Last backup: ${new Date(state.lastBackupAt).toLocaleString()}`
      : "You haven't made a backup yet.";
  }
  updateBackupNudge();
}

function setBackupMessage(text, kind) {
  const el = document.getElementById("backupMsg");
  if (!el) return;
  el.textContent = text || "";
  el.className = `backup-msg ${text ? (kind || "ok") : "hidden"}`;
}

function describeBackup(summary) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [];
  if (summary.lists != null) parts.push(`${plural(summary.lists, "watchlist")} (${plural(summary.stocks, "stock")})`);
  if (summary.strip != null) parts.push(`${plural(summary.strip, "market-strip item")}`);
  if (summary.positions != null) parts.push(plural(summary.positions, "position"));
  return parts.join(", ") || "settings";
}

function applyRestore(data) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(data, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

async function handleRestoreFile(file) {
  if (!file) return;
  setBackupMessage("");
  if (file.size > BACKUP_MAX_CHARS) { setBackupMessage("That file is too large to be a backup.", "error"); return; }

  let text;
  try { text = await file.text(); } catch { setBackupMessage("Couldn't read that file.", "error"); return; }

  const parsed = parseBackup(text);
  if (!parsed.ok) { setBackupMessage(parsed.error, "error"); return; }

  const when = parsed.summary.exportedAt ? ` from ${new Date(parsed.summary.exportedAt).toLocaleString()}` : "";
  const ok = window.confirm(
    `Restore this backup${when}?\n\nIt contains: ${describeBackup(parsed.summary)}.\n\n` +
    "This replaces the matching data in this browser. A safety copy of your current data will be " +
    "downloaded first, and the page will reload."
  );
  if (!ok) return;

  exportBackup("before-restore");
  state.restoring = true;
  try {
    await applyRestore(parsed.data);
    setBackupMessage("Restored. Reloading…", "ok");
    location.reload();
  } catch (err) {
    state.restoring = false;
    setBackupMessage(`Restore failed: ${err?.message || "storage error"}. Your safety copy was downloaded.`, "error");
  }
}

/* ---------- About / support ---------- */
function appVersion() {
  try { return chrome.runtime.getManifest().version || ""; } catch { return ""; }
}

function openAbout() {
  const version = appVersion();
  document.getElementById("aboutVersion").textContent = version ? `${APP_NAME} · version ${version}` : APP_NAME;
  // Support section now has badges in HTML; no longer hidden based on SUPPORT_URL
  refreshBackupInfo();
  setBackupMessage("");
  document.getElementById("aboutOverlay").classList.remove("hidden");
  document.getElementById("aboutCloseBtn").focus();
}

function closeAbout() {
  document.getElementById("aboutOverlay").classList.add("hidden");
}

function initAbout() {
  document.title = APP_NAME;
  document.getElementById("aboutBtn").addEventListener("click", openAbout);
  document.getElementById("footerAboutLink").addEventListener("click", e => {
    e.preventDefault();
    openAbout();
  });
  document.getElementById("aboutCloseBtn").addEventListener("click", closeAbout);
  document.getElementById("backupExportBtn").addEventListener("click", () => {
    exportBackup();
    setBackupMessage("Backup saved to your downloads folder. Keep it somewhere safe.", "ok");
  });
  const restoreInput = document.getElementById("restoreInput");
  document.getElementById("backupRestoreBtn").addEventListener("click", () => restoreInput.click());
  restoreInput.addEventListener("change", () => {
    const file = restoreInput.files && restoreInput.files[0];
    restoreInput.value = "";
    handleRestoreFile(file);
  });
  document.getElementById("aboutOverlay").addEventListener("click", e => {
    if (e.target.id === "aboutOverlay") closeAbout();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeAbout();
  });
}

/* ---------- Keyboard Shortcuts ---------- */
let shortcutsEnabled = true;

function openShortcutsModal() {
  document.getElementById("shortcutsModal").classList.remove("hidden");
}

function closeShortcutsModal() {
  document.getElementById("shortcutsModal").classList.add("hidden");
}

function toggleShortcuts() {
  shortcutsEnabled = !shortcutsEnabled;
  showToast(shortcutsEnabled ? "Keyboard shortcuts enabled" : "Keyboard shortcuts disabled");
}

let cmdItems = [];
let cmdIndex = 0;

function buildCommandItems(query) {
  const q = query.trim().toLowerCase();
  const items = [];

  for (const c of cards) {
    if (!c.symbol) continue;
    const company = c.company?.textContent || "";
    items.push({
      label: `Jump to ${c.symbol}`,
      sub: company && company !== "Loading…" ? company : "Chart card",
      run: () => openCardFromList(c)
    });
  }

  for (const wl of state.watchlists) {
    items.push({
      label: `Switch watchlist: ${wl.name}`,
      sub: `${wl.cards?.length || 0} stocks`,
      run: () => switchWatchlist(wl.id)
    });
  }

  const actions = [
    { label: "Add stock card", sub: "Action", run: () => addCard() },
    { label: "Toggle Charts / Watchlist view", sub: "View", run: () => document.getElementById(state.view === "charts" ? "viewListBtn" : "viewChartsBtn")?.click() },
    { label: "Toggle Portfolio panel", sub: "View", run: () => document.getElementById("togglePortfolioBtn")?.click() },
    { label: "Open News headlines", sub: "Modal", run: () => openNewsModal() },
    { label: "Open Earnings calendar", sub: "Modal", run: () => openEarningsModal() },
    { label: "Open Settings & Backup", sub: "Modal", run: () => openAbout() },
    { label: "Export backup JSON", sub: "Backup", run: () => exportBackup() },
    { label: "Refresh all charts", sub: "Action", run: () => refreshAllCharts() },
    { label: "Theme: Terminal", sub: "Appearance", run: () => window.ThemeRegistry?.applyTheme("terminal") },
    { label: "Theme: Night Watch", sub: "Appearance", run: () => window.ThemeRegistry?.applyTheme("nightwatch") },
    { label: "Theme: Ledger", sub: "Appearance", run: () => window.ThemeRegistry?.applyTheme("ledger") },
    { label: "Theme: Morning Brief", sub: "Appearance", run: () => window.ThemeRegistry?.applyTheme("morningbrief") }
  ];
  items.push(...actions);

  const filtered = q
    ? items.filter(it => it.label.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q))
    : items;

  const sym = query.trim().toUpperCase().replace(/\s+/g, "");
  if (sym && /^[A-Z0-9^.=/-]{1,12}$/.test(sym) && !cards.some(c => c.symbol === sym)) {
    filtered.unshift({
      label: `Open / Add ${sym}`,
      sub: "Add ticker to dashboard",
      run: () => openSymbolChart(sym)
    });
  }

  return filtered.slice(0, 24);
}

function renderCommandList() {
  const list = document.getElementById("cmdList");
  const input = document.getElementById("cmdInput");
  if (!list || !input) return;

  cmdItems = buildCommandItems(input.value);
  if (cmdIndex >= cmdItems.length) cmdIndex = Math.max(0, cmdItems.length - 1);

  if (!cmdItems.length) {
    list.innerHTML = `<div class="cmd-empty">No matching commands or symbols.</div>`;
    return;
  }

  list.replaceChildren();
  cmdItems.forEach((it, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `cmd-item${i === cmdIndex ? " active" : ""}`;
    btn.innerHTML = `<span>${escapeHtml(it.label)}</span><span class="cmd-item-sub">${escapeHtml(it.sub)}</span>`;
    btn.addEventListener("click", () => {
      closeCommandPalette();
      it.run();
    });
    list.appendChild(btn);
  });
}

function openCommandPalette() {
  const overlay = document.getElementById("cmdOverlay");
  const input = document.getElementById("cmdInput");
  if (!overlay || !input) return;
  cmdIndex = 0;
  input.value = "";
  overlay.classList.remove("hidden");
  renderCommandList();
  input.focus();
}

function closeCommandPalette() {
  document.getElementById("cmdOverlay")?.classList.add("hidden");
}

function initCommandPalette() {
  const overlay = document.getElementById("cmdOverlay");
  const input = document.getElementById("cmdInput");
  if (!overlay || !input) return;

  overlay.addEventListener("click", e => {
    if (e.target === overlay) closeCommandPalette();
  });

  input.addEventListener("input", () => {
    cmdIndex = 0;
    renderCommandList();
  });

  input.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeCommandPalette();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (cmdItems.length) {
        cmdIndex = (cmdIndex + 1) % cmdItems.length;
        renderCommandList();
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (cmdItems.length) {
        cmdIndex = (cmdIndex - 1 + cmdItems.length) % cmdItems.length;
        renderCommandList();
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const chosen = cmdItems[cmdIndex];
      if (chosen) {
        closeCommandPalette();
        chosen.run();
      }
    }
  });
}

function handleGlobalKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const overlay = document.getElementById("cmdOverlay");
    if (overlay?.classList.contains("hidden")) openCommandPalette();
    else closeCommandPalette();
    return;
  }

  // Don't trigger shortcuts when typing in inputs
  const active = document.activeElement;
  const isInput = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable);
  if (isInput) return;

  // Close any modal on Escape
  if (e.key === "Escape") {
    closeCommandPalette();
    closeAbout();
    closeAlertModal();
    closeCompareModal();
    closeNewsModal();
    closeOptionsModal();
    closeEarningsModal();
    closeShortcutsModal();
    return;
  }

  if (!shortcutsEnabled) return;

  // Show shortcuts help
  if (e.key === "?") {
    e.preventDefault();
    openShortcutsModal();
    return;
  }

  // Toggle shortcuts
  if (e.key === "\\") {
    e.preventDefault();
    toggleShortcuts();
    return;
  }

  // Pause/resume live updates
  if (e.key === " ") {
    e.preventDefault();
    toggleLiveUpdates();
    return;
  }

  // Layout shortcuts: 1-4 columns
  if (e.key >= "1" && e.key <= "4") {
    const cols = parseInt(e.key, 10);
    applyGridCols(cols);
    saveConfig();
    showToast(`${cols} column${cols > 1 ? "s" : ""}`);
    return;
  }

  // View toggle
  if (e.key.toLowerCase() === "w") {
    e.preventDefault();
    const viewBtn = document.getElementById(state.viewMode === "charts" ? "viewListBtn" : "viewChartsBtn");
    viewBtn.click();
    return;
  }

  // Portfolio toggle
  if (e.key.toLowerCase() === "p") {
    e.preventDefault();
    document.getElementById("portfolioToggleBtn")?.click();
    return;
  }

  // Add stock
  if (e.key.toLowerCase() === "a") {
    e.preventDefault();
    addCard();
    return;
  }

  // News
  if (e.key.toLowerCase() === "n") {
    e.preventDefault();
    openNewsModal();
    return;
  }

  // Earnings
  if (e.key.toLowerCase() === "e") {
    e.preventDefault();
    openEarningsModal();
    return;
  }

  // Options (for focused card)
  if (e.key.toLowerCase() === "o") {
    e.preventDefault();
    const focusedCard = getFocusedCard();
    if (focusedCard) openOptionsModal(focusedCard.symbol);
    else showToast("Focus a card first (←/→)");
    return;
  }

  // Comparison
  if (e.key.toLowerCase() === "c") {
    e.preventDefault();
    const focusedCard = getFocusedCard();
    if (focusedCard) toggleCompareMode(focusedCard);
    else showToast("Focus a card first (←/→)");
    return;
  }

  // Refresh all
  if (e.key.toLowerCase() === "r") {
    e.preventDefault();
    refreshAllCharts();
    return;
  }

  // Card-specific shortcuts (when a card is focused)
  const focusedCard = getFocusedCard();
  if (focusedCard) {
    if (e.key.toLowerCase() === "d") {
      e.preventDefault();
      toggleCandles(focusedCard);
    } else if (e.key.toLowerCase() === "v") {
      e.preventDefault();
      toggleVolume(focusedCard);
    } else if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      cycleMovingAverages(focusedCard);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (confirm(`Remove ${focusedCard.symbol}?`)) removeCard(focusedCard);
    }
  }

  // Navigate cards with arrow keys
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    navigateCards(e.key === "ArrowLeft" ? -1 : 1);
  }
}

function getFocusedCard() {
  return cards.find(c => c.host.classList.contains("focused"));
}

function navigateCards(direction) {
  const focusedIdx = cards.findIndex(c => c.host.classList.contains("focused"));
  if (focusedIdx === -1) {
    // No focused card, focus first or last
    const idx = direction > 0 ? 0 : cards.length - 1;
    if (cards[idx]) focusCard(cards[idx]);
    return;
  }
  let nextIdx = focusedIdx + direction;
  if (nextIdx < 0) nextIdx = cards.length - 1;
  if (nextIdx >= cards.length) nextIdx = 0;
  if (cards[nextIdx]) focusCard(cards[nextIdx]);
}

function focusCard(card) {
  cards.forEach(c => c.host.classList.remove("focused"));
  card.host.classList.add("focused");
  card.host.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function toggleLiveUpdates() {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.close();
    state.ws = null;
    showToast("Live updates paused");
  } else {
    connectLiveStream();
    showToast("Live updates resumed");
  }
}

function refreshAllCharts() {
  cards.forEach(c => loadHistory(c, true));
  showToast("Refreshing all charts…");
}

function toggleCandles(card) {
  const btn = card.host.querySelector('[data-type="candles"]');
  if (btn) btn.click();
}

function toggleVolume(card) {
  const btn = card.host.querySelector('[data-type="volume"]');
  if (btn) btn.click();
}

function cycleMovingAverages(card) {
  const btns = card.host.querySelectorAll('[data-ma]');
  if (!btns.length) return;
  // Find next disabled MA or cycle through
  const enabled = Array.from(btns).filter(b => b.classList.contains("active"));
  let nextIdx = 0;
  if (enabled.length) {
    const lastEnabled = btns.length - 1;
    nextIdx = (Array.from(btns).indexOf(enabled[enabled.length - 1]) + 1) % (btns.length + 1);
  }
  // If all enabled, disable all; otherwise enable next
  if (enabled.length === btns.length) {
    btns.forEach(b => b.classList.remove("active"));
    card.showMA = {};
  } else {
    const ma = parseInt(btns[nextIdx].dataset.ma, 10);
    card.showMA = card.showMA || {};
    card.showMA[ma] = true;
    btns[nextIdx].classList.add("active");
  }
  saveConfig();
  drawChart(card);
}

/* ---------- Price Alerts ---------- */
let alertModalCard = null;  // The card currently being configured
let alertSelectedType = "above";  // Current alert type selection

function openAlertModal(c) {
  alertModalCard = c;
  const modal = document.getElementById("alertModal");
  const symbol = c.symbol;
  const existingAlert = state.priceAlerts.find(a => a.symbol === symbol && a.enabled);

  document.getElementById("alertModalTitle").textContent = `Price Alert — ${symbol}`;

  // Reset to Configure tab
  showAlertTab("configure");

  // Reset type buttons
  document.querySelectorAll(".alert-type-btn").forEach(btn => btn.classList.remove("active"));
  document.querySelector(`.alert-type-btn[data-type="${alertSelectedType}"]`)?.classList.add("active");

  // Load existing alert if any
  if (existingAlert) {
    alertSelectedType = existingAlert.type;
    document.querySelectorAll(".alert-type-btn").forEach(btn => btn.classList.remove("active"));
    document.querySelector(`.alert-type-btn[data-type="${alertSelectedType}"]`)?.classList.add("active");
    document.getElementById("alertValueInput").value = existingAlert.value;
    document.getElementById("alertSound").checked = existingAlert.sound !== false;
    document.getElementById("alertBrowserNotify").checked = existingAlert.browserNotify !== false;
    document.getElementById("alertRepeat").checked = existingAlert.repeat === true;
    document.getElementById("alertWebhookUrl").value = existingAlert.webhookUrl || "";
  } else {
    document.getElementById("alertValueInput").value = "";
    document.getElementById("alertSound").checked = true;
    document.getElementById("alertBrowserNotify").checked = true;
    document.getElementById("alertRepeat").checked = false;
    document.getElementById("alertWebhookUrl").value = "";
  }

  updateAlertInputLabel();
  modal.classList.remove("hidden");
  document.getElementById("alertValueInput").focus();
}

function closeAlertModal() {
  document.getElementById("alertModal").classList.add("hidden");
  alertModalCard = null;
}

function showAlertTab(tabName) {
  // Update tabs
  document.querySelectorAll(".alert-tab").forEach(btn => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive);
  });
  // Update panels
  document.querySelectorAll(".alert-tab-panel").forEach(panel => {
    panel.classList.toggle("hidden", panel.id !== `alertTab${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`);
  });
  // If switching to history, render it
  if (tabName === "history") renderAlertHistory();
}

function renderAlertHistory() {
  const list = document.getElementById("alertHistoryList");
  if (!list) return;

  const history = state.alertHistory || [];
  if (!history.length) {
    list.innerHTML = '<div class="alert-history-empty">No alerts triggered yet</div>';
    return;
  }

  list.innerHTML = history.map(h => {
    const time = new Date(h.time).toLocaleString();
    const webhookStatus = h.webhookSent ? '<span class="alert-history-type triggered">Webhook sent</span>' : '';
    return `
      <div class="alert-history-item">
        <div class="alert-history-header">
          <span class="alert-history-symbol">${h.symbol}</span>
          <span class="alert-history-type">${h.type.replace("_", " ").toUpperCase()}</span>
        </div>
        <div class="alert-history-message">${h.message}</div>
        <div class="alert-history-meta">
          <span>Triggered: ${h.price.toFixed(2)}</span>
          <span>Target: ${h.value}${h.type.startsWith("pct") ? "%" : ""}</span>
          <span>${time}</span>
          ${webhookStatus}
        </div>
      </div>
    `;
  }).join("");
}

function clearAlertHistory() {
  state.alertHistory = [];
  saveConfig();
  renderAlertHistory();
  showToast("Alert history cleared");
}

function updateAlertInputLabel() {
  const labels = {
    above: "Target Price (Above)",
    below: "Target Price (Below)",
    pct_up: "Target % Gain",
    pct_down: "Target % Drop"
  };
  const hints = {
    above: "Alert when price rises above this value",
    below: "Alert when price falls below this value",
    pct_up: "Alert when price gains this percentage from open",
    pct_down: "Alert when price drops this percentage from open"
  };
  document.getElementById("alertValueLabel").textContent = labels[alertSelectedType] || "Target Value";
  document.getElementById("alertValueHint").textContent = hints[alertSelectedType] || "";
  const input = document.getElementById("alertValueInput");
  input.step = (alertSelectedType.startsWith("pct")) ? "0.1" : "0.01";
  input.placeholder = alertSelectedType.startsWith("pct") ? "e.g., 5.0" : "e.g., 150.00";
}

function saveAlert() {
  if (!alertModalCard) return;

  const symbol = alertModalCard.symbol;
  const value = parseFloat(document.getElementById("alertValueInput").value);
  const sound = document.getElementById("alertSound").checked;
  const browserNotify = document.getElementById("alertBrowserNotify").checked;
  const repeat = document.getElementById("alertRepeat").checked;
  const webhookUrl = document.getElementById("alertWebhookUrl").value.trim();

  if (!Number.isFinite(value) || value <= 0) {
    showToast("Please enter a valid target value");
    return;
  }

  if (webhookUrl && !isSafeWebhookUrl(webhookUrl)) {
    showToast("Webhook URL must be a valid HTTPS URL");
    return;
  }

  // Remove existing alert for this symbol
  state.priceAlerts = state.priceAlerts.filter(a => a.symbol !== symbol || !a.enabled);

  // Add new alert
  const alert = {
    id: uid(),
    symbol,
    type: alertSelectedType,
    value,
    enabled: true,
    sound,
    browserNotify,
    repeat,
    webhookUrl: webhookUrl || null,
    triggeredAt: null,
    createdAt: Date.now()
  };
  state.priceAlerts.push(alert);

  updateAlertButton(alertModalCard);
  closeAlertModal();
  saveConfig();
  showToast(`Price alert set for ${symbol}`);
}

function isSafeWebhookUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.length > 0;
  } catch {
    return false;
  }
}

function removeAlert(symbol) {
  state.priceAlerts = state.priceAlerts.filter(a => a.symbol !== symbol || !a.enabled);
  const c = cards.find(c => c.symbol === symbol);
  if (c) updateAlertButton(c);
  saveConfig();
  showToast(`Price alert removed for ${symbol}`);
}

function updateAlertButton(c) {
  const btn = c.host.querySelector(".alert-btn");
  if (!btn) return;
  const alert = state.priceAlerts.find(a => a.symbol === c.symbol && a.enabled);
  if (alert) {
    btn.classList.add("active");
    btn.title = `Alert: ${alert.type} ${alert.value}${alert.type.startsWith("pct") ? "%" : ""} — Click to edit`;
  } else {
    btn.classList.remove("active");
    btn.title = "Set price alert";
  }
}

function checkPriceAlerts(c, price) {
  if (!Number.isFinite(price)) return;

  const alerts = state.priceAlerts.filter(a => a.symbol === c.symbol && a.enabled);
  if (!alerts.length) return;

  const m = c.meta || {};
  const open = c.live?.open_price ?? m.regularMarketOpen;
  const prevClose = prevCloseOf(c);

  for (const alert of alerts) {
    let triggered = false;
    let message = "";

    switch (alert.type) {
      case "above":
        if (price > alert.value) { triggered = true; message = `${c.symbol} rose above ${money(alert.value)}`; }
        break;
      case "below":
        if (price < alert.value) { triggered = true; message = `${c.symbol} fell below ${money(alert.value)}`; }
        break;
      case "pct_up":
        if (Number.isFinite(open) && open > 0) {
          const pct = ((price - open) / open) * 100;
          if (pct >= alert.value) { triggered = true; message = `${c.symbol} gained ${pct.toFixed(2)}% (target ${alert.value}%)`; }
        }
        break;
      case "pct_down":
        if (Number.isFinite(open) && open > 0) {
          const pct = ((open - price) / open) * 100;
          if (pct >= alert.value) { triggered = true; message = `${c.symbol} dropped ${pct.toFixed(2)}% (target ${alert.value}%)`; }
        }
        break;
    }

    if (triggered && (!alert.triggeredAt || alert.repeat)) {
      triggerAlert(alert, message, price);
      if (!alert.repeat) {
        alert.enabled = false;
        alert.triggeredAt = Date.now();
        updateAlertButton(c);
      }
    }
  }
  saveConfig();
}

function triggerAlert(alert, message, price) {
  // Visual toast
  showToast(message, "alert");

  // Sound
  if (alert.sound) playAlertSound();

  // Browser notification
  if (alert.browserNotify && "Notification" in window && Notification.permission === "granted") {
    new Notification("Price Alert", {
      body: message,
      icon: "icons/icon48.png",
      tag: `alert-${alert.id}`
    });
  }

  // Webhook (Discord, Slack, etc.)
  let webhookSent = false;
  if (alert.webhookUrl) {
    sendWebhook(alert, message, price);
    webhookSent = true;
  }

  // Record in history
  state.alertHistory.unshift({
    symbol: alert.symbol,
    type: alert.type,
    value: alert.value,
    price: price,
    message: message,
    time: Date.now(),
    webhookSent
  });
  // Keep only last 100 entries
  if (state.alertHistory.length > 100) state.alertHistory.length = 100;
  saveConfig();

  // Visual indicator on card
  const c = cards.find(c => c.symbol === alert.symbol);
  if (c) {
    c.host.classList.add("alert-triggered");
    setTimeout(() => c.host.classList.remove("alert-triggered"), 3000);
  }
}

function sendWebhook(alert, message, price) {
  const payload = {
    symbol: alert.symbol,
    type: alert.type,
    value: alert.value,
    price: price,
    message: message,
    time: new Date().toISOString()
  };

  fetch(alert.webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch(err => {
    console.warn("Webhook delivery failed:", err);
    showToast(`Webhook failed for ${alert.symbol}`);
  });
}

function playAlertSound() {
  // Simple beep using Web Audio API
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 800;
    gain.gain.value = 0.1;
    osc.start();
    setTimeout(() => { osc.stop(); ctx.close(); }, 200);
  } catch (e) {
    // Ignore audio errors
  }
}

function requestNotificationPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission();
  }
}

/* ---------- Live News Headlines ---------- */
let newsModalSymbol = null;  // Current symbol for "This Symbol" tab
let newsActiveTab = "current";  // "current" or "all"
let newsCache = {};  // Cache for news data

async function fetchNewsForSymbol(symbol, count = 20) {
  // Try Yahoo Finance search endpoint which includes news
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&newsCount=${count}`;
  try {
    const response = await fetch(url);
    if (!response.ok) return [];
    const data = await response.json();
    return (data.news || []).map(item => ({
      title: item.title,
      link: item.link,
      publisher: item.publisher,
      publishTime: item.providerPublishTime ? new Date(item.providerPublishTime * 1000) : new Date(),
      symbol: symbol,
      uuid: item.uuid
    }));
  } catch (e) {
    console.debug("News fetch failed for", symbol, e);
    return [];
  }
}

async function fetchNewsForWatchlist() {
  const symbols = [...new Set(cards.map(c => c.symbol).filter(Boolean))];
  if (symbols.length === 0) return [];

  // Fetch news for each symbol (limit to 5 symbols to avoid too many requests)
  const limitedSymbols = symbols.slice(0, 8);
  const allNews = [];

  for (const symbol of limitedSymbols) {
    const news = await fetchNewsForSymbol(symbol, 10);
    allNews.push(...news);
  }

  // Sort by publish time, newest first
  allNews.sort((a, b) => b.publishTime - a.publishTime);
  return allNews.slice(0, 50);
}

function openNewsModal(symbol = null) {
  newsModalSymbol = symbol || activeList()?.cards[0]?.symbol || null;
  newsActiveTab = symbol ? "current" : "all";

  const modal = document.getElementById("newsModal");
  document.getElementById("newsModalTitle").textContent = symbol ? `News — ${symbol}` : "Live News";

  // Update tabs
  document.querySelectorAll(".news-tab").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === newsActiveTab);
  });

  // Populate symbol filter
  const filter = document.getElementById("newsSymbolFilter");
  const symbols = [...new Set(cards.map(c => c.symbol).filter(Boolean))];
  filter.innerHTML = '<option value="">All Symbols</option>';
  symbols.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s;
    opt.textContent = s;
    filter.appendChild(opt);
  });
  filter.value = symbol || "";

  modal.classList.remove("hidden");
  loadNews();
}

function closeNewsModal() {
  document.getElementById("newsModal").classList.add("hidden");
  newsModalSymbol = null;
}

async function loadNews() {
  const list = document.getElementById("newsList");
  const loading = document.getElementById("newsLoading");
  const error = document.getElementById("newsError");

  list.innerHTML = "";
  loading.classList.remove("hidden");
  error.classList.add("hidden");

  try {
    let news = [];
    if (newsActiveTab === "current" && newsModalSymbol) {
      // Check cache first
      const cacheKey = `news_${newsModalSymbol}`;
      const cached = newsCache[cacheKey];
      if (cached && Date.now() - cached.time < 5 * 60 * 1000) {  // 5 min cache
        news = cached.data;
      } else {
        news = await fetchNewsForSymbol(newsModalSymbol);
        newsCache[cacheKey] = { data: news, time: Date.now() };
      }
    } else {
      // All watchlist
      const cacheKey = "news_all";
      const cached = newsCache[cacheKey];
      if (cached && Date.now() - cached.time < 5 * 60 * 1000) {
        news = cached.data;
      } else {
        news = await fetchNewsForWatchlist();
        newsCache[cacheKey] = { data: news, time: Date.now() };
      }
    }

    // Apply symbol filter
    const filter = document.getElementById("newsSymbolFilter").value;
    if (filter) {
      news = news.filter(n => n.symbol === filter);
    }

    renderNews(news);
  } catch (e) {
    error.textContent = "Failed to load news. Please try again.";
    error.classList.remove("hidden");
  } finally {
    loading.classList.add("hidden");
  }
}

function renderNews(news) {
  const list = document.getElementById("newsList");
  if (!news.length) {
    list.innerHTML = '<div class="news-loading">No news found.</div>';
    return;
  }

  list.innerHTML = news.map(item => `
    <article class="news-item">
      <div class="news-item-header">
        <span class="news-item-symbol">${escapeHtml(item.symbol)}</span>
        <span class="news-item-time">${formatNewsTime(item.publishTime)}</span>
      </div>
      <a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer" class="news-item-title">${escapeHtml(item.title)}</a>
      <div class="news-item-meta">
        <span class="news-item-source">${escapeHtml(item.publisher || "Unknown")}</span>
        <span class="news-item-link">Read full article →</span>
      </div>
    </article>
  `).join("");
}

function formatNewsTime(date) {
  const now = Date.now();
  const diff = now - date.getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

/* ---------- Options Chain ---------- */
let optionsModalSymbol = null;
let optionsExpirations = [];
let optionsCurrentTab = "calls";

async function fetchOptionsChain(symbol) {
  // Try query2 first (sometimes works when query1 fails), then query1 without custom headers
  const urls = [
    `https://query2.finance.yahoo.com/v7/finance/options/${symbol}`,
    `https://query1.finance.yahoo.com/v7/finance/options/${symbol}`
  ];

  for (const url of urls) {
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const data = await response.json();
      if (data.optionChain?.result?.[0]) return data.optionChain.result[0];
    } catch (e) {
      console.debug("Options fetch failed for", symbol, "at", url, e);
    }
  }
  return null;
}

function openOptionsModal(symbol) {
  optionsModalSymbol = symbol;
  optionsCurrentTab = "calls";

  const modal = document.getElementById("optionsModal");
  document.getElementById("optionsModalTitle").textContent = `Options — ${symbol}`;

  // Reset tabs
  document.querySelectorAll(".options-tab").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === "calls");
  });

  // Clear expiration dropdown
  document.getElementById("optionsExpiration").innerHTML = '<option value="">Loading expirations…</option>';
  document.getElementById("optionsCurrentPrice").textContent = "";
  document.getElementById("optionsTableBody").innerHTML = "";
  document.getElementById("optionsLoading").classList.remove("hidden");
  document.getElementById("optionsError").classList.add("hidden");

  modal.classList.remove("hidden");
  loadOptionsExpirations(symbol);
}

function closeOptionsModal() {
  document.getElementById("optionsModal").classList.add("hidden");
  optionsModalSymbol = null;
  optionsExpirations = [];
}

async function loadOptionsExpirations(symbol) {
  const data = await fetchOptionsChain(symbol);
  if (!data) {
    document.getElementById("optionsLoading").classList.add("hidden");
    document.getElementById("optionsError").textContent = "Failed to load options chain.";
    document.getElementById("optionsError").classList.remove("hidden");
    return;
  }

  optionsExpirations = data.expirationDates || [];
  const expirationSelect = document.getElementById("optionsExpiration");
  expirationSelect.innerHTML = "";

  if (!optionsExpirations.length) {
    expirationSelect.innerHTML = '<option value="">No expirations available</option>';
    document.getElementById("optionsLoading").classList.add("hidden");
    return;
  }

  optionsExpirations.forEach((exp, idx) => {
    const date = new Date(exp * 1000);
    const opt = document.createElement("option");
    opt.value = exp;
    opt.textContent = `${date.toLocaleDateString()} (${daysUntil(exp * 1000)} days)`;
    if (idx === 0) opt.selected = true;
    expirationSelect.appendChild(opt);
  });

  document.getElementById("optionsLoading").classList.add("hidden");
  loadOptionsForExpiration(optionsExpirations[0]);
}

function daysUntil(timestamp) {
  const diff = timestamp - Date.now();
  return Math.ceil(diff / 86400000);
}

async function loadOptionsForExpiration(expiration) {
  if (!optionsModalSymbol || !expiration) return;

  const urls = [
    `https://query2.finance.yahoo.com/v7/finance/options/${optionsModalSymbol}?date=${expiration}`,
    `https://query1.finance.yahoo.com/v7/finance/options/${optionsModalSymbol}?date=${expiration}`
  ];

  document.getElementById("optionsLoading").classList.remove("hidden");
  document.getElementById("optionsError").classList.add("hidden");

  for (const url of urls) {
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const data = await response.json();
      const result = data.optionChain?.result?.[0];
      if (!result) continue;

      document.getElementById("optionsCurrentPrice").textContent =
        `Current: ${money(result.quote?.regularMarketPrice || 0, 2)}`;

      const options = optionsCurrentTab === "calls" ? result.calls : result.puts;
      renderOptionsTable(options, result.quote?.regularMarketPrice);
      return;
    } catch (e) {
      console.debug("Options fetch failed for", optionsModalSymbol, "at", url, e);
    }
  }

  document.getElementById("optionsError").textContent = "Failed to load options for this expiration.";
  document.getElementById("optionsError").classList.remove("hidden");
  document.getElementById("optionsLoading").classList.add("hidden");
}

function renderOptionsTable(options, currentPrice) {
  const tbody = document.getElementById("optionsTableBody");
  if (!options || !options.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">No options data</td></tr>';
    return;
  }

  // Find ATM strike
  let atmStrike = null;
  if (currentPrice) {
    let minDiff = Infinity;
    for (const opt of options) {
      const diff = Math.abs(opt.strike - currentPrice);
      if (diff < minDiff) {
        minDiff = diff;
        atmStrike = opt.strike;
      }
    }
  }

  tbody.innerHTML = options.map(opt => {
    const isATM = atmStrike && opt.strike === atmStrike;
    const rowClass = optionsCurrentTab === "calls" ? "call-row" : "put-row";
    const atmClass = isATM ? " strike-atm" : "";
    const change = opt.change || 0;
    const changeClass = change > 0 ? "positive" : change < 0 ? "negative" : "";
    const changeSign = change > 0 ? "+" : "";

    return `
      <tr class="${rowClass}${atmClass}">
        <td>${money(opt.strike, 2)}</td>
        <td>${money(opt.lastPrice, 2)}</td>
        <td class="${changeClass}">${changeSign}${money(change, 2)}</td>
        <td>${money(opt.bid, 2)}</td>
        <td>${money(opt.ask, 2)}</td>
        <td>${compact(opt.volume || 0)}</td>
        <td>${compact(opt.openInterest || 0)}</td>
        <td>${opt.impliedVolatility ? (opt.impliedVolatility * 100).toFixed(1) + "%" : "—"}</td>
      </tr>
    `;
  }).join("");
}

/* ---------- Earnings Calendar ---------- */
let earningsCache = {};

async function fetchEarningsForSymbol(symbol) {
  // Yahoo Finance doesn't have a direct earnings endpoint, but we can use the calendar module
  const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${symbol}?modules=calendarEvents`;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const data = await response.json();
    const events = data.quoteSummary?.result?.[0]?.calendarEvents?.earnings;
    if (!events || !events.earningsDate) return null;

    // Get the next earnings date
    const dates = events.earningsDate.map(d => d.fmt || d.raw).filter(Boolean);
    if (!dates.length) return null;

    const nextDate = new Date(dates[0]);
    const estimate = events.earningsAverage ? events.earningsAverage.fmt : null;
    const eps = events.epsActual ? events.epsActual.fmt : null;

    return {
      symbol,
      date: nextDate,
      dateStr: nextDate.toLocaleDateString(),
      time: events.earningsTime?.fmt || "Unknown",
      estimate,
      actual: eps,
      surprise: events.earningsSurprise?.fmt || null
    };
  } catch (e) {
    console.debug("Earnings fetch failed for", symbol, e);
    return null;
  }
}

async function fetchEarningsForWatchlist() {
  const symbols = [...new Set(cards.map(c => c.symbol).filter(Boolean))];
  if (symbols.length === 0) return [];

  const earnings = [];
  for (const symbol of symbols) {
    const data = await fetchEarningsForSymbol(symbol);
    if (data) earnings.push(data);
  }

  // Sort by date
  earnings.sort((a, b) => a.date - b.date);
  return earnings;
}

function openEarningsModal() {
  const modal = document.getElementById("earningsModal");
  document.getElementById("earningsFilter").value = "watchlist";
  modal.classList.remove("hidden");
  loadEarnings();
}

function closeEarningsModal() {
  document.getElementById("earningsModal").classList.add("hidden");
}

async function loadEarnings() {
  const list = document.getElementById("earningsList");
  const loading = document.getElementById("earningsLoading");
  const error = document.getElementById("earningsError");

  list.innerHTML = "";
  loading.classList.remove("hidden");
  error.classList.add("hidden");

  try {
    const filter = document.getElementById("earningsFilter").value;
    let earnings = [];

    if (filter === "watchlist") {
      const cacheKey = "earnings_watchlist";
      const cached = earningsCache[cacheKey];
      if (cached && Date.now() - cached.time < 30 * 60 * 1000) {  // 30 min cache
        earnings = cached.data;
      } else {
        earnings = await fetchEarningsForWatchlist();
        earningsCache[cacheKey] = { data: earnings, time: Date.now() };
      }
    } else {
      // For other filters, we'd need a broader API - for now just use watchlist
      const cacheKey = "earnings_watchlist";
      const cached = earningsCache[cacheKey];
      if (cached && Date.now() - cached.time < 30 * 60 * 1000) {
        earnings = cached.data;
      } else {
        earnings = await fetchEarningsForWatchlist();
        earningsCache[cacheKey] = { data: earnings, time: Date.now() };
      }

      // Apply time filter
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const weekEnd = new Date(today);
      weekEnd.setDate(today.getDate() + 7);
      const nextWeekEnd = new Date(today);
      nextWeekEnd.setDate(today.getDate() + 14);

      if (filter === "today") {
        earnings = earnings.filter(e => e.date >= today && e.date < new Date(today.getTime() + 86400000));
      } else if (filter === "this-week") {
        earnings = earnings.filter(e => e.date >= today && e.date <= weekEnd);
      } else if (filter === "next-week") {
        earnings = earnings.filter(e => e.date > weekEnd && e.date <= nextWeekEnd);
      } else if (filter === "upcoming") {
        earnings = earnings.filter(e => e.date >= today);
      }
    }

    renderEarnings(earnings);
  } catch (e) {
    error.textContent = "Failed to load earnings. Please try again.";
    error.classList.remove("hidden");
  } finally {
    loading.classList.add("hidden");
  }
}

function renderEarnings(earnings) {
  const list = document.getElementById("earningsList");
  if (!earnings.length) {
    list.innerHTML = '<div class="earnings-loading">No earnings found for selected filter.</div>';
    return;
  }

  list.innerHTML = earnings.map(e => {
    const isPast = e.date < new Date();
    const surpriseClass = e.surprise ? (e.surprise.startsWith("+") ? "positive" : "negative") : "";

    return `
      <div class="earnings-item${isPast ? ' earnings-past' : ''}">
        <div class="earnings-item-header">
          <span class="earnings-item-symbol">${escapeHtml(e.symbol)}</span>
          <span class="earnings-item-date">${e.dateStr} · ${e.time}</span>
        </div>
        <div class="earnings-item-details">
          <div class="earnings-item-detail">
            <span class="earnings-item-label">Estimate:</span>
            <span class="earnings-item-value">${escapeHtml(e.estimate || "—")}</span>
          </div>
          <div class="earnings-item-detail">
            <span class="earnings-item-label">Actual:</span>
            <span class="earnings-item-value">${escapeHtml(e.actual || "—")}</span>
          </div>
          <div class="earnings-item-detail">
            <span class="earnings-item-label">Surprise:</span>
            <span class="earnings-item-value ${surpriseClass}">${escapeHtml(e.surprise || "—")}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

/* ---------- Appearance: theme (4 themes), fonts, and up/down colours ---------- */
const THEME_CHOICES = ["terminal", "nightwatch", "ledger", "morningbrief"];
const APPEARANCE_KEY = "lmd-appearance";         // mirrored in localStorage so theme-boot.js can apply it before first paint

// Font options: UI font + mono font pairs, each with a label
const FONT_OPTIONS = [
  { id: 'default', label: 'Default (Theme)', ui: '', mono: '' },
  { id: 'geist', label: 'Geist + Geist Mono', ui: '"Geist", "IBM Plex Sans", system-ui, sans-serif', mono: '"Geist Mono", "IBM Plex Mono", monospace' },
  { id: 'ibm-plex', label: 'IBM Plex Sans + IBM Plex Mono', ui: '"IBM Plex Sans", system-ui, sans-serif', mono: '"IBM Plex Mono", monospace' },
  { id: 'inter', label: 'Segoe UI + System Mono', ui: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', mono: 'ui-monospace, SFMono-Regular, "SF Mono", "Consolas", monospace' },
  { id: 'inter-only', label: 'Segoe UI Only', ui: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', mono: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { id: 'instrument', label: 'Instrument Sans + DM Mono', ui: '"Instrument Sans", system-ui, sans-serif', mono: '"DM Mono", ui-monospace, SFMono-Regular, "SF Mono", "Consolas", monospace' },
  { id: 'system', label: 'System UI + System Mono', ui: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', mono: 'ui-monospace, SFMono-Regular, "SF Mono", "Consolas", monospace' },
];

const FONT_KEY = 'lmd-font';

function syncAppearanceControls() {
  const colours = document.getElementById("colourSelect");
  if (colours) colours.value = state.colourMode;
  const extendedHours = document.getElementById("extendedHoursSelect");
  if (extendedHours) {
    if (state.showExtendedHours === "auto") extendedHours.value = "auto";
    else extendedHours.value = state.showExtendedHours ? "true" : "false";
  }
}

function applyAppearance(redraw = true) {
  const root = document.documentElement;
  // Theme is now managed by ThemeRegistry - just update colour mode
  root.dataset.colours = state.colourMode === "cb" ? "cb" : "default";
  try {
    // Store colour mode and extended hours in lmd-appearance; theme is stored separately by ThemeRegistry
    const appearance = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || "{}");
    appearance.colours = state.colourMode;
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
  } catch {}
  invalidateThemeColors();
  syncAppearanceControls();
  if (redraw) {
    drawAll();
    marketItems.forEach(drawMarketSparkline);
    cards.forEach(markRowDirty);
  }
}

function initAppearanceControls() {
  syncAppearanceControls();
  // Theme switcher is mounted by mountThemeSwitcher() in init()
  // Listen for theme changes from the switcher
  window.addEventListener("themechange", (e) => {
    if (e.detail?.themeId) {
      window.ensureThemeFonts?.(e.detail.themeId, localStorage.getItem(FONT_KEY));
      saveConfig();
      // Redraw charts with new theme colors
      invalidateThemeColors();
      drawAll();
      marketItems.forEach(drawMarketSparkline);
      cards.forEach(markRowDirty);
    }
  });

  document.getElementById("colourSelect").addEventListener("change", () => {
    state.colourMode = document.getElementById("colourSelect").value === "cb" ? "cb" : "default";
    applyAppearance();
    saveConfig();
  });
  document.getElementById("extendedHoursSelect").addEventListener("change", () => {
    const val = document.getElementById("extendedHoursSelect").value;
    state.showExtendedHours = val === "auto" ? "auto" : val === "true";
    saveConfig();
    // Redraw all charts to reflect the setting change
    cards.forEach(c => {
      if (c.symbol && c.range === "1D") {
        loadHistory(c, true);
      }
    });
    marketItems.forEach(loadMarketSnapshot);
  });
}

function applyFont(fontId) {
  window.ensureThemeFonts?.(document.documentElement.dataset.theme, fontId);
  const root = document.documentElement;
  // Remove all font classes
  FONT_OPTIONS.forEach(f => root.classList.remove(`font-${f.id}`));
  // Add the selected font class
  root.classList.add(`font-${fontId}`);
}

/* ---------- Font Switcher ---------- */
function createFontSwitcher() {
  const currentId = localStorage.getItem(FONT_KEY) || 'default';
  const currentFont = FONT_OPTIONS.find(f => f.id === currentId) || FONT_OPTIONS[0];

  const wrapper = document.createElement('div');
  wrapper.className = 'font-switcher';
  wrapper.innerHTML = `
    <button class="font-switcher-trigger" aria-label="Change font" aria-expanded="false" aria-haspopup="listbox" title="Font: ${currentFont.label}">
      <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/><path d="M8 10h8"/><path d="M8 14h8"/><path d="M8 18h8"/>
      </svg>
      <span class="font-switcher-label" aria-hidden="true">${currentFont.label}</span>
      <svg class="icon icon-chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <polyline points="6 9 12 15 18 9"/>
      </svg>
    </button>
  `;

  const trigger = wrapper.querySelector('.font-switcher-trigger');

  // Create dropdown as portal (appended to body)
  const dropdown = document.createElement('div');
  dropdown.className = 'font-switcher-dropdown';
  dropdown.setAttribute('role', 'listbox');
  dropdown.setAttribute('aria-label', 'Select font');
  dropdown.hidden = true;
  dropdown.innerHTML = FONT_OPTIONS.map(f => `
    <button class="font-option ${f.id === currentId ? 'active' : ''}" role="option" data-font="${f.id}" aria-selected="${f.id === currentId}">
      <span class="font-option-label">${f.label}</span>
    </button>
  `).join('');

  document.body.appendChild(dropdown);

  const options = dropdown.querySelectorAll('.font-option');

  function positionDropdown() {
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    dropdown.style.minWidth = '';
    dropdown.style.maxWidth = '';
    dropdown.style.width = 'auto';

    const wasHidden = dropdown.hidden;
    dropdown.hidden = false;
    const contentWidth = dropdown.offsetWidth;
    dropdown.hidden = wasHidden;

    const dropdownWidth = Math.max(300, contentWidth);
    const dropdownHeight = 300;

    let left = rect.left;
    let top = rect.bottom + 4;

    if (left + dropdownWidth > viewportWidth - 8) {
      left = viewportWidth - dropdownWidth - 8;
    }
    if (left < 8) left = 8;

    if (top + dropdownHeight > viewportHeight - 8) {
      top = rect.top - dropdownHeight - 4;
    }
    if (top < 8) top = 8;

    dropdown.style.left = `${left}px`;
    dropdown.style.top = `${top}px`;
    dropdown.style.minWidth = `${dropdownWidth}px`;
    dropdown.style.maxWidth = `${Math.min(dropdownWidth, viewportWidth - 16)}px`;
  }

  function openDropdown() {
    window.closeAllDropdowns?.();
    positionDropdown();
    dropdown.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    window.addEventListener('scroll', positionDropdown, { passive: true });
    window.addEventListener('resize', positionDropdown);
  }

  function closeDropdown() {
    dropdown.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    window.removeEventListener('scroll', positionDropdown);
    window.removeEventListener('resize', positionDropdown);
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dropdown.hidden) openDropdown();
    else closeDropdown();
  });

  options.forEach(opt => {
    opt.addEventListener('click', () => {
      const fontId = opt.dataset.font;
      localStorage.setItem(FONT_KEY, fontId);
      applyFont(fontId);
      saveConfig();
      updateFontSwitcher(wrapper, fontId);
      closeDropdown();
    });
  });

  document.addEventListener('click', (e) => {
    if (!wrapper.contains(e.target) && !dropdown.contains(e.target)) {
      closeDropdown();
    }
  });

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      trigger.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (dropdown.hidden) openDropdown();
      options[0]?.focus();
    } else if (e.key === 'Escape') {
      closeDropdown();
      trigger.focus();
    }
  });

  options.forEach((opt, i) => {
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        options[(i + 1) % options.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        options[(i - 1 + options.length) % options.length]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        opt.click();
      } else if (e.key === 'Escape') {
        closeDropdown();
        trigger.focus();
      }
    });
  });

  const observer = new MutationObserver(() => {
    if (!document.body.contains(wrapper)) {
      dropdown.remove();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  return wrapper;
}

function updateFontSwitcher(wrapper, fontId) {
  const fontOpt = FONT_OPTIONS.find(f => f.id === fontId) || FONT_OPTIONS[0];
  const trigger = wrapper.querySelector('.font-switcher-trigger');
  const label = wrapper.querySelector('.font-switcher-label');
  const options = document.querySelectorAll('.font-option');

  label.textContent = fontOpt.label;
  trigger.title = `Font: ${fontOpt.label}`;

  options.forEach(opt => {
    const active = opt.dataset.font === fontId;
    opt.classList.toggle('active', active);
    opt.setAttribute('aria-selected', active);
  });
}

/* ---------- Theme Switcher (4 themes) ---------- */
// CSS loaded via theme-switcher.css and font-switcher.css in dashboard.html

function mountThemeSwitcher() {
  const mount = document.getElementById('themeSwitcherMount');
  if (!mount || !window.ThemeSwitcher?.createThemeSwitcher) return;

  const switcher = window.ThemeSwitcher.createThemeSwitcher();
  mount.appendChild(switcher);

  // Font switcher
  const fontMount = document.getElementById('fontSwitcherMount');
  if (fontMount) {
    const fontSwitcher = createFontSwitcher();
    fontMount.appendChild(fontSwitcher);
  }

  // Update theme display in appearance modal
  function updateThemeDisplay(themeId) {
    const display = document.getElementById('currentThemeDisplay');
    const theme = window.ThemeRegistry?.getTheme(themeId);
    if (display && theme) {
      display.textContent = theme.name;
    }
  }

  // Set initial display
  const currentThemeId = localStorage.getItem('theme') || window.ThemeRegistry?.DEFAULT_THEME || 'terminal';
  updateThemeDisplay(currentThemeId);

  // Listen for theme changes to redraw charts
  window.addEventListener('themechange', ({ detail }) => {
    const { themeId, theme } = detail;
    // Clear color cache so charts re-read CSS variables
    invalidateThemeColors();
    // Redraw all charts with new theme colors
    requestAnimationFrame(drawAll);
    // Re-render watchlist for micro sparklines (Morning Brief)
    if (themeId === 'morningbrief') {
      renderWatchlistTabs();
    }
    // Update theme display in appearance modal
    updateThemeDisplay(themeId);
  });
}

/* ---------- Toast ---------- */
let toastTimer = null;
function showToast(text, type = "normal") {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = text;
  el.className = "toast";
  if (type === "alert") el.classList.add("alert");
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), type === "alert" ? 5000 : 3800);
}

/* ---------- Symbol search (Yahoo search endpoint) ---------- */
const SEARCH_TYPES = new Set(["EQUITY", "ETF", "INDEX", "FUTURE", "CURRENCY", "MUTUALFUND", "CRYPTOCURRENCY"]);
const TYPE_LABELS = {
  EQUITY: "Stock", ETF: "ETF", INDEX: "Index", FUTURE: "Future",
  CURRENCY: "Currency", MUTUALFUND: "Fund", CRYPTOCURRENCY: "Crypto"
};

function shortLabel(name, max = 20) {
  const s = String(name || "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function parseSearchResults(payload) {
  const quotes = Array.isArray(payload?.quotes) ? payload.quotes : [];
  const seen = new Set();
  const out = [];
  for (const q of quotes) {
    const symbol = String(q?.symbol || "").toUpperCase();
    const type = String(q?.quoteType || "").toUpperCase();
    if (!symbol || seen.has(symbol) || !SEARCH_TYPES.has(type)) continue;
    seen.add(symbol);
    out.push({
      symbol,
      name: q.longname || q.shortname || symbol,
      shortName: q.shortname || q.longname || symbol,
      type: TYPE_LABELS[type] || type,
      exchange: q.exchDisp || q.exchange || ""
    });
  }
  return out.slice(0, 8);
}

async function searchSymbols(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const params = new URLSearchParams({
    q, quotesCount: "10", newsCount: "0", listsCount: "0", enableFuzzyQuery: "false"
  });
  let lastError = null;
  for (const host of YAHOO_HOSTS) {
    try {
      const response = await fetch(`https://${host}/v1/finance/search?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseSearchResults(await response.json());
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("Search failed");
}

// Attach a type-ahead dropdown to a text input. Register BEFORE the input's own Enter handler
// so a highlighted result wins; with nothing highlighted Enter falls through to that handler.
function attachSearch(input, { onPick, anchor }) {
  const pop = document.createElement("div");
  pop.className = "pop search-pop hidden";
  pop.setAttribute("role", "listbox");
  document.body.appendChild(pop);

  let results = [];
  let active = -1;
  let token = 0;
  let timer = null;

  const close = () => { pop.classList.add("hidden"); active = -1; };
  const place = () => {
    const rect = (anchor || input).getBoundingClientRect();
    pop.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 360))}px`;
    pop.style.top = `${rect.bottom + 4}px`;
  };
  const render = message => {
    pop.replaceChildren();
    if (message) {
      const note = document.createElement("div");
      note.className = "search-msg";
      note.textContent = message;
      pop.appendChild(note);
    }
    results.forEach((res, i) => {
      const row = document.createElement("div");
      row.className = `search-row${i === active ? " active" : ""}`;
      row.setAttribute("role", "option");
      const sym = document.createElement("b");
      sym.textContent = res.symbol;
      const name = document.createElement("span");
      name.className = "s-name";
      name.textContent = res.name;
      const meta = document.createElement("span");
      meta.className = "s-meta";
      meta.textContent = `${res.type}${res.exchange ? ` · ${res.exchange}` : ""}`;
      row.append(sym, name, meta);
      row.addEventListener("mousedown", e => { e.preventDefault(); pick(res); });
      pop.appendChild(row);
    });
    place();
    pop.classList.remove("hidden");
  };
  const pick = res => { close(); results = []; onPick(res); };

  const run = async () => {
    const q = input.value.trim();
    if (!q) { results = []; close(); return; }
    const mine = ++token;
    if (!results.length) render("Searching…");
    try {
      const found = await searchSymbols(q);
      if (mine !== token) return;
      results = found;
      active = -1;
      render(found.length ? "" : "No matches. Press Enter to use it as a symbol.");
    } catch {
      if (mine !== token) return;
      results = [];
      render("Search unavailable. Press Enter to use it as a symbol.");
    }
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  input.addEventListener("keydown", e => {
    if (pop.classList.contains("hidden")) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      active = e.key === "ArrowDown" ? (active + 1) % results.length : (active - 1 + results.length) % results.length;
      render("");
    } else if (e.key === "Enter") {
      if (active >= 0 && results[active]) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pick(results[active]);
      } else {
        token++;
        close();
      }
    } else if (e.key === "Escape") {
      token++;
      close();
    }
  });
  input.addEventListener("blur", () => setTimeout(close, 150));

  return { destroy() { clearTimeout(timer); pop.remove(); }, close };
}

/* ---------- Open a symbol in a chart ---------- */
function openSymbolChart(symbol) {
  const sym = String(symbol || "").toUpperCase().trim();
  if (!sym) return;
  const existing = cards.find(c => c.symbol === sym);
  if (existing) { openCardFromList(existing); return; }

  let c = cards.find(x => !x.symbol && !x.ticker.value.trim());
  if (!c) {
    if (cards.length >= MAX_CARDS) {
      showToast(`Chart limit reached (${MAX_CARDS}). Remove one to open ${sym}.`);
      return;
    }
    c = createCard({ range: "1D" });
  }
  const inferred = inferInputSymbol(sym);
  c.exchange.value = inferred.exchange;
  c.ticker.value = inferred.ticker;
  updateCardControls();
  loadCard(c);
  openCardFromList(c);
}



/* ---------- Market strip ---------- */
function moveItem(arr, from, to) {
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) return arr;
  const [moved] = arr.splice(from, 1);
  arr.splice(to, 0, moved);
  return arr;
}

// Is the prior close we anchor to confirmed by Yahoo's daily bars? The last two daily closes are the
// candidates: whichever bar is still in progress, the previous session's close is one of them.
function checkPrevClose(chartPrev, dailyCloses) {
  const closes = (dailyCloses || []).map(Number).filter(v => Number.isFinite(v) && v > 0).slice(-2);
  if (!Number.isFinite(chartPrev) || chartPrev <= 0 || closes.length < 2) return "unknown";
  return closes.some(v => Math.abs(v - chartPrev) / chartPrev <= 0.0015) ? "ok" : "mismatch";
}

function chipFreshness(item, now = Date.now()) {
  if (!item.loaded) return { kind: "loading", text: "" };
  const lastOk = item.lastOk || 0;
  const ageText = lastOk ? ` · ${fmtAge(now - lastOk)}` : "";
  if (item.fetchError) return { kind: "stale", text: `Stale${ageText}` };
  if (!dayMetaOf(item).currentTradingPeriod?.regular) return { kind: "unknown", text: "" };
  if (!isMarketOpen(item, now / 1000)) return { kind: "closed", text: "Closed" };
  if (lastOk && now - lastOk > 360000) return { kind: "stale", text: `Stale${ageText}` };
  const latest = Math.max(Number(item.regTime) || 0, item.points.at(-1)?.t || 0);
  const lag = latest ? now / 1000 - latest : NaN;
  if (Number.isFinite(lag) && lag > 480) return { kind: "delayed", text: `Data ~${fmtAge(lag * 1000)} old` };
  return { kind: "live", text: "" };
}

function createMarketChip(def) {
  const host = document.getElementById("marketStrip");
  const el = document.createElement("div");
  el.className = "market-chip";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.draggable = true;
  el.innerHTML = `
    <span class="chip-actions">
      <button class="chip-btn chip-info" title="Data details" aria-label="Data details">i</button>
      <button class="chip-btn chip-remove" title="Remove from strip" aria-label="Remove from strip">×</button>
    </span>
    <span class="market-name"></span>
    <span class="market-value">—</span>
    <span class="market-change">—</span>
    <span class="market-symbol"></span>
    <span class="market-sparkline-wrap"><canvas class="market-sparkline" aria-hidden="true"></canvas></span>`;

  const label = def.label || def.symbol;
  const item = {
    symbol: def.symbol,
    label,
    el,
    nameEl: el.querySelector(".market-name"),
    valueEl: el.querySelector(".market-value"),
    changeEl: el.querySelector(".market-change"),
    symEl: el.querySelector(".market-symbol"),
    canvas: el.querySelector(".market-sparkline"),
    meta: {},
    live: {},
    points: [],
    daily: null,
    check: "unknown",
    lastTickAt: 0,
    lastOk: 0,
    fetchError: null,
    loaded: false
  };
  item.nameEl.textContent = label;
  item.symEl.textContent = def.symbol;

  el.addEventListener("click", e => {
    if (!e.target.closest(".chip-btn")) openSymbolChart(item.symbol);
  });
  el.addEventListener("keydown", e => {
    if ((e.key === "Enter" || e.key === " ") && e.target === el) {
      e.preventDefault();
      openSymbolChart(item.symbol);
    }
  });
  el.querySelector(".chip-info").addEventListener("click", e => { e.stopPropagation(); showMarketInfo(item); });
  el.querySelector(".chip-remove").addEventListener("click", e => { e.stopPropagation(); removeMarketItem(item); });

  el.addEventListener("dragstart", e => {
    state.dragMarket = item;
    el.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", item.symbol);
  });
  el.addEventListener("dragend", () => {
    state.dragMarket = null;
    el.classList.remove("dragging");
    host.querySelectorAll(".drag-over").forEach(n => n.classList.remove("drag-over"));
  });
  el.addEventListener("dragover", e => {
    if (!state.dragMarket || state.dragMarket === item) return;
    e.preventDefault();
    el.classList.add("drag-over");
  });
  el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
  el.addEventListener("drop", e => {
    e.preventDefault();
    el.classList.remove("drag-over");
    const dragged = state.dragMarket;
    if (!dragged || dragged === item) return;
    moveItem(marketItems, marketItems.indexOf(dragged), marketItems.indexOf(item));
    marketItems.forEach(m => host.appendChild(m.el));
    saveConfig();
  });

  marketItems.push(item);
  host.appendChild(el);
  return item;
}

function buildMarketStrip(list) {
  const host = document.getElementById("marketStrip");
  host.replaceChildren();
  marketItems.length = 0;
  (list || [])
    .filter(def => def && typeof def.symbol === "string" && def.symbol)
    .slice(0, MAX_MARKETS)
    .forEach(def => createMarketChip({ symbol: def.symbol.toUpperCase(), label: def.label }));
}

async function addMarketItem(def) {
  const symbol = String(def.symbol || "").toUpperCase().replace(/\s+/g, "");
  if (!symbol) return;
  if (marketItems.some(m => m.symbol === symbol)) { showToast(`${symbol} is already in the strip.`); return; }
  if (marketItems.length >= MAX_MARKETS) { showToast(`The strip is full (${MAX_MARKETS}). Remove one first.`); return; }

  const item = createMarketChip({ symbol, label: def.label ? shortLabel(def.label) : symbol });
  item.el.scrollIntoView({ behavior: "smooth", inline: "end", block: "nearest" });
  saveConfig();
  subscribeCurrentSymbols();
  const status = await loadMarketSnapshot(item);
  if (status === "notfound") {
    removeMarketItem(item);
    showToast(`Couldn't find "${symbol}" in the market data.`);
    return;
  }
  loadMarketDaily(item);
}

function removeMarketItem(item) {
  const index = marketItems.indexOf(item);
  if (index < 0) return;
  marketItems.splice(index, 1);
  item.el.remove();
  if (state.infoItem === item) closeInfoPop();
  saveConfig();
  subscribeCurrentSymbols();
}

async function resetMarketList() {
  if (!window.confirm("Reset the strip to the default markets?")) return;
  closeInfoPop();
  buildMarketStrip(MARKET_DEFAULTS);
  saveConfig();
  subscribeCurrentSymbols();
  await Promise.all(marketItems.map(loadMarketSnapshot));
  marketItems.forEach(loadMarketDaily);
}



async function loadMarketDaily(item) {
  try {
    const result = await fetchYahooChart(item.symbol, new URLSearchParams({
      range: "5d", interval: "1d", includePrePost: "false"
    }));
    const closes = (result.indicators?.quote?.[0]?.close || [])
      .map(Number).filter(v => Number.isFinite(v) && v > 0).slice(-3);
    item.daily = { closes, at: Date.now() };
    item.check = checkPrevClose(prevCloseOf(item), closes);
    updateMarketChip(item);
  } catch {}
}



/* ---------- Market chip detail popover ---------- */
function infoRow(label, value, cls) {
  const row = document.createElement("div");
  row.className = `info-row${cls ? ` ${cls}` : ""}`;
  const a = document.createElement("span");
  a.textContent = label;
  const b = document.createElement("strong");
  b.textContent = value;
  row.append(a, b);
  return row;
}

function renderMarketInfo(item) {
  const pop = document.getElementById("infoPop");
  const m = item.meta || {};
  const hint = Number(m.priceHint ?? 2);
  const now = Date.now();
  const current = regularPriceOf(item);
  const prev = prevCloseOf(item);
  const change = Number.isFinite(current) && Number.isFinite(prev) ? current - prev : NaN;
  const pct = Number.isFinite(change) && prev ? change / prev * 100 : NaN;
  const tz = m.exchangeTimezoneName;
  const reg = m.currentTradingPeriod?.regular;
  const fresh = chipFreshness(item, now);
  const pctOf = v => (Number.isFinite(current) && v > 0 ? `${((current - v) / v * 100 >= 0 ? "+" : "")}${((current - v) / v * 100).toFixed(2)}%` : "—");

  pop.replaceChildren();
  const head = document.createElement("div");
  head.className = "info-head";
  const title = document.createElement("strong");
  title.textContent = item.label;
  const sym = document.createElement("span");
  sym.textContent = item.symbol;
  head.append(title, sym);
  pop.appendChild(head);

  pop.appendChild(infoRow("Type", [m.instrumentType, m.fullExchangeName || m.exchangeName, m.currency].filter(Boolean).join(" · ") || "—"));
  pop.appendChild(infoRow("Price shown", Number.isFinite(current) ? money(current, hint) : "—"));
  pop.appendChild(infoRow("Price source", item.lastTickAt
    ? `live tick ${fmtAge(now - item.lastTickAt)} ago`
    : "Data snapshot (no live tick since page load)"));
  if (Number.isFinite(item.regTime)) pop.appendChild(infoRow("Market time", formatClock(item.regTime, tz)));
  pop.appendChild(infoRow("Previous close used", Number.isFinite(prev) ? money(prev, hint) : "—"));
  pop.appendChild(infoRow("Change", Number.isFinite(change)
    ? `${change >= 0 ? "+" : ""}${money(change, hint)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)` : "—"));

  const sub = document.createElement("div");
  sub.className = "info-sub";
  sub.textContent = "Result if the previous close were…";
  pop.appendChild(sub);
  const cands = [
    ["Feed chartPreviousClose", Number(m.chartPreviousClose)],
    ["Feed previousClose", Number(m.previousClose)]
  ];
  const dailies = (item.daily?.closes || []).slice(-2);
  dailies.forEach((v, i) => cands.push([i === dailies.length - 1 ? "Latest daily bar close" : "Daily bar close before it", v]));
  let shown = 0;
  for (const [label, v] of cands) {
    if (!Number.isFinite(v) || v <= 0) continue;
    pop.appendChild(infoRow(label, `${money(v, hint)} → ${pctOf(v)}`, v === prev ? "used" : ""));
    shown++;
  }
  if (!shown) pop.appendChild(infoRow("No candidates available", "—"));

  const verdict = {
    ok: "Previous close matches the daily bars from the data feed.",
    mismatch: "⚠ Previous close matches neither of the last two daily closes. The % may differ from other quote pages.",
    unknown: "Daily-bar check not available yet."
  }[item.check] || "";
  const note = document.createElement("div");
  note.className = `info-note ${item.check}`;
  note.textContent = verdict;
  pop.appendChild(note);

  if (reg) {
    pop.appendChild(infoRow("Regular session",
      `${formatClock(Number(reg.start), tz)}–${formatClock(Number(reg.end), tz)} · ${fresh.kind === "closed" ? "closed" : "open"}`));
  }
  const latest = Math.max(Number(item.regTime) || 0, item.points.at(-1)?.t || 0);
  if (latest) pop.appendChild(infoRow("Data age", fmtAge(now - latest * 1000)));
  if (item.fetchError) pop.appendChild(infoRow("Last refresh error", item.fetchError, "bad"));

  const actions = document.createElement("div");
  actions.className = "info-actions";
  const mk = (text, fn) => {
    const b = document.createElement("button");
    b.className = "secondary-btn";
    b.textContent = text;
    b.addEventListener("click", fn);
    actions.appendChild(b);
  };
  mk("Open chart", () => { closeInfoPop(); openSymbolChart(item.symbol); });
  mk("Refresh", async () => {
    await loadMarketSnapshot(item);
    await loadMarketDaily(item);
    if (state.infoItem === item) renderMarketInfo(item);
  });
  mk("Remove", () => removeMarketItem(item));
  pop.appendChild(actions);
}

function closeInfoPop() {
  state.infoItem = null;
  document.getElementById("infoPop")?.classList.add("hidden");
}

function showMarketInfo(item) {
  const pop = document.getElementById("infoPop");
  if (state.infoItem === item && !pop.classList.contains("hidden")) { closeInfoPop(); return; }
  state.infoItem = item;
  renderMarketInfo(item);
  pop.classList.remove("hidden");
  const rect = item.el.getBoundingClientRect();
  const width = pop.offsetWidth || 340;
  pop.style.left = `${Math.max(6, Math.min(rect.left, window.innerWidth - width - 6))}px`;
  pop.style.top = `${rect.bottom + 6}px`;
  loadMarketDaily(item).then(() => { if (state.infoItem === item) renderMarketInfo(item); });
}

/* ---------- Strip tools: add / reset ---------- */
function initMarketTools() {
  const addBtn = document.getElementById("marketAddBtn");
  const addPop = document.getElementById("marketAddPop");
  const input = document.getElementById("marketAddInput");

  const closeAdd = () => { addPop.classList.add("hidden"); input.value = ""; };
  const submitTyped = () => {
    const typed = input.value.trim();
    if (!typed) return;
    closeAdd();
    addMarketItem({ symbol: typed });
  };

  addBtn.addEventListener("click", e => {
    e.stopPropagation();
    if (!addPop.classList.contains("hidden")) { closeAdd(); return; }
    closeInfoPop();
    const rect = addBtn.getBoundingClientRect();
    addPop.classList.remove("hidden");
    addPop.style.left = `${Math.max(6, Math.min(rect.right - addPop.offsetWidth, window.innerWidth - addPop.offsetWidth - 6))}px`;
    addPop.style.top = `${rect.bottom + 6}px`;
    input.focus();
  });
  document.getElementById("marketResetBtn").addEventListener("click", resetMarketList);

  attachSearch(input, {
    anchor: input,
    onPick: res => { closeAdd(); addMarketItem({ symbol: res.symbol, label: res.shortName }); }
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") submitTyped();
    else if (e.key === "Escape") closeAdd();
  });
  input.addEventListener("input", e => { e.target.value = e.target.value.toUpperCase(); });

  document.addEventListener("click", e => {
    if (!e.target.closest("#marketAddPop") && !e.target.closest("#marketAddBtn") && !e.target.closest(".search-pop")) closeAdd();
    if (!e.target.closest("#infoPop") && !e.target.closest(".chip-info")) closeInfoPop();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeInfoPop();
  });
}

async function loadMarketSnapshot(item) {
  const extendedHours = getEffectiveShowExtendedHours();
  try {
    const result = await fetchYahooChart(item.symbol, new URLSearchParams({
      range: "1d", interval: "1m", includePrePost: extendedHours ? "true" : "false"
    }));
    item.meta = { ...item.meta, ...(result.meta || {}) };
    absorbMeta(item, item.meta);
    item.points = sanitizeSparklinePoints(extractPoints(result).points);
    item.loaded = true;
    item.fetchError = null;
    item.lastOk = Date.now();

    // A symbol added by typing has no friendly name yet: adopt Yahoo's.
    if (item.label === item.symbol && (item.meta.shortName || item.meta.longName)) {
      item.label = shortLabel(item.meta.shortName || item.meta.longName);
      item.nameEl.textContent = item.label;
      saveConfig();
    }

    // Re-run the previous-close check against the daily bars we already hold. A mismatch seen with
    // stale daily bars (e.g. just after a session rollover) is re-verified before it is shown.
    if (item.daily) {
      const verdict = checkPrevClose(prevCloseOf(item), item.daily.closes);
      if (verdict === "mismatch" && Date.now() - item.daily.at > 120000) loadMarketDaily(item);
      else item.check = verdict;
    }

    updateMarketChip(item);
    drawMarketSparkline(item);
    return "ok";
  } catch (err) {
    item.fetchError = err?.message || "Request failed";
    const notFound = !item.loaded && !err?.retryable;
    if (!item.loaded) {
      item.valueEl.textContent = "—";
      item.changeEl.textContent = notFound ? "Not found" : "Unavailable";
      item.points = [];
      drawMarketSparkline(item);
    } else {
      updateMarketChip(item);               // keep the last good numbers, flagged as stale
    }
    return notFound ? "notfound" : "error";
  }
}


function sanitizeSparklinePoints(points) {
  const clean = (points || [])
    .filter(pt => Number.isFinite(Number(pt.t)) && Number.isFinite(Number(pt.p)) && Number(pt.p) > 0)
    .map(pt => ({ t: Number(pt.t), p: Number(pt.p) }))
    .sort((a, b) => a.t - b.t);

  if (clean.length < 5) return clean;

  const med = median(clean.map(pt => pt.p));
  if (!Number.isFinite(med) || med <= 0) return clean;

  const filtered = clean.filter(pt => pt.p >= med * 0.20 && pt.p <= med * 5);
  return filtered.length >= Math.max(3, Math.floor(clean.length * 0.7)) ? filtered : clean;
}

function appendMarketLivePoint(item, tick) {
  const price = Number(tick.price);
  let ts = Number(tick.time);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(ts)) return;
  if (ts > 10_000_000_000) ts /= 1000;

  const ref = median(item.points.slice(-120).map(pt => pt.p)) || Number(item.meta.regularMarketPrice);
  if (Number.isFinite(ref) && ref > 0 && (price < ref * 0.20 || price > ref * 5)) return;

  const last = item.points.at(-1);
  if (last && Math.abs(ts - last.t) < 1 && last.p === price) return;
  item.points.push({ t: ts, p: price });
  if (item.points.length > 600) item.points.splice(0, item.points.length - 600);
}

function drawMarketSparkline(item) {
  const canvas = item.canvas;
  if (!canvas) return;

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(20, Math.floor(rect.width || 150));
  const height = Math.max(20, Math.floor(rect.height || 34));
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));

  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);

  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const pts = sanitizeSparklinePoints(item.points);
  if (pts.length < 2) return;

  let min = Infinity;
  let max = -Infinity;
  for (const pt of pts) {
    min = Math.min(min, pt.p);
    max = Math.max(max, pt.p);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return;

  if (max === min) {
    const tiny = Math.max(Math.abs(max) * 0.001, 0.001);
    min -= tiny;
    max += tiny;
  }

  const padX = 2;
  const padY = 3;
  const plotW = Math.max(1, width - padX * 2);
  const plotH = Math.max(1, height - padY * 2);
  const x = i => padX + (i / Math.max(1, pts.length - 1)) * plotW;
  const y = p => padY + ((max - p) / (max - min)) * plotH;

  const current = regularPriceOf(item);
  const prev = positiveNumber(prevCloseOf(item), pts[0]?.p);
  const positive = !Number.isFinite(current) || !Number.isFinite(prev) ? true : current >= prev;

  ctx.beginPath();
  pts.forEach((pt, i) => {
    const xx = x(i);
    const yy = y(pt.p);
    if (i === 0) ctx.moveTo(xx, yy);
    else ctx.lineTo(xx, yy);
  });
  ctx.lineWidth = 1.35;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const col = getThemeColors();
  ctx.strokeStyle = positive ? col.up : col.down;
  ctx.stroke();
}

function updateMarketChip(item) {
  const current = regularPriceOf(item);
  const prev = prevCloseOf(item);
  const change = Number.isFinite(current) && Number.isFinite(prev) ? current - prev : NaN;
  const pct = Number.isFinite(change) && prev ? change / prev * 100 : NaN;
  const hint = Number(item.meta.priceHint ?? item.live?.price_hint ?? 2);

  if (item.loaded) {
    item.valueEl.textContent = money(current, hint);
    item.changeEl.textContent = Number.isFinite(pct) ? `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%` : "—";
    setDirectionClass(item.changeEl, pct);
  }

  const fresh = chipFreshness(item);
  const tag = fresh.kind === "closed" || fresh.kind === "stale" || fresh.kind === "delayed" ? ` · ${fresh.text}` : "";
  item.symEl.textContent = `${item.symbol}${tag}`;
  item.symEl.className = `market-symbol fresh-${fresh.kind}`;
  item.el.classList.toggle("warn", item.check === "mismatch");
  item.symEl.title = item.check === "mismatch"
    ? "Previous close doesn't match the daily bars from the data feed. Click i for details."
    : "";
}

function loadSymbolIntoCard(symbol) {
  openSymbolChart(symbol);
}

function setPortfolioCollapsed(panel, toggle, collapsed) {
  panel.classList.toggle("portfolio-hidden", collapsed);
  toggle.setAttribute("aria-expanded", String(!collapsed));
}

function initPortfolio(savedPositions, hidden) {
  const panel = document.querySelector(".portfolio-panel");
  const toggle = document.getElementById("togglePortfolioBtn");
  const sectionHead = panel.querySelector(".section-head");

  setPortfolioCollapsed(panel, toggle, hidden);

  const togglePortfolio = () => {
    const collapsed = !panel.classList.contains("portfolio-hidden");
    setPortfolioCollapsed(panel, toggle, collapsed);
    saveConfig();
  };

  toggle.addEventListener("click", event => {
    event.stopPropagation();
    togglePortfolio();
  });

  sectionHead.addEventListener("click", event => {
    if (event.target.closest("button, input, select, a")) return;
    togglePortfolio();
  });

  document.getElementById("addPositionBtn").addEventListener("click", event => {
    event.stopPropagation();
    addPositionRow({ symbol: "", shares: "", avgCost: "" }, true);
  });

  document.getElementById("exportPortfolioBtn").addEventListener("click", () => {
    exportPortfolioToCSV();
  });

  const curSelect = document.getElementById("portfolioCurrencySelect");
  if (curSelect) {
    curSelect.value = state.portfolioCurrency;
    curSelect.addEventListener("change", () => {
      state.portfolioCurrency = curSelect.value === "CAD" || curSelect.value === "USD" ? curSelect.value : "separate";
      updatePortfolioSummary();
      saveConfig();
    });
  }

  if (savedPositions.length) {
    savedPositions.forEach(p => addPositionRow(p, false));
  } else {
    addPositionRow({ symbol: "", shares: "", avgCost: "" }, false);
  }
}

// Export portfolio to CSV
function exportPortfolioToCSV() {
  const rows = [];
  // Header
  rows.push(["Symbol", "Shares", "Average Cost", "Live Price", "Market Value", "Day P/L", "Total P/L", "Return %", "Currency"].join(","));

  let hasData = false;
  positions.forEach(p => {
    const symbol = p.symbolInput.value.trim().toUpperCase();
    const shares = p.sharesInput.value;
    const avgCost = p.costInput.value;

    if (!symbol && !shares && !avgCost) return;
    hasData = true;

    const price = p.priceEl?.textContent || "—";
    const value = p.row.querySelector(".pos-value")?.textContent || "—";
    const dayPL = p.row.querySelector(".pos-day")?.textContent || "—";
    const totalPL = p.row.querySelector(".pos-total")?.textContent || "—";
    const returnPct = p.row.querySelector(".pos-return")?.textContent || "—";

    // Determine currency from symbol
    const currency = symbol.endsWith(".TO") || symbol.endsWith(".V") ? "CAD" : "USD";

    rows.push([
      escapeCSV(symbol),
      escapeCSV(shares),
      escapeCSV(avgCost),
      escapeCSV(price),
      escapeCSV(value),
      escapeCSV(dayPL),
      escapeCSV(totalPL),
      escapeCSV(returnPct),
      escapeCSV(currency)
    ].join(","));
  });

  if (!hasData) {
    showToast("No portfolio data to export");
    return;
  }

  downloadCSV(rows.join("\n"), "portfolio.csv");
  showToast("Portfolio exported to CSV");
}

// Export current watchlist to CSV
function exportWatchlistToCSV() {
  const list = activeList();
  if (!list || !list.cards.length) {
    showToast("No watchlist data to export");
    return;
  }

  const rows = [];
  rows.push(["Symbol", "Name", "Price", "Change", "Day %", "Day Range", "Volume", "Currency"].join(","));

  list.cards.forEach(c => {
    if (!c.symbol) return;
    const m = c.meta || {};
    const hint = Number(m.priceHint ?? c.live?.price_hint ?? 2);
    const current = regularPriceOf(c);
    const prev = prevCloseOf(c);
    const change = Number.isFinite(current) && Number.isFinite(prev) ? current - prev : NaN;
    const pct = Number.isFinite(change) && prev ? (change / prev) * 100 : NaN;
    const name = m.longName || m.shortName || "";
    const currency = m.currency || (c.symbol.endsWith(".TO") || c.symbol.endsWith(".V") ? "CAD" : "USD");

    // Get day range
    const dm = c.dayMeta || {};
    const low = c.live?.day_low ?? dm.regularMarketDayLow ?? m.regularMarketDayLow;
    const high = c.live?.day_high ?? dm.regularMarketDayHigh ?? m.regularMarketDayHigh;
    const range = Number.isFinite(Number(low)) && Number.isFinite(Number(high))
      ? `${money(low, hint)} – ${money(high, hint)}` : "—";

    const volume = compact(c.live?.day_volume ?? dm.regularMarketVolume ?? m.regularMarketVolume);

    rows.push([
      escapeCSV(c.symbol),
      escapeCSV(name),
      escapeCSV(money(current, hint)),
      escapeCSV(Number.isFinite(change) ? `${change >= 0 ? "+" : ""}${money(change, hint)}` : "—"),
      escapeCSV(Number.isFinite(pct) ? `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%` : "—"),
      escapeCSV(range),
      escapeCSV(volume),
      escapeCSV(currency)
    ].join(","));
  });

  downloadCSV(rows.join("\n"), `watchlist-${list.name.replace(/[^a-z0-9]/gi, "_")}.csv`);
  showToast(`Watchlist "${list.name}" exported to CSV`);
}

function escapeCSV(value) {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function downloadCSV(csvText, filename) {
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function addPositionRow(data = {}, focus = false) {
  const template = document.getElementById("positionRowTemplate");
  const fragment = template.content.cloneNode(true);
  const row = fragment.querySelector("tr");
  document.getElementById("positionsBody").appendChild(fragment);

  const p = {
    row,
    symbolInput: row.querySelector(".pos-symbol"),
    sharesInput: row.querySelector(".pos-shares"),
    costInput: row.querySelector(".pos-cost"),
    priceEl: row.querySelector(".pos-price"),
    valueEl: row.querySelector(".pos-value"),
    dayEl: row.querySelector(".pos-day"),
    totalEl: row.querySelector(".pos-total"),
    returnEl: row.querySelector(".pos-return"),
    chartBtn: row.querySelector(".chart-position-btn"),
    removeBtn: row.querySelector(".remove-position-btn"),
    symbol: String(data.symbol || "").trim().toUpperCase(),
    meta: {},
    live: {},
    loadToken: 0
  };

  p.symbolInput.value = p.symbol;
  p.sharesInput.value = data.shares ?? "";
  p.costInput.value = data.avgCost ?? "";

  const handleSymbol = async () => {
    p.symbolInput.value = p.symbolInput.value.trim().toUpperCase();
    p.symbol = p.symbolInput.value;
    p.meta = {};
    p.live = {};
    p.regPrice = NaN;
    p.regTime = NaN;
    p.extPrice = NaN;
    saveConfig();
    if (p.symbol) await loadPositionSnapshot(p);
    updatePositionRow(p);
    updatePortfolioSummary();
    subscribeCurrentSymbols();
  };

  p.symbolInput.addEventListener("change", handleSymbol);
  p.symbolInput.addEventListener("keydown", e => {
    if (e.key === "Enter") handleSymbol();
  });
  p.sharesInput.addEventListener("input", () => { saveConfig(); updatePositionRow(p); updatePortfolioSummary(); });
  p.costInput.addEventListener("input", () => { saveConfig(); updatePositionRow(p); updatePortfolioSummary(); });
  p.chartBtn.addEventListener("click", () => { if (p.symbol) loadSymbolIntoCard(p.symbol, 0); });
  p.removeBtn.addEventListener("click", () => {
    const index = positions.indexOf(p);
    if (index >= 0) positions.splice(index, 1);
    row.remove();
    saveConfig();
    updatePortfolioSummary();
    subscribeCurrentSymbols();
  });

  positions.push(p);
  updatePositionRow(p);
  if (focus) p.symbolInput.focus();
  saveConfig();
  subscribeCurrentSymbols();
  return p;
}

async function loadPositionSnapshot(p) {
  if (!p.symbol) return;
  const token = ++p.loadToken;
  p.priceEl.textContent = "…";
  try {
    const result = await fetchYahooChart(p.symbol, new URLSearchParams({
      range: "1d", interval: "1m", includePrePost: "true"
    }));
    if (token !== p.loadToken) return;
    p.meta = { ...p.meta, ...(result.meta || {}) };
    absorbMeta(p, p.meta);
    updatePositionRow(p);
    updatePortfolioSummary();
  } catch {
    if (token !== p.loadToken) return;
    p.priceEl.textContent = "No data";
  }
}

function positionNumbers(p) {
  const sharesText = p.sharesInput.value.trim();
  const costText = p.costInput.value.trim();
  const shares = sharesText === "" ? NaN : Number(sharesText);
  const avgCost = costText === "" ? NaN : Number(costText);
  const current = regularPriceOf(p);
  const prev = prevCloseOf(p);
  const currency = p.live.currency || p.meta.currency || "—";
  const marketValue = Number.isFinite(current) && Number.isFinite(shares) ? shares * current : NaN;
  const costBasis = Number.isFinite(shares) && Number.isFinite(avgCost) ? shares * avgCost : NaN;
  const totalPL = Number.isFinite(marketValue) && Number.isFinite(costBasis) ? marketValue - costBasis : NaN;
  const dayPL = Number.isFinite(current) && Number.isFinite(prev) && Number.isFinite(shares) ? shares * (current - prev) : NaN;
  const totalReturn = Number.isFinite(costBasis) && costBasis !== 0 ? totalPL / costBasis * 100 : NaN;
  return { shares, avgCost, current, prev, currency, marketValue, costBasis, totalPL, dayPL, totalReturn };
}

function updatePositionRow(p) {
  const n = positionNumbers(p);
  const hint = Number(p.live.price_hint ?? p.meta.priceHint ?? 2);
  const prefix = n.currency && n.currency !== "—" ? `${n.currency} ` : "";
  p.priceEl.textContent = money(n.current, hint);
  p.valueEl.textContent = Number.isFinite(n.marketValue) ? `${prefix}${money(n.marketValue, 2)}` : "—";
  p.dayEl.textContent = Number.isFinite(n.dayPL) ? `${n.dayPL >= 0 ? "+" : ""}${prefix}${money(n.dayPL, 2)}` : "—";
  p.totalEl.textContent = Number.isFinite(n.totalPL) ? `${n.totalPL >= 0 ? "+" : ""}${prefix}${money(n.totalPL, 2)}` : "—";
  p.returnEl.textContent = Number.isFinite(n.totalReturn) ? `${n.totalReturn >= 0 ? "+" : ""}${n.totalReturn.toFixed(2)}%` : "—";
  setDirectionClass(p.dayEl, n.dayPL);
  setDirectionClass(p.totalEl, n.totalPL);
  setDirectionClass(p.returnEl, n.totalReturn);
}

function getUsdCadRate() {
  const fx = marketItems.find(m => m.symbol === "CAD=X");
  const rate = fx ? regularPriceOf(fx) : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : NaN;
}

function updatePortfolioSummary() {
  const host = document.getElementById("portfolioSummary");
  const totals = new Map();

  for (const p of positions) {
    if (!p.symbol) continue;
    const n = positionNumbers(p);
    if (!Number.isFinite(n.marketValue) || !n.currency || n.currency === "—") continue;
    if (!totals.has(n.currency)) totals.set(n.currency, { value: 0, day: 0, total: 0, cost: 0, count: 0, costCount: 0, items: [] });
    const t = totals.get(n.currency);
    t.value += n.marketValue;
    t.items.push({ symbol: p.symbol, value: n.marketValue, currency: n.currency });
    if (Number.isFinite(n.dayPL)) t.day += n.dayPL;
    if (Number.isFinite(n.totalPL)) t.total += n.totalPL;
    if (Number.isFinite(n.costBasis) && Number.isFinite(n.totalPL)) {
      t.cost += n.costBasis;
      t.costCount += 1;
    }
    t.count += 1;
  }

  host.replaceChildren();
  if (!totals.size) {
    const empty = document.createElement("div");
    empty.className = "summary-empty";
    empty.textContent = positions.length ? "Enter a valid symbol, shares and average cost to calculate your portfolio." : "Add a position to start tracking your portfolio.";
    host.appendChild(empty);
    return;
  }

  const allocColors = ["#2fcf86", "#5aa7ff", "#f0b84b", "#c792ea", "#2db8b8", "#ff6675"];

  const targetCur = state.portfolioCurrency;
  if (targetCur === "CAD" || targetCur === "USD") {
    const fxRate = getUsdCadRate();
    const convert = (val, fromCur) => {
      if (!Number.isFinite(val)) return 0;
      if (fromCur === targetCur) return val;
      if (!Number.isFinite(fxRate)) return NaN;
      if (fromCur === "USD" && targetCur === "CAD") return val * fxRate;
      if (fromCur === "CAD" && targetCur === "USD") return val / fxRate;
      return NaN;
    };

    let combValue = 0, combDay = 0, combTotal = 0, combCost = 0, combCount = 0, combCostCount = 0;
    const combItems = [];
    let convertible = true;

    for (const [cur, t] of totals.entries()) {
      const cv = convert(t.value, cur);
      if (!Number.isFinite(cv)) { convertible = false; break; }
      combValue += cv;
      combDay += convert(t.day, cur);
      combTotal += convert(t.total, cur);
      combCost += convert(t.cost, cur);
      combCount += t.count;
      combCostCount += t.costCount;
      for (const it of t.items) {
        combItems.push({ symbol: it.symbol, value: convert(it.value, cur) });
      }
    }

    const combDiv = document.createElement("div");
    combDiv.className = "currency-summary currency-summary-combined";
    if (convertible) {
      const totalPct = combCost ? (combTotal / combCost) * 100 : NaN;
      const sorted = combItems.slice().sort((a, b) => b.value - a.value);
      const barSegs = combValue > 0
        ? sorted.map((it, idx) => {
            const pct = (it.value / combValue) * 100;
            const color = allocColors[idx % allocColors.length];
            return `<span class="alloc-seg" style="width:${pct.toFixed(2)}%;background:${color}" title="${escapeHtml(it.symbol)} · ${pct.toFixed(1)}%"></span>`;
          }).join("")
        : "";
      combDiv.innerHTML = `
        <div class="currency-title">Combined (${targetCur}) · ${combCount} position${combCount === 1 ? "" : "s"}${Number.isFinite(fxRate) ? ` · FX ${fxRate.toFixed(4)}` : ""}</div>
        <div class="portfolio-value">${targetCur} ${money(combValue, 2)}</div>
        <div class="portfolio-subline">
          <span>Day <strong class="${combDay >= 0 ? "positive" : "negative"}">${combDay >= 0 ? "+" : ""}${money(combDay, 2)}</strong></span>
          <span>Total${combCostCount < combCount ? " (partial)" : ""} <strong class="${combTotal >= 0 ? "positive" : "negative"}">${combTotal >= 0 ? "+" : ""}${money(combTotal, 2)}${Number.isFinite(totalPct) ? ` (${totalPct >= 0 ? "+" : ""}${totalPct.toFixed(2)}%)` : ""}</strong></span>
        </div>
        ${barSegs ? `<div class="portfolio-alloc-bar" aria-label="Combined position allocation">${barSegs}</div>` : ""}`;
    } else {
      combDiv.innerHTML = `
        <div class="currency-title">Combined (${targetCur})</div>
        <div class="portfolio-value">—</div>
        <div class="portfolio-subline"><span>Waiting for USD/CAD (CAD=X) rate…</span></div>`;
    }
    host.appendChild(combDiv);
  }

  for (const [currency, t] of [...totals.entries()].sort()) {
    const totalPct = t.cost ? t.total / t.cost * 100 : NaN;
    const div = document.createElement("div");
    div.className = "currency-summary";
    const sorted = t.items.slice().sort((a, b) => b.value - a.value);
    const barSegs = t.value > 0
      ? sorted.map((it, idx) => {
          const pct = (it.value / t.value) * 100;
          const color = allocColors[idx % allocColors.length];
          return `<span class="alloc-seg" style="width:${pct.toFixed(2)}%;background:${color}" title="${escapeHtml(it.symbol)} · ${pct.toFixed(1)}%"></span>`;
        }).join("")
      : "";
    div.innerHTML = `
      <div class="currency-title">${currency} portfolio · ${t.count} position${t.count === 1 ? "" : "s"}</div>
      <div class="portfolio-value">${currency} ${money(t.value, 2)}</div>
      <div class="portfolio-subline">
        <span>Day <strong class="${t.day >= 0 ? "positive" : "negative"}">${t.day >= 0 ? "+" : ""}${money(t.day, 2)}</strong></span>
        <span>Total${t.costCount < t.count ? " (partial)" : ""} <strong class="${t.total >= 0 ? "positive" : "negative"}">${t.total >= 0 ? "+" : ""}${money(t.total, 2)}${Number.isFinite(totalPct) ? ` (${totalPct >= 0 ? "+" : ""}${totalPct.toFixed(2)}%)` : ""}</strong></span>
      </div>
      ${barSegs ? `<div class="portfolio-alloc-bar" aria-label="Position allocation">${barSegs}</div>` : ""}`;
    host.appendChild(div);
  }
}

function setStreamStatus(kind, text) {
  const dot = document.getElementById("streamDot");
  const label = document.getElementById("streamText");
  dot.classList.remove("live", "error", "connecting");
  if (kind) dot.classList.add(kind);
  label.textContent = text;
}

function connectStream() {
  clearTimeout(state.reconnectTimer);
  if (state.ws &&
      (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  setStreamStatus("connecting", "Connecting to live feed…");

  let ws;
  try {
    ws = new WebSocket("wss://streamer.finance.yahoo.com/?version=2");
  } catch (err) {
    scheduleReconnect(err);
    return;
  }

  state.ws = ws;

  ws.onopen = () => {
    state.reconnectAttempt = 0;
    setStreamStatus("live", "Live feed connected");
    subscribeCurrentSymbols();
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN && state.subscribed.size) {
        ws.send(JSON.stringify({ subscribe: [...state.subscribed] }));
      }
    }, 15000);
  };

  ws.onmessage = event => {
    try {
      let encoded = "";
      if (typeof event.data === "string") {
        if (event.data.trim().startsWith("{")) {
          const envelope = JSON.parse(event.data);
          encoded = envelope.message || "";
        } else {
          encoded = event.data.trim();
        }
      }
      if (!encoded) return;

      const tick = decodePricingData(encoded);
      if (!tick.id) return;

      state.lastTickAt = Date.now();
      setStreamStatus("live", "Live feed connected");
      applyLiveTick(tick);
    } catch (err) {
      console.debug("Stream decode skipped:", err);
    }
  };

  ws.onerror = () => {
    setStreamStatus("error", "Live feed error · reconnecting");
  };

  ws.onclose = () => {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
    state.subscribed.clear();
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectAttempt += 1;
  const delay = Math.min(8000, 700 * (2 ** Math.min(4, state.reconnectAttempt - 1)));
  setStreamStatus("connecting", `Live feed reconnecting…`);
  state.reconnectTimer = setTimeout(connectStream, delay);
}

function wantedSymbols() {
  return [...new Set([
    ...cards.map(c => c.symbol),
    ...marketItems.map(m => m.symbol),
    ...positions.map(p => p.symbol)
  ].filter(Boolean))];
}

function subscribeCurrentSymbols() {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;

  const desired = new Set(wantedSymbols());
  const toRemove = [...state.subscribed].filter(s => !desired.has(s));
  const toAdd = [...desired].filter(s => !state.subscribed.has(s));

  if (toRemove.length) state.ws.send(JSON.stringify({ unsubscribe: toRemove }));
  if (toAdd.length) state.ws.send(JSON.stringify({ subscribe: toAdd }));
  state.subscribed = desired;
}

function flushTickRender() {
  state.tickRaf = null;

  for (const c of state.dirtyTickCards) {
    if (!cards.includes(c)) continue;
    if (c.pendingFlash) {
      const cls = c.pendingFlash;
      c.pendingFlash = null;
      c.tickLight.classList.remove("flash-up", "flash-down");
      c.tickLight.classList.add(cls);
      clearTimeout(c.flashTimer);
      c.flashTimer = setTimeout(() => c.tickLight.classList.remove("flash-up", "flash-down"), 500);
    }
    hydrateFromMeta(c, {});
    drawChart(c);
    broadcastPriceUpdate(c);
  }
  if (state.view === "heatmap" && state.dirtyTickCards.size) {
    renderHeatmap();
  }
  state.dirtyTickCards.clear();

  for (const market of state.dirtyTickMarkets) {
    if (!marketItems.includes(market)) continue;
    updateMarketChip(market);
    drawMarketSparkline(market);
    if (market.symbol === "CAD=X" && state.portfolioCurrency !== "separate") {
      state.portfolioSummaryDirty = true;
    }
  }
  state.dirtyTickMarkets.clear();

  for (const p of state.dirtyTickPositions) {
    if (!positions.includes(p)) continue;
    updatePositionRow(p);
  }
  state.dirtyTickPositions.clear();

  if (state.portfolioSummaryDirty) {
    state.portfolioSummaryDirty = false;
    updatePortfolioSummary();
  }
}

function scheduleTickRender() {
  if (!state.tickRaf) {
    state.tickRaf = requestAnimationFrame(flushTickRender);
  }
}

function applyLiveTick(tick) {
  let scheduled = false;

  for (const c of cards) {
    if (c.symbol !== tick.id) continue;

    const oldPrice = regularPriceOf(c);
    const { regular, accepted } = recordTick(c, tick);
    c.lastOk = Date.now();
    if (c.points?.length) c.fetchError = null;

    if (accepted && regular) {
      const newPrice = regularPriceOf(c);
      pushDayPoint(c, c.regTime, newPrice);

      if (Number.isFinite(oldPrice) && newPrice !== oldPrice) {
        c.pendingFlash = newPrice > oldPrice ? "flash-up" : "flash-down";
      }

      if (c.range === "1D" && isPlausibleOneDayTick(c, newPrice)) {
        appendLivePoint(c, c.regTime, newPrice);
        if ((!Number.isFinite(c.regStart) || !Number.isFinite(c.regEnd)) && (c.dayMeta || c.meta)?.currentTradingPeriod?.regular) {
          const sanitized = sanitizeOneDayPoints(c.points, c.dayMeta || c.meta);
          c.regStart = sanitized.regStart;
          c.regEnd = sanitized.regEnd;
        }
        c.resolutionLabel.textContent = `1m regular + live · ${c.points.length} points`;
      }
    }

    checkPriceAlerts(c, regularPriceOf(c));
    state.dirtyTickCards.add(c);
    scheduled = true;
  }

  const market = marketItems.find(m => m.symbol === tick.id);
  if (market) {
    const { regular, accepted } = recordTick(market, tick);
    if (accepted) {
      market.lastTickAt = Date.now();
      market.lastOk = market.lastTickAt;
      market.fetchError = null;
    }
    if (accepted && regular) appendMarketLivePoint(market, tick);
    state.dirtyTickMarkets.add(market);
    scheduled = true;
  }

  const affected = positions.filter(p => p.symbol === tick.id);
  if (affected.length) {
    for (const p of affected) {
      recordTick(p, tick);
      state.dirtyTickPositions.add(p);
    }
    state.portfolioSummaryDirty = true;
    scheduled = true;
  }

  if (scheduled) scheduleTickRender();
}

function appendLivePoint(c, ts, price) {
  if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) return;
  if (c.range === "1D" && !isPlausibleOneDayTick(c, price)) return;
  if (ts > 10_000_000_000) ts /= 1000;

  if (!c.points?.length) {
    c.points = [{ t: ts, p: price }];
    return;
  }

  const last = c.points.at(-1);

  if (c.range === "1D") {
    // Keep tick-by-tick movement at the right edge while limiting memory.
    if (Math.abs(ts - last.t) < 1 && last.p === price) return;
    c.points.push({ t: ts, p: price });
    if (c.points.length > 1800) c.points.splice(0, c.points.length - 1800);
  } else {
    // For long ranges, update the last/current point rather than creating dense live ticks.
    if (ts >= last.t) {
      if (ts - last.t < 60) last.p = price;
      else c.points.push({ t: ts, p: price });
    }
  }
}

async function fallbackRefresh() {
  const noRecentTicks = !state.lastTickAt || Date.now() - state.lastTickAt > 30000;
  if (!noRecentTicks) return;

  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    setStreamStatus("connecting", "Using quote fallback · reconnecting live feed");
  }

  await Promise.all(cards.filter(c => c.symbol).map(refreshDayMeta));
  await Promise.all(marketItems.map(loadMarketSnapshot));
  await Promise.all(positions.filter(p => p.symbol).map(loadPositionSnapshot));
}

async function refreshDayMeta(c) {
  const sym = c.symbol;
  if (!sym) return;
  const extendedHours = getEffectiveShowExtendedHours();
  try {
    const result = await fetchYahooChart(sym, new URLSearchParams({
      range: "1d", interval: "1m", includePrePost: extendedHours ? "true" : "false"
    }));
    if (sym !== c.symbol) return;
    const bundle = dayBundle(result, extendedHours);
    c.dayMeta = bundle.meta || c.dayMeta;
    const lastT = bundle.points.at(-1)?.t ?? 0;
    c.dayPoints = [...bundle.points, ...c.dayPoints.filter(pt => pt.t > lastT)];
    absorbMeta(c, c.dayMeta);
    c.lastOk = Date.now();
    c.fetchError = null;

    const last = c.points.at(-1);
    if (c.range === "1D" && Number.isFinite(c.regPrice) && Number.isFinite(c.regTime) &&
        (!last || c.regTime > last.t) && isPlausibleOneDayTick(c, c.regPrice)) {
      appendLivePoint(c, c.regTime, c.regPrice);
    }
    hydrateFromMeta(c, {});
    drawChart(c);
  } catch (err) {
    if (sym !== c.symbol) return;
    c.fetchError = err?.message || "Refresh failed";
    updateCardBadge(c);
    markRowDirty(c);
  }
}

// Keeps previous-close / session info correct on tabs that stay open across days.
async function periodicDayRefresh() {
  await Promise.all(cards.filter(c => c.symbol).map(refreshDayMeta));
  await Promise.all(positions.filter(p => p.symbol).map(loadPositionSnapshot));
  await Promise.all(marketItems.map(loadMarketSnapshot));
  if (Date.now() - state.dailyAt > 30 * 60 * 1000) {
    state.dailyAt = Date.now();
    marketItems.forEach(loadMarketDaily);
  }
}

async function init() {
  const stored = await getStoredConfig();
  histCache = stored.histCache;
  state.lastBackupAt = stored.lastBackupAt;
  state.colourMode = stored.colourMode;
  state.portfolioCurrency = stored.portfolioCurrency || "separate";
  const savedExt = stored.showExtendedHours;
  if (savedExt === "auto" || savedExt === undefined) state.showExtendedHours = "auto";
  else if (savedExt === "true" || savedExt === true) state.showExtendedHours = true;
  else if (savedExt === "false" || savedExt === false) state.showExtendedHours = false;
  else state.showExtendedHours = "auto";
  state.priceAlerts = stored.priceAlerts || [];
  state.alertHistory = stored.alertHistory || [];
  applyAppearance(false);

  // Initialize theme registry (adds theme class, dispatches themechange event)
  if (window.ThemeRegistry?.initTheme) {
    window.ThemeRegistry.initTheme();
  }

  // Apply saved font AFTER theme init so theme CSS doesn't override
  const savedFont = localStorage.getItem(FONT_KEY) || 'inter';
  applyFont(savedFont);

  // Reapply font on theme change
  window.addEventListener('themechange', () => {
    const currentFont = localStorage.getItem(FONT_KEY) || 'inter';
    applyFont(currentFont);
  });

  // Initialize theme system & mount switcher (CSS loaded via <link> in dashboard.html)
  mountThemeSwitcher();

  state.watchlists = stored.watchlists;
  state.activeId = state.watchlists.some(l => l.id === stored.activeWatchlist) ? stored.activeWatchlist : state.watchlists[0].id;
  applyGridCols(stored.gridCols);
  buildCards(activeList().cards);
  if (!cards.length) createCard({ range: "1D" });
  // Auto-load cards that have saved symbols
  cards.forEach(c => {
    if (c.ticker.value) loadCard(c);
  });
  updateCardControls();
  initWatchlist();
  initWatchlistTabs();
  initAbout();
  initAppearanceControls();
  setView(stored.viewMode, { save: false });
  buildMarketStrip(stored.marketList);
  initMarketTools();
  initPortfolio(stored.positions, stored.portfolioHidden);

  // Update alert buttons for all cards
  cards.forEach(updateAlertButton);

  // Request notification permission for price alerts
  requestNotificationPermission();

  // Initialize popup channel for chart pop-outs
  initPopupChannel();
  initCommandPalette();

  // Price alerts modal
  document.querySelectorAll(".alert-type-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      alertSelectedType = btn.dataset.type;
      document.querySelectorAll(".alert-type-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      updateAlertInputLabel();
    });
  });
  document.getElementById("alertSaveBtn").addEventListener("click", saveAlert);
  document.getElementById("alertCancelBtn").addEventListener("click", closeAlertModal);
  document.getElementById("alertModal").addEventListener("click", e => {
    if (e.target.id === "alertModal") closeAlertModal();
  });
  document.querySelector(".alert-modal-close").addEventListener("click", closeAlertModal);
  document.getElementById("alertValueInput").addEventListener("keydown", e => {
    if (e.key === "Enter") saveAlert();
  });
  // Alert tabs
  document.querySelectorAll(".alert-tab").forEach(btn => {
    btn.addEventListener("click", () => showAlertTab(btn.dataset.tab));
  });
  document.getElementById("alertClearHistoryBtn")?.addEventListener("click", clearAlertHistory);

  // News modal
  document.getElementById("newsBtn").addEventListener("click", () => openNewsModal());
  document.querySelector(".news-modal-close").addEventListener("click", closeNewsModal);
  document.getElementById("newsModal").addEventListener("click", e => {
    if (e.target.id === "newsModal") closeNewsModal();
  });
  document.querySelectorAll(".news-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      newsActiveTab = btn.dataset.tab;
      document.querySelectorAll(".news-tab").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      loadNews();
    });
  });
  document.getElementById("newsSymbolFilter").addEventListener("change", loadNews);

  // Options modal
  document.querySelector(".options-modal-close").addEventListener("click", closeOptionsModal);
  document.getElementById("optionsModal").addEventListener("click", e => {
    if (e.target.id === "optionsModal") closeOptionsModal();
  });
  document.getElementById("optionsExpiration").addEventListener("change", e => {
    loadOptionsForExpiration(e.target.value);
  });
  document.querySelectorAll(".options-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      optionsCurrentTab = btn.dataset.tab;
      document.querySelectorAll(".options-tab").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      loadOptionsForExpiration(document.getElementById("optionsExpiration").value);
    });
  });

  // Earnings modal
  document.getElementById("earningsBtn").addEventListener("click", () => openEarningsModal());
  document.querySelector(".earnings-modal-close").addEventListener("click", closeEarningsModal);
  document.getElementById("earningsModal").addEventListener("click", e => {
    if (e.target.id === "earningsModal") closeEarningsModal();
  });
  document.getElementById("earningsFilter").addEventListener("change", loadEarnings);

  // Keyboard shortcuts modal
  document.querySelector(".shortcuts-modal-close").addEventListener("click", closeShortcutsModal);
  document.getElementById("shortcutsModal").addEventListener("click", e => {
    if (e.target.id === "shortcutsModal") closeShortcutsModal();
  });

  // Global keyboard shortcuts
  document.addEventListener("keydown", handleGlobalKeydown);

  document.getElementById("addCardBtn").addEventListener("click", addCard);
  document.getElementById("colsSelect").addEventListener("change", e => {
    applyGridCols(e.target.value);
    saveConfig();
    requestAnimationFrame(drawAll);
  });

  for (const c of cards) c.symbol = rawInputToYahoo(c.exchange.value, c.ticker.value);

  await Promise.all([
    ...cards.map(c => loadHistory(c, true)),
    ...marketItems.map(loadMarketSnapshot),
    ...positions.filter(p => p.symbol).map(loadPositionSnapshot)
  ]);

  updatePortfolioSummary();
  state.dailyAt = Date.now();
  marketItems.forEach(loadMarketDaily);
  tickFreshness();
  connectStream();

  clearInterval(state.freshTimer);
  state.freshTimer = setInterval(tickFreshness, 5000);
  clearInterval(state.fallbackTimer);
  state.fallbackTimer = setInterval(fallbackRefresh, 30000);
  clearInterval(state.dayTimer);
  state.dayTimer = setInterval(periodicDayRefresh, 180000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      drawAll();
      if (!state.ws || state.ws.readyState > WebSocket.OPEN) connectStream();
      subscribeCurrentSymbols();
      periodicDayRefresh();
    }
  });
}

function drawAll() {
  cards.forEach(drawChart);
  marketItems.forEach(drawMarketSparkline);
}

window.addEventListener("resize", () => {
  if (!state.resizeRaf) {
    state.resizeRaf = requestAnimationFrame(() => {
      state.resizeRaf = null;
      marketItems.forEach(drawMarketSparkline);
    });
  }
});

window.addEventListener("beforeunload", () => {
  clearInterval(state.heartbeatTimer);
  clearInterval(state.fallbackTimer);
  clearInterval(state.dayTimer);
  clearInterval(state.freshTimer);
  clearTimeout(state.reconnectTimer);
  try { state.ws?.close(); } catch {}
});

init();
