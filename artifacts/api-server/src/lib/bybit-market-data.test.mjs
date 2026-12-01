import assert from "node:assert/strict";
import test from "node:test";
import {
  bybitResponseTime,
  fetchAllBybitPages,
  parseBybitKlines,
} from "./bybit-market-data.ts";

test("keeps the active candle for charts but excludes it from structure analysis", () => {
  const rows = [
    ["120000", "12", "14", "11", "13.5", "50"],
    ["60000", "11", "13", "10", "12", "40"],
    ["0", "10", "12", "9", "11", "30"],
  ];

  const parsed = parseBybitKlines(rows, "1", 125_000);

  assert.deepEqual(
    parsed.chartCandles.map((candle) => candle.start),
    [0, 60_000, 120_000],
  );
  assert.deepEqual(
    parsed.closedCandles.map((candle) => candle.start),
    [0, 60_000],
  );
  assert.equal(parsed.chartCandles.at(-1)?.close, 13.5);
});

test("requires Bybit's server timestamp for candle-close decisions", () => {
  assert.equal(bybitResponseTime({ time: 123_456 }), 123_456);
  assert.throws(
    () => bybitResponseTime({ result: {} }),
    /missing a valid server timestamp/,
  );
});

test("follows every Bybit pagination cursor and combines all pages", async () => {
  const requestedCursors = [];
  const pages = {
    first: { list: ["A", "B"], nextPageCursor: "second" },
    second: { list: ["C"], nextPageCursor: "third" },
    third: { list: ["D"] },
  };

  const items = await fetchAllBybitPages(async (cursor) => {
    requestedCursors.push(cursor ?? "first");
    return pages[cursor ?? "first"];
  });

  assert.deepEqual(items, ["A", "B", "C", "D"]);
  assert.deepEqual(requestedCursors, ["first", "second", "third"]);
});

test("fails explicitly if Bybit repeats an instruments cursor", async () => {
  await assert.rejects(
    fetchAllBybitPages(async () => ({
      list: [],
      nextPageCursor: "repeated",
    })),
    /repeated an instruments pagination cursor/,
  );
});
