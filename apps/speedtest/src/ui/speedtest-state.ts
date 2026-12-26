import { useLocale } from "@k2b/ui";
import { batch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { createBrowserTransport } from "../browser";
import { DEFAULT_SERVER, type Mode, PLANS, type Progress, type Result, runSpeedtest, SpeedtestError } from "../engine";
import { formatRunningReading, formatSpeedTestReading } from "./format";
import { speedTestMessages } from "./messages";

export type SpeedtestPhase = "idle" | "ping" | "download" | "upload" | "verify" | "done" | "cancelled" | "error";
type State = SpeedtestPhase;
/** A calm value of the course: seconds since the start, Mbit/s, and whether it belongs to the ramp-up. */
type Sample = { x: number; y: number; ramp: boolean };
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
  const [state, setState] = createSignal<State>("idle");
  const [online, setOnline] = createSignal(true);
  const [progress, setProgress] = createSignal<Progress>();
  const [download, setDownload] = createSignal<number | null>(null);
  const [upload, setUpload] = createSignal<number | null>(null);
  const [downloadHistory, setDownloadHistory] = createSignal<Sample[]>([]);
  const [uploadHistory, setUploadHistory] = createSignal<Sample[]>([]);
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
  /**
   * The hero reading: the speed of the phase being measured, else the completed download. A phase without a value yet
   * leaves what stood there: the ping before the download, the download before the upload. Tiles carry every other
   * figure.
   */
  const gauge = (): { value: number | null; kind: "download" | "upload" | "ping" } => {
    if ((state() === "upload" || state() === "verify") && upload() !== null) return { value: upload(), kind: "upload" };
    if (download() !== null) return { value: download(), kind: "download" };
    return { value: running() ? (progress()?.ping_ms ?? null) : null, kind: "ping" };
  };
  /** The gauge's speed, `null` while it shows the ping or nothing. */
  const speed = () => (gauge().kind === "ping" ? null : gauge().value);
  /** A speed in the one form it keeps while the test runs; the final form once nothing moves anymore. */
  const figure = (value: number | null) =>
    value !== null && running() ? formatRunningReading(value, locale()) : formatSpeedTestReading(value, locale());
  const reading = () => {
    const { value, kind } = gauge();
    return kind === "ping" ? formatSpeedTestReading(value, locale()) : figure(value);
  };
  const readingLabel = () => {
    const { value, kind } = gauge();
    if (value === null) return running() ? phaseLabel() : t().pending;
    return kind === "ping" ? `${t().ping} · ms` : kind === "upload" ? "Upload · Mbit/s" : "Download · Mbit/s";
  };
  // Throughput starts at zero; the top is the next round step above every plotted window, so the axis never cuts data.
  const chartCeiling = createMemo(() => {
    const top = Math.max(0, ...[...downloadHistory(), ...uploadHistory()].map((sample) => sample.y));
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
      `Download: ${figure(download())} Mbit/s`,
      `Upload:   ${figure(upload())} Mbit/s`,
      `${t().loaded}: ${formatSpeedTestReading(p?.loaded_latency_ms ?? null, locale())} ms`,
      status(),
    ].join("\n");
  });
  const clearIncomplete = () => {
    if (!completed().includes("download")) {
      setDownload(null);
      setDownloadHistory([]);
    }
    if (!completed().includes("upload")) {
      setUpload(null);
      setUploadHistory([]);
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
      if (event.phase === "ping" || event.phase === "verify" || event.display_mbps === null) return;
      const phase = event.phase;
      (phase === "download" ? setDownload : setUpload)(event.display_mbps);
      // The completing event carries the result, not a point of the course; plotting it would end the line in a cliff.
      if (event.phase_complete) return;
      // A delayed browser callback may arrive just beyond the deadline. Keep samples inside the fixed time axis.
      const x = Math.min(event.elapsed_ms, totalCap()) / 1_000;
      // The engine counts a window only when it starts at or after warmup, so a window ending at warmup is still ramp-up.
      const sample = { x, y: event.display_mbps, ramp: event.elapsed_ms - phaseStart <= PLANS[mode()].warmup };
      // two delayed windows can both land on the end of the axis
      (phase === "download" ? setDownloadHistory : setUploadHistory)((items) => [...items.filter((item) => item.x < x), sample]);
    });
  };
  const run = async () => {
    if (running() || disabled() || !online() || waiting()) return;
    controller = new AbortController();
    const current = controller;
    batch(() => {
      setCopyFailed(false);
      setError(undefined);
      setRetryAt(0);
      setResult(undefined);
      setProgress(undefined);
      setDownload(null);
      setUpload(null);
      setDownloadHistory([]);
      setUploadHistory([]);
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
    state,
    progress,
    download,
    upload,
    downloadHistory,
    uploadHistory,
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
    speed,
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
