import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Bell, Check,
  CircleAlert, Clock3, Crosshair, ExternalLink, Gauge, Layers3,
  LoaderCircle, MessageCircle, Play, Radio, RefreshCw, Save, Settings2,
  ShieldCheck, SlidersHorizontal, Square, TrendingUp, Wifi, X,
} from 'lucide-react';
import {
  getGetScannerConfigQueryKey,
  getGetScannerSignalsQueryKey,
  getGetScannerStatusQueryKey,
  getHealthCheckQueryKey,
  useGetScannerConfig,
  useGetScannerSignals,
  useGetScannerStatus,
  useHealthCheck,
  useRunScannerScan,
  useStartScanner,
  useStopScanner,
  useTestTelegram,
  useUpdateScannerConfig,
} from '@workspace/api-client-react';
import type { ScannerConfigInput, ScannerSignal } from '@workspace/api-client-react';

type Section = 'overview' | 'alerts' | 'settings';

const currency = (value: number) => {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(2)}`;
};
const price = (value: number) => value >= 100 ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : value.toPrecision(5);
const formatDate = (value: string | null | undefined) => value
  ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '—';
const timeframeLabel = (value: string) => value === '60' ? '1H' : value === '240' ? '4H' : `${value}m`;

function SkeletonBlock({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-md bg-foreground/[0.06] ${className}`} />;
}

function SignalRow({ signal, index }: { signal: ScannerSignal; index: number }) {
  const bullish = signal.direction === 'bullish';
  const tradingViewUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(`BYBIT:${signal.symbol}.P`)}`;
  return (
    <tr data-testid={`row-signal-${signal.id}`} className="group border-t border-border/70 transition-colors hover:bg-foreground/[0.025]">
      <td className="whitespace-nowrap py-4 pl-5 pr-3">
        <div className="flex items-center gap-3">
          <span className={`grid h-9 w-9 place-items-center rounded-lg ${bullish ? 'bg-primary/10 text-primary' : 'bg-destructive/10 text-destructive'}`}>
            {bullish ? <ArrowUpRight size={18} /> : <ArrowDownRight size={18} />}
          </span>
          <div>
            <a data-testid={`link-tradingview-${signal.id}`} href={tradingViewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold tracking-tight hover:text-primary">{signal.symbol.replace('USDT', '')}<span className="text-[11px] font-normal text-muted-foreground">/ USDT.P</span><ExternalLink size={11} className="text-muted-foreground" /></a>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{formatDate(signal.createdAt)}</div>
          </div>
        </div>
      </td>
      <td className="py-4 px-3"><span className={`text-[11px] font-semibold uppercase tracking-[.12em] ${bullish ? 'text-primary' : 'text-destructive'}`}>{signal.direction}</span></td>
      <td className="py-4 px-3"><span className="mono rounded bg-secondary px-2 py-1 text-xs">{timeframeLabel(signal.timeframe)}</span></td>
      <td className="py-4 px-3"><span className="mono font-medium">{signal.bosCount}</span><span className="ml-1 text-xs text-muted-foreground">BOS</span></td>
      <td className="mono py-4 px-3 text-right">{price(signal.price)}</td>
      <td className={`mono py-4 px-3 text-right ${signal.priceChangePct >= 0 ? 'text-primary' : 'text-destructive'}`}>{signal.priceChangePct > 0 ? '+' : ''}{signal.priceChangePct.toFixed(2)}%</td>
      <td className="mono py-4 px-3 text-right text-muted-foreground">{currency(signal.turnover24h)}</td>
      <td className="py-4 pl-3 pr-5 text-right">
        {signal.alertSent
          ? <span className="inline-flex items-center gap-1.5 text-xs text-primary"><Check size={13} /> Sent</span>
          : <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span className="h-1.5 w-1.5 rounded-full bg-accent" /> Queued</span>}
      </td>
      <td className="hidden">{index}</td>
    </tr>
  );
}

export default function Home() {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>('overview');
  const [config, setConfig] = useState<ScannerConfigInput | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [scanSummary, setScanSummary] = useState<{ scannedMarkets: number; candidates: number; newSignals: number; completedAt: string } | null>(null);
  const initialized = useRef(false);

  const health = useHealthCheck({ query: { queryKey: getHealthCheckQueryKey(), refetchInterval: 30_000, retry: 1 } });
  const configQuery = useGetScannerConfig({ query: { queryKey: getGetScannerConfigQueryKey(), refetchInterval: 60_000 } });
  const statusQuery = useGetScannerStatus({ query: { queryKey: getGetScannerStatusQueryKey(), refetchInterval: 5_000 } });
  const signalsQuery = useGetScannerSignals({ limit: 100 }, { query: { queryKey: getGetScannerSignalsQueryKey({ limit: 100 }), refetchInterval: 15_000 } });
  const updateConfig = useUpdateScannerConfig();
  const scan = useRunScannerScan();
  const start = useStartScanner();
  const stop = useStopScanner();
  const testTelegram = useTestTelegram();

  useEffect(() => {
    if (configQuery.data && !initialized.current) {
      const current = configQuery.data;
      setConfig({
        chatId: current.chatId,
        timeframe: current.timeframe,
        minTurnover24h: current.minTurnover24h,
        minPriceChangePct: current.minPriceChangePct,
        lookbackBars: current.lookbackBars,
        scanIntervalSeconds: current.scanIntervalSeconds,
      });
      initialized.current = true;
    }
  }, [configQuery.data]);

  const signals = signalsQuery.data ?? [];
  const status = statusQuery.data;
  const isRunning = status?.running ?? false;
  const isBusy = scan.isPending || status?.scanning === true;
  const online = health.data?.status?.toLowerCase() === 'ok' || health.data?.status?.toLowerCase() === 'healthy';

  const refreshScanner = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getGetScannerStatusQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetScannerSignalsQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetScannerConfigQueryKey() }),
    ]);
  };
  const runScan = async () => {
    setNotice(null);
    try {
      const result = await scan.mutateAsync();
      setScanSummary({ scannedMarkets: result.scannedMarkets, candidates: result.candidates, newSignals: result.newSignals, completedAt: result.completedAt });
      await refreshScanner();
      setNotice({ kind: 'ok', text: `Scan complete · ${result.newSignals} new ${result.newSignals === 1 ? 'signal' : 'signals'} found across ${result.scannedMarkets} markets.` });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'The scan could not be completed.' });
    }
  };
  const toggleScanner = async () => {
    setNotice(null);
    try {
      if (isRunning) await stop.mutateAsync();
      else await start.mutateAsync();
      await refreshScanner();
      setNotice({ kind: 'ok', text: isRunning ? 'Scheduled scanning paused.' : 'Scheduled scanning is live.' });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Scanner state could not be changed.' });
    }
  };
  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!config) return;
    setNotice(null);
    try {
      await updateConfig.mutateAsync({ data: { ...config, chatId: config.chatId?.trim() || null } });
      await refreshScanner();
      setNotice({ kind: 'ok', text: 'Scanner settings saved.' });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Settings could not be saved.' });
    }
  };
  const runTelegramTest = async () => {
    setNotice(null);
    try {
      const result = await testTelegram.mutateAsync();
      setNotice({ kind: result.sent ? 'ok' : 'error', text: result.message });
      const refreshed = await configQuery.refetch();
      if (refreshed.data) {
        setConfig({
          chatId: refreshed.data.chatId,
          timeframe: refreshed.data.timeframe,
          minTurnover24h: refreshed.data.minTurnover24h,
          minPriceChangePct: refreshed.data.minPriceChangePct,
          lookbackBars: refreshed.data.lookbackBars,
          scanIntervalSeconds: refreshed.data.scanIntervalSeconds,
        });
      }
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Telegram test failed.' });
    }
  };
  const setField = <K extends keyof ScannerConfigInput>(key: K, value: ScannerConfigInput[K]) => {
    setConfig((current) => current ? { ...current, [key]: value } : current);
  };
  const configure = () => setSection('settings');
  const loading = configQuery.isLoading || statusQuery.isLoading;
  const mutationPending = start.isPending || stop.isPending;

  return (
    <div className="noise min-h-[100dvh] bg-background">
      <div className="min-h-[100dvh] lg:grid lg:grid-cols-[232px_minmax(0,1fr)]">
        <aside className="relative z-10 flex flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground lg:fixed lg:inset-y-0 lg:w-[232px] lg:border-b-0 lg:border-r">
          <div className="flex h-[72px] items-center gap-3 border-b border-sidebar-border px-6">
            <div className="relative grid h-9 w-9 place-items-center rounded-xl bg-sidebar-primary text-sidebar">
              <Crosshair size={19} strokeWidth={2.3} />
              <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-sidebar bg-accent" />
            </div>
            <div>
              <div className="display text-[15px] font-extrabold leading-tight tracking-[-.04em]">structure<span className="text-sidebar-primary">/</span></div>
              <div className="mono mt-0.5 text-[9px] uppercase tracking-[.2em] text-sidebar-foreground/45">market scanner</div>
            </div>
          </div>

          <div className="px-4 pt-7">
            <div className="px-3 pb-3 text-[9px] font-semibold uppercase tracking-[.2em] text-sidebar-foreground/40">Workspace</div>
            <nav className="space-y-1" aria-label="Main navigation">
              {([
                ['overview', 'Scanner', <Layers3 size={16} />],
                ['alerts', 'Alert history', <Bell size={16} />],
                ['settings', 'Configuration', <Settings2 size={16} />],
              ] as const).map(([id, label, icon]) => (
                <button key={id} type="button" data-testid={`nav-${id}`} onClick={() => setSection(id)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors ${section === id ? 'bg-sidebar-accent text-sidebar-foreground' : 'text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'}`}>
                  <span className={section === id ? 'text-sidebar-primary' : ''}>{icon}</span>{label}
                  {id === 'alerts' && signals.length > 0 && <span className="mono ml-auto rounded bg-sidebar-foreground/10 px-1.5 py-0.5 text-[10px]">{signals.length}</span>}
                </button>
              ))}
            </nav>
          </div>

          <div className="mt-auto hidden px-4 pb-5 lg:block">
            <div className="rounded-xl border border-sidebar-border bg-sidebar-accent/50 p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-[.15em] text-sidebar-foreground/50">Scanner service</span>
                <span className={`h-1.5 w-1.5 rounded-full ${health.isError ? 'bg-destructive' : online ? 'pulse-dot bg-sidebar-primary' : 'bg-accent'}`} />
              </div>
              <div className="flex items-center gap-2 text-xs">
                <Wifi size={13} className={online ? 'text-sidebar-primary' : 'text-sidebar-foreground/45'} />
                <span>{health.isLoading ? 'Checking connection' : health.isError ? 'Connection unavailable' : online ? 'Scanner API online' : `API · ${health.data?.status ?? 'Connected'}`}</span>
              </div>
              <button type="button" data-testid="button-recheck-health" onClick={() => health.refetch()} className="mt-3 text-[10px] text-sidebar-foreground/45 transition-colors hover:text-sidebar-foreground">Recheck connection</button>
            </div>
            <div className="mt-4 flex items-center justify-between px-2 text-[10px] text-sidebar-foreground/35">
              <span>PERSONAL WORKSTATION</span><span className="mono">v1.0</span>
            </div>
          </div>
          <div className="flex items-center gap-2 px-6 py-3 text-[10px] text-sidebar-foreground/55 lg:hidden">
            <span className={`h-1.5 w-1.5 rounded-full ${health.isError ? 'bg-destructive' : 'bg-sidebar-primary'}`} />
            {health.isError ? 'API offline' : 'Scanner service ready'}
          </div>
        </aside>

        <main className="min-w-0 lg:col-start-2">
          <header className="sticky top-0 z-10 flex h-[72px] items-center justify-between border-b border-border/80 bg-background/90 px-5 backdrop-blur-md sm:px-8 xl:px-11">
            <div className="flex items-center gap-3">
              <div className="hidden text-[11px] text-muted-foreground sm:block">BYBIT <span className="mx-2 text-border">/</span> USDT PERPETUALS</div>
              <span className="hidden h-4 w-px bg-border sm:block" />
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[.13em]">
                <span className={`h-1.5 w-1.5 rounded-full ${isRunning ? 'pulse-dot bg-primary' : 'bg-muted-foreground/40'}`} data-testid="status-running-dot" />
                {statusQuery.isLoading ? 'Loading' : isRunning ? 'Live scan' : 'Scanner paused'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" data-testid="button-open-settings" onClick={configure} className="hidden items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-medium transition-colors hover:bg-secondary sm:flex"><SlidersHorizontal size={14} /> Settings</button>
              <button type="button" data-testid="button-toggle-scanner" onClick={toggleScanner} disabled={mutationPending || loading} className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all disabled:opacity-50 ${isRunning ? 'border border-border bg-card text-foreground hover:bg-secondary' : 'bg-primary text-primary-foreground hover:brightness-95'}`}>
                {mutationPending ? <LoaderCircle size={14} className="animate-spin" /> : isRunning ? <Square size={12} /> : <Play size={14} fill="currentColor" />}
                {mutationPending ? 'Updating' : isRunning ? 'Pause scanner' : 'Start scanner'}
              </button>
            </div>
          </header>

          <div className="mx-auto max-w-[1500px] px-5 pb-12 pt-7 sm:px-8 sm:pt-9 xl:px-11">
            <div className="mb-7 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
              <div className="rise">
                <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.2em] text-primary"><Activity size={13} /> Structure intelligence <span className="text-border">/</span> 01</div>
                <h1 className="display text-[32px] font-bold leading-tight sm:text-[39px]" data-testid="text-page-title">{section === 'overview' ? 'Market scanner' : section === 'alerts' ? 'Signal archive' : 'Scanner settings'}</h1>
                <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted-foreground">{section === 'overview' ? 'Confirmed structure breaks across Bybit perpetual markets. No noise, just aligned momentum.' : section === 'alerts' ? 'Every confirmed setup surfaced by your scanner, with delivery status and market context.' : 'Tune the market filters, scan cadence, and Telegram delivery for your setup.'}</p>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Clock3 size={13} /><span>Last scan</span>
                <span className="mono font-medium text-foreground" data-testid="text-last-scan">{formatDate(status?.lastScanAt)}</span>
              </div>
            </div>

            {notice && (
              <div role="status" data-testid={`notice-${notice.kind}`} className={`mb-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-[13px] rise ${notice.kind === 'ok' ? 'border-primary/20 bg-primary/[0.06] text-primary' : 'border-destructive/25 bg-destructive/[0.06] text-destructive'}`}>
                {notice.kind === 'ok' ? <Check size={16} className="mt-0.5 shrink-0" /> : <CircleAlert size={16} className="mt-0.5 shrink-0" />}
                <span className="flex-1">{notice.text}</span>
                <button type="button" data-testid="button-dismiss-notice" aria-label="Dismiss message" onClick={() => setNotice(null)}><X size={15} /></button>
              </div>
            )}

            {statusQuery.isError && <div data-testid="status-query-error" className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.05] px-4 py-3 text-xs text-destructive"><span className="inline-flex items-center gap-2"><CircleAlert size={15} />Scanner status is unavailable.</span><button type="button" data-testid="button-retry-status" onClick={() => statusQuery.refetch()} className="font-semibold underline">Retry</button></div>}
            {status?.lastError && <div data-testid="status-scanner-error" className="mb-5 flex items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.05] px-4 py-3 text-xs text-destructive"><CircleAlert size={15} />{status.lastError}</div>}

            {section === 'settings' ? (
              <SettingsPanel
                config={config}
                configLoading={configQuery.isLoading}
                configError={configQuery.isError}
                telegramConfigured={configQuery.data?.telegramConfigured ?? false}
                saving={updateConfig.isPending}
                testing={testTelegram.isPending}
                onField={setField}
                onSave={saveSettings}
                onTest={runTelegramTest}
                onRetry={() => configQuery.refetch()}
              />
            ) : (
              <>
                <section className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Scanner metrics">
                  <MetricCard label="Markets monitored" value={scanSummary ? scanSummary.scannedMarkets.toLocaleString() : '—'} caption={scanSummary ? 'Latest manual scan' : 'Across USDT perpetuals'} icon={<Radio size={16} />} accent="green" loading={loading} />
                  <MetricCard label="Qualified candidates" value={scanSummary ? scanSummary.candidates.toLocaleString() : '—'} caption={`Min. ${config?.minPriceChangePct ?? '—'}% move filter`} icon={<Crosshair size={16} />} accent="gold" loading={loading} />
                  <MetricCard label="New signals" value={status?.latestSignalCount?.toString() ?? '—'} caption={signals.length ? `${signals.length} in recent history` : 'Waiting for confirmation'} icon={<TrendingUp size={16} />} accent="green" loading={loading} />
                  <MetricCard label="Next scheduled scan" value={status?.nextScanAt ? formatDate(status.nextScanAt) : isRunning ? 'Preparing' : 'Paused'} caption={isRunning ? `Every ${config?.scanIntervalSeconds ?? '—'} seconds` : 'Start scanner to schedule'} icon={<Clock3 size={16} />} accent="slate" loading={loading} />
                </section>

                {scanSummary && (
                  <div data-testid="scan-result-summary" className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-primary/20 bg-primary/[0.045] px-4 py-3 text-[12px] text-primary">
                    <Check size={15} /><strong>Scan finished</strong><span>{scanSummary.scannedMarkets} markets screened</span><span>{scanSummary.candidates} matched filters</span><span>{scanSummary.newSignals} new setups</span><span className="mono text-primary/70">{formatDate(scanSummary.completedAt)}</span>
                  </div>
                )}

                <section className="mb-5 overflow-hidden rounded-2xl border border-border bg-card shadow-[0_2px_10px_rgba(33,39,41,.025)] rise rise-delay-1">
                  <div className="flex flex-col justify-between gap-4 border-b border-border/80 px-5 py-4 sm:flex-row sm:items-center sm:px-6">
                    <div className="flex items-center gap-3">
                      <div className="grid h-9 w-9 place-items-center rounded-lg bg-foreground/[0.04] text-primary"><Gauge size={17} /></div>
                      <div><h2 className="display text-[15px] font-bold">Structure breaks</h2><p className="mt-0.5 text-[11px] text-muted-foreground">Two or more confirmed BOS in the same direction</p></div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="mono rounded-md bg-secondary px-2.5 py-1.5 text-[10px] text-muted-foreground">{signals.length} RECORDS</span>
                      <button type="button" data-testid="button-run-scan" onClick={runScan} disabled={isBusy} className="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50">
                        {isBusy ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} className={scan.isPending ? 'animate-spin' : ''} />}
                        {isBusy ? 'Scanning markets' : 'Scan now'}
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[900px] border-collapse text-left text-[12px]">
                      <thead><tr className="text-[9px] font-semibold uppercase tracking-[.14em] text-muted-foreground/80">
                        <th className="py-3 pl-5 pr-3 font-semibold">Market</th><th className="px-3 py-3 font-semibold">Bias</th><th className="px-3 py-3 font-semibold">Frame</th><th className="px-3 py-3 font-semibold">Breaks</th><th className="px-3 py-3 text-right font-semibold">Price</th><th className="px-3 py-3 text-right font-semibold">24h change</th><th className="px-3 py-3 text-right font-semibold">Turnover</th><th className="py-3 pl-3 pr-5 text-right font-semibold">Alert</th>
                      </tr></thead>
                      <tbody data-testid="list-signals">
                        {signalsQuery.isLoading ? [0,1,2].map((n) => <tr key={n} className="border-t border-border/70"><td colSpan={8} className="px-5 py-4"><SkeletonBlock className="h-9 w-full" /></td></tr>)
                          : signalsQuery.isError ? <tr><td colSpan={8} className="p-10 text-center"><CircleAlert className="mx-auto mb-2 text-destructive" size={20} /><p className="text-sm">Could not load recent signals.</p><button type="button" data-testid="button-retry-signals" onClick={() => signalsQuery.refetch()} className="mt-3 text-xs font-semibold text-primary">Try again</button></td></tr>
                            : signals.length === 0 ? <tr><td colSpan={8} className="px-5 py-14 text-center">
                              <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-secondary text-muted-foreground"><Crosshair size={21} /></div>
                              <p className="text-sm font-semibold">No confirmed setups yet</p><p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">When a market prints two aligned breaks of structure, it will appear here. Run a scan to check now.</p>
                              <button type="button" data-testid="button-empty-run-scan" onClick={runScan} disabled={isBusy} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50"><RefreshCw size={13} />Scan markets</button>
                            </td></tr>
                              : signals.slice(0, section === 'overview' ? 8 : undefined).map((signal, i) => <SignalRow key={signal.id} signal={signal} index={i} />)}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-foreground/[0.012] px-5 py-3 text-[10px] text-muted-foreground sm:px-6">
                    <span>Feed refreshes automatically · Structure is confirmed server-side</span>
                    {section === 'overview' && signals.length > 8 && <button type="button" data-testid="button-view-all-alerts" onClick={() => setSection('alerts')} className="inline-flex items-center gap-1.5 font-semibold text-foreground hover:text-primary">View all {signals.length} alerts <ArrowRight size={12} /></button>}
                    {signalsQuery.isFetching && !signalsQuery.isLoading && <span className="inline-flex items-center gap-1"><LoaderCircle size={11} className="animate-spin" /> Updating</span>}
                  </div>
                </section>

                {section === 'overview' && (
                  <div className="grid gap-5 lg:grid-cols-[1.2fr_.8fr]">
                    <section className="rounded-2xl border border-border bg-card p-5 sm:p-6 rise rise-delay-2">
                      <div className="mb-5 flex items-center justify-between">
                        <div><div className="mb-1 text-[9px] font-semibold uppercase tracking-[.2em] text-muted-foreground">Active parameters</div><h2 className="display text-[15px] font-bold">Current scan profile</h2></div>
                        <button type="button" data-testid="button-edit-profile" onClick={configure} className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-primary hover:underline">Adjust <ArrowRight size={12} /></button>
                      </div>
                      <div className="grid grid-cols-2 gap-x-5 gap-y-5 sm:grid-cols-4">
                        <Parameter label="Timeframe" value={config?.timeframe ? timeframeLabel(config.timeframe) : '—'} />
                        <Parameter label="Lookback" value={config ? `${config.lookbackBars} bars` : '—'} />
                        <Parameter label="24h turnover" value={config ? currency(config.minTurnover24h) : '—'} />
                        <Parameter label="Move threshold" value={config ? `${config.minPriceChangePct}%` : '—'} />
                      </div>
                    </section>
                    <section className="relative overflow-hidden rounded-2xl bg-sidebar p-5 text-sidebar-foreground sm:p-6">
                      <div className="absolute -right-5 -top-7 h-36 w-36 rounded-full border border-sidebar-foreground/[.08]" />
                      <div className="absolute -right-1 -top-1 h-24 w-24 rounded-full border border-sidebar-foreground/[.07]" />
                      <div className="relative">
                        <div className="mb-4 flex items-center justify-between"><div className="flex items-center gap-2 text-[9px] font-semibold uppercase tracking-[.2em] text-sidebar-foreground/50"><MessageCircle size={13} /> Telegram delivery</div><div className={`rounded-full px-2 py-1 text-[9px] font-semibold ${configQuery.data?.telegramConfigured && configQuery.data.chatId ? 'bg-sidebar-primary/15 text-sidebar-primary' : 'bg-accent/15 text-accent'}`}>{!configQuery.data?.telegramConfigured ? 'TOKEN NEEDED' : configQuery.data.chatId ? 'READY' : 'SETUP NEEDED'}</div></div>
                        <h2 className="display max-w-[250px] text-[20px] font-bold leading-snug">Signals, sent where you need them.</h2>
                        <p className="mt-2 max-w-sm text-xs leading-relaxed text-sidebar-foreground/55">A private Telegram message for every new confirmed structure setup.</p>
                        <div className="mt-5 flex items-center gap-3">
                          <button type="button" data-testid="button-telegram-settings" onClick={configure} className="inline-flex items-center gap-2 rounded-lg bg-sidebar-primary px-3 py-2 text-[11px] font-semibold text-sidebar hover:brightness-110">Configure alerts <ArrowRight size={13} /></button>
                          {configQuery.data?.telegramConfigured && <button type="button" data-testid="button-test-telegram" onClick={runTelegramTest} disabled={testTelegram.isPending} className="text-[11px] text-sidebar-foreground/65 hover:text-sidebar-foreground disabled:opacity-50">{testTelegram.isPending ? 'Sending test…' : 'Send test'}</button>}
                        </div>
                      </div>
                    </section>
                  </div>
                )}
              </>
            )}
            <footer className="mt-9 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4 text-[10px] text-muted-foreground/70">
              <span>Structure / market intelligence for your own research.</span>
              <span className="mono inline-flex items-center gap-1.5"><ShieldCheck size={11} /> No orders are placed by this scanner</span>
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}

function MetricCard({ label, value, caption, icon, accent, loading }: { label: string; value: string; caption: string; icon: ReactNode; accent: 'green' | 'gold' | 'slate'; loading: boolean }) {
  const color = accent === 'green' ? 'text-primary bg-primary/10' : accent === 'gold' ? 'text-amber-700 bg-amber-500/10' : 'text-muted-foreground bg-secondary';
  return <div className="rounded-2xl border border-border bg-card p-4 sm:p-[18px]" data-testid={`metric-${label.toLowerCase().replaceAll(' ', '-')}`}>
    <div className="mb-3 flex items-center justify-between"><span className="text-[10px] font-semibold uppercase tracking-[.13em] text-muted-foreground">{label}</span><span className={`grid h-8 w-8 place-items-center rounded-lg ${color}`}>{icon}</span></div>
    {loading ? <SkeletonBlock className="mb-2 h-7 w-28" /> : <div className="display truncate text-[23px] font-bold leading-none tracking-[-.04em]">{value}</div>}
    <div className="mt-2.5 truncate text-[10px] text-muted-foreground">{caption}</div>
  </div>;
}

function Parameter({ label, value }: { label: string; value: string }) {
  return <div data-testid={`parameter-${label.toLowerCase().replaceAll(' ', '-')}`}><div className="text-[9px] font-semibold uppercase tracking-[.15em] text-muted-foreground">{label}</div><div className="mono mt-1.5 text-[13px] font-medium">{value}</div></div>;
}

function SettingsPanel({ config, configLoading, configError, telegramConfigured, saving, testing, onField, onSave, onTest, onRetry }: {
  config: ScannerConfigInput | null;
  configLoading: boolean;
  configError: boolean;
  telegramConfigured: boolean;
  saving: boolean;
  testing: boolean;
  onField: <K extends keyof ScannerConfigInput>(key: K, value: ScannerConfigInput[K]) => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onTest: () => void;
  onRetry: () => void;
}) {
  const numericField = (key: 'minTurnover24h' | 'minPriceChangePct' | 'lookbackBars' | 'scanIntervalSeconds') => (event: ChangeEvent<HTMLInputElement>) => {
    const value = Number(event.target.value);
    if (Number.isFinite(value)) onField(key, value);
  };
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
      <form onSubmit={onSave} className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="border-b border-border/80 px-5 py-5 sm:px-7">
          <div className="mb-1 flex items-center gap-2 text-[9px] font-semibold uppercase tracking-[.2em] text-primary"><SlidersHorizontal size={13} /> Scan configuration</div>
          <h2 className="display text-[19px] font-bold">Define your market context</h2>
          <p className="mt-1 text-xs text-muted-foreground">Filters are applied on the scanner service before structure signals are returned.</p>
        </div>
        {configLoading ? <div className="space-y-5 p-6">{[1,2,3,4].map((n) => <SkeletonBlock key={n} className="h-12 w-full" />)}</div>
          : configError ? <div className="px-6 py-12 text-center"><CircleAlert size={20} className="mx-auto mb-2 text-destructive" /><p className="text-sm font-semibold">Settings could not be loaded</p><p className="mt-1 text-xs text-muted-foreground">The scanner service did not return its configuration.</p><button type="button" data-testid="button-retry-config" onClick={onRetry} className="mt-3 text-xs font-semibold text-primary">Try again</button></div>
          : config ? (
          <div className="space-y-7 px-5 py-6 sm:px-7">
            <div>
              <div className="mb-3 flex items-center justify-between"><div><h3 className="text-[13px] font-semibold">Structure timeframe</h3><p className="mt-0.5 text-[11px] text-muted-foreground">Candle interval used to confirm breaks</p></div><span className="mono text-[10px] text-muted-foreground">01</span></div>
              <div className="grid grid-cols-5 gap-2">
                {(['5','15','30','60','240'] as const).map((frame) => <button key={frame} type="button" data-testid={`button-timeframe-${frame}`} onClick={() => onField('timeframe', frame)} className={`rounded-lg border py-2.5 text-xs font-semibold transition-colors ${config.timeframe === frame ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-secondary'}`}>{timeframeLabel(frame)}</button>)}
              </div>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Minimum 24h turnover" hint="USDT quote volume floor" suffix="USDT">
                <input data-testid="input-min-turnover" type="number" min="0" step="100000" value={config.minTurnover24h} onChange={numericField('minTurnover24h')} className="field-input mono" />
              </Field>
              <Field label="Minimum price change" hint="Absolute 24h move threshold" suffix="%">
                <input data-testid="input-min-change" type="number" min="0" max="100" step="0.1" value={config.minPriceChangePct} onChange={numericField('minPriceChangePct')} className="field-input mono" />
              </Field>
              <Field label="Lookback window" hint="Historical bars for structure context" suffix="bars">
                <input data-testid="input-lookback" type="number" min="30" max="200" step="1" value={config.lookbackBars} onChange={numericField('lookbackBars')} className="field-input mono" />
              </Field>
              <Field label="Scheduled interval" hint="Time between automatic scans" suffix="seconds">
                <input data-testid="input-scan-interval" type="number" min="60" max="3600" step="30" value={config.scanIntervalSeconds} onChange={numericField('scanIntervalSeconds')} className="field-input mono" />
              </Field>
            </div>
            <div className="border-t border-border/80 pt-6">
              <div className="mb-4 flex items-center justify-between"><div><h3 className="text-[13px] font-semibold">Telegram destination</h3><p className="mt-0.5 text-[11px] text-muted-foreground">Private signal delivery</p></div><span className={`rounded-full px-2 py-1 text-[9px] font-semibold ${telegramConfigured && config.chatId ? 'bg-primary/10 text-primary' : 'bg-accent/15 text-amber-800'}`}>{!telegramConfigured ? 'TOKEN NEEDED' : config.chatId ? 'READY' : 'SETUP NEEDED'}</span></div>
              <label className="mb-1.5 block text-[11px] font-medium" htmlFor="telegram-chat-id">Telegram chat ID (optional)</label>
              <div className="relative"><MessageCircle size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" /><input id="telegram-chat-id" data-testid="input-telegram-chat-id" value={config.chatId ?? ''} onChange={(event) => onField('chatId', event.target.value)} placeholder="e.g. 123456789" className="field-input pl-9 pr-3" /></div>
              <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">Send /start to your bot in Telegram to link this chat and open the controls. You can also enter a chat ID here. Bot credentials stay server-side.</p>
            </div>
          </div>
        ) : <div className="p-6"><SkeletonBlock className="h-12 w-full" /></div>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 bg-foreground/[.015] px-5 py-4 sm:px-7">
          <span className="text-[10px] text-muted-foreground">Saving updates scanner filters; restart only if needed.</span>
          <button type="submit" data-testid="button-save-settings" disabled={!config || saving || configLoading} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground transition-all hover:brightness-95 disabled:opacity-50">{saving ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}{saving ? 'Saving settings' : 'Save configuration'}</button>
        </div>
      </form>

      <aside className="space-y-4">
        <section className="rounded-2xl border border-border bg-card p-5">
          <div className="mb-4 flex items-center justify-between"><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.17em] text-muted-foreground"><MessageCircle size={14} className="text-primary" /> Delivery check</div><span className={`h-2 w-2 rounded-full ${telegramConfigured ? 'bg-primary' : 'bg-accent'}`} /></div>
          <h3 className="display text-[17px] font-bold">{telegramConfigured ? config?.chatId ? 'Telegram is ready' : 'Find your Telegram chat' : 'Connect Telegram'}</h3>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{telegramConfigured ? config?.chatId ? 'The Telegram bot is the primary control surface. Use /help, /settings, /scan, /startscan, and /pause in the linked chat.' : 'Send /start to your bot in Telegram. It will link this chat and show the scanner controls.' : 'Add TELEGRAM_BOT_TOKEN in project Secrets to connect your bot.'}</p>
          <button type="button" data-testid="button-test-telegram-settings" onClick={onTest} disabled={testing || !telegramConfigured} className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 py-2.5 text-xs font-semibold transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-45">
            {testing ? <LoaderCircle size={14} className="animate-spin" /> : telegramConfigured ? <MessageCircle size={14} /> : <CircleAlert size={14} />}
            {testing ? 'Checking Telegram' : telegramConfigured ? config?.chatId ? 'Send test message' : 'Find chat & send test' : 'Token is required'}
          </button>
          <div className="mt-4 flex items-start gap-2 border-t border-border/70 pt-4 text-[10px] leading-relaxed text-muted-foreground"><ShieldCheck size={13} className="mt-0.5 shrink-0 text-primary" />Telegram test uses the configured service credentials and destination. No credentials are exposed in this dashboard.</div>
        </section>
        <section className="rounded-2xl bg-secondary/70 p-5">
          <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.16em] text-muted-foreground"><Crosshair size={13} /> Signal criteria</div>
          <p className="text-xs leading-relaxed text-foreground/80">The scanner flags Bybit USDT linear perpetuals with <strong>at least two confirmed breaks of structure</strong> in the same direction. Every Telegram alert includes a 1920 × 1080 chart image with green up candles and black down candles. TradingView links use the perpetual <span className="mono">.P</span> symbol.</p>
          <div className="mt-4 flex items-center gap-2 text-[10px] text-muted-foreground"><ExternalLink size={12} /> Research signal only · no execution</div>
        </section>
      </aside>
    </div>
  );
}

function Field({ label, hint, suffix, children }: { label: string; hint: string; suffix: string; children: ReactNode }) {
  return <div><label className="mb-1.5 block text-[11px] font-medium">{label}</label><div className="relative">{children}<span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">{suffix}</span></div><p className="mt-1.5 text-[10px] text-muted-foreground">{hint}</p></div>;
}
