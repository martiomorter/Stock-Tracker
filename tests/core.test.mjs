import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { decodePricingData } from "../yahoo-protobuf.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadChartCore() {
  const code = fs.readFileSync(path.join(rootDir, "chart-core.js"), "utf8");
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(code, sandbox, { filename: "chart-core.js" });
  return sandbox.window.ChartCore;
}

const ChartCore = loadChartCore();

function encodeVarint(n) {
  let v = BigInt(n);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return bytes;
}

function encodeZigzag(n) {
  const v = BigInt(n);
  return (v << 1n) ^ (v >> 63n);
}

test("ChartCore.ema computes expected values and guards short arrays", () => {
  const short = ChartCore.ema([10, 11], 3);
  assert.equal(short.length, 2);
  assert.ok(short.every(Number.isNaN));

  const constant = ChartCore.ema([50, 50, 50, 50, 50], 3);
  assert.equal(constant[0], 50);
  assert.ok(Number.isNaN(constant[1]));
  assert.equal(constant[2], 50);
  assert.equal(constant[4], 50);

  const rising = ChartCore.ema([10, 20, 30], 2);
  // k = 2/3; ema[0]=10, ema[1]=20*(2/3)+10*(1/3)=16.666..., ema[2]=30*(2/3)+16.666*(1/3)=25.555...
  assert.ok(Math.abs(rising[1] - 50 / 3) < 1e-9);
  assert.ok(Math.abs(rising[2] - 230 / 9) < 1e-9);
});

test("ChartCore.vwap computes cumulative volume-weighted average price", () => {
  const res = ChartCore.vwap([
    { p: 100, v: 0 },
    { p: 100, v: 10 },
    { p: 110, v: 10 }
  ]);
  assert.ok(Number.isNaN(res[0]));
  assert.equal(res[1], 100);
  assert.equal(res[2], 105);
});

test("ChartCore.detectStrategySignals detects bullish and bearish crossovers", () => {
  const ema9 = [10, 10, 12, 9];
  const vwap = [11, 11, 11, 11];
  const signals = ChartCore.detectStrategySignals(ema9, vwap);
  assert.equal(signals.length, 2);
  assert.equal(signals[0].idx, 2);
  assert.equal(signals[0].type, "bullish");
  assert.equal(signals[1].idx, 3);
  assert.equal(signals[1].type, "bearish");
});

test("ChartCore.buildCandles aggregates bars, guards bad wicks, and downsamples", () => {
  const pts = [
    { t: 60, p: 50, o: 49, h: 51, l: 48, v: 100 },
    { t: 90, p: 52, h: 53, l: 0.5, v: 50 }, // 0.5 wick should be clamped by 0.3x body guard
    { t: 120, p: 51, o: 52, h: 54, l: 50, v: 200 },
    { t: 180, p: 55, o: 51, h: 56, l: 51, v: 300 }
  ];
  const candles = ChartCore.buildCandles(pts, 60, 10);
  assert.equal(candles.length, 3);
  assert.equal(candles[0].o, 49);
  assert.equal(candles[0].c, 52);
  assert.equal(candles[0].h, 53);
  assert.equal(candles[0].l, 49); // clamped from 0.5 to min(body)
  assert.equal(candles[0].v, 150);

  const downsampled = ChartCore.buildCandles(pts, 60, 2);
  assert.equal(downsampled.length, 2);
  assert.equal(downsampled[0].o, 49);
  assert.equal(downsampled[1].c, 55);
});

test("ChartCore.lastIndexAtOrBefore finds exact and bounding indices", () => {
  const arr = [10, 20, 30, 40];
  assert.equal(ChartCore.lastIndexAtOrBefore(arr, 5), -1);
  assert.equal(ChartCore.lastIndexAtOrBefore(arr, 10), 0);
  assert.equal(ChartCore.lastIndexAtOrBefore(arr, 25), 1);
  assert.equal(ChartCore.lastIndexAtOrBefore(arr, 40), 3);
  assert.equal(ChartCore.lastIndexAtOrBefore(arr, 99), 3);
});

test("ChartCore.sanitizeOneDayPoints removes 0.x outliers and sorts points", () => {
  const points = [
    { t: 1004, p: 50.4 },
    { t: 1001, p: 50.1 },
    { t: 1002, p: 0.25 }, // corrupted tick
    { t: 1003, p: 50.3 },
    { t: 1005, p: 50.5 },
    { t: 1006, p: 50.6 }
  ];
  const { points: clean } = ChartCore.sanitizeOneDayPoints(points, {});
  assert.equal(clean.length, 5);
  assert.deepEqual(clean.map(pt => pt.t), [1001, 1003, 1004, 1005, 1006]);
});

test("decodePricingData decodes Yahoo PricingData protobuf payload", () => {
  const symbolBytes = Buffer.from("AAPL", "utf8");
  const priceBuf = Buffer.alloc(4);
  priceBuf.writeFloatLE(225.5, 0);

  const payload = Buffer.concat([
    Buffer.from([...encodeVarint((1 << 3) | 2), ...encodeVarint(symbolBytes.length)]),
    symbolBytes,
    Buffer.from(encodeVarint((2 << 3) | 5)),
    priceBuf,
    Buffer.from([...encodeVarint((3 << 3) | 0), ...encodeVarint(encodeZigzag(1700000000))]),
    Buffer.from([...encodeVarint((7 << 3) | 0), ...encodeVarint(1)]),
    Buffer.from([...encodeVarint((9 << 3) | 0), ...encodeVarint(encodeZigzag(123456))])
  ]);

  const decoded = decodePricingData(payload.toString("base64"));
  assert.equal(decoded.id, "AAPL");
  assert.ok(Math.abs(decoded.price - 225.5) < 1e-4);
  assert.equal(decoded.time, 1700000000);
  assert.equal(decoded.market_hours, 1);
  assert.equal(decoded.day_volume, 123456);
});

test("decodePricingData throws on truncated protobuf input", () => {
  const truncated = Buffer.from([(1 << 3) | 2, 10, 65, 66]).toString("base64");
  assert.throws(() => decodePricingData(truncated), /Truncated protobuf field/);
});
