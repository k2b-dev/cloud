import { useLocale } from "@k2b/ui";
import { batch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { createBrowserTransport } from "../browser";
import { DEFAULT_SERVER, type Mode, PLANS, type Progress, type Result, runSpeedtest, SpeedtestError } from "../engine";
import { formatSpeedTestReading } from "./format";
import { speedTestMessages } from "./messages";

export type SpeedtestPhase = "idle" | "ping" | "download" | "upload" | "verify" | "done" | "cancelled" | "error";
type State = SpeedtestPhase;
type Sample = { x: number; y: number; phase?: "download" | "upload" };
export type CliVariant = "cloud" | "bun" | "node";
export type SpeedtestProps = { server?: string; enabled?: boolean; initialCliVariant?: CliVariant };
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function speedtestSnippet(variant: CliVariant, server: string, mode: Mode) {
  if (variant === "cloud") return `cld tools speedtest --server ${shellQuote(server)} --mode ${mode}`;
  return `curl -fsS ${shellQuote(`${server}/cli`)} -o speedtest.mjs\n${variant === "bun" ? "bun" : "node"} speedtest.mjs --server ${shellQuote(server)} --mode ${mode}`;
}

/**
 * One measurement in the browser: its phases, readings, history and the terminal text. The screens only draw it, so
 * the measurement behaves the same wherever it stands.
 */
export function createSpeedtest(props: SpeedtestProps) {
  const locale = useLocale();
  const t = () => speedTestMessages.resolve([locale()]).t;
  const server = () => props.server ?? DEFAULT_SERVER;
  const [mode, setMode] = createSignal<Mode>("quick");
  const [gaugeMax, setGaugeMax] = createSignal(100);
  const [state, setState] = createSignal<State>("idle");
  const [online, setOnline] = createSignal(true);
  const [progress, setProgress] = createSignal<Progress>();
  const [download, setDownload] = createSignal<number | null>(null);
  const [upload, setUpload] = createSignal<number | null>(null);
  const [downloadHistory, setDownloadHistory] = createSignal<Sample[]>([]);
  const [uploadHistory, setUploadHistory] = createSignal<Sample[]>([]);
  // Warmup windows of both transfer phases; the chart breaks the line between phases at their time gap.
  const [ramp, setRamp] = createSignal<Sample[]>([]);
  const [phaseStarts, setPhaseStarts] = createSignal<{ phase: "download" | "upload"; x: number }[]>([]);
  const [completed, setCompleted] = createSignal<string[]>([]);
  const [result, setResult] = createSignal<Result>();
  const [error, setError] = createSignal<unknown>();
  const [retryAt, setRetryAt] = createSignal(0);
  const [now, setNow] = createSignal(0);
  const [cliVariant, setCliVariant] = createSignal<CliVariant>(props.initialCliVariant ?? "cloud");
  const [json, setJson] = createSignal(false);
  const [copyFailed, setCopyFailed] = createSignal(false);
  let controller: AbortController | undefined;
  /** The server refused the test before it began: its reason is only the wait. A failed measurement keeps its own. */
  let refused = false;
  let phaseStart = 0;
  let previousPhase = "";
  const done = (phase: string) => completed().includes(phase);
  const running = () => ["ping", "download", "upload", "verify"].includes(state());
  const limited = () => {
    const value = error();
    return state() === "error" && value instanceof SpeedtestError && value.status === 429;
  };
  const disabled = () => props.enabled === false;
  const waiting = () => Math.max(0, Math.ceil((retryAt() - now()) / 1_000));
  const totalCap = () => PLANS[mode()].ping + PLANS[mode()].download + PLANS[mode()].upload;
  const historySeconds = () => (state() === "done" ? result()!.duration_ms : totalCap()) / 1_000;
  const remaining = () => Math.ceil((progress()?.remaining_ms ?? totalCap()) / 1_000);
  const labels = () => ({
    idle: t().phaseIdle,
    ping: t().phasePing,
    download: t().phaseDownload,
    upload: t().phaseUpload,
    verify: t().phaseVerify,
    done: t().phaseDone,
    cancelled: t().phaseCancelled,
    error: t().phaseError,
  });
  const phaseLabel = () =>
    disabled() ? t().phaseDisabled : !online() ? t().phaseOffline : limited() ? t().phaseWaiting : labels()[state()];
  const errorMessage = () => {
    const value = error();
    if (value instanceof SpeedtestError) {
      if (value.status === 429) return waiting() ? t().rateLimited({ seconds: waiting() }) : t().rateLimitedUnknown;
      if (value.code === "capacity") return t().capacity;
      if (value.code === "slow_server") return t().slow;
      if (value.code === "invalid_server") return t().invalid;
      if (value.status === 503 && waiting()) return t().busy({ seconds: waiting() });
      if (value.status) return t().http({ status: value.status });
    }
    return t().network;
  };
  const status = () =>
    copyFailed()
      ? t().copyFailed
      : disabled()
        ? t().disabled
        : !online()
          ? t().offline
          : state() === "error"
            ? errorMessage()
            : state() === "cancelled"
              ? t().cancelled
              : state() === "done"
                ? t().finished({
                    seconds: new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format((result()?.duration_ms ?? 0) / 1_000),
                    steady: !!result()?.stable.download && !!result()?.stable.upload,
                  })
                : running()
                  ? [
                      phaseLabel(),
                      done("download") && state() !== "download" ? `Download ${formatSpeedTestReading(download(), locale())} Mbit/s` : "",
                      t().remaining({ seconds: remaining() }),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : mode() === "quick"
                    ? t().quickDescription
                    : t().accurateDescription;
  /** The hero reading: the phase being measured, else the completed download. Tiles carry every other figure. */
  const reading = () =>
    state() === "ping" ? (progress()?.ping_ms ?? null) : state() === "upload" || state() === "verify" ? upload() : download();
  const readingLabel = () =>
    reading() === null
      ? running()
        ? phaseLabel()
        : t().pending
      : state() === "ping"
        ? `${t().ping} · ms`
        : state() === "upload" || state() === "verify"
          ? "Upload · Mbit/s"
          : "Download · Mbit/s";
  // Throughput starts at zero; the top is the next round step above every plotted window, so the axis never cuts data.
  const chartCeiling = createMemo(() => {
    const top = Math.max(0, ...[...downloadHistory(), ...uploadHistory(), ...ramp()].map((sample) => sample.y));
    if (top <= 0) return 100;
    const magnitude = 10 ** Math.floor(Math.log10(top));
    return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((step) => step * magnitude).find((limit) => limit >= top * 1.05) ?? magnitude * 10;
  });
  const snippet = createMemo(() => speedtestSnippet(cliVariant(), server(), mode()));
  const finalJson = () => JSON.stringify(result() ?? null, null, 2);
  const terminal = createMemo(() => {
    if (json()) return `${snippet()} --json\n${result() ? finalJson() : `# ${status()}`}`;
    const p = progress();
    return [
      snippet(),
      `${t().server}: ${server()}`,
      `${t().ping}: ${formatSpeedTestReading(p?.ping_ms ?? null, locale())} ms · ${t().jitter}: ${formatSpeedTestReading(p?.jitter_ms ?? null, locale())} ms`,
      `Download: ${formatSpeedTestReading(download(), locale())} Mbit/s`,
      `Upload:   ${formatSpeedTestReading(upload(), locale())} Mbit/s`,
      `${t().loaded}: ${formatSpeedTestReading(p?.loaded_latency_ms ?? null, locale())} ms`,
      status(),
    ].join("\n");
  });
  const clearIncomplete = () => {
    if (!completed().includes("download")) {
      setDownload(null);
      setDownloadHistory([]);
      setRamp((items) => items.filter((sample) => sample.phase !== "download"));
      setPhaseStarts([]);
    }
    if (!completed().includes("upload")) {
      setUpload(null);
      setUploadHistory([]);
      setRamp((items) => items.filter((sample) => sample.phase !== "upload"));
      setPhaseStarts((items) => items.filter((item) => item.phase !== "upload"));
    }
  };
  const stop = () => {
    controller?.abort();
    batch(() => {
      clearIncomplete();
      setState("cancelled");
    });
  };
  const update = (event: Progress) => {
    if (controller?.signal.aborted) return;
    batch(() => {
      setProgress(event);
      setState(event.phase);
      if (event.phase !== previousPhase) {
        previousPhase = event.phase;
        phaseStart = event.elapsed_ms;
      }
      if (event.phase_complete) setCompleted((items) => [...items, event.phase]);
      const value = event.phase === "ping" ? (event.ping_ms ?? 0) : event.mbps;
      if (value > gaugeMax()) {
        const magnitude = 10 ** Math.floor(Math.log10(value));
        setGaugeMax([1, 2.5, 5, 10].map((step) => magnitude * step).find((limit) => limit >= value) ?? magnitude * 10);
      }
      if (event.phase === "ping" || event.phase === "verify") return;
      const phase = event.phase;
      // A delayed browser callback may arrive just beyond the deadline. Keep samples inside the fixed time axis.
      const x = Math.min(event.elapsed_ms, totalCap()) / 1_000;
      if (!phaseStarts().some((item) => item.phase === phase)) setPhaseStarts((items) => [...items, { phase, x }]);
      if (event.bytes === 0) return;
      (phase === "download" ? setDownload : setUpload)(event.mbps);
      // The completing event carries the phase aggregate, not a window rate; plotting it would end the line in a cliff.
      if (event.phase_complete) return;
      // The engine counts a window only when it starts at or after warmup, so a window ending at warmup is still ramp-up.
      if (event.elapsed_ms - phaseStart <= PLANS[mode()].warmup) setRamp((items) => [...items, { x, y: event.mbps, phase }]);
      else (phase === "download" ? setDownloadHistory : setUploadHistory)((items) => [...items, { x, y: event.mbps }]);
    });
  };
  const run = async () => {
    if (running() || disabled() || !online() || waiting()) return;
    controller = new AbortController();
    const current = controller;
    batch(() => {
      setCopyFailed(false);
      setGaugeMax(100);
      setError(undefined);
      setRetryAt(0);
      setResult(undefined);
      setProgress(undefined);
      setDownload(null);
      setUpload(null);
      setDownloadHistory([]);
      setUploadHistory([]);
      setRamp([]);
      setPhaseStarts([]);
      setCompleted([]);
      setState("ping");
    });
    previousPhase = "";
    const transport = createBrowserTransport(server());
    let admitted = false;
    try {
      const next = await runSpeedtest({
        server: server(),
        mode: mode(),
        transport: {
          ...transport,
          begin: async (...args) => {
            await transport.begin?.(...args);
            admitted = true;
          },
        },
        signal: current.signal,
        onProgress: update,
      });
      if (controller !== current) return;
      batch(() => {
        setResult(next);
        setDownload(next.download_mbps);
        setUpload(next.upload_mbps);
        setState("done");
      });
    } catch (value) {
      if (controller !== current) return;
      clearIncomplete();
      if (current.signal.aborted) setState("cancelled");
      else {
        refused = !admitted;
        batch(() => {
          setError(value);
          setState("error");
          if (value instanceof SpeedtestError && value.retryAfter && Number.isFinite(value.retryAfter)) {
            setNow(Date.now());
            setRetryAt(Date.now() + value.retryAfter * 1_000);
          }
        });
      }
    }
  };
  onMount(() => {
    const updateOnline = () => {
      setOnline(navigator.onLine);
      if (!navigator.onLine && running()) stop();
    };
    updateOnline();
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    // runtime-timer: browser countdown to the next allowed test while the page is open; no server work to quiesce.
    const timer = setInterval(() => {
      if (!retryAt()) return;
      if (Date.now() < retryAt()) return void setNow(Date.now());
      // the wait is over; with a refused test its reason leaves too, so no "0 s until the next test" stays on the page
      batch(() => {
        setRetryAt(0);
        if (!refused) return;
        setError(undefined);
        if (state() === "error") setState("idle");
      });
    }, 250);
    onCleanup(() => {
      clearInterval(timer);
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    });
  });
  onCleanup(() => {
    controller?.abort();
    controller = undefined;
  });
  return {
    t,
    locale,
    server,
    mode,
    setMode,
    gaugeMax,
    state,
    progress,
    download,
    upload,
    downloadHistory,
    uploadHistory,
    ramp,
    phaseStarts,
    result,
    cliVariant,
    setCliVariant,
    json,
    setJson,
    copyFailed,
    setCopyFailed,
    done,
    running,
    limited,
    disabled,
    online,
    waiting,
    historySeconds,
    remaining,
    phaseLabel,
    status,
    reading,
    readingLabel,
    chartCeiling,
    snippet,
    finalJson,
    terminal,
    stop,
    run,
  };
}

export type Speedtest = ReturnType<typeof createSpeedtest>;
