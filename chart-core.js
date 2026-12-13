/**
 * chart-core.js — Shared chart calculation and rendering utilities
 * Used by both dashboard.js (main window) and chart-popup.js (pop-out window)
 * Exposes on window.ChartCore for non-module compatibility
 */

(function () {
  'use strict';

  const EMA_PERIODS = [9, 20, 50];

  const RANGE_CONFIG = {
    "1D":  { range: "1d",  interval: "1m",  prepost: true },
    "5D":  { range: "5d",  interval: "5m",  prepost: false },
    "1M":  { range: "1mo", interval: "30m", prepost: false },
    "6M":  { range: "6mo", interval: "1d",  prepost: false },
    "YTD": { range: "ytd", interval: "1d",  prepost: false },
    "1Y":  { range: "1y",  interval: "1d",  prepost: false },
    "5Y":  { range: "5y",  interval: "1wk", prepost: false }
  };

  // Fallback colors (default dark theme) — used if CSS variables can't be read
  const FALLBACK_COLOURS = {
    up: "#2fcf86", down: "#ff6675", upRgb: "47, 207, 134", downRgb: "255, 102, 117",
    grid: "rgba(255,255,255,.055)", axis: "rgba(190,201,214,.62)", axisDim: "rgba(190,201,214,.5)",
    base: "rgba(255,255,255,.18)", panel: "#10151c", hollow: false,
    ma: { 9: "#f0b84b", 20: "#5aa7ff", 50: "#c792ea" },
    maDash: { 9: [], 20: [6, 3], 50: [2, 3] },
    maVwap: "#f0b84b",
    maVwapDash: [4, 4],
    preBand: "rgba(90, 167, 255, 0.06)",
    postBand: "rgba(255, 102, 117, 0.06)"
  };

  let colourCache = null;

  /**
   * Parse dash array string (e.g., "6 3" -> [6, 3]; "none" -> [])
   */
  function parseDash(text) {
    const parts = String(text || "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
    const ok = parts.length > 0 && parts.length <= 4 && parts.every(n => Number.isFinite(n) && n > 0 && n <= 40);
    return ok ? parts : [];
  }

  /**
   * Read resolved CSS custom properties from document.documentElement
   * Returns cached values until theme changes
   * @returns {Object} Resolved color/theme tokens for chart rendering
   */
  function getThemeColors() {
    if (colourCache) return colourCache;
    let styles = null;
    try { styles = getComputedStyle(document.documentElement); } catch {}
    const get = (name, fallback) => {
      const value = styles ? String(styles.getPropertyValue(name) || "").trim() : "";
      return value || fallback;
    };
    const f = FALLBACK_COLOURS;
    colourCache = {
      up: get("--up", f.up),
      down: get("--down", f.down),
      upRgb: get("--up-rgb", f.upRgb),
      downRgb: get("--down-rgb", f.downRgb),
      grid: get("--chart-grid", f.grid),
      axis: get("--chart-axis", f.axis),
      axisDim: get("--chart-axis-dim", f.axisDim),
      base: get("--chart-base", f.base),
      panel: get("--panel", f.panel),
      hollow: get("--candle-hollow", "0") === "1",
      ma: { 9: get("--ma9", f.ma[9]), 20: get("--ma20", f.ma[20]), 50: get("--ma50", f.ma[50]) },
      maDash: { 9: parseDash(get("--ma9-dash", "none")), 20: parseDash(get("--ma20-dash", "none")), 50: parseDash(get("--ma50-dash", "none")) },
      maVwap: get("--ma-vwap", f.maVwap),
      maVwapDash: parseDash(get("--ma-vwap-dash", "none")),
      preBand: get("--pre-band", f.preBand),
      postBand: get("--post-band", f.postBand)
    };
    return colourCache;
  }

  /**
   * Invalidate theme color cache — call when theme or colour mode changes
   */
  function invalidateThemeColors() {
    colourCache = null;
  }

  /**
   * Convert interval string to seconds
   * @param {string} interval - e.g., "1m", "5m", "30m", "1d", "1wk"
   * @returns {number} Seconds
   */
  function intervalSeconds(interval) {
    const m = String(interval || "").match(/^(\d+)([mhdwk])$/);
    if (!m) return 60;
    return Number(m[1]) * { m: 60, h: 3600, d: 86400, wk: 604800, mo: 2592000 }[m[2]];
  }

  /**
   * Get bar duration in seconds for a given range
   * @param {string} range - e.g., "1D", "5D", "1M", "6M", "YTD", "1Y", "5Y"
   * @returns {number} Bar duration in seconds
   */
  function getBarSeconds(range) {
    return range === "1D" ? 60 : intervalSeconds(RANGE_CONFIG[range]?.interval);
  }

  /**
   * Exponential Moving Average using Wilder's smoothing (α = 2/(n+1))
   * @param {number[]} values - Array of closing prices
   * @param {number} period - EMA period
   * @returns {number[]} EMA values (NaN until enough data)
   */
  function ema(values, period) {
    const out = new Array(values.length).fill(NaN);
    if (!(period >= 1) || values.length < period) return out;
    const k = 2 / (period + 1);
    let emaVal = values[0];
    out[0] = emaVal;
    for (let i = 1; i < values.length; i++) {
      emaVal = values[i] * k + emaVal * (1 - k);
      if (i >= period - 1) out[i] = emaVal;
    }
    return out;
  }

  /**
   * Volume Weighted Average Price (cumulative from session start)
   * @param {Array<{p:number, v:number}>} pts - Array of {price, volume} points
   * @returns {number[]} VWAP values
   */
  function vwap(pts) {
    const out = new Array(pts.length).fill(NaN);
    let cumPV = 0, cumV = 0;
    for (let i = 0; i < pts.length; i++) {
      const v = Number.isFinite(pts[i].v) ? pts[i].v : 0;
      const p = pts[i].p;
      cumPV += p * v;
      cumV += v;
      if (cumV > 0) out[i] = cumPV / cumV;
    }
    return out;
  }

  /**
   * Detect EMA9 × VWAP crossover signals
   * @param {number[]} ema9Line - EMA9 values
   * @param {number[]} vwapLine - VWAP values
   * @returns {Array<{idx:number, type:'bullish'|'bearish', price:number}>} Signal objects
   */
  function detectStrategySignals(ema9Line, vwapLine) {
    const signals = [];
    const minLen = Math.min(ema9Line.length, vwapLine.length);
    for (let k = 1; k < minLen; k++) {
      const ema9Now = ema9Line[k];
      const ema9Prev = ema9Line[k - 1];
      const vwapNow = vwapLine[k];
      const vwapPrev = vwapLine[k - 1];
      if (!Number.isFinite(ema9Now) || !Number.isFinite(ema9Prev) || !Number.isFinite(vwapNow) || !Number.isFinite(vwapPrev)) continue;

      // Bullish: EMA9 crosses above VWAP
      if (ema9Prev <= vwapPrev && ema9Now > vwapNow) {
        signals.push({ idx: k, type: 'bullish', price: (ema9Now + vwapNow) / 2 });
      }
      // Bearish: EMA9 crosses below VWAP
      else if (ema9Prev >= vwapPrev && ema9Now < vwapNow) {
        signals.push({ idx: k, type: 'bearish', price: (ema9Now + vwapNow) / 2 });
      }
    }
    return signals;
  }

  /**
   * Group price points into OHLCV candles, then merge to maxCount
   * @param {Array<{t:number, p:number, o?:number, h?:number, l?:number, v?:number}>} pts - Price points
   * @param {number} barSec - Bar duration in seconds
   * @param {number} maxCount - Maximum candles to return
   * @returns {Array<{t:number, o:number, h:number, l:number, c:number, v:number}>} Candles
   */
  function buildCandles(pts, barSec, maxCount) {
    const bars = [];
    let cur = null;
    for (const pt of pts) {
      const key = Math.floor(pt.t / barSec);
      const o = Number.isFinite(pt.o) ? pt.o : pt.p;
      const h = Number.isFinite(pt.h) ? pt.h : pt.p;
      const l = Number.isFinite(pt.l) ? pt.l : pt.p;
      const v = Number.isFinite(pt.v) ? pt.v : 0;
      if (!cur || cur.key !== key) {
        cur = { key, t: pt.t, o, h: Math.max(h, o, pt.p), l: Math.min(l, o, pt.p), c: pt.p, v };
        bars.push(cur);
      } else {
        cur.h = Math.max(cur.h, h, pt.p);
        cur.l = Math.min(cur.l, l, pt.p);
        cur.c = pt.p;
        cur.v += v;
      }
    }
    // Corruption guard for wicks only (a 0.x low on a $50 bar), not a volatility limit.
    for (const k of bars) {
      const body = [k.o, k.c];
      if (k.h > Math.max(...body) * 3) k.h = Math.max(...body);
      if (k.l < Math.min(...body) * 0.3) k.l = Math.min(...body);
    }
    if (bars.length <= maxCount) return bars;

    const k = Math.ceil(bars.length / maxCount);
    const out = [];
    for (let end = bars.length; end > 0; end -= k) {
      const group = bars.slice(Math.max(0, end - k), end);
      out.push({
        t: group[0].t,
        o: group[0].o,
        c: group.at(-1).c,
        h: Math.max(...group.map(b => b.h)),
        l: Math.min(...group.map(b => b.l)),
        v: group.reduce((s, b) => s + b.v, 0)
      });
    }
    return out.reverse();
  }

  /**
   * Group line-chart points into bars, keeping index of each bar's last point
   * @param {Array<{t:number, p:number}>} pts - Price points
   * @param {number} barSec - Bar duration in seconds
   * @returns {Array<{key:number, c:number, i:number}>} Bars with close price and original index
   */
  function lineBars(pts, barSec) {
    const bars = [];
    for (let i = 0; i < pts.length; i++) {
      const key = Math.floor(pts[i].t / barSec);
      const last = bars[bars.length - 1];
      const vol = Number.isFinite(pts[i].v) ? pts[i].v : 0;
      if (last && last.key === key) {
        last.c = pts[i].p;
        last.i = i;
        last.v += vol;
      } else {
        bars.push({ key, c: pts[i].p, i, v: vol });
      }
    }
    return bars;
  }

  /**
   * Binary search: last index in sorted array <= value
   * @param {number[]} sorted - Sorted array
   * @param {number} value - Target value
   * @returns {number} Index or -1 if not found
   */
  function lastIndexAtOrBefore(sorted, value) {
    let lo = 0, hi = sorted.length - 1, answer = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] <= value) { answer = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return answer;
  }

  /**
   * Draw chart grid lines
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {number} width - Canvas width
   * @param {number} height - Canvas height
   * @param {Object} pad - Padding {l, r, t, b}
   * @param {number} plotW - Plot width
   * @param {number} plotH - Plot height
   * @param {Object} col - Theme colors
   */
  function drawGrid(ctx, width, height, pad, plotW, plotH, col) {
    ctx.strokeStyle = col.grid;
    ctx.lineWidth = 1;
    // Horizontal grid lines (5)
    for (let i = 0; i <= 4; i++) {
      const yy = pad.t + (plotH * i / 4);
      ctx.beginPath();
      ctx.moveTo(pad.l, yy);
      ctx.lineTo(width - pad.r + 4, yy);
      ctx.stroke();
    }
    // Vertical grid lines (5)
    for (let i = 0; i <= 4; i++) {
      const xx = pad.l + (plotW * i / 4);
      ctx.beginPath();
      ctx.moveTo(xx, pad.t);
      ctx.lineTo(xx, pad.t + plotH);
      ctx.stroke();
    }
  }

  /**
   * Draw session bands (pre-market / after-hours) for 1D charts
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Object} c - Card object with points, meta
   * @param {Array} pts - Price points
   * @param {Object} pad - Padding
   * @param {number} plotW - Plot width
   * @param {number} priceH - Price area height
   * @param {Object} col - Theme colors
   */
  function drawSessionBands(ctx, c, pts, pad, plotW, priceH, col) {
    const preEnd = c.meta?.preEnd ? Math.floor(c.meta.preEnd / 1000) : null;
    const regStart = c.meta?.regStart ? Math.floor(c.meta.regStart / 1000) : null;
    const regEnd = c.meta?.regEnd ? Math.floor(c.meta.regEnd / 1000) : null;
    if (!preEnd || !regStart || !regEnd) return;

    const x = i => pad.l + (pts.length === 1 ? 0 : i / (pts.length - 1)) * plotW;

    // Pre-market band
    const preEndIdx = pts.findIndex(p => p.t >= preEnd);
    if (preEndIdx > 0) {
      const xSep = x(preEndIdx);
      ctx.fillStyle = col.preBand;
      ctx.fillRect(pad.l, pad.t, xSep - pad.l, priceH);
    }
    // After-hours band
    const regEndIdx = pts.findIndex(p => p.t >= regEnd);
    if (regEndIdx > 0 && regEndIdx < pts.length) {
      const xSep = x(regEndIdx);
      ctx.fillStyle = col.postBand;
      ctx.fillRect(xSep, pad.t, pad.l + plotW - xSep, priceH);
    }
  }

  /**
   * Draw candlesticks
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Array} candles - Candle data from buildCandles
   * @param {Function} x - X position function
   * @param {Function} y - Y position function
   * @param {Object} col - Theme colors
   */
  function drawCandles(ctx, candles, x, y, col) {
    const slot = (x(candles.length - 1) - x(0)) / (candles.length - 1) || (x(1) - x(0));
    const bodyW = Math.max(1, Math.min(14, slot * 0.7));
    candles.forEach((k, i) => {
      const colour = k.c >= k.o ? col.up : col.down;
      const cx = x(i);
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
        // Colour-blind mode: rising candles outlined, falling filled
        ctx.fillStyle = col.panel;
        ctx.fillRect(cx - bodyW / 2, top, bodyW, bodyH);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - bodyW / 2 + 0.5, top + 0.5, Math.max(1, bodyW - 1), Math.max(1, bodyH - 1));
      } else {
        ctx.fillStyle = colour;
        ctx.fillRect(cx - bodyW / 2, top, bodyW, bodyH);
      }
    });
  }

  /**
   * Draw line chart with gradient fill
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Array} pts - Price points
   * @param {Function} x - X position function
   * @param {Function} y - Y position function
   * @param {number} padT - Top padding
   * @param {number} priceH - Price area height
   * @param {boolean} positive - Whether line is positive (green) or negative (red)
   * @param {Object} col - Theme colors
   */
  function drawLine(ctx, pts, x, y, padT, priceH, positive, col) {
    const stroke = positive ? col.up : col.down;
    const gradient = ctx.createLinearGradient(0, padT, 0, padT + priceH);
    gradient.addColorStop(0, `rgba(${positive ? col.upRgb : col.downRgb}, .20)`);
    gradient.addColorStop(1, `rgba(${positive ? col.upRgb : col.downRgb}, 0)`);

    ctx.beginPath();
    pts.forEach((pt, i) => {
      const xx = x(i), yy = y(pt.p);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    });
    ctx.lineWidth = 1.65;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = stroke;
    ctx.stroke();

    ctx.lineTo(x(pts.length - 1), padT + priceH);
    ctx.lineTo(x(0), padT + priceH);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  }

  /**
   * Draw EMA lines
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {number[]} closes - Close prices
   * @param {number[]} barIdx - Bar index mapping (or null for direct)
   * @param {Function} x - X position function
   * @param {Function} y - Y position function
   * @param {Set<number>} emaSet - Enabled EMA periods
   * @param {Object} col - Theme colors
   * @returns {Object} {lines: Map<period, number[]>, barIdx: number[]}
   */
  function drawEMA(ctx, closes, barIdx, x, y, emaSet, col) {
    const bars = barIdx ? lineBars(closes.map((p, i) => ({t: i, p})), 1) : null;
    const xAtBar = barIdx ? k => x(barIdx[k]) : k => x(k);
    const emaInfo = { lines: {}, barIdx };

    ctx.save();
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    for (const period of EMA_PERIODS) {
      if (!emaSet.has(period)) continue;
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
    return emaInfo;
  }

  /**
   * Draw EMA labels at top-left
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Object} emaInfo - From drawEMA
   * @param {number} lx - Starting X position
   * @param {number} y - Y position
   * @param {number} hint - Decimal hint
   * @param {Object} col - Theme colors
   * @param {Function} money - Price formatter
   * @returns {number} Updated lx position
   */
  function drawEMALabels(ctx, emaInfo, lx, y, hint, col, money) {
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
      ctx.moveTo(lx, y);
      ctx.lineTo(lx + 16, y);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = col.ma[period];
      ctx.setLineDash(col.maDash[period] || []);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.ma[period];
      ctx.fillText(label, lx + 21, y);
      lx += 21 + ctx.measureText(label).width + 12;
    }
    ctx.restore();
    return lx;
  }

  /**
   * Draw VWAP line
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Array} pts - Price points with volume
   * @param {number[]} barIdx - Bar index mapping
   * @param {Function} x - X position function
   * @param {Function} y - Y position function
   * @param {Object} col - Theme colors
   * @returns {Object} {line: number[], barIdx: number[]}
   */
  function drawVWAP(ctx, pts, barIdx, x, y, col) {
    const vwapPts = pts.map(p => ({ p: p.p, v: Number.isFinite(p.v) ? p.v : 0 }));
    const vwapLine = vwap(vwapPts);
    const xAtBar = barIdx ? k => x(barIdx[k]) : k => x(k);
    const vwapInfo = { line: vwapLine, barIdx };

    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.setLineDash(col.maVwapDash);
    ctx.strokeStyle = col.maVwap;
    ctx.beginPath();
    let started = false;
    for (let k = 0; k < vwapLine.length; k++) {
      if (!Number.isFinite(vwapLine[k])) continue;
      if (!started) { ctx.moveTo(xAtBar(k), y(vwapLine[k])); started = true; }
      else ctx.lineTo(xAtBar(k), y(vwapLine[k]));
    }
    if (started) ctx.stroke();
    ctx.restore();
    return vwapInfo;
  }

  /**
   * Draw VWAP label
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {number[]} vwapLine - VWAP values
   * @param {number} lx - X position
   * @param {number} y - Y position
   * @param {number} hint - Decimal hint
   * @param {Object} col - Theme colors
   * @param {Function} money - Price formatter
   * @returns {number} Updated lx position
   */
  function drawVWAPLabel(ctx, vwapLine, lx, y, hint, col, money) {
    let lastVwap = NaN;
    for (let k = vwapLine.length - 1; k >= 0; k--) {
      if (Number.isFinite(vwapLine[k])) { lastVwap = vwapLine[k]; break; }
    }
    if (Number.isFinite(lastVwap)) {
      const label = `VWAP ${money(lastVwap, hint)}`;
      ctx.save();
      ctx.font = "10px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.beginPath();
      ctx.moveTo(lx, y);
      ctx.lineTo(lx + 16, y);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = col.maVwap;
      ctx.setLineDash(col.maVwapDash);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.maVwap;
      ctx.fillText(label, lx + 21, y);
      ctx.restore();
    }
    return lx;
  }

  /**
   * Draw strategy signals (EMA9 × VWAP crossovers)
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Array} signals - From detectStrategySignals
   * @param {number[]} barIdx - Bar index mapping
   * @param {Function} x - X position function
   * @param {Function} y - Y position function
   * @param {Object} col - Theme colors
   */
  function drawStrategySignals(ctx, signals, barIdx, x, y, col) {
    if (!signals.length) return;
    const xAtBar = barIdx ? k => x(barIdx[k]) : k => x(k);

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

  /**
   * Draw volume bars
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {Array} items - [{xx, v, up}] volume items
   * @param {number} vmax - Max volume
   * @param {number} volH - Volume area height
   * @param {number} base - Base Y (bottom of chart)
   * @param {number} plotW - Plot width
   * @param {Object} col - Theme colors
   * @param {Function} compact - Volume formatter
   */
  function drawVolume(ctx, items, vmax, volH, base, plotW, col, compact) {
    if (vmax <= 0) return;
    const barW = Math.max(1, Math.min(14, (plotW / items.length) * 0.7));
    for (const it of items) {
      if (!(it.v > 0)) continue;
      const h = Math.max(1, (it.v / vmax) * volH);
      ctx.fillStyle = `rgba(${it.up ? col.upRgb : col.downRgb}, .38)`;
      ctx.fillRect(it.xx - barW / 2, base - h, barW, h);
    }
    ctx.font = "9px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = col.axisDim;
    ctx.fillText(compact(vmax), plotW + 9, base - volH + 6);
  }

  /**
   * Draw live price line
   * @param {CanvasRenderingContext2D} ctx - Canvas context
   * @param {number} price - Live price
   * @param {Function} y - Y position function
   * @param {number} padL - Left padding
   * @param {number} padR - Right padding
   * @param {number} width - Canvas width
   * @param {Object} col - Theme colors
   * @param {number} hint - Decimal hint
   * @param {Function} money - Price formatter
   */
  function drawLivePriceLine(ctx, price, y, padL, padR, width, col, hint, money) {
    const py = y(price);
    ctx.strokeStyle = "#f0b84b"; // yellow/gold for live line
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(width - padR, py); ctx.stroke();
    ctx.setLineDash([]);

    // Label
    ctx.fillStyle = "#f0b84b";
    ctx.font = "10px ui-monospace, SFMono-Regular, 'SF Mono', Consolas, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`Live ${money(price, hint)}`, padL - 8, py - 4);
  }

  // Median helper for robust statistics (V6 approach)
  function median(values) {
    const a = values.filter(Number.isFinite).slice().sort((x, y) => x - y);
    if (!a.length) return NaN;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }

  /**
   * Sanitize 1D points: filter bad data, compute regular session bounds.
   * Removes corrupted ticks (e.g. 0.x values on a $50 stock) using median/MAD.
   * @param {Array} points - Price points [{t, p, o, h, l, v}, ...]
   * @param {Object} meta - Chart metadata (for exchange timezone)
   * @returns {Object} {points: Array, regStart: number, regEnd: number}
   */
  function sanitizeOneDayPoints(points, meta = {}) {
    if (!points?.length) return { points: [], regStart: null, regEnd: null };

    // First discard values that can never be valid prices.
    let clean = points
      .filter(pt => Number.isFinite(Number(pt.t)) && Number.isFinite(Number(pt.p)) && Number(pt.p) > 0)
      .map(pt => ({ ...pt, t: Number(pt.t), p: Number(pt.p) }))
      .sort((a, b) => a.t - b.t);

    if (clean.length < 5) {
      const lastT = clean[clean.length - 1]?.t;
      let regStart = null, regEnd = null;
      const hasRegularSession = meta?.currentTradingPeriod?.regular;
      if (Number.isFinite(lastT) && hasRegularSession) {
        const b = regularSessionBounds(lastT, meta);
        if (b) { regStart = b.start; regEnd = b.end; }
      }
      return { points: clean, regStart, regEnd };
    }

    // A malformed live/protobuf tick can occasionally decode into a tiny value
    // (e.g. 0.x while a $50 stock is trading near $50). Use a robust median/MAD
    // gate so a single bad point can never force the y-axis toward zero.
    const prices = clean.map(pt => pt.p);
    const med = median(prices);
    const deviations = prices.map(p => Math.abs(p - med));
    const mad = median(deviations);

    if (!Number.isFinite(med) || med <= 0) {
      const lastT = clean[clean.length - 1]?.t;
      let regStart = null, regEnd = null;
      const hasRegularSession = meta?.currentTradingPeriod?.regular;
      if (Number.isFinite(lastT) && hasRegularSession) {
        const b = regularSessionBounds(lastT, meta);
        if (b) { regStart = b.start; regEnd = b.end; }
      }
      return { points: clean, regStart, regEnd };
    }

    // Wide enough for genuinely volatile stocks, strict enough to remove isolated
    // corrupted points. MAD expands automatically when the whole session is volatile.
    const tolerance = Math.max(
      Number.isFinite(mad) ? mad * 15 : 0,
      med * 0.20
    );

    const filtered = clean.filter(pt => Math.abs(pt.p - med) <= tolerance);
    const finalPoints = filtered.length >= Math.max(3, Math.floor(clean.length * 0.70)) ? filtered : clean;

    // Compute regStart/regEnd from the final points.
    // For 24/7 assets (crypto, forex), meta.currentTradingPeriod.regular is absent — don't set bounds.
    const lastT = finalPoints[finalPoints.length - 1]?.t;
    let regStart = null, regEnd = null;
    const hasRegularSession = meta?.currentTradingPeriod?.regular;
    if (Number.isFinite(lastT) && hasRegularSession) {
      const b = regularSessionBounds(lastT, meta);
      if (b) { regStart = b.start; regEnd = b.end; }
    }

    return { points: finalPoints, regStart, regEnd };
  }

  // ---- Regular-session window -------------------------------------------------
  // Wall-clock parts of an epoch (seconds) in an IANA time zone.
  function zonedParts(t, tz) {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(t * 1000)).reduce((a, x) => (a[x.type] = x.value, a), {});
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
  }

  // Epoch (seconds) at which the wall clock in `tz` reads y-m-d h:mi. DST-safe.
  function zonedEpoch(y, m, d, h, mi, tz) {
    const target = Date.UTC(y, m - 1, d, h, mi) / 1000;
    let guess = target;
    for (let i = 0; i < 3; i++) {
      const p = zonedParts(guess, tz);
      guess += target - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) / 1000;
    }
    return guess;
  }

  // The regular trading session that belongs to the day of `lastT`, for ANY exchange.
  // Yahoo's meta.currentTradingPeriod.regular describes the current session of the exchange
  // (which may be a different day than the data), so we reuse its local open/close times of day
  // and place them on the exchange-local date of the data. Returns {start, end} or null.
  function regularSessionBounds(lastT, meta) {
    const reg = meta?.currentTradingPeriod?.regular;
    const rs = Number(reg?.start), re = Number(reg?.end);
    if (!Number.isFinite(lastT) || !Number.isFinite(rs) || !Number.isFinite(re) || re <= rs) return null;
    const tz = meta?.exchangeTimezoneName;
    try {
      if (!tz) throw new Error('no tz');
      const s = zonedParts(rs, tz), e = zonedParts(re, tz), l = zonedParts(lastT, tz);
      const overnight = (e.h * 60 + e.mi) <= (s.h * 60 + s.mi);   // e.g. futures 18:00 -> 17:00
      const at = (dayShift, h, mi) => {
        const dt = new Date(Date.UTC(l.y, l.m - 1, l.d + dayShift));
        return zonedEpoch(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), h, mi, tz);
      };
      if (!overnight) return { start: at(0, s.h, s.mi), end: at(0, e.h, e.mi) };
      // Overnight session: use the latest open at or before the last point.
      let open = at(0, s.h, s.mi), shift = 0;
      if (open > lastT) { shift = -1; open = at(-1, s.h, s.mi); }
      return { start: open, end: at(shift + 1, e.h, e.mi) };
    } catch {
      // No usable time zone: slide Yahoo's window by whole days onto the data's day.
      const days = Math.round((lastT - rs) / 86400);
      return { start: rs + days * 86400, end: re + days * 86400 };
    }
  }

  // Check if a date is in DST for a given timezone
  function isDSTDate(date, tz) {
    try {
      const jan = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
      const jul = new Date(Date.UTC(date.getUTCFullYear(), 6, 1));
      const janOffset = new Intl.DateTimeFormat('en', {timeZone: tz, timeZoneName: 'short'}).formatToParts(jan).find(p => p.type === 'timeZoneName')?.value || '';
      const julOffset = new Intl.DateTimeFormat('en', {timeZone: tz, timeZoneName: 'short'}).formatToParts(jul).find(p => p.type === 'timeZoneName')?.value || '';
      const dateOffset = new Intl.DateTimeFormat('en', {timeZone: tz, timeZoneName: 'short'}).formatToParts(date).find(p => p.type === 'timeZoneName')?.value || '';
      return dateOffset.includes('D') || julOffset.includes('D');
    } catch {
      const month = date.getUTCMonth();
      return month >= 2 && month <= 9;
    }
  }

  // Expose on window
  window.ChartCore = {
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
    parseDash,
    sanitizeOneDayPoints,
    drawGrid,
    drawSessionBands,
    drawCandles,
    drawLine,
    drawEMA,
    drawEMALabels,
    drawVWAP,
    drawVWAPLabel,
    drawStrategySignals,
    drawVolume,
    drawLivePriceLine
  };
})();