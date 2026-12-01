export type MarketCandle = {
  start: number;
  high: number;
  low: number;
  close: number;
};

export type StructureDirection = "bullish" | "bearish";
export type BosEvent = {
  direction: StructureDirection;
  time: number;
  level: number;
};

type Swing = {
  index: number;
  price: number;
  brokenAt: number | null;
};

type MarketStructure = {
  trend: StructureDirection | null;
  events: BosEvent[];
};

const SWING_RADIUS = 2;

function inferTrend(
  highs: Swing[],
  lows: Swing[],
): StructureDirection | null {
  if (highs.length < 2 || lows.length < 2) return null;

  const [previousHigh, latestHigh] = highs.slice(-2);
  const [previousLow, latestLow] = lows.slice(-2);

  if (
    latestHigh.price > previousHigh.price &&
    latestLow.price > previousLow.price
  ) {
    return "bullish";
  }
  if (
    latestHigh.price < previousHigh.price &&
    latestLow.price < previousLow.price
  ) {
    return "bearish";
  }
  return null;
}

function hasFreshStructure(
  swings: Swing[],
  afterIndex: number | null,
): boolean {
  if (afterIndex === null) return swings.length >= 2;
  const latestTwo = swings.slice(-2);
  return latestTwo.length === 2 && latestTwo.every((swing) => swing.index > afterIndex);
}

/**
 * Finds continuation BOS events from closed candles.
 *
 * A direction is established only after two higher highs and higher lows,
 * or two lower highs and lower lows. After a BOS, another one is counted only
 * after a confirming higher-low/lower-high pullback and a new swing to break.
 */
export function analyzeMarketStructure(
  candles: MarketCandle[],
  lookbackBars: number,
): MarketStructure {
  const highs: Swing[] = [];
  const lows: Swing[] = [];
  const events: BosEvent[] = [];
  const minimumIndex = Math.max(0, candles.length - lookbackBars);

  let trend: StructureDirection | null = null;
  let neutralAfterIndex: number | null = null;
  let protectedLow: Swing | null = null;
  let protectedHigh: Swing | null = null;
  let lastBosIndex = -1;
  let lastBosLevel: number | null = null;
  let protectedSwingAtLastBos: number | null = null;
  let pullback: Swing | null = null;
  let nextTarget: Swing | null = null;

  for (let index = 0; index < candles.length; index += 1) {
    const pivotIndex = index - SWING_RADIUS;
    let newHigh: Swing | null = null;
    let newLow: Swing | null = null;

    if (
      pivotIndex >= SWING_RADIUS &&
      pivotIndex + SWING_RADIUS < candles.length
    ) {
      const pivot = candles[pivotIndex];
      const neighbors = candles.slice(
        pivotIndex - SWING_RADIUS,
        pivotIndex + SWING_RADIUS + 1,
      );
      if (neighbors.every((candle) => pivot.high >= candle.high)) {
        newHigh = { index: pivotIndex, price: pivot.high, brokenAt: null };
        highs.push(newHigh);
      }
      if (neighbors.every((candle) => pivot.low <= candle.low)) {
        newLow = { index: pivotIndex, price: pivot.low, brokenAt: null };
        lows.push(newLow);
      }
    }

    if (index === 0) continue;
    const previous = candles[index - 1];
    const current = candles[index];
    let establishedThisBar = false;

    if (trend === null) {
      const hasFreshSwings =
        hasFreshStructure(highs, neutralAfterIndex) &&
        hasFreshStructure(lows, neutralAfterIndex);
      if (hasFreshSwings) {
        const inferred = inferTrend(highs, lows);
        if (inferred) {
          trend = inferred;
          protectedLow = lows.at(-1) ?? null;
          protectedHigh = highs.at(-1) ?? null;
          lastBosIndex = -1;
          lastBosLevel = null;
          protectedSwingAtLastBos = null;
          pullback = null;
          nextTarget = null;
          establishedThisBar = true;
        }
      }
    }

    if (trend === "bullish" && newLow) {
      const priorLow = lows.at(-2);
      if (priorLow && newLow.price > priorLow.price) {
        protectedLow = newLow;
      }
      if (
        lastBosIndex >= 0 &&
        newLow.index > lastBosIndex &&
        protectedSwingAtLastBos !== null &&
        newLow.price > protectedSwingAtLastBos
      ) {
        pullback = newLow;
      }
    } else if (trend === "bearish" && newHigh) {
      const priorHigh = highs.at(-2);
      if (priorHigh && newHigh.price < priorHigh.price) {
        protectedHigh = newHigh;
      }
      if (
        lastBosIndex >= 0 &&
        newHigh.index > lastBosIndex &&
        protectedSwingAtLastBos !== null &&
        newHigh.price < protectedSwingAtLastBos
      ) {
        pullback = newHigh;
      }
    }

    if (
      trend === "bullish" &&
      protectedLow &&
      current.close < protectedLow.price
    ) {
      trend = null;
      neutralAfterIndex = index;
      protectedLow = null;
      protectedHigh = null;
      lastBosIndex = -1;
      lastBosLevel = null;
      protectedSwingAtLastBos = null;
      pullback = null;
      nextTarget = null;
      events.length = 0;
    } else if (
      trend === "bearish" &&
      protectedHigh &&
      current.close > protectedHigh.price
    ) {
      trend = null;
      neutralAfterIndex = index;
      protectedLow = null;
      protectedHigh = null;
      lastBosIndex = -1;
      lastBosLevel = null;
      protectedSwingAtLastBos = null;
      pullback = null;
      nextTarget = null;
      events.length = 0;
    } else if (trend && !establishedThisBar) {
      if (trend === "bullish" && pullback && newHigh) {
        if (
          newHigh.index > pullback.index &&
          lastBosLevel !== null &&
          newHigh.price > lastBosLevel &&
          (!nextTarget || newHigh.price > nextTarget.price)
        ) {
          nextTarget = newHigh;
        }
      } else if (trend === "bearish" && pullback && newLow) {
        if (
          newLow.index > pullback.index &&
          lastBosLevel !== null &&
          newLow.price < lastBosLevel &&
          (!nextTarget || newLow.price < nextTarget.price)
        ) {
          nextTarget = newLow;
        }
      }

      const target =
        lastBosIndex < 0
          ? trend === "bullish"
            ? highs.filter((swing) => swing.brokenAt === null).at(-1)
            : lows.filter((swing) => swing.brokenAt === null).at(-1)
          : nextTarget;

      const isBreak =
        target !== undefined &&
        target !== null &&
        (trend === "bullish"
          ? previous.close <= target.price && current.close > target.price
          : previous.close >= target.price && current.close < target.price);

      if (isBreak && target) {
        if (index >= minimumIndex) {
          events.push({
            direction: trend,
            time: current.start,
            level: target.price,
          });
        }
        lastBosIndex = index;
        lastBosLevel = target.price;
        protectedSwingAtLastBos =
          trend === "bullish" ? protectedLow?.price ?? null : protectedHigh?.price ?? null;
        pullback = null;
        nextTarget = null;
      }
    }

    for (const swing of highs) {
      if (
        swing.brokenAt === null &&
        previous.close <= swing.price &&
        current.close > swing.price
      ) {
        swing.brokenAt = index;
      }
    }
    for (const swing of lows) {
      if (
        swing.brokenAt === null &&
        previous.close >= swing.price &&
        current.close < swing.price
      ) {
        swing.brokenAt = index;
      }
    }
  }

  return { trend, events };
}
