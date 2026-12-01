export type BybitCandle = {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type BybitPage<T> = {
  list?: T[];
  nextPageCursor?: string;
};

export async function fetchAllBybitPages<T>(
  fetchPage: (cursor?: string) => Promise<BybitPage<T>>,
): Promise<T[]> {
  const items: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  while (true) {
    const page = await fetchPage(cursor);
    items.push(...(page.list ?? []));
    const nextCursor = page.nextPageCursor?.trim();
    if (!nextCursor) return items;
    if (nextCursor === cursor || seenCursors.has(nextCursor)) {
      throw new Error("Bybit repeated an instruments pagination cursor");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
}

export function bybitResponseTime(payload: unknown): number {
  if (!payload || typeof payload !== "object") {
    throw new Error("Bybit returned an invalid response");
  }
  const timestamp = Number((payload as { time?: unknown }).time);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    throw new Error("Bybit response is missing a valid server timestamp");
  }
  return timestamp;
}

export function parseBybitKlines(
  rows: string[][],
  intervalMinutes: string,
  serverTime: number,
): { chartCandles: BybitCandle[]; closedCandles: BybitCandle[] } {
  const interval = Number(intervalMinutes);
  if (!Number.isFinite(interval) || interval <= 0) {
    throw new Error(`Invalid Bybit candle interval: "${intervalMinutes}"`);
  }

  const intervalMs = interval * 60_000;
  const chartCandles = rows
    .filter((row) => row.length >= 6)
    .map((row) => ({
      start: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }))
    .filter(
      (candle) =>
        Number.isFinite(candle.start) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close) &&
        Number.isFinite(candle.volume),
    )
    .sort((left, right) => left.start - right.start);

  return {
    chartCandles,
    closedCandles: chartCandles.filter(
      (candle) => candle.start + intervalMs <= serverTime,
    ),
  };
}
