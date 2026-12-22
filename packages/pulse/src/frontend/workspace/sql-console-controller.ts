import type { AssistantLaunch } from "@k2b/cloud/ai/browser";
import { useLocale } from "@k2b/ui";
import { type Accessor, createSignal, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { pulseMessages } from "../../messages";
import { SQL_MAX_BYTES, SQL_MAX_PARAMETERS, SqlInputError, sqlParameterNames, validateSqlInput } from "../../sql-params";
import { baseStoreMessages } from "./base-store-messages";
import { launchPulseSqlAssistant, type PulseAssistantLaunchInput } from "./pulse-assistant-launch";
import type { WorkspaceRouteState } from "./routes";
import {
  createSqlRunId,
  type SqlClient,
  SqlClientError,
  type SqlErrorDetails,
  type SqlLimits,
  type SqlParams,
  type SqlResult,
  sqlClient,
} from "./sql-client";

export type SqlConsoleError = { code: string; message?: string; details: SqlErrorDetails; cause?: unknown };
export type SqlRunState =
  | { kind: "empty" | "ready" }
  | { kind: "running"; runId: string }
  | { kind: "ok" }
  | ({ kind: "error" } & SqlConsoleError);
export type SqlStatusBand = {
  kind: "neutral" | "running" | "ok" | "warning" | "error";
  message: string;
  /** Short status heading; an optional diagnosis supplies the full recovery explanation. */
  title?: string;
  diagnosis?: { title: string; message: string; kind?: "error" };
  action?: {
    kind: "retry" | "cancel" | "focus-parameter" | "retry-assistant" | "retry-limits";
    label: string;
    run: () => void | Promise<unknown>;
    parameterName?: string;
  };
};
export type SqlConsoleClock = { now: () => number; schedule: (callback: () => void, delayMs: number) => () => void };
export type SqlConsoleControllerOptions = {
  base: { id: string; name: string };
  initial?: { sql?: string; params?: SqlParams; limits?: SqlLimits | null; error?: SqlConsoleError | null };
  /** In a Solid owner the default is the inherited UI locale. */
  locale?: Accessor<string>;
  client?: SqlClient;
  clock?: SqlConsoleClock;
  newRunId?: () => string;
  launchAssistant?: (input: PulseAssistantLaunchInput) => Promise<AssistantLaunch>;
  onAssistantLaunched?: (launch: AssistantLaunch) => void;
  onRouteChange?: (state: WorkspaceRouteState) => void;
  focusParameter?: (name: string) => void;
};
export const sqlConsoleInitialState = (
  route: WorkspaceRouteState,
  snapshot?: { limits: SqlLimits | null; error: SqlConsoleError | null },
): NonNullable<SqlConsoleControllerOptions["initial"]> => ({
  sql: route.sql ?? "",
  params: { ...route.params },
  limits: snapshot?.limits ?? null,
  error: snapshot?.error ?? null,
});

const systemClock: SqlConsoleClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};
const normalizeError = (error: unknown): SqlConsoleError =>
  error instanceof SqlClientError
    ? { code: error.code, message: error.message, details: error.details, cause: error }
    : error instanceof SqlInputError
      ? { code: error.code, message: error.message, details: { line: error.line, column: error.column }, cause: error }
      : { code: "REQUEST_FAILED", details: {}, cause: error };

/** Scanner errors during an incomplete edit never become run errors. Keep any complete prefix. */
export const consoleSqlParameterNames = (sql: string): string[] => {
  try {
    return sqlParameterNames(sql).filter((name) => name !== "base_tz");
  } catch (error) {
    if (!(error instanceof SqlInputError) || !error.line || !error.column) return [];
    const starts = [...sql.matchAll(/\r\n|\r|\n/g)];
    const newline = starts[error.line - 2];
    const offset = (error.line > 1 && newline ? newline.index + newline[0].length : 0) + error.column - 1;
    // Only the parameter-discovery copy ignores parentheses. Their contents and
    // offsets stay intact; the original SQL still goes through strict validation.
    // This also preserves fields inside an unfinished group while typing.
    try {
      return sqlParameterNames(sql.slice(0, offset).replace(/[()]/g, " ")).filter((name) => name !== "base_tz");
    } catch {
      return [];
    }
  }
};

export const createSqlConsoleController = (options: SqlConsoleControllerOptions) => {
  const locale = options.locale ?? useLocale();
  const t = () => pulseMessages.resolve([locale()]).t;
  const client = options.client ?? sqlClient;
  const clock = options.clock ?? systemClock;
  const initial = options.initial;
  const [sql, setText] = createSignal(initial?.sql ?? "");
  const [parameterValues, setValues] = createSignal<SqlParams>({ ...initial?.params });
  const [limits, setLimits] = createSignal<SqlLimits | null>(initial?.limits ?? null);
  const [state, setState] = createSignal<SqlRunState>({ kind: sql().trim() ? "ready" : "empty" });
  const [lastResult, setResult] = createSignal<SqlResult | null>(null);
  const [quotaResetAt, setQuotaResetAt] = createSignal<string | null>(null);
  const [limitsError, setLimitsError] = createSignal<SqlConsoleError | null>(initial?.error ?? null);
  const [limitsLoading, setLimitsLoading] = createSignal(false);
  const [assistantState, setAssistantState] = createSignal<"idle" | "launching" | "failed">("idle");
  const parameterNames = () => consoleSqlParameterNames(sql());
  const activeParams = (): SqlParams =>
    Object.fromEntries(
      parameterNames()
        .filter((name) => Object.hasOwn(parameterValues(), name))
        .map((name) => [name, parameterValues()[name]!]),
    );
  let disposed = false;
  // One bounded, in-memory history per mounted base. Never retain result data or write the list to storage.
  type Run = { id: string; at: number; sql: string; params: SqlParams; status: "running" | "ok" | "error" | "cancelled" };
  const [history, setHistory] = createSignal<Run[]>([]);
  const finish = (id: string, status: Run["status"]) =>
    setHistory((runs) => runs.map((entry) => (entry.id === id ? { ...entry, status } : entry)));
  // Only warn before discarding work that the user cannot get back from this console.
  const hasDraft = () => {
    if (!sql().trim()) return false;
    const params = activeParams();
    const names = Object.keys(params);
    return !history().some(
      (run) =>
        run.sql === sql() && names.length === Object.keys(run.params).length && names.every((key) => params[key] === run.params[key]),
    );
  };
  const recall = (entry: Run) => {
    if (disposed || activeRun || !history().includes(entry)) return;
    setText(entry.sql);
    setValues(entry.params);
    edit();
  };
  let activeRun: { id: string; abort: AbortController } | null = null;
  const [elapsedSeconds, setElapsedSeconds] = createSignal(0);
  let stopRunTimer: (() => void) | undefined;
  let stopQuotaTimer: (() => void) | undefined;
  const lifetime = new AbortController();
  let limitsVersion = 0;
  let contentVersion = 0;
  const isStateError = (code: string) => {
    const current = state();
    return current.kind === "error" && current.code === code;
  };
  const quotaBlocked = () => quotaResetAt() !== null;
  const canRun = () => !disposed && !!sql().trim() && state().kind !== "running" && !quotaBlocked();
  const syncRoute = () => options.onRouteChange?.({ view: "sql", sourceId: "", sql: sql(), params: activeParams() });
  const blockUntil = (resetAt: string | undefined, retryAfter?: number) => {
    const at =
      resetAt && Number.isFinite(Date.parse(resetAt))
        ? Date.parse(resetAt)
        : retryAfter !== undefined
          ? clock.now() + retryAfter * 1000
          : null;
    if (at === null || at <= clock.now()) return;
    stopQuotaTimer?.();
    setQuotaResetAt(new Date(at).toISOString());
    // SSR publishes the block but must not leave a per-request timer behind.
    if (isServer && !options.clock) return;
    stopQuotaTimer = clock.schedule(() => {
      if (disposed) return;
      setQuotaResetAt(null);
      if (isStateError("QUOTA")) setState({ kind: sql().trim() ? "ready" : "empty" });
    }, at - clock.now());
  };
  const acceptLimits = (value: SqlLimits) => {
    setLimits(value);
    setLimitsError(null);
    if (value.queriesUsed >= value.queriesPerHour) blockUntil(value.resetAt);
  };
  if (limits()) acceptLimits(limits()!);
  if (initial?.error?.code === "QUOTA") blockUntil(initial.error.details.resetAt, initial.error.details.retryAfter);
  const refreshLimits = async () => {
    const version = ++limitsVersion;
    setLimitsLoading(true);
    try {
      const value = await client.limits(options.base.id, lifetime.signal);
      if (!disposed && version === limitsVersion) acceptLimits(value);
    } catch (error) {
      if (!disposed && version === limitsVersion) setLimitsError(normalizeError(error));
    } finally {
      if (!disposed && version === limitsVersion) setLimitsLoading(false);
    }
  };
  const edit = () => {
    contentVersion++;
    setResult(null);
    if (!activeRun) setState({ kind: sql().trim() ? "ready" : "empty" });
    syncRoute();
  };
  const setSql = (value: string) => {
    if (disposed) return;
    setText(value);
    edit();
  };
  const setParameter = (name: string, value: string) => {
    if (disposed || name === "base_tz") return;
    setValues((values) => ({ ...values, [name]: value }));
    edit();
  };
  const checkedInput = () => {
    const params = activeParams();
    try {
      validateSqlInput(sql(), params);
      return { sql: sql(), params };
    } catch (error) {
      const normalized = normalizeError(error);
      if (normalized.code === "PARAMETER_MISSING")
        normalized.details.parameterName = parameterNames().find((name) => !Object.hasOwn(params, name));
      setState({ kind: "error", ...normalized });
      return null;
    }
  };
  const run = async () => {
    if (!canRun()) return;
    const input = checkedInput();
    if (!input) return;
    const id = (options.newRunId ?? createSqlRunId)();
    const abort = new AbortController();
    activeRun = { id, abort };
    const editAtRun = contentVersion;
    ++limitsVersion; // An older GET must never replace the newer run's quota snapshot.
    setLimitsLoading(false);
    setState({ kind: "running", runId: id });
    const startedAt = clock.now();
    // At most 20 drafts, each bounded by the SQL and parameter input limits.
    setHistory((runs) => [{ ...input, id, at: startedAt, status: "running" as const }, ...runs.slice(0, 19)]);
    setElapsedSeconds(0);
    const tick = () => {
      if (disposed || activeRun?.id !== id) return;
      setElapsedSeconds(Math.max(0, Math.floor((clock.now() - startedAt) / 1000)));
      stopRunTimer = clock.schedule(tick, 1000);
    };
    stopRunTimer = clock.schedule(tick, 1000);
    try {
      const result = await client.run(options.base.id, { ...input, runId: id }, abort.signal);
      if (disposed || activeRun?.id !== id) return;
      finish(id, "ok");
      if (editAtRun === contentVersion) setResult(result);
      ++limitsVersion;
      setLimitsLoading(false);
      acceptLimits(result.limits);
      setState({ kind: editAtRun === contentVersion ? "ok" : sql().trim() ? "ready" : "empty" });
    } catch (error) {
      if (disposed || activeRun?.id !== id) return;
      finish(id, "error");
      const failure = normalizeError(error);
      if (failure.code === "QUOTA") {
        blockUntil(failure.details.resetAt, failure.details.retryAfter);
        void refreshLimits();
      }
      setState(editAtRun === contentVersion ? { kind: "error", ...failure } : { kind: sql().trim() ? "ready" : "empty" });
    } finally {
      if (activeRun?.id === id) {
        stopRunTimer?.();
        stopRunTimer = undefined;
        activeRun = null;
      }
    }
  };
  const cancel = async () => {
    const running = activeRun;
    if (!running || disposed) return;
    // Start cancellation with its own signal before aborting the response stream.
    const cancellation = client.cancel(options.base.id, running.id, lifetime.signal);
    activeRun = null;
    stopRunTimer?.();
    stopRunTimer = undefined;
    finish(running.id, "cancelled");
    running.abort.abort();
    setState({ kind: "error", code: "CANCELLED", details: {} });
    try {
      await cancellation;
    } catch (error) {
      if (!disposed && isStateError("CANCELLED")) setState({ kind: "error", ...normalizeError(error) });
    }
  };
  const launchAssistant = async () => {
    if (disposed || assistantState() === "launching") return;
    setAssistantState("launching");
    try {
      const launched = await (options.launchAssistant ?? launchPulseSqlAssistant)({
        base: options.base,
        sql: sql(),
        params: activeParams(),
        locale: locale(),
      });
      if (disposed) return;
      setAssistantState("idle");
      options.onAssistantLaunched?.(launched);
    } catch {
      if (!disposed) setAssistantState("failed");
    }
  };
  const number = (value: number, maximumFractionDigits = 1) => new Intl.NumberFormat(locale(), { maximumFractionDigits }).format(value);
  const inputByteCount = () => new TextEncoder().encode(sql()).length;
  const inputBytesOverLimit = () => inputByteCount() > SQL_MAX_BYTES;
  const inputParametersOverLimit = () => parameterNames().length > SQL_MAX_PARAMETERS;
  const inputBytes = () => t().sqlInputBytes({ used: number(inputByteCount() / 1024), max: number(SQL_MAX_BYTES / 1024) });
  const inputParameters = () => t().sqlInputParameters({ used: number(parameterNames().length, 0), max: number(SQL_MAX_PARAMETERS, 0) });
  const limitSegments = () => {
    const value = limits();
    if (!value) return [];
    const storeT = baseStoreMessages.resolve([locale()]).t;
    const messages = t();
    return [
      {
        kind: "profile",
        text: messages.sqlLimitProfile({
          profile: { small: storeT.profileSmall, normal: storeT.profileNormal, large: storeT.profileLarge }[value.profile],
        }),
        separator: "",
      },
      { kind: "memory", text: messages.sqlLimitMemory({ memory: number(value.memoryBytes / 1_000_000_000) }), separator: ", " },
      { kind: "time", text: messages.sqlLimitTime({ seconds: number(value.timeSeconds) }), separator: " · " },
      {
        kind: "result",
        text: messages.sqlLimitResult({ rows: number(value.maxRows, 0), result: number(value.maxResultBytes / 1024 ** 2) }),
        separator: " · ",
      },
      {
        kind: "quota",
        text: messages.sqlLimitQuota({ used: number(value.queriesUsed, 0), quota: number(value.queriesPerHour, 0) }),
        separator: " · ",
      },
      {
        kind: "queue",
        text: messages.sqlLimitQueue({
          baseSlots: number(value.baseSlots, 0),
          cloudSlots: number(value.cloudSlots, 0),
          waiting: number(value.maxWaiting, 0),
          wait: number(value.waitMs / 1000),
        }),
        separator: "",
      },
    ];
  };
  const limitsLine = () =>
    limitSegments()
      .map((segment) => segment.text + segment.separator)
      .join("");
  // The field and its visible diagnosis share this source, independent of status priority.
  const missingParameter = () => {
    const current = state();
    if (current.kind !== "error" || !current.details.parameterName) return null;
    return { name: current.details.parameterName, message: t().sqlMissingHelp({ name: current.details.parameterName }) };
  };
  const assistantBand = (): SqlStatusBand | null => {
    const messages = t();
    if (assistantState() === "launching") return { kind: "running", message: messages.sqlAssistantLaunching };
    if (assistantState() === "failed")
      return {
        kind: "error",
        message: messages.sqlAssistantFailureTitle,
        action: { kind: "retry-assistant", label: messages.sqlRetry, run: launchAssistant },
      };
    return null;
  };
  const quotaBand = (): SqlStatusBand | null => {
    const messages = t();
    if (quotaBlocked())
      return {
        kind: "warning",
        title: messages.sqlQuota,
        message: `${messages.sqlQuotaReset({
          resetAt: new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(
            new Date(quotaResetAt()!),
          ),
        })}${limitsError() ? ` · ${messages.sqlUsageRefreshFailed}` : ""}`,
        diagnosis: {
          title: messages.sqlQuota,
          message: `${messages.sqlQuotaReset({ resetAt: new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date(quotaResetAt()!)) })}. ${messages.sqlQuotaHelp}${limitsError() ? ` ${messages.sqlUsageRefreshFailed}` : ""}`,
        },
        action: limitsError() ? { kind: "retry-limits", label: messages.sqlRetry, run: refreshLimits } : undefined,
      };
    return null;
  };
  const runErrorBand = (): SqlStatusBand | null => {
    const messages = t();
    const current = state();
    if (current.kind === "error") {
      const detail = current.details;
      const byCode: Record<string, string> = {
        SQL_ERROR: detail.line
          ? messages.sqlErrorPosition({ line: number(detail.line, 0), column: detail.column ? number(detail.column, 0) : undefined })
          : messages.sqlError,
        TIME_LIMIT: messages.sqlTimeLimit,
        MEMORY_LIMIT: messages.sqlMemoryLimit,
        RESULT_TOO_LARGE: messages.sqlResultTooLarge,
        INPUT_TOO_LARGE: `${messages.sqlInputTooLarge} · ${inputBytes()} · ${messages.sqlInputParameters({ used: number(parameterNames().length, 0), max: number(SQL_MAX_PARAMETERS, 0) })}`,
        PARAMETER_MISSING: messages.sqlMissingParameter({ name: detail.parameterName ?? "" }),
        BUSY: messages.sqlBusy,
        QUEUE_FULL: messages.sqlQueueFull,
        QUOTA: messages.sqlQuota,
        STORE_UNAVAILABLE: messages.sqlStoreUnavailable,
        NO_READ_ACCESS: messages.sqlNoReadAccess,
        CANCELLED: messages.sqlCancelled,
      };
      const value = limits();
      const profile = value
        ? baseStoreMessages.resolve([locale()]).t[
            ({ small: "profileSmall", normal: "profileNormal", large: "profileLarge" } as const)[value.profile]
          ]
        : "";
      const time = value ? messages.sqlProfileTime({ profile, seconds: number(value.timeSeconds) }) : "";
      const memory = value ? messages.sqlProfileMemory({ profile, memory: number(value.memoryBytes / 1e9) }) : "";
      const presentations: Record<string, { title: string; message: string; diagnosis: NonNullable<SqlStatusBand["diagnosis"]> }> = {
        TIME_LIMIT: {
          title: messages.sqlTimeLimit,
          message: time || messages.sqlTimeLimit,
          diagnosis: { title: messages.sqlTimeLimit, message: [time, messages.sqlTimeHelp].filter(Boolean).join(". ") },
        },
        MEMORY_LIMIT: {
          title: messages.sqlMemoryTitle,
          message: memory || messages.sqlMemoryTitle,
          diagnosis: { title: messages.sqlMemoryTitle, message: [memory, messages.sqlMemoryHelp].filter(Boolean).join(". ") },
        },
        BUSY: {
          title: messages.sqlBusyTitle,
          message: messages.sqlBusyDetail,
          diagnosis: { title: messages.sqlBusyTitle, message: messages.sqlBusyHelp, kind: "error" },
        },
        QUEUE_FULL: {
          title: messages.sqlBusyTitle,
          message: messages.sqlQueueDetail,
          diagnosis: { title: messages.sqlBusyTitle, message: messages.sqlQueueHelp, kind: "error" },
        },
        STORE_UNAVAILABLE: {
          title: messages.sqlStoreUnavailable,
          message: messages.sqlStoreUnavailable,
          diagnosis: { title: messages.sqlStoreUnavailable, message: messages.sqlStoreHelp },
        },
        NO_READ_ACCESS: {
          title: messages.sqlNoReadTitle,
          message: messages.sqlNoReadTitle,
          diagnosis: { title: messages.sqlNoReadTitle, message: messages.sqlNoReadAccess },
        },
      };
      const action =
        current.code === "PARAMETER_MISSING" && detail.parameterName
          ? {
              kind: "focus-parameter" as const,
              label: messages.sqlParameterFocus,
              parameterName: detail.parameterName,
              run: () => options.focusParameter?.(detail.parameterName!),
            }
          : ["INPUT_TOO_LARGE", "NO_READ_ACCESS", "QUOTA"].includes(current.code)
            ? undefined
            : { kind: "retry" as const, label: messages.sqlRetry, run };
      return {
        title:
          current.code === "PARAMETER_MISSING"
            ? messages.sqlParameterMissing
            : current.code === "SQL_ERROR"
              ? messages.sqlError
              : current.code === "INPUT_TOO_LARGE"
                ? messages.sqlInputTooLargeTitle
                : (byCode[current.code] ?? messages.sqlRequestFailed),
        kind: ["BUSY", "QUEUE_FULL", "QUOTA", "CANCELLED"].includes(current.code) ? "warning" : "error",
        message:
          current.code === "SQL_ERROR" && current.message
            ? `${byCode.SQL_ERROR} · ${current.message}`
            : (byCode[current.code] ?? messages.sqlRequestFailed),
        ...presentations[current.code],
        action,
      };
    }
    return null;
  };
  const limitsErrorBand = (): SqlStatusBand | null => {
    const messages = t();
    if (limitsError())
      return {
        kind: "error",
        message:
          limitsError()?.code === "NO_READ_ACCESS"
            ? messages.sqlNoReadAccess
            : limitsError()?.code === "STORE_UNAVAILABLE"
              ? messages.sqlStoreUnavailable
              : messages.sqlRequestFailed,
        action: { kind: "retry-limits", label: messages.sqlRetry, run: refreshLimits },
      };
    return null;
  };
  const statusBand = (): SqlStatusBand => {
    const messages = t();
    const current = state();
    if (current.kind === "running")
      return { kind: "running", message: messages.sqlRunning, action: { kind: "cancel", label: messages.sqlCancel, run: cancel } };
    const failure = assistantBand() ?? quotaBand() ?? runErrorBand() ?? limitsErrorBand();
    if (failure) return failure;
    const result = lastResult();
    if (current.kind === "ok" && result)
      return {
        kind: result.truncated ? "warning" : "ok",
        title: result.truncated ? messages.sqlTruncated : undefined,
        message: `${messages.sqlResultSummary({ rows: number(result.rowCount, 0), elapsed: number(result.stats.elapsedMs), read: number(result.stats.readBytes / 1024 ** 2) })}`,
      };
    return { kind: "neutral", message: current.kind === "empty" ? messages.sqlEmpty : messages.sqlReady };
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopRunTimer?.();
    stopRunTimer = undefined;
    stopQuotaTimer?.();
    lifetime.abort();
    activeRun?.abort.abort();
    activeRun = null;
  };
  onCleanup(dispose);
  onMount(() => {
    if (!initial?.limits && !initial?.error) void refreshLimits();
  });
  return {
    sql,
    setSql,
    history,
    hasDraft,
    recall,
    parameterNames,
    parameterValues,
    setParameter,
    state,
    lastResult,
    limits,
    limitsLoading,
    limitsError,
    refreshLimits,
    quotaResetAt,
    quotaBlocked,
    canRun,
    inputBytes,
    inputBytesOverLimit,
    inputParametersOverLimit,
    inputParameters,
    limitSegments,
    limitsLine,
    statusBand,
    runningElapsedText: () => t().sqlRequestElapsed({ seconds: number(elapsedSeconds(), 0) }),
    missingParameter,
    assistantBand,
    quotaBand,
    runErrorBand,
    limitsErrorBand,
    run,
    cancel,
    retry: run,
    assistantState,
    launchAssistant,
    retryAssistant: launchAssistant,
    dispose,
  };
};
export type SqlConsoleController = ReturnType<typeof createSqlConsoleController>;
