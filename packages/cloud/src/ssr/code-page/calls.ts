import { z } from "zod";
import { CODE_RUN_CALL_PAGE_LIMIT } from "../../contracts/code-runs";
import { type CodePageCall, type CodePageInvoke, coreQuery, RunReadSchema } from "./data";
import { codePageMessages } from "./messages";

/** A short readable line for a call result: an error message, or a compact preview of the returned data. */
export const summarizeCallResult = (result: unknown, locale = "en"): string | null => {
  if (result === null || result === undefined) return null;
  if (typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    const error = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
    // An app's refusal for a caller that is not a person; Code receives no message with it, so the page words it.
    if (error?.code === "only_for_people") return codePageMessages.resolve([locale]).t.onlyForPeople;
    if (error?.code === "code_ai_budget_reserved") return codePageMessages.resolve([locale]).t.aiBudgetReserved;
    if (error?.code === "code_ai_daily_budget_limit") return codePageMessages.resolve([locale]).t.aiDailyBudgetRefused;
    if (error?.code === "code_ai_owner_daily_budget_limit") return codePageMessages.resolve([locale]).t.aiOwnerDailyBudgetRefused;
    if (error?.code === "code_ai_budget_limit") return codePageMessages.resolve([locale]).t.aiBudgetRefused;
    const message = typeof error?.message === "string" ? error.message : typeof record.message === "string" ? record.message : null;
    if (message) return message.slice(0, 240);
  }
  const text = typeof result === "string" ? result : JSON.stringify(result);
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
};

const RefSchema = z.object({ type: z.string(), id: z.string() });
const CallRefsSchema = z.object({ refs: z.record(z.string(), RefSchema) });
const CallTargetSchema = z.object({ target: RefSchema });
const BudgetRefusalSchema = z.object({
  error: z.object({ code: z.enum(["code_ai_budget_limit", "code_ai_daily_budget_limit", "code_ai_owner_daily_budget_limit"]) }),
});

type RunContents = NonNullable<z.infer<typeof RunReadSchema>["contents"]>;

const presentCall = (call: RunContents["calls"][number], locale: string): CodePageCall => {
  const target = CallTargetSchema.safeParse(call.call);
  const refs = CallRefsSchema.safeParse(call.call);
  // Only the bridge's classification counts. Read the specific budget code only for a policy refusal.
  const refusal = call.state === "failed" ? (call.refusalKind ?? null) : null;
  const budget = refusal === "policy" ? BudgetRefusalSchema.safeParse(call.result) : null;
  return {
    ordinal: call.ordinal,
    kind: call.kind,
    capability: call.capability,
    target: target.success ? target.data.target : null,
    refs: refs.success ? Object.values(refs.data.refs) : [],
    refusal,
    ...(budget?.success ? { refusalCode: budget.data.error.code } : {}),
    state: call.state,
    summary: summarizeCallResult(call.result, locale),
    startedAt: call.startedAt,
  };
};

/** Fill one batch from Core's actual cursors. A reader or a short run needs just the first request. */
export const loadCodeRunCalls = async (
  invoke: CodePageInvoke,
  codeId: string,
  runId: string,
  after: number,
  size = CODE_RUN_CALL_PAGE_LIMIT,
  locale = "en",
) => {
  const page = (cursor: number, limit: number) => invoke(coreQuery("code.run.read", { codeId, runId, cursor, limit }), RunReadSchema);
  const first = await page(after, size);
  if (!first.ok) return null;
  const { run, contents } = first.data.data;
  if (!contents)
    return { run, calls: [], next: null, input: null, inputTooLarge: false, readable: false, consoleOutput: null, firstRefusedCall: null };
  const calls = contents.calls.map((call) => presentCall(call, locale));
  let next = contents.nextCursor;
  while (next !== null && calls.length < size) {
    const more = await page(next, size - calls.length);
    if (!more.ok || !more.data.data.contents) return null;
    const batch = more.data.data.contents;
    if (!batch.calls.length || (batch.nextCursor !== null && batch.nextCursor <= next)) return null;
    calls.push(...batch.calls.map((call) => presentCall(call, locale)));
    next = batch.nextCursor;
  }
  return {
    run,
    calls,
    next,
    input: contents.inputChunked ? null : contents.input,
    inputTooLarge: contents.inputChunked,
    readable: true,
    consoleOutput: contents.consoleOutput ?? null,
    firstRefusedCall: contents.firstRefusedCall ?? null,
  };
};

/** A failed run's classification needs its first action; at most this many batches are read to find it. */
const CLASSIFY_BATCHES = 5;

/**
 * The first calls of a run for its detail. For a failed run, further batches follow until an action appears or the
 * calls end, so "Run again" and "failed before the first call" never depend on what the person expanded.
 */
export const loadCodeRunCallsForDetail = async (invoke: CodePageInvoke, codeId: string, runId: string, locale = "en") => {
  const first = await loadCodeRunCalls(invoke, codeId, runId, 0, undefined, locale);
  if (!first || !first.readable || first.run.state !== "failed") return first;
  let result = first;
  for (let batch = 1; batch < CLASSIFY_BATCHES && result.next !== null && !result.calls.some((call) => call.kind === "action"); batch++) {
    const more = await loadCodeRunCalls(invoke, codeId, runId, result.next, undefined, locale);
    if (!more || !more.readable) return null;
    result = { ...result, calls: [...result.calls, ...more.calls], next: more.next };
  }
  return result;
};
