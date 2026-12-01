import { logger } from "./logger";
import {
  clearSignalHistory,
  connectTelegramChat,
  getScannerConfig,
  getScannerStatus,
  runScan,
  sendTelegramMessage,
  setAlertsEnabled,
  startScanner,
  stopScanner,
  testTelegram,
  updateScannerConfig,
} from "./scanner-service";

type TelegramChatId = string | number;
type TelegramButton = { text: string; callback_data: string };
type TelegramKeyboard = { inline_keyboard: TelegramButton[][] };
type TelegramMessage = {
  chat: { id: TelegramChatId };
  text?: string;
};
type TelegramCallback = {
  id: string;
  data?: string;
  message?: { chat: { id: TelegramChatId } };
};
type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallback;
};
type TelegramResponse<T> = {
  ok: boolean;
  result?: T;
  description?: string;
};
type ConfigPatch = Partial<{
  timeframe: "5" | "15" | "30" | "60" | "240";
  minPriceChangePct: number;
  minTurnover24h: number;
  lookbackBars: number;
  scanIntervalSeconds: number;
}>;

const TELEGRAM_API = "https://api.telegram.org";
const TIMEFRAMES = ["5", "15", "30", "60", "240"] as const;
let isPolling = false;
let nextUpdateOffset = 0;

async function telegramRequest<T>(
  method: string,
  body?: Record<string, unknown>,
  timeoutMs = 12_000,
): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram bot token is not configured");
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const result = (await response.json()) as TelegramResponse<T>;
  if (!response.ok || !result.ok || result.result === undefined) {
    throw new Error(result.description || `Telegram ${method} failed`);
  }
  return result.result;
}

function mainKeyboard(config: Awaited<ReturnType<typeof getScannerConfig>>): TelegramKeyboard {
  return {
    inline_keyboard: [
      [
        { text: "Start scanning", callback_data: "scanner:start" },
        { text: "Pause", callback_data: "scanner:stop" },
      ],
      [
        { text: "Scan now", callback_data: "scanner:scan" },
        { text: "Status", callback_data: "menu:status" },
      ],
      [
        { text: "Settings", callback_data: "menu:settings" },
        {
          text: config.alertsEnabled ? "Mute alerts" : "Unmute alerts",
          callback_data: config.alertsEnabled ? "alerts:mute" : "alerts:unmute",
        },
      ],
      [{ text: "Test Telegram", callback_data: "telegram:test" }],
      [{ text: "Clear signal history", callback_data: "history:prompt" }],
    ],
  };
}

function settingsKeyboard(): TelegramKeyboard {
  return {
    inline_keyboard: [
      TIMEFRAMES.map((value) => ({
        text: value === "60" ? "1H" : value === "240" ? "4H" : `${value}m`,
        callback_data: `set:timeframe:${value}`,
      })),
      ["1", "3", "5"].map((value) => ({
        text: `${value}% move`,
        callback_data: `set:move:${value}`,
      })),
      ["1000000", "5000000", "10000000"].map((value) => ({
        text: `${Number(value) / 1_000_000}M volume`,
        callback_data: `set:volume:${value}`,
      })),
      ["48", "96", "144"].map((value) => ({
        text: `${value} bars`,
        callback_data: `set:lookback:${value}`,
      })),
      ["60", "300", "900"].map((value) => ({
        text: `${Number(value) / 60}m interval`,
        callback_data: `set:interval:${value}`,
      })),
      [{ text: "Back to controls", callback_data: "menu:home" }],
    ],
  };
}

function timeframeLabel(value: string) {
  if (value === "60") return "1 hour";
  if (value === "240") return "4 hours";
  return `${value} minutes`;
}

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString("en-GB", { timeZone: "UTC" }) + " UTC" : "Not yet";
}

async function statusMessage() {
  const [config, status] = await Promise.all([
    getScannerConfig(),
    getScannerStatus(),
  ]);
  return [
    `Scanner: ${status.running ? "RUNNING" : "PAUSED"}${status.scanning ? " · scanning now" : ""}`,
    `Alerts: ${config.alertsEnabled ? "ON" : "MUTED"}`,
    `Market: active Bybit USDT perpetuals`,
    `Timeframe: ${timeframeLabel(config.timeframe)}`,
    `Minimum 24h move: ${config.minPriceChangePct}%`,
    `Minimum turnover: $${Math.round(config.minTurnover24h).toLocaleString("en-US")}`,
    `Lookback: ${config.lookbackBars} candles`,
    `Scan interval: ${config.scanIntervalSeconds} seconds`,
    `Last scan: ${formatTime(status.lastScanAt)}`,
    status.lastError ? `Last error: ${status.lastError}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function settingsMessage() {
  const config = await getScannerConfig();
  return [
    "Scanner settings",
    `Timeframe: ${timeframeLabel(config.timeframe)}`,
    `Minimum 24h move: ${config.minPriceChangePct}%`,
    `Minimum turnover: $${Math.round(config.minTurnover24h).toLocaleString("en-US")}`,
    `Lookback: ${config.lookbackBars} candles`,
    `Scan interval: ${config.scanIntervalSeconds} seconds`,
    "",
    "Choose a quick value below, or use /set for a custom value.",
  ].join("\n");
}

async function updateSettings(patch: ConfigPatch) {
  const config = await getScannerConfig();
  await updateScannerConfig({
    chatId: config.chatId,
    timeframe: (patch.timeframe ?? config.timeframe) as ConfigPatch["timeframe"] & string,
    minTurnover24h: patch.minTurnover24h ?? config.minTurnover24h,
    minPriceChangePct: patch.minPriceChangePct ?? config.minPriceChangePct,
    lookbackBars: patch.lookbackBars ?? config.lookbackBars,
    scanIntervalSeconds: patch.scanIntervalSeconds ?? config.scanIntervalSeconds,
  });
}

async function sendHome(chatId: string) {
  const config = await getScannerConfig();
  await sendTelegramMessage(
    chatId,
    [
      "Bybit SMC Scanner controls",
      `Scanner ${config.enabled ? "enabled" : "paused"} · Alerts ${config.alertsEnabled ? "on" : "muted"}`,
      "Choose an action below or send /help for commands.",
    ].join("\n"),
    mainKeyboard(config),
  );
}

async function sendSettings(chatId: string) {
  await sendTelegramMessage(
    chatId,
    await settingsMessage(),
    settingsKeyboard(),
  );
}

async function confirmClearSignalHistory(chatId: string) {
  await sendTelegramMessage(
    chatId,
    [
      "Delete all saved scanner signal history?",
      "Scanner settings and your linked Telegram chat will stay unchanged.",
      "A signal that still qualifies may alert again on a later scan.",
    ].join("\n"),
    {
      inline_keyboard: [
        [
          { text: "Yes, clear history", callback_data: "history:clear" },
          { text: "Cancel", callback_data: "history:cancel" },
        ],
      ],
    },
  );
}

async function executeScan(chatId: string) {
  await sendTelegramMessage(chatId, "Starting a Bybit perpetual-market scan…");
  try {
    const result = await runScan();
    await sendTelegramMessage(
      chatId,
      [
        "Scan complete",
        `Active USDT perpetual pairs analyzed: ${result.scannedMarkets}`,
        `Markets meeting trend filters: ${result.candidates}`,
        `New 2+ BOS signals: ${result.newSignals}`,
        `Completed: ${formatTime(result.completedAt)}`,
      ].join("\n"),
      mainKeyboard(await getScannerConfig()),
    );
  } catch (error) {
    await sendTelegramMessage(
      chatId,
      `Scan failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      mainKeyboard(await getScannerConfig()),
    );
  }
}

function commandHelp() {
  return [
    "Commands",
    "/status — scanner state and active filters",
    "/scan — scan Bybit USDT perpetuals now",
    "/startscan — start scheduled scans",
    "/pause — pause scheduled scans",
    "/settings — quick settings buttons",
    "/set timeframe 15 — use 5, 15, 30, 60, or 240",
    "/set move 3 — minimum 24h move percent",
    "/set volume 5000000 — minimum 24h turnover in USDT",
    "/set lookback 96 — candle history, 30–200",
    "/set interval 300 — seconds between scans, 60–3600",
    "/mute and /unmute — control alert delivery",
    "/test — send a Telegram test message",
    "/clearhistory — delete saved signal history",
  ].join("\n");
}

async function setFromCommand(chatId: string, args: string[]) {
  const field = args[0]?.toLowerCase();
  const value = args[1];
  const number = Number(value);
  if (field === "timeframe" && TIMEFRAMES.includes(value as (typeof TIMEFRAMES)[number])) {
    await updateSettings({ timeframe: value as ConfigPatch["timeframe"] });
  } else if (field === "move" && Number.isFinite(number) && number >= 0 && number <= 100) {
    await updateSettings({ minPriceChangePct: number });
  } else if (field === "volume" && Number.isFinite(number) && number >= 0) {
    await updateSettings({ minTurnover24h: number });
  } else if (field === "lookback" && Number.isInteger(number) && number >= 30 && number <= 200) {
    await updateSettings({ lookbackBars: number });
  } else if (field === "interval" && Number.isInteger(number) && number >= 60 && number <= 3600) {
    await updateSettings({ scanIntervalSeconds: number });
  } else {
    await sendTelegramMessage(
      chatId,
      "Invalid setting. Use /help for valid fields and ranges.",
    );
    return;
  }
  await sendTelegramMessage(
    chatId,
    `Updated ${field} to ${value}.`,
    mainKeyboard(await getScannerConfig()),
  );
}

async function handleCommand(chatId: string, text: string) {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  const command = (rawCommand.split("@")[0] || "").toLowerCase();
  const config = await getScannerConfig();

  if (command === "/start") {
    const connected = await connectTelegramChat(chatId);
    if (!connected) {
      await sendTelegramMessage(
        chatId,
        "This scanner is already connected to another Telegram chat.",
      );
      return;
    }
    await sendHome(chatId);
    return;
  }

  if (config.chatId !== chatId) {
    await sendTelegramMessage(
      chatId,
      config.chatId
        ? "This chat is not linked to the scanner. Use the linked Telegram chat to control it."
        : "Send /start to link this chat to the scanner first.",
    );
    return;
  }

  switch (command) {
    case "/help":
      await sendTelegramMessage(chatId, commandHelp(), mainKeyboard(config));
      break;
    case "/menu":
      await sendHome(chatId);
      break;
    case "/status":
      await sendTelegramMessage(chatId, await statusMessage(), mainKeyboard(config));
      break;
    case "/settings":
      await sendSettings(chatId);
      break;
    case "/clearhistory":
      await confirmClearSignalHistory(chatId);
      break;
    case "/scan":
      await executeScan(chatId);
      break;
    case "/startscan":
    case "/resume":
      await startScanner();
      await sendTelegramMessage(chatId, "Scheduled scanning started.", mainKeyboard(await getScannerConfig()));
      break;
    case "/pause":
    case "/stopscan":
      await stopScanner();
      await sendTelegramMessage(chatId, "Scheduled scanning paused.", mainKeyboard(await getScannerConfig()));
      break;
    case "/mute":
      await setAlertsEnabled(false);
      await sendTelegramMessage(chatId, "Signal alerts muted. Scanning can continue.", mainKeyboard(await getScannerConfig()));
      break;
    case "/unmute":
      await setAlertsEnabled(true);
      await sendTelegramMessage(chatId, "Signal alerts enabled.", mainKeyboard(await getScannerConfig()));
      break;
    case "/set":
      await setFromCommand(chatId, args);
      break;
    case "/test": {
      const result = await testTelegram();
      if (!result.sent) {
        await sendTelegramMessage(chatId, result.message, mainKeyboard(await getScannerConfig()));
      }
      break;
    }
    case "/chatid":
      await sendTelegramMessage(chatId, `Linked chat ID: ${chatId}`);
      break;
    default:
      await sendTelegramMessage(chatId, "Unknown command. Send /help to see scanner controls.");
  }
}

async function handleCallback(callback: TelegramCallback) {
  const chatId = callback.message?.chat.id;
  if (chatId === undefined) return;
  const id = String(chatId);
  await telegramRequest("answerCallbackQuery", { callback_query_id: callback.id }).catch(() => undefined);
  const config = await getScannerConfig();
  if (config.chatId !== id) {
    await sendTelegramMessage(id, "This chat is not linked to the scanner.");
    return;
  }

  const [action, key, rawValue] = (callback.data ?? "").split(":");
  if (action === "menu" && key === "home") return sendHome(id);
  if (action === "menu" && key === "status") {
    return sendTelegramMessage(id, await statusMessage(), mainKeyboard(config));
  }
  if (action === "menu" && key === "settings") return sendSettings(id);
  if (action === "history" && key === "prompt") {
    return confirmClearSignalHistory(id);
  }
  if (action === "history" && key === "cancel") {
    return sendTelegramMessage(
      id,
      "No signal history was deleted.",
      mainKeyboard(await getScannerConfig()),
    );
  }
  if (action === "history" && key === "clear") {
    try {
      const deletedCount = await clearSignalHistory();
      return sendTelegramMessage(
        id,
        `Cleared ${deletedCount} saved signal${deletedCount === 1 ? "" : "s"}. Scanner settings and your linked chat are unchanged.`,
        mainKeyboard(await getScannerConfig()),
      );
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : "Unknown error" },
        "Could not clear scanner signal history",
      );
      return sendTelegramMessage(
        id,
        "Could not clear signal history. Your saved data was not confirmed as deleted.",
        mainKeyboard(await getScannerConfig()),
      );
    }
  }
  if (action === "scanner" && key === "start") {
    await startScanner();
    return sendTelegramMessage(id, "Scheduled scanning started.", mainKeyboard(await getScannerConfig()));
  }
  if (action === "scanner" && key === "stop") {
    await stopScanner();
    return sendTelegramMessage(id, "Scheduled scanning paused.", mainKeyboard(await getScannerConfig()));
  }
  if (action === "scanner" && key === "scan") return executeScan(id);
  if (action === "alerts" && key === "mute") {
    await setAlertsEnabled(false);
    return sendTelegramMessage(id, "Signal alerts muted. Scanning can continue.", mainKeyboard(await getScannerConfig()));
  }
  if (action === "alerts" && key === "unmute") {
    await setAlertsEnabled(true);
    return sendTelegramMessage(id, "Signal alerts enabled.", mainKeyboard(await getScannerConfig()));
  }
  if (action === "telegram" && key === "test") {
    const result = await testTelegram();
    if (!result.sent) {
      return sendTelegramMessage(id, result.message, mainKeyboard(await getScannerConfig()));
    }
    return;
  }
  if (action === "set") {
    const value = Number(rawValue);
    if (key === "timeframe" && TIMEFRAMES.includes(rawValue as (typeof TIMEFRAMES)[number])) {
      await updateSettings({ timeframe: rawValue as ConfigPatch["timeframe"] });
    } else if (key === "move" && Number.isFinite(value) && value >= 0 && value <= 100) {
      await updateSettings({ minPriceChangePct: value });
    } else if (key === "volume" && Number.isFinite(value) && value >= 0) {
      await updateSettings({ minTurnover24h: value });
    } else if (key === "lookback" && Number.isInteger(value) && value >= 30 && value <= 200) {
      await updateSettings({ lookbackBars: value });
    } else if (key === "interval" && Number.isInteger(value) && value >= 60 && value <= 3600) {
      await updateSettings({ scanIntervalSeconds: value });
    }
    return sendSettings(id);
  }
}

async function handleUpdate(update: TelegramUpdate) {
  if (update.message?.text) {
    await handleCommand(String(update.message.chat.id), update.message.text);
  } else if (update.callback_query) {
    await handleCallback(update.callback_query);
  }
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function pollUpdates() {
  while (isPolling) {
    try {
      const updates = await telegramRequest<TelegramUpdate[]>(
        "getUpdates",
        {
          offset: nextUpdateOffset,
          timeout: 25,
          allowed_updates: ["message", "callback_query"],
        },
        35_000,
      );
      for (const update of updates) {
        await handleUpdate(update);
        nextUpdateOffset = update.update_id + 1;
      }
    } catch (error) {
      const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
      const message =
        error instanceof Error
          ? error.message.replaceAll(token, "[redacted]")
          : "Telegram polling failed";
      logger.error({ error: message }, "Telegram bot polling failed");
      await sleep(5_000);
    }
  }
}

export function startTelegramBot() {
  if (isPolling) return;
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    logger.warn("TELEGRAM_BOT_TOKEN is missing; Telegram controls are disabled");
    return;
  }
  if (
    process.env.NODE_ENV === "development" &&
    process.env.TELEGRAM_POLLING_ENABLED !== "true"
  ) {
    logger.info(
      "Telegram polling is disabled in development to avoid conflicting with the deployed bot",
    );
    return;
  }
  isPolling = true;
  logger.info("Telegram bot polling started");
  void (async () => {
    try {
      await telegramRequest("setMyCommands", {
        commands: [
          { command: "start", description: "Connect this chat and open controls" },
          { command: "help", description: "Show all bot commands" },
          { command: "menu", description: "Open scanner controls" },
          { command: "status", description: "Show scanner status and filters" },
          { command: "scan", description: "Scan the markets now" },
          { command: "startscan", description: "Start scheduled scans" },
          { command: "pause", description: "Pause scheduled scans" },
          { command: "settings", description: "Change scanner filters" },
          { command: "clearhistory", description: "Delete saved signal history" },
          { command: "set", description: "Set a filter or scan interval" },
          { command: "mute", description: "Mute signal alerts" },
          { command: "unmute", description: "Enable signal alerts" },
          { command: "test", description: "Test Telegram delivery" },
        ],
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : "Command list setup failed" },
        "Could not register Telegram command menu",
      );
    }
    await pollUpdates();
  })();
}
