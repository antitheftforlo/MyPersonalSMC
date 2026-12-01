import { Router, type IRouter } from "express";
import {
  GetScannerConfigResponse,
  GetScannerSignalsQueryParams,
  GetScannerSignalsResponse,
  GetScannerStatusResponse,
  RunScannerScanResponse,
  StartScannerResponse,
  StopScannerResponse,
  TestTelegramResponse,
  UpdateScannerConfigBody,
  UpdateScannerConfigResponse,
  getScannerSignalsQueryLimitDefault,
} from "@workspace/api-zod";
import {
  getScannerConfig,
  getScannerStatus,
  listSignals,
  runScan,
  startScanner,
  stopScanner,
  testTelegram,
  updateScannerConfig,
} from "../lib/scanner-service";

const router: IRouter = Router();

router.get("/scanner/config", async (_req, res): Promise<void> => {
  const config = await getScannerConfig();
  res.json(GetScannerConfigResponse.parse(config));
});

router.put("/scanner/config", async (req, res): Promise<void> => {
  const parsed = UpdateScannerConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const config = await updateScannerConfig(parsed.data);
  res.json(UpdateScannerConfigResponse.parse(config));
});

router.get("/scanner/status", async (_req, res): Promise<void> => {
  const status = await getScannerStatus();
  res.json(GetScannerStatusResponse.parse(status));
});

router.get("/scanner/signals", async (req, res): Promise<void> => {
  const parsed = GetScannerSignalsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const signals = await listSignals(
    parsed.data.limit ?? getScannerSignalsQueryLimitDefault,
  );
  res.json(GetScannerSignalsResponse.parse(signals));
});

router.post("/scanner/scan", async (req, res): Promise<void> => {
  try {
    const result = await runScan();
    res.json(RunScannerScanResponse.parse(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    req.log.error({ error: message }, "Manual Bybit scan failed");
    res.status(502).json({ error: message });
  }
});

router.post("/scanner/start", async (_req, res): Promise<void> => {
  const status = await startScanner();
  res.json(StartScannerResponse.parse(status));
});

router.post("/scanner/stop", async (_req, res): Promise<void> => {
  const status = await stopScanner();
  res.json(StopScannerResponse.parse(status));
});

router.post("/scanner/telegram-test", async (req, res): Promise<void> => {
  try {
    const result = await testTelegram();
    res.json(TestTelegramResponse.parse(result));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Telegram connection failed";
    req.log.error({ error: message }, "Telegram test failed");
    res.status(502).json({ error: message });
  }
});

export default router;
