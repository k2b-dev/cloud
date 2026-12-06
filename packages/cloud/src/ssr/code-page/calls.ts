import { z } from "zod";
import { type CodePageCall, type CodePageInvoke, coreQuery, RunReadSchema } from "./data";
import { codePageMessages } from "./messages";

/** Calls load in batches; "Show more calls" continues. Core returns one call per request. */
export const CODE_PAGE_CALL_BATCH = 20;

/** A short readable line for a call result: an error message, or a compact preview of the returned data. */
export const summarizeCallResult = (result: unknown, locale = "en"): string | null => {
  if (result === null || result === undefined) return null;
  if (typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    const error = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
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

const callRefs = (call: unknown): { type: string; id: string }[] => {
  const parsed = z.object({ refs: z.record(z.string(), z.object({ type: z.string(), id: z.string() })) }).safeParse(call);
  return parsed.success ? Object.values(parsed.data.refs) : [];
};

const callTarget = (call: unknown): { type: string; id: string } | null => {
  const parsed = z.object({ target: z.object({ type: z.string(), id: z.string() }) }).safeParse(call);
  return parsed.success ? parsed.data.target : null;
};

/** One batch of calls, read in parallel: a call page starts after the given ordinal. */
export const loadCodeRunCalls = async (
  invoke: CodePageInvoke,
  codeId: string,
  runId: string,
  after: number,
  size = CODE_PAGE_CALL_BATCH,
  locale = "en",
): Promise<{
  run: z.infer<typeof RunReadSchema>["run"];
  calls: CodePageCall[];
  next: number | null;
  input: unknown;
  inputTooLarge: boolean;
  readable: boolean;
  consoleOutput: NonNullable<z.infer<typeof RunReadSchema>["contents"]>["consoleOutput"] | null;
  /** The run's first target refusal with its target, for editors; null otherwise. */
  firstRefusedCall: NonNullable<z.infer<typeof RunReadSchema>["contents"]>["firstRefusedCall"] | null;
} | null> => {
  const pages = await Promise.all(
    Array.from({ length: size }, (_, index) => invoke(coreQuery("code.run.read", { codeId, runId, cursor: after + index }), RunReadSchema)),
  );
  const first = pages[0];
  if (!first?.ok) return null;
  const contents = first.data.data.contents;
  const run = first.data.data.run;
  if (!contents)
    return { run, calls: [], next: null, input: null, inputTooLarge: false, readable: false, consoleOutput: null, firstRefusedCall: null };
  const calls: CodePageCall[] = [];
  let next: number | null = null;
  for (const page of pages) {
    if (!page.ok || !page.data.data.contents) break;
    const call = page.data.data.contents.calls[0];
    if (!call) break;
    const budgetRefusal = z
      .object({
        error: z.object({ code: z.enum(["code_ai_budget_limit", "code_ai_daily_budget_limit", "code_ai_owner_daily_budget_limit"]) }),
      })
      .safeParse(call.result);
    calls.push({
      ordinal: call.ordinal,
      kind: call.kind,
      capability: call.capability,
      target: callTarget(call.call),
      refs: callRefs(call.call),
      // Only the bridge's classification counts; the page never guesses from a result.
      refusal: call.state === "failed" ? (call.refusalKind ?? null) : null,
      ...(call.state === "failed" && call.refusalKind === "policy" && budgetRefusal.success
        ? { refusalCode: budgetRefusal.data.error.code }
        : {}),
      state: call.state,
      summary: summarizeCallResult(call.result, locale),
      startedAt: call.startedAt,
    });
    next = page.data.data.contents.nextCursor;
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
    if (!more) break;
    result = { ...result, calls: [...result.calls, ...more.calls], next: more.next };
  }
  return result;
};
