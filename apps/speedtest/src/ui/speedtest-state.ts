import { useLocale } from "@k2b/ui";
import { batch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { createBrowserTransport } from "../browser";
import { DEFAULT_SERVER, type Mode, PLANS, type Progress, type Result, runSpeedtest, SpeedtestError } from "../engine";
import { remainingSeconds } from "../report";
import { formatRunningReading, formatSpeedTestReading } from "./format";
import { speedTestMessages } from "./messages";

export type SpeedtestPhase = "idle" | "ping" | "download" | "upload" | "verify" | "done" | "cancelled" | "error";
type State = SpeedtestPhase;
/** A calm value of the course: seconds since the start, Mbit/s, and whether it belongs to the ramp-up. */
type Sample = { x: number; y: number; ramp: boolean };
export type CliVariant = "cloud" | "bun" | "node";
export type SpeedtestProps = { server?: string; enabled?: boolean; initialCliVariant?: CliVariant };
/** The shortest time between two changes of the shown ping. */
const PING_MS = 500;
/** Three significant figures and their point. */
const PING_CHARS = 4;
/** How long the finished ping stays in the gauge at least, before the speed of the download takes its place. */
const PING_HOLD_MS = 1_000;
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function speedtestSnippet(variant: CliVariant, server: string, mode: Mode) {
  if (variant === "cloud") return `cld tools speedtest --server ${shellQuote(server)} --mode ${mode}`;
  return `curl -fsS ${shellQuote(`${server}/cli`)} -o speedtest.mjs && ${variant === "bun" ? "bun" : "node"} speedtest.mjs --server ${shellQuote(server)} --mode ${mode}`;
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
  /** The ping the page shows: while it is measured, the median so far, changed at most twice a second. */
  const [ping, setPing] = createSignal<number | null>(null);
  let pingAt = 0;
  /** The finished ping still stands in the gauge: the download has no speed yet, or the ping has not stood long enough. */
  const [pingHeld, setPingHeld] = createSignal(false);
  let pingDoneAt = 0;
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
  /** The server draws the start before the page's code runs, and a click then would be lost: it waits for the code. */
  const [alive, setAlive] = createSignal(false);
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
  const remaining = () => remainingSeconds(progress()?.remaining_ms ?? totalCap());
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
   * The hero reading. While the ping is measured it is the ping, and the finished ping stays until the download has a
   * speed. Then it is the speed of the phase being measured: every phase starts at zero and a finished test returns to
   * it; the results stand in the tiles. A stopped or failed test leaves no figure. `speed` is `null` whenever the arc
   * stays empty and `text` stands as it is.
   */
  const gauge = (): { speed: number | null; text: string; label: string; unit?: string } => {
    const still = (value: number | null, label: string) => ({ speed: value, text: figure(value), label });
    if (state() === "done") return still(0, t().phaseDone);
    if (!running()) return still(null, t().pending);
    if (state() === "ping" || pingHeld())
      return { speed: null, text: formatSpeedTestReading(ping(), locale()), label: pingHeld() ? t().ping : phaseLabel(), unit: "ms" };
    if (state() === "download" && download() !== null) return still(download(), "Download · Mbit/s");
    if (state() === "upload" && upload() !== null) return still(upload(), "Upload · Mbit/s");
    return still(0, phaseLabel());
  };
  /** A speed in the one form it keeps while the test runs; the final form once nothing moves anymore. */
  const figure = (value: number | null) =>
    value !== null && running() ? formatRunningReading(value, locale()) : formatSpeedTestReading(value, locale());
  // Throughput starts at zero; the top is the next round step above every plotted window, so the axis never cuts data.
  const chartCeiling = createMemo(() => {
    const top = Math.max(0, ...[...downloadHistory(), ...uploadHistory()].map((sample) => sample.y));
    if (top <= 0) return 100;
    const magnitude = 10 ** Math.floor(Math.log10(top));
    return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((step) => step * magnitude).find((limit) => limit >= top * 1.05) ?? magnitude * 10;
  });
  const pingText = () => {
    const text = formatSpeedTestReading(ping(), locale());
    return state() === "ping" ? text.padStart(PING_CHARS) : text;
  };
  const snippet = createMemo(() => speedtestSnippet(cliVariant(), server(), mode()));
  const finalJson = () => JSON.stringify(result() ?? null, null, 2);
  const terminal = createMemo(() => {
    if (json()) return `${snippet()} --json\n${result() ? finalJson() : `# ${status()}`}`;
    const p = progress();
    return [
      snippet(),
      `${t().server}: ${server()}`,
      `${t().ping}: ${pingText()} ms · ${t().jitter}: ${formatSpeedTestReading(done("ping") ? (p?.jitter_ms ?? null) : null, locale())} ms`,
      `Download: ${figure(download())} Mbit/s`,
      `Upload:   ${figure(upload())} Mbit/s`,
      `${t().loaded}: ${formatSpeedTestReading(p?.loaded_latency_ms ?? null, locale())} ms`,
      status(),
    ].join("\n");
  });
  const clearIncomplete = () => {
    if (!completed().includes("ping")) setPing(null);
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
      if (event.phase === "ping" && (event.phase_complete || ping() === null || event.elapsed_ms - pingAt >= PING_MS)) {
        setPing(event.ping_ms);
        pingAt = event.elapsed_ms;
      }
      if (event.phase === "ping") {
        if (!event.phase_complete) return;
        setPingHeld(true);
        pingDoneAt = event.elapsed_ms;
        return;
      }
      // the measurement does not wait for the gauge: it is the ping that leaves late, when the download has a speed
      const shown = event.phase === "download" && (event.display_mbps === null || event.elapsed_ms - pingDoneAt < PING_HOLD_MS);
      if (!shown) setPingHeld(false);
      if (event.phase === "verify" || event.display_mbps === null) return;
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
      setPing(null);
      setPingHeld(false);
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
    setAlive(true);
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
    ping,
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
    alive,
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
    gauge,
    chartCeiling,
    snippet,
    finalJson,
    terminal,
    stop,
    run,
  };
}

export type Speedtest = ReturnType<typeof createSpeedtest>;
