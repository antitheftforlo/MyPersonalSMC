import assert from "node:assert/strict";
import test from "node:test";
import { analyzeMarketStructure } from "./market-structure.ts";

function makeCandles(closes) {
  return closes.map((close, index) => ({
    start: index * 60_000,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
  }));
}

const bullishContinuation = [
  7, 8, 9, 10, 9, 8, 6, 7, 9, 12, 11, 10, 9, 10, 11, 13, 12, 10, 9, 10, 12,
  14, 13, 12, 11, 12, 14.5, 13.5, 12.5, 12, 13, 15, 16, 15, 14, 13.5, 14.5,
  16.5,
];

test("counts two bullish continuation BOS after HH/HL structure and a higher-low pullback", () => {
  const result = analyzeMarketStructure(
    makeCandles(bullishContinuation),
    bullishContinuation.length,
  );

  assert.equal(result.trend, "bullish");
  assert.deepEqual(
    result.events.map((event) => event.direction),
    ["bullish", "bullish"],
  );
});

test("does not count a wick-only break", () => {
  const closes = [
    7, 8, 9, 10, 9, 8, 6, 7, 9, 12, 11, 10, 9, 10, 11, 12, 11, 10, 9, 10, 11,
  ];
  const candles = makeCandles(closes);
  candles[candles.length - 1].high = 13;

  const result = analyzeMarketStructure(candles, candles.length);

  assert.equal(result.trend, "bullish");
  assert.equal(result.events.length, 0);
});

test("clears prior continuation BOS when price closes through protected structure", () => {
  const closes = [...bullishContinuation.slice(0, 22), 12, 10, 8.5];
  const result = analyzeMarketStructure(makeCandles(closes), closes.length);

  assert.equal(result.trend, null);
  assert.equal(result.events.length, 0);
});

test("mirrors the structure rules for bearish continuation BOS", () => {
  const closes = bullishContinuation.map((close) => 22 - close);
  const result = analyzeMarketStructure(makeCandles(closes), closes.length);

  assert.equal(result.trend, "bearish");
  assert.ok(result.events.length >= 2);
  assert.ok(result.events.every((event) => event.direction === "bearish"));
});
