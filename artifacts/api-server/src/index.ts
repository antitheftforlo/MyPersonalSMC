import app from "./app";
import { logger } from "./lib/logger";
import { restoreScanner } from "./lib/scanner-service";
import { startTelegramBot } from "./lib/telegram-bot";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

void restoreScanner().catch((error: unknown) => {
  logger.error({ error: String(error) }, "Could not restore scanner state");
});
startTelegramBot();

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
