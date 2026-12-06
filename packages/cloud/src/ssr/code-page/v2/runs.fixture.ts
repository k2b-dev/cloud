import type { CodeOutputWindow } from "../../../code/output";
import type { CodeRunReadModel } from "../../../contracts/code-read-model";
import { codePageFixture } from "../code-page.fixture";
import type { CodePageAutomation, CodePageCall, CodePageData, CodePageReady, CodePageRun, CodePageRunDay } from "../data";

/**
 * The runs tab with the month of mockup cloud-dev/code-ueberall v4 (Gustav, "Angebote nachfassen"): a schedule every
 * morning at 8:00, a page people open and a form behind it; today's 8:00 run failed on a refused call, the one eleven
 * days ago at the time limit. Invented data, frozen clock, no randomness: every run is the same on every machine.
 */

/** The page's clock: Saturday, 05.12.2026, 10:30 in Berlin (CET, UTC+1). */
export const RUNS_NOW = "2026-12-05T09:30:00.000Z";
/** The Code's page in the fixtures, as Gustav serves it. */
export const RUNS_HREF = "/app/assistant/code/c_8f2k1m";

const CET = 60 * 60_000;
/** A moment `back` days before the fixture's Saturday at a Berlin wall-clock time. */
const at = (back: number, hour: number, minute: number, ms = 0) =>
  new Date(Date.UTC(2026, 11, 5 - back, hour, minute) - CET + ms).toISOString();
const uuid = (group: number, index: number) => `00000000-0000-4000-8${String(group).padStart(3, "0")}-${String(index).padStart(12, "0")}`;
const VERSION = uuid(1, 6);

export type RunsFixtureVariant =
  /** One page that holds every run of the month (≤ 50): the filter shows its numbers. */
  | "usual"
  /** 1,170 runs over 90 days in pages of 50: the list keeps only the rows in view and loads on. */
  | "huge"
  /** As huge, but the newest page of 50 holds no failure: the first one stands on the second page. */
  | "quiet"
  /** As usual, with a page open right now (a run that started at 10:29). */
  | "live"
  /** Worst case: long names, every failure kind, a page that cannot load more. */
  | "worst";

const AUTOMATIONS = (worst: boolean): CodePageAutomation[] => [
  {
    entrypoint: "offeneAngebotePruefen",
    title: worst
      ? "Offene Angebote prüfen, für jede Nachfrage einen Entwurf anlegen und die Liste an das ganze Vertriebsteam schicken"
      : "Offene Angebote prüfen",
    timingText: "täglich um 8:00",
    kind: "schedule",
    cron: "0 8 * * *",
    isNew: false,
    lastRun: null,
  },
  { entrypoint: "offeneAngebote", title: "Offene Angebote", kind: "route", cron: null, isNew: false, lastRun: null },
  { entrypoint: "jetztNachfassen", title: "Jetzt nachfassen", kind: "route", cron: null, isNew: false, lastRun: null },
];

type Shape = { entrypoint: string; trigger: CodePageRun["trigger"]; seconds: [number, number] };
const SCHEDULE: Shape = { entrypoint: "offeneAngebotePruefen", trigger: "schedule", seconds: [3, 6] };
const PAGE: Shape = { entrypoint: "offeneAngebote", trigger: "path", seconds: [0.2, 0.9] };
const FORM: Shape = { entrypoint: "jetztNachfassen", trigger: "path", seconds: [0.4, 1.2] };

/** The runs, newest first. */
const makeRuns = (variant: RunsFixtureVariant): CodePageRun[] => {
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const long = variant === "huge" || variant === "quiet";
  const days = long ? 90 : 30;
  const out: CodePageRun[] = [];
  const add = (back: number, hour: number, minute: number, shape: Shape, extra: Partial<CodePageRun> = {}) => {
    if (back === 0 && hour * 60 + minute > 10 * 60 + 30) return;
    const createdAt = at(back, hour, minute);
    const seconds = shape.seconds[0] + next() * (shape.seconds[1] - shape.seconds[0]);
    out.push({
      id: uuid(2, out.length + 1),
      versionId: VERSION,
      versionNumber: 6,
      trigger: shape.trigger,
      entrypoint: shape.entrypoint,
      state: "succeeded",
      outcome: "succeeded",
      createdAt,
      startedAt: createdAt,
      endedAt: new Date(Date.parse(createdAt) + Math.round(seconds * 1000)).toISOString(),
      ...extra,
    });
  };
  for (let back = days - 1; back >= 0; back--) {
    const weekday = new Date(at(back, 12, 0)).getUTCDay();
    const refused = variant === "quiet" ? 5 : 0;
    if (back === refused)
      add(back, 8, 0, SCHEDULE, { state: "failed", outcome: "failed", firstRefusedCallOrdinal: 2, endedAt: at(back, 8, 0, 4_200) });
    else if (back === 11) add(11, 8, 0, SCHEDULE, { state: "failed", outcome: "wall_clock_limit", endedAt: at(11, 8, 0, 60_000) });
    else if (variant === "worst" && back === 3)
      add(3, 8, 0, SCHEDULE, { state: "cancelled", outcome: "lease_lost", endedAt: at(3, 8, 0, 9_100) });
    else if (variant === "worst" && back === 4)
      add(4, 8, 0, SCHEDULE, { state: "skipped", outcome: "previous_schedule_running", startedAt: null, endedAt: null });
    else add(back, 8, 0, SCHEDULE);
    const pages = weekday === 0 ? 0 : long ? 8 + Math.floor(next() * 7) : Math.floor(next() * 2);
    for (let page = 0; page < pages; page++) add(back, 8 + Math.floor(next() * 9), Math.floor(next() * 60), PAGE);
    if (weekday !== 0 && next() < 0.2) add(back, 9 + Math.floor(next() * 8), Math.floor(next() * 60), FORM);
  }
  out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  // "usual" and "worst" are one page: Core's 50, the newest.
  return long ? out : out.slice(0, 50);
};

/** Runs per Berlin day of the 30 days up to the fixture's Saturday, as Core's `code.run.days` counts them. */
const runDays = (runs: readonly CodePageRun[]): CodePageRunDay[] =>
  Array.from({ length: 30 }, (_, index) => {
    const back = 29 - index;
    const day = at(back, 12, 0).slice(0, 10);
    const from = Date.parse(at(back, 0, 0));
    const to = Date.parse(at(back - 1, 0, 0));
    const ofDay = runs.filter((run) => Date.parse(run.createdAt) >= from && Date.parse(run.createdAt) < to);
    return {
      day,
      succeeded: ofDay.filter((run) => run.state === "succeeded").length,
      failed: ofDay.filter((run) => run.state === "failed" || run.state === "cancelled").length,
    };
  });

const LABELS = {
  "grids.row.list": { title: "Zeilen lesen", app: "Grids · Vertrieb › Angebote" },
  "mail.draft.create": { title: "Entwurf anlegen", app: "Mail · Vertrieb" },
};

const call = (run: CodePageRun, ordinal: number, ms: number, extra: Partial<CodePageCall>): CodePageCall => ({
  ordinal,
  kind: "query",
  capability: "grids.row.list",
  target: null,
  refs: [],
  refusal: null,
  state: "succeeded",
  summary: null,
  startedAt: new Date(Date.parse(run.startedAt ?? run.createdAt) + ms).toISOString(),
  ...extra,
});

const log = (run: CodePageRun, lines: [number, string, "error"?][]): CodeOutputWindow => ({
  generation: 1,
  seq: lines.length,
  droppedLines: 0,
  droppedBytes: 0,
  entries: lines.map(([ms, text, level], index) => ({
    kind: "log" as const,
    id: `1:1:${index}`,
    at: new Date(Date.parse(run.startedAt ?? run.createdAt) + ms).toISOString(),
    level: level ?? ("info" as const),
    text: [{ type: "text" as const, text }],
  })),
});

/** The chosen run with its calls and log, as `loadCodePage` reads it. */
const detailOf = (run: CodePageRun): NonNullable<CodePageReady["run"]> => {
  const failedToday = run.state === "failed" && run.firstRefusedCallOrdinal;
  const timeLimit = run.outcome === "wall_clock_limit";
  const calls: CodePageCall[] = failedToday
    ? [
        call(run, 1, 1_120, { summary: "14 Zeilen" }),
        call(run, 2, 3_770, {
          kind: "action",
          capability: "mail.draft.create",
          refusal: "target_refused",
          state: "failed",
          summary: "kein Zugriff",
        }),
      ]
    : timeLimit
      ? [
          call(run, 1, 120, { summary: "12 Zeilen" }),
          call(run, 2, 59_980, { kind: "action", capability: "mail.draft.create", state: "failed", summary: "Zeit abgelaufen" }),
        ]
      : run.entrypoint === "offeneAngebotePruefen"
        ? [
            call(run, 1, 110, { summary: "12 Zeilen" }),
            call(run, 2, 1_321, { kind: "action", capability: "mail.draft.create", summary: "2 Entwürfe" }),
          ]
        : [call(run, 1, 110, { summary: "12 Zeilen" })];
  return {
    run,
    calls,
    nextCallCursor: null,
    input: null,
    inputTooLarge: false,
    refusal: failedToday
      ? {
          kind: "target_refused",
          runId: run.id,
          versionId: run.versionId,
          call: { capability: "mail.draft.create", title: "Entwurf anlegen", target: null },
        }
      : null,
    consoleOutput: failedToday
      ? log(run, [
          [104, "Lauf gestartet · Zeitplan"],
          [1_220, "2 Angebote älter als 10 Tage: Bad Oswald, Küche Lindqvist"],
          [3_871, "Entwurf für Bad Oswald: abgelehnt (kein Zugriff)", "error"],
          [4_302, "Lauf abgebrochen · fehlgeschlagen"],
        ])
      : log(run, [
          [10, "Lauf gestartet"],
          [120, "Zeilen lesen: 12 Zeilen"],
          [1_401, "Lauf beendet · fertig"],
        ]),
  };
};

/** Core's sentences for the chosen run. */
const wordsOf = (run: CodePageRun): CodeRunReadModel => ({
  runId: run.id,
  title:
    run.entrypoint === "offeneAngebotePruefen"
      ? "Fertig. 2 Entwürfe für Nachfragen angelegt, nichts gesendet."
      : "Fertig. Die Seite wurde gezeigt.",
  state: run.state === "cancelled" ? "failed" : run.state,
  status: run.state === "failed" ? "Fehlgeschlagen" : "Erfolgreich",
  at: run.createdAt,
  reason:
    run.state === "failed"
      ? run.outcome === "wall_clock_limit"
        ? "Zeitlimit erreicht: Ein Lauf darf höchstens 60 s dauern."
        : "Kein Zugriff mehr auf das Postfach Vertrieb."
      : null,
  untilThen: { items: [], more: 0, moreText: null },
  complete: true,
});

/** The page's data for a variant; `run` picks the chosen run (the newest by default), `step` opens it as the phone's second screen. */
export const codeRunsFixture = (
  variant: RunsFixtureVariant = "usual",
  options: { run?: "failed" | "newest" | "time-limit"; step?: boolean; filter?: "failed"; automation?: string } = {},
): CodePageData => {
  const base = codePageFixture("runs-list", "de");
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  const all = makeRuns(variant);
  const loaded = all.slice(0, 50);
  const live: CodePageRun | null =
    variant === "live"
      ? {
          id: uuid(3, 1),
          versionId: VERSION,
          versionNumber: 6,
          entrypoint: "offeneAngebote",
          trigger: "path",
          state: "running",
          outcome: null,
          createdAt: at(0, 10, 29),
          startedAt: at(0, 10, 29),
          endedAt: null,
        }
      : null;
  const items = live ? [live, ...loaded.slice(0, 49)] : loaded;
  const listed = items.filter(
    (run) =>
      (options.filter !== "failed" || run.state === "failed" || run.state === "cancelled") &&
      (options.automation === undefined || run.entrypoint === options.automation),
  );
  const chosen =
    options.run === "failed"
      ? items.find((run) => run.firstRefusedCallOrdinal)
      : options.run === "time-limit"
        ? items.find((run) => run.outcome === "wall_clock_limit")
        : listed[0];
  const state: CodePageReady = {
    ...base.state,
    code: { ...base.state.code, id: "c_8f2k1m", title: "Angebote nachfassen" },
    automations: AUTOMATIONS(variant === "worst"),
    operationLabels: LABELS,
    runs: { items, nextCursor: all.length > 50 ? `${variant}:50` : null },
    runDays: runDays(all),
    run: chosen ? detailOf(chosen) : null,
    runSelected: options.step === true,
    runFilter: options.filter ?? "all",
    ...(options.automation ? { runAutomation: options.automation } : {}),
    words: { ...base.state.words!, runs: chosen ? { [chosen.id]: wordsOf(chosen) } : {} },
  };
  return { ...base, href: RUNS_HREF, tab: "runs", dates: { ...base.dates, now: RUNS_NOW }, state };
};

/** The page of runs after `cursor` ("<variant>:<offset>"), as Core's `code.run.list` answers it for a long month. */
export const codeRunsPage = (cursor: string, limit = 50) => {
  const [variant, offset] = cursor.split(":") as [RunsFixtureVariant, string];
  const all = makeRuns(variant);
  const from = Number(offset);
  const items = all.slice(from, from + limit);
  return { items, nextCursor: from + limit < all.length ? `${variant}:${from + limit}` : null };
};
