import { boolean, doublePrecision, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const scannerSettingsTable = pgTable("scanner_settings", {
  id: integer("id").primaryKey().default(1),
  chatId: text("chat_id"),
  timeframe: text("timeframe").notNull().default("15"),
  minTurnover24h: doublePrecision("min_turnover_24h").notNull().default(5000000),
  minPriceChangePct: doublePrecision("min_price_change_pct").notNull().default(3),
  lookbackBars: integer("lookback_bars").notNull().default(96),
  scanIntervalSeconds: integer("scan_interval_seconds").notNull().default(300),
  enabled: boolean("enabled").notNull().default(false),
  alertsEnabled: boolean("alerts_enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const scannerSignalsTable = pgTable(
  "scanner_signals",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    direction: text("direction").notNull(),
    timeframe: text("timeframe").notNull(),
    bosCount: integer("bos_count").notNull(),
    price: doublePrecision("price").notNull(),
    priceChangePct: doublePrecision("price_change_pct").notNull(),
    turnover24h: doublePrecision("turnover_24h").notNull(),
    lastBosAt: timestamp("last_bos_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    alertSent: boolean("alert_sent").notNull().default(false),
  },
  (table) => ({
    signalDedup: uniqueIndex("scanner_signals_dedup_idx").on(
      table.symbol,
      table.direction,
      table.timeframe,
      table.lastBosAt,
    ),
  }),
);
