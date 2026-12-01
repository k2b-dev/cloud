// What the head of a mailbox's Code page says, from the data the Code page already read. Pure, without UI imports.
import type { CodePageData } from "@k2b/cloud/ssr/code-page";

/** A count over the runs the page read; `atLeast` when those runs do not reach back over the whole span. */
export type MailCodeRunCount = { count: number; atLeast: boolean };

export type MailCodeHead = {
  /** The Code's state; `none` without Code, `unknown` when Core could not answer or the person may not see it. */
  state: "active" | "paused" | "draft" | "deleting" | "none" | "unknown";
  /** Automations of the running version; null without one or when they could not be read. */
  automations: number | null;
  /** The newest version: who saved it and when; null without one. */
  changed: { name: string | null; at: string } | null;
  /** Runs that started today in the person's zone; null when the runs could not be read. */
  runsToday: MailCodeRunCount | null;
  /** Failed runs of the last seven days; null when the runs could not be read. */
  failures: MailCodeRunCount | null;
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const dayIn = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

/**
 * The head's meta line and facts. The page reads the newest runs (one page, `loadCodePage`), never a count of its own:
 * when that page is full and its oldest run still lies inside the span, the count says "at least" (`atLeast`).
 */
export const mailCodeHead = (code: CodePageData): MailCodeHead => {
  const state = code.state;
  if (state.kind === "none") return { state: "none", automations: null, changed: null, runsToday: null, failures: null };
  if (state.kind !== "ready") return { state: "unknown", automations: null, changed: null, runsToday: null, failures: null };
  const timeZone = code.dates.timeZone ?? "UTC";
  const now = Date.parse(code.dates.now);
  const today = dayIn(code.dates.now, timeZone);
  const runs = state.runs;
  const count = (inSpan: (createdAt: string) => boolean, counts: (run: NonNullable<typeof runs>["items"][number]) => boolean) => {
    if (!runs) return null;
    const oldest = runs.items.at(-1);
    return {
      count: runs.items.filter((run) => inSpan(run.createdAt) && counts(run)).length,
      atLeast: runs.nextCursor !== null && oldest !== undefined && inSpan(oldest.createdAt),
    };
  };
  const newest = state.versions[0] ?? null;
  return {
    state: state.code.state,
    automations: state.code.activeVersionId && state.automations ? state.automations.length : null,
    changed: newest ? { name: newest.createdBy?.name ?? null, at: newest.createdAt } : null,
    runsToday: count(
      (createdAt) => dayIn(createdAt, timeZone) === today,
      () => true,
    ),
    failures: count(
      (createdAt) => now - Date.parse(createdAt) <= WEEK_MS,
      (run) => run.state === "failed",
    ),
  };
};

/** The tab of the Code page the address opens: the Code itself, processing existing mail, or the retired rules. */
export type MailCodeTab = "code" | "catchUp" | "history";
