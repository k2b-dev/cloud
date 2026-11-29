import type { MarkProps } from "@k2b/ui/v2";
import type { PublicTable } from "../../../api/public-dto";
import type { PublicWorkflow, PublicWorkflowRun, PublicWorkflowTriggerRuntimeState } from "../workspace/workspace-public-state-model";
import { workflowMessages } from "./messages";
import { workflowRunStatusLabel } from "./workflow-display";

// the colours of a state: green where it went well, red where it failed, amber where a person must look
const OK = "#15803d";
const BAD = "#dc2626";
const WARN = "#d97706";
const QUIET = "#64748b";

/**
 * A run's state as its mark: the same sign leads its row and its open head, its word is the mark's name.
 * k2b-ui gap: a row has no state dot as its lead (the mockup's "Zustandspunkt"); the state's mark stands there.
 */
export const runStateMark = (status: PublicWorkflowRun["status"], locale: string): MarkProps => {
  const label = workflowRunStatusLabel(status, locale);
  if (status === "succeeded") return { icon: "check", color: OK, label };
  if (status === "failed") return { icon: "alert-circle", color: BAD, label };
  if (status === "needs_attention") return { icon: "alert-triangle", color: WARN, label };
  if (status === "canceled") return { icon: "player-stop", color: QUIET, label };
  if (status === "waiting") return { icon: "hourglass", color: WARN, label };
  return { icon: status === "running" ? "player-play" : "clock", color: QUIET, label };
};

/** The tone of a run's state dot: green where it went well, red where it failed, amber where a person must look. */
export const runTone = (status: PublicWorkflowRun["status"]): "ok" | "bad" | "warn" | undefined =>
  status === "succeeded" ? "ok" : status === "failed" ? "bad" : status === "needs_attention" || status === "waiting" ? "warn" : undefined;

/**
 * How long something took: the page's number with the SI symbol, "2,6 s", "340 ms", "3 min" (the same in every
 * language; Intl's German units write "Sek."); "–" while it is not done.
 */
export const durationText = (ms: number | null, locale: string): string => {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "–";
  const unit = (value: number, symbol: string, digits = 0) =>
    `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${symbol}`;
  if (ms < 1000) return unit(ms, "ms");
  if (ms < 60_000) return unit(ms / 1000, "s", ms < 10_000 ? 1 : 0);
  return unit(ms / 60_000, "min");
};

export const runDurationMs = (run: Pick<PublicWorkflowRun, "startedAt" | "finishedAt">): number | null =>
  run.startedAt && run.finishedAt ? new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime() : null;

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** When a run started, short: the time today, "gestern" yesterday, else the day. */
export const runTimeText = (value: string, locale: string): string => {
  const date = new Date(value);
  const today = new Date();
  if (dayKey(date) === dayKey(today)) return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(date) === dayKey(yesterday)) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit" }).format(date);
};

const scheduleDate = (value: string, timezone: string, locale: string): string => {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: timezone }).format(new Date(value));
  } catch {
    return value;
  }
};

/**
 * When the workflow starts and what it does, in one sentence: from its triggers as they run now (or as its plan says
 * while they are not read yet) and its description.
 */
export const workflowSentence = (
  workflow: PublicWorkflow,
  triggers: PublicWorkflowTriggerRuntimeState | null,
  tables: PublicTable[],
  locale: string,
): string => {
  const { t } = workflowMessages.resolve([locale]);
  const tableName = (id: string | null) =>
    id ? (tables.find((table) => table.id === id)?.name ?? t.unavailableTable) : t.anyAccessibleTable;
  const starts = [
    ...(triggers?.recordEvents ?? []).map((trigger) =>
      t.startsOnRecordEvent({ event: trigger.event, table: tableName(trigger.tableId), filtered: trigger.hasFilter }),
    ),
    ...(triggers?.schedule
      ? [
          t.startsOnSchedule({
            next: triggers.schedule.nextRunAt ? scheduleDate(triggers.schedule.nextRunAt, triggers.schedule.timezone, locale) : null,
          }),
        ]
      : []),
  ];
  // before the triggers are read, the plan names their kinds
  const planned =
    starts.length > 0
      ? starts
      : workflow.plan.triggers.length > 0
        ? [workflow.plan.triggers.map((trigger) => (trigger.kind === "recordEvent" ? t.recordEvent : t.schedule)).join(", ")]
        : [t.startsByHand];
  return [...planned, ...(workflow.description ? [workflow.description] : [])].join(" · ");
};
