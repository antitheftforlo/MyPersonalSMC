import { and, desc, eq } from "drizzle-orm";
import { db, scannerSettingsTable, scannerSignalsTable } from "@workspace/db";
import sharp from "sharp";
import { logger } from "./logger";

const BYBIT_BASE_URL = "https://api.bybit.com";
const SCAN_LIMIT = 40;
const WORKER_COUNT = 5;
const SWING_RADIUS = 2;

type Direction = "bullish" | "bearish";
type Timeframe = "5" | "15" | "30" | "60" | "240";

type ScannerConfig = {
  id: number;
  chatId: string | null;
  timeframe: string;
  minTurnover24h: number;
  minPriceChangePct: number;
  lookbackBars: number;
  scanIntervalSeconds: number;
  enabled: boolean;
  updatedAt: Date;
};

type Candle = {
  start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
type BosEvent = { direction: Direction; time: number };
type BybitTicker = {
  symbol: string;
  lastPrice: string;
  price24hPcnt: string;
  turnover24h: string;
};

type RuntimeStatus = {
  running: boolean;
  scanning: boolean;
  lastScanAt: string | null;
  lastError: string | null;
  latestSignalCount: number;
};

let scanTimer: NodeJS.Timeout | undefined;
let runtime: RuntimeStatus = {
  running: false,
  scanning: false,
  lastScanAt: null,
  lastError: null,
  latestSignalCount: 0,
};

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) {
    const body = await response.text();
    if (
      response.status === 403 &&
      /block access from your country/i.test(body)
    ) {
      throw new Error(
        "Bybit blocks live market-data requests from this server's region. Scanning cannot run from this deployment location.",
      );
    }
    throw new Error(`Remote service returned HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

async function ensureSettings(): Promise<ScannerConfig> {
  await db
    .insert(scannerSettingsTable)
    .values({ id: 1 })
    .onConflictDoNothing({ target: scannerSettingsTable.id });
  const [settings] = await db
    .select()
    .from(scannerSettingsTable)
    .where(eq(scannerSettingsTable.id, 1))
    .limit(1);
  if (!settings) {
    throw new Error("Scanner settings could not be initialized");
  }
  return settings;
}

export async function getScannerConfig() {
  const settings = await ensureSettings();
  return {
    chatId: settings.chatId,
    timeframe: settings.timeframe,
    minTurnover24h: settings.minTurnover24h,
    minPriceChangePct: settings.minPriceChangePct,
    lookbackBars: settings.lookbackBars,
    scanIntervalSeconds: settings.scanIntervalSeconds,
    enabled: settings.enabled,
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  };
}

export async function updateScannerConfig(input: {
  chatId: string | null;
  timeframe: Timeframe;
  minTurnover24h: number;
  minPriceChangePct: number;
  lookbackBars: number;
  scanIntervalSeconds: number;
}) {
  await ensureSettings();
  const [updated] = await db
    .update(scannerSettingsTable)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(scannerSettingsTable.id, 1))
    .returning();

  if (updated.enabled) {
    scheduleScanner(updated.scanIntervalSeconds);
  }

  return getScannerConfig();
}

function statusFor(intervalSeconds: number) {
  const nextScanAt =
    runtime.running && runtime.lastScanAt
      ? new Date(
          new Date(runtime.lastScanAt).getTime() + intervalSeconds * 1000,
        ).toISOString()
      : null;
  return { ...runtime, nextScanAt };
}

export async function getScannerStatus() {
  const config = await ensureSettings();
  return statusFor(config.scanIntervalSeconds);
}

export async function listSignals(limit: number) {
  return db
    .select()
    .from(scannerSignalsTable)
    .orderBy(desc(scannerSignalsTable.createdAt))
    .limit(limit);
}

function decodeBybitResult<T>(value: unknown): T {
  if (!value || typeof value !== "object") {
    throw new Error("Bybit returned an invalid response");
  }
  const result = value as { retCode?: number; retMsg?: string; result?: T };
  if (result.retCode !== 0 || result.result === undefined) {
    throw new Error(result.retMsg || "Bybit rejected the market data request");
  }
  return result.result;
}

function detectBreaks(candles: Candle[], lookbackBars: number): BosEvent[] {
  const events: BosEvent[] = [];
  const highs: { price: number; broken: boolean }[] = [];
  const lows: { price: number; broken: boolean }[] = [];
  const minimumTime = candles[Math.max(0, candles.length - lookbackBars)]?.start ?? 0;

  for (let index = 0; index < candles.length; index += 1) {
    const pivotIndex = index - SWING_RADIUS;
    if (
      pivotIndex >= SWING_RADIUS &&
      pivotIndex + SWING_RADIUS < candles.length
    ) {
      const pivot = candles[pivotIndex];
      const neighbors = candles.slice(
        pivotIndex - SWING_RADIUS,
        pivotIndex + SWING_RADIUS + 1,
      );
      const isHigh = neighbors.every((candle) => pivot.high >= candle.high);
      const isLow = neighbors.every((candle) => pivot.low <= candle.low);
      if (isHigh) highs.push({ price: pivot.high, broken: false });
      if (isLow) lows.push({ price: pivot.low, broken: false });
    }

    if (index === 0) continue;
    const previous = candles[index - 1];
    const current = candles[index];
    const bullishBreak = highs.some(
      (level) =>
        !level.broken &&
        previous.close <= level.price &&
        current.close > level.price,
    );
    const bearishBreak = lows.some(
      (level) =>
        !level.broken &&
        previous.close >= level.price &&
        current.close < level.price,
    );

    if (bullishBreak) {
      for (const level of highs) {
        if (!level.broken && previous.close <= level.price && current.close > level.price) {
          level.broken = true;
        }
      }
      if (current.start >= minimumTime) {
        events.push({ direction: "bullish", time: current.start });
      }
    }
    if (bearishBreak) {
      for (const level of lows) {
        if (!level.broken && previous.close >= level.price && current.close < level.price) {
          level.broken = true;
        }
      }
      if (current.start >= minimumTime) {
        events.push({ direction: "bearish", time: current.start });
      }
    }
  }
  return events;
}

async function fetchCandidate(
  ticker: BybitTicker,
  config: ScannerConfig,
) {
  const url = new URL(`${BYBIT_BASE_URL}/v5/market/kline`);
  url.searchParams.set("category", "linear");
  url.searchParams.set("symbol", ticker.symbol);
  url.searchParams.set("interval", config.timeframe);
  url.searchParams.set(
    "limit",
    String(Math.min(200, config.lookbackBars + 12)),
  );

  const payload = await fetchJson<unknown>(url.toString());
  const result = decodeBybitResult<{ list?: string[][] }>(payload);
  const rawCandles = result.list ?? [];
  // Bybit returns the active candle first. Exclude it and restore chronological order.
  const candles: Candle[] = rawCandles
    .slice(1)
    .reverse()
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
    );
  if (candles.length < SWING_RADIUS * 2 + 6) return null;

  const changePct = Number(ticker.price24hPcnt) * 100;
  const turnover = Number(ticker.turnover24h);
  const price = Number(ticker.lastPrice);
  const breaks = detectBreaks(candles, config.lookbackBars);
  const bullish = breaks.filter((event) => event.direction === "bullish");
  const bearish = breaks.filter((event) => event.direction === "bearish");
  const direction: Direction | null =
    bullish.length >= 2 && changePct >= config.minPriceChangePct
      ? "bullish"
      : bearish.length >= 2 && changePct <= -config.minPriceChangePct
        ? "bearish"
        : null;
  if (!direction) return null;

  const matching = direction === "bullish" ? bullish : bearish;
  return {
    symbol: ticker.symbol,
    direction,
    timeframe: config.timeframe,
    bosCount: matching.length,
    price,
    priceChangePct: changePct,
    turnover24h: turnover,
    lastBosAt: new Date(matching[matching.length - 1].time),
    candles: candles.slice(-120),
  };
}

async function fetchTelegramUpdates(token: string) {
  const response = await fetchJson<{
    ok: boolean;
    result?: { message?: { chat?: { id?: number | string } } }[];
    description?: string;
  }>(`https://api.telegram.org/bot${token}/getUpdates?limit=100&timeout=0`);
  if (!response.ok) {
    throw new Error(response.description || "Telegram could not return updates");
  }
  return response.result ?? [];
}

async function sendTelegramMessage(chatId: string, text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram bot token is not configured");
  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(12_000),
    },
  );
  const payload = (await response.json()) as {
    ok: boolean;
    description?: string;
  };
  if (!response.ok || !payload.ok) {
    throw new Error(payload.description || "Telegram could not send the message");
  }
}

export async function testTelegram() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    return { sent: false, message: "Add TELEGRAM_BOT_TOKEN in project Secrets first." };
  }

  let settings = await ensureSettings();
  if (!settings.chatId) {
    const updates = await fetchTelegramUpdates(token);
    const latestChatId = [...updates]
      .reverse()
      .map((update) => update.message?.chat?.id)
      .find((id) => id !== undefined);
    if (latestChatId === undefined) {
      return {
        sent: false,
        message: "Open your bot in Telegram and send /start, then try the test again.",
      };
    }
    const [updated] = await db
      .update(scannerSettingsTable)
      .set({ chatId: String(latestChatId), updatedAt: new Date() })
      .where(eq(scannerSettingsTable.id, 1))
      .returning();
    settings = updated ?? settings;
  }

  await sendTelegramMessage(
    settings.chatId!,
    "Bybit SMC Scanner is connected. Alerts are enabled only when you start scanning.",
  );
  return { sent: true, message: "Test message sent to your Telegram chat." };
}

function formatAlert(signal: {
  symbol: string;
  direction: Direction;
  timeframe: string;
  bosCount: number;
  price: number;
  priceChangePct: number;
  turnover24h: number;
}) {
  const side = signal.direction === "bullish" ? "Bullish" : "Bearish";
  const bybitUrl = `https://www.bybit.com/trade/usdt/${encodeURIComponent(signal.symbol)}`;
  const tradingViewUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(`BYBIT:${signal.symbol}.P`)}`;
  return [
    `${side} SMC setup: ${signal.symbol}.P`,
    `Confirmed BOS: ${signal.bosCount} on ${signal.timeframe}m`,
    `24h move: ${signal.priceChangePct.toFixed(2)}%`,
    `Price: ${signal.price}`,
    `24h turnover: $${Math.round(signal.turnover24h).toLocaleString("en-US")}`,
    `Bybit USDT perpetual: ${bybitUrl}`,
    `TradingView chart: ${tradingViewUrl}`,
  ].join("\n");
}

function renderChartSvg(
  signal: {
    symbol: string;
    direction: Direction;
    timeframe: string;
    price: number;
    priceChangePct: number;
  },
  candles: Candle[],
) {
  const width = 1920;
  const height = 1080;
  const plotLeft = 100;
  const plotRight = 1740;
  const plotTop = 170;
  const plotBottom = 820;
  const volumeTop = 860;
  const volumeBottom = 990;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const lowest = Math.min(...candles.map((candle) => candle.low));
  const highest = Math.max(...candles.map((candle) => candle.high));
  const padding = Math.max((highest - lowest) * 0.08, highest * 0.0005);
  const minPrice = lowest - padding;
  const maxPrice = highest + padding;
  const maxVolume = Math.max(1, ...candles.map((candle) => candle.volume));
  const y = (value: number) =>
    plotTop + ((maxPrice - value) / (maxPrice - minPrice)) * plotHeight;
  const slot = plotWidth / candles.length;
  const bodyWidth = Math.max(4, Math.min(12, slot * 0.58));
  const down = "#111318";
  const up = "#16a34a";
  const grid = Array.from({ length: 7 }, (_, index) => {
    const lineY = plotTop + (plotHeight * index) / 6;
    const value = maxPrice - ((maxPrice - minPrice) * index) / 6;
    return `<line x1="${plotLeft}" y1="${lineY}" x2="${plotRight}" y2="${lineY}" stroke="#e6e8eb" stroke-width="1"/><text x="1760" y="${lineY + 5}" fill="#6b7280" font-size="17" font-family="Arial, sans-serif">${value.toPrecision(6)}</text>`;
  }).join("");
  const verticalGrid = Array.from({ length: 9 }, (_, index) => {
    const lineX = plotLeft + (plotWidth * index) / 8;
    return `<line x1="${lineX}" y1="${plotTop}" x2="${lineX}" y2="${volumeBottom}" stroke="#f0f1f3" stroke-width="1"/>`;
  }).join("");
  const candleMarks = candles.map((candle, index) => {
    const center = plotLeft + slot * (index + 0.5);
    const color = candle.close >= candle.open ? up : down;
    const bodyTop = Math.min(y(candle.open), y(candle.close));
    const bodyHeight = Math.max(2, Math.abs(y(candle.open) - y(candle.close)));
    const volumeHeight =
      ((volumeBottom - volumeTop) * candle.volume) / maxVolume;
    return `<line x1="${center}" y1="${y(candle.high)}" x2="${center}" y2="${y(candle.low)}" stroke="${color}" stroke-width="2"/><rect x="${center - bodyWidth / 2}" y="${bodyTop}" width="${bodyWidth}" height="${bodyHeight}" fill="${color}"/><rect x="${center - bodyWidth / 2}" y="${volumeBottom - volumeHeight}" width="${bodyWidth}" height="${volumeHeight}" fill="${color}" opacity="0.28"/>`;
  }).join("");
  const latest = candles[candles.length - 1];
  const lastPriceY = y(latest.close);
  const symbol = `${signal.symbol}.P`;
  const directionColor = signal.direction === "bullish" ? up : down;
  const tvUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(`BYBIT:${symbol}`)}`;
  const formattedTime = new Date(latest.start).toISOString().replace("T", " ").slice(0, 16);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#fbfbfc"/>
    <rect x="0" y="0" width="${width}" height="112" fill="#ffffff"/>
    <text x="100" y="48" fill="#12151a" font-size="31" font-weight="700" font-family="Arial, sans-serif">${symbol}</text>
    <text x="100" y="83" fill="#5f6670" font-size="17" font-family="Arial, sans-serif">BYBIT · USDT PERPETUAL · ${signal.timeframe}m · 1D MARKET MOVE ${signal.priceChangePct >= 0 ? "+" : ""}${signal.priceChangePct.toFixed(2)}%</text>
    <rect x="1530" y="28" width="290" height="54" rx="10" fill="#f0f2f4"/>
    <text x="1675" y="62" fill="${directionColor}" text-anchor="middle" font-size="18" font-weight="700" font-family="Arial, sans-serif">${signal.direction.toUpperCase()} · 2+ CONFIRMED BOS</text>
    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="#ffffff"/>
    <rect x="${plotLeft}" y="${volumeTop}" width="${plotWidth}" height="${volumeBottom - volumeTop}" fill="#ffffff"/>
    ${grid}${verticalGrid}${candleMarks}
    <line x1="${plotLeft}" y1="${lastPriceY}" x2="${plotRight}" y2="${lastPriceY}" stroke="${up}" stroke-width="1.5" stroke-dasharray="7 6"/>
    <rect x="1750" y="${lastPriceY - 16}" width="118" height="32" rx="5" fill="${up}"/>
    <text x="1809" y="${lastPriceY + 6}" fill="#ffffff" text-anchor="middle" font-size="15" font-weight="700" font-family="Arial, sans-serif">${signal.price}</text>
    <text x="${plotLeft}" y="1030" fill="#777e87" font-size="15" font-family="Arial, sans-serif">${formattedTime} UTC · Data: Bybit</text>
    <a href="${tvUrl}"><text x="1760" y="1030" fill="#1673e6" font-size="15" font-family="Arial, sans-serif">Open on TradingView</text></a>
    <text x="${plotLeft}" y="138" fill="#777e87" font-size="14" font-family="Arial, sans-serif">Up candles: green · Down candles: black · Confirmed structure breaks: ${signal.direction}</text>
  </svg>`;
}

async function sendTelegramChart(
  chatId: string,
  signal: {
    symbol: string;
    direction: Direction;
    timeframe: string;
    bosCount: number;
    price: number;
    priceChangePct: number;
    turnover24h: number;
    candles: Candle[];
  },
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram bot token is not configured");
  const image = await sharp(Buffer.from(renderChartSvg(signal, signal.candles)))
    .png()
    .toBuffer();
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("caption", formatAlert(signal));
  form.append(
    "photo",
    new Blob([image], { type: "image/png" }),
    `${signal.symbol}-perpetual-bos.png`,
  );
  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendPhoto`,
    {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(20_000),
    },
  );
  const payload = (await response.json()) as {
    ok: boolean;
    description?: string;
  };
  if (!response.ok || !payload.ok) {
    throw new Error(payload.description || "Telegram could not send the chart");
  }
}

export async function runScan() {
  if (runtime.scanning) {
    throw new Error("A scan is already in progress");
  }
  runtime.scanning = true;
  runtime.lastError = null;
  try {
    const config = await ensureSettings();
    const tickerUrl = `${BYBIT_BASE_URL}/v5/market/tickers?category=linear`;
    const tickerPayload = await fetchJson<unknown>(tickerUrl);
    const tickerResult = decodeBybitResult<{ list?: BybitTicker[] }>(tickerPayload);
    const instrumentUrl = new URL(`${BYBIT_BASE_URL}/v5/market/instruments-info`);
    instrumentUrl.searchParams.set("category", "linear");
    instrumentUrl.searchParams.set("limit", "1000");
    const instrumentPayload = await fetchJson<unknown>(instrumentUrl.toString());
    const instrumentResult = decodeBybitResult<{
      list?: {
        symbol: string;
        contractType: string;
        quoteCoin: string;
        status: string;
      }[];
    }>(instrumentPayload);
    const perpetualSymbols = new Set(
      (instrumentResult.list ?? [])
        .filter(
          (instrument) =>
            instrument.contractType === "LinearPerpetual" &&
            instrument.quoteCoin === "USDT" &&
            instrument.status === "Trading",
        )
        .map((instrument) => instrument.symbol),
    );
    const tickers = (tickerResult.list ?? [])
      .map((ticker) => ({
        ticker,
        turnover: Number(ticker.turnover24h),
        change: Number(ticker.price24hPcnt) * 100,
      }))
      .filter(
        ({ ticker, turnover, change }) =>
          perpetualSymbols.has(ticker.symbol) &&
          Number.isFinite(turnover) &&
          Number.isFinite(change) &&
          turnover >= config.minTurnover24h &&
          Math.abs(change) >= config.minPriceChangePct,
      )
      .sort(
        (a, b) =>
          Math.abs(b.change) * Math.log10(Math.max(10, b.turnover)) -
          Math.abs(a.change) * Math.log10(Math.max(10, a.turnover)),
      )
      .slice(0, SCAN_LIMIT)
      .map(({ ticker }) => ticker);

    const queue = [...tickers];
    const candidates: NonNullable<Awaited<ReturnType<typeof fetchCandidate>>>[] = [];
    const worker = async () => {
      while (queue.length > 0) {
        const ticker = queue.shift();
        if (!ticker) continue;
        try {
          const candidate = await fetchCandidate(ticker, config);
          if (candidate) candidates.push(candidate);
        } catch (error) {
          logger.warn(
            { symbol: ticker.symbol, error: String(error) },
            "Could not fetch Bybit candles",
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(WORKER_COUNT, queue.length) }, worker),
    );
    candidates.sort((a, b) => b.bosCount - a.bosCount || Math.abs(b.priceChangePct) - Math.abs(a.priceChangePct));

    const insertedSignals = [];
    for (const candidate of candidates) {
      const { candles, ...signalValues } = candidate;
      const [inserted] = await db
        .insert(scannerSignalsTable)
        .values(signalValues)
        .onConflictDoNothing()
        .returning();
      if (!inserted) continue;

      let saved = inserted;
      if (config.chatId && process.env.TELEGRAM_BOT_TOKEN) {
        try {
          await sendTelegramChart(
            config.chatId,
            { ...signalValues, candles },
          );
          const [updated] = await db
            .update(scannerSignalsTable)
            .set({ alertSent: true })
            .where(eq(scannerSignalsTable.id, inserted.id))
            .returning();
          saved = updated ?? inserted;
        } catch (error) {
          logger.error(
            { symbol: candidate.symbol, error: String(error) },
            "Telegram alert could not be sent",
          );
        }
      }
      insertedSignals.push(saved);
    }

    runtime.lastScanAt = new Date().toISOString();
    runtime.latestSignalCount = candidates.length;
    return {
      scannedMarkets: tickers.length,
      candidates: candidates.length,
      newSignals: insertedSignals.length,
      signals: insertedSignals,
      completedAt: runtime.lastScanAt,
    };
  } catch (error) {
    runtime.lastError = error instanceof Error ? error.message : "Scan failed";
    if (
      runtime.lastError.includes(
        "blocks live market-data requests from this server's region",
      )
    ) {
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = undefined;
      runtime.running = false;
      try {
        await db
          .update(scannerSettingsTable)
          .set({ enabled: false, updatedAt: new Date() })
          .where(eq(scannerSettingsTable.id, 1));
      } catch (stateError) {
        logger.error(
          { error: String(stateError) },
          "Could not pause scanner after a regional market-data block",
        );
      }
    }
    throw error;
  } finally {
    runtime.scanning = false;
  }
}

function scheduleScanner(intervalSeconds: number) {
  if (scanTimer) clearInterval(scanTimer);
  runtime.running = true;
  scanTimer = setInterval(() => {
    void runScan().catch((error: unknown) => {
      logger.error({ error: String(error) }, "Scheduled Bybit scan failed");
    });
  }, intervalSeconds * 1000);
  scanTimer.unref();
}

export async function startScanner() {
  const config = await ensureSettings();
  await db
    .update(scannerSettingsTable)
    .set({ enabled: true, updatedAt: new Date() })
    .where(eq(scannerSettingsTable.id, 1));
  scheduleScanner(config.scanIntervalSeconds);
  void runScan().catch((error: unknown) => {
    logger.error({ error: String(error) }, "Initial Bybit scan failed");
  });
  return statusFor(config.scanIntervalSeconds);
}

export async function stopScanner() {
  if (scanTimer) clearInterval(scanTimer);
  scanTimer = undefined;
  runtime.running = false;
  const config = await ensureSettings();
  await db
    .update(scannerSettingsTable)
    .set({ enabled: false, updatedAt: new Date() })
    .where(eq(scannerSettingsTable.id, 1));
  return statusFor(config.scanIntervalSeconds);
}

export async function restoreScanner() {
  const config = await ensureSettings();
  if (config.enabled) scheduleScanner(config.scanIntervalSeconds);
}

export async function validateChatId(chatId: string) {
  const config = await ensureSettings();
  return Boolean(config.chatId && config.chatId === chatId);
}

export async function getSignalById(id: number) {
  const [signal] = await db
    .select()
    .from(scannerSignalsTable)
    .where(and(eq(scannerSignalsTable.id, id)))
    .limit(1);
  return signal;
}
