import type { TraceSuccessMinutes } from "@k2b/cloud/services";
import type { JobTimelineRow } from "../../jobs/service";
import type { SyncScheduleRow } from "../../sync/service";
import { kindsOf, parseRunsAddress, RUNS_PER_PAGE, RUNS_PREVIEW, type RunKind, runsQuery } from "../query";
import type { RunFigures, RunRecord, RunRow, RunsList, RunsPart } from "../service";

// Invented runs for render and browser tests: fixed times, no production data.

export const FIXTURE_APPS = [
  { id: "mail", label: "Mail", icon: "mail", color: "#2563eb" },
  { id: "files", label: "Dateien", icon: "folder", color: "#d97706" },
  { id: "notebooks", label: "Notizbücher", icon: "notebook", color: "#7c3aed" },
  { id: "werkstatt", label: "Kunden & Aufträge (Werkstatt Nord)", icon: "tool", color: "#475569" },
];

const at = (minutes: number) => new Date(Date.parse("2026-11-24T09:44:00.000Z") - minutes * 60_000).toISOString();

const JOBS: RunRow[] = Array.from({ length: 48 }, (_, index) => ({
  ref: { kind: "job", id: `${index.toString(16).padStart(32, "0")}:${index.toString(16).padStart(16, "0")}` },
  appId: FIXTURE_APPS[index % 3]!.id,
  name: ["Postfach abgleichen", "Vorschaubilder erzeugen", "Suchindex nachziehen", "Nachtabgleich Kalender"][index % 4]!,
  detail: ["mail:imap-sync", "files:thumbnails", "notebooks:reindex", "mail:calendar"][index % 4]!,
  status: index === 0 ? "running" : index % 7 === 3 ? "failed" : "succeeded",
  state: index === 0 ? "running" : index % 7 === 3 ? "error" : "ok",
  at: at(index * 3),
  durationMs: index === 0 ? null : [412, 1_830, 64, 12_400][index % 4]!,
}));

const WORKFLOWS: RunRow[] = Array.from({ length: 12 }, (_, index) => ({
  ref: { kind: "workflow", id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}` },
  appId: "mail",
  name: index % 2 ? "Rechnung ablegen" : "Neue Anfrage zuordnen",
  detail: index === 2 ? "Postfach nicht erreichbar" : "mail.received",
  status: index === 2 ? "failed" : index === 0 ? "waiting" : "succeeded",
  state: index === 2 ? "failed" : index === 0 ? "waiting" : "succeeded",
  at: at(index * 11 + 2),
  durationMs: index === 0 ? null : 2_300 + index * 40,
  recordHref: `/admin/observability/workflows?run=00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
}));

const DELIVERIES: RunRow[] = Array.from({ length: 30 }, (_, index) => ({
  ref: { kind: "delivery", id: `6f1c0d2e-0000-4000-8000-${String(index).padStart(12, "0")}` },
  appId: index % 2 ? "files" : "mail",
  name: index % 2 ? "Datei geteilt: Angebot 2026.pdf" : "Neue Nachricht von Haus Bergmann",
  detail: index % 3 ? "Mia Muster · E-Mail" : "Jonas Weber · Push",
  status: index === 4 ? "failed" : index === 1 ? "waiting" : "succeeded",
  state: index === 4 ? "failed" : index === 1 ? "deferred" : "delivered",
  at: at(index * 5 + 1),
  durationMs: index === 1 ? null : 900 + index * 30,
  // delivered, but the mail bounced afterwards
  ...(index === 2 ? { mail: "bounced" as const } : {}),
}));

const DEAD_LETTERS: RunRow[] = [
  {
    ref: { kind: "deadLetter", id: "mail/queue/send/m-1" },
    appId: "mail",
    name: "send",
    detail: "SMTP 550 — Postfach unbekannt",
    status: "failed",
    state: "queue",
    at: at(40),
    durationMs: null,
    recordHref: "/admin/observability/nats/sync?storeApp=mail&kind=queue&store=send&message=m-1",
  },
];

/**
 * The worst real data each column meets (break-ui): long names and source keys, a removed app, no app, an app with a
 * long name, Cyrillic, Arabic and emoji, zero and day-long durations, a long dead-letter reason and five-digit counts.
 */
const WORST: Record<RunKind, RunRow[]> = {
  job: [
    {
      ref: { kind: "job", id: `${"a".repeat(32)}:${"b".repeat(16)}` },
      appId: "legacy-crm",
      name: "Vorschaubilder für alle Dateien im Ordner „Angebote 2026 / Kunden mit Rahmenvertrag / Nachträge“ neu erzeugen",
      detail: "files:thumbnails:workspace-7f3a9c2e-1b4d-4e8a-9c0d-2b6f1e3a5d7c:regenerate-all",
      status: "running",
      state: "running",
      at: at(0),
      durationMs: 86_400_000 + 3 * 3_600_000,
    },
    {
      ref: { kind: "job", id: `${"c".repeat(32)}:${"d".repeat(16)}` },
      appId: null,
      name: "Ping",
      detail: "",
      status: "succeeded",
      state: "ok",
      at: at(1),
      durationMs: 0,
    },
    {
      ref: { kind: "job", id: `${"e".repeat(32)}:${"f".repeat(16)}` },
      appId: "werkstatt",
      name: "Отчёт за месяц 📊 — ежемесячная выгрузка",
      detail: "reports:monthly",
      status: "failed",
      state: "error",
      at: at(2),
      durationMs: 59_960,
    },
  ],
  workflow: [
    {
      ref: { kind: "workflow", id: "11111111-0000-4000-8000-000000000001" },
      appId: "mail",
      name: "تحديث بيانات العملاء",
      detail: "",
      status: "waiting",
      state: "needs_attention",
      at: at(3),
      durationMs: null,
      recordHref: "/admin/observability/workflows?run=11111111-0000-4000-8000-000000000001",
    },
  ],
  delivery: [
    {
      ref: { kind: "delivery", id: "22222222-0000-4000-8000-000000000001" },
      appId: "mail",
      name: "Neue Nachricht von bartholomew.fitzgerald@northwind-industries-holdings.example.com",
      detail: "Aleksandra Wiśniewska-Kowalczyk · E-Mail",
      status: "canceled",
      state: "suppressed",
      at: at(4),
      durationMs: null,
    },
  ],
  deadLetter: [
    {
      ref: { kind: "deadLetter", id: "mail/queue/send/m-9" },
      appId: "mail",
      name: "outgoing-mail-delivery-with-retry-and-dkim-signing",
      detail:
        "SMTP 451 4.7.1 — Try again later: greylisted by smtp.stadtwerke-nordhausen-energieversorgung.example (temporary failure, see RFC 6647)",
      status: "failed",
      state: "queue",
      at: at(5),
      durationMs: null,
      recordHref: "/admin/observability/nats/sync?storeApp=mail&kind=queue&store=send&message=m-9",
    },
  ],
};
/** Counts the stores report for the worst case: five digits with separators. */
const WORST_TOTALS: Record<RunKind, number | null> = { job: 12_345, workflow: null, delivery: 1, deadLetter: 1 };

/** 1,000 job runs: one kind pages through them 100 at a time, so the page never holds more than 100 rows. */
const HUGE: RunRow[] = Array.from({ length: 1000 }, (_, index) => ({
  ref: { kind: "job", id: `${index.toString(16).padStart(32, "0")}:${index.toString(16).padStart(16, "1")}` },
  appId: FIXTURE_APPS[index % 3]!.id,
  name: `Postfach abgleichen #${1000 - index}`,
  detail: "mail:imap-sync",
  status: index % 13 === 5 ? "failed" : "succeeded",
  state: index % 13 === 5 ? "error" : "ok",
  at: at(index),
  durationMs: 400 + (index % 9) * 130,
}));

/** The newest 20 job runs come from four sources, all of the window from eight. */
const LANES: RunRow[] = JOBS.map((job, index) =>
  index < RUNS_PREVIEW ? job : { ...job, detail: `${job.detail}${index % 8 < 4 ? "" : ":nightly"}` },
);

/**
 * `storefailed`: the deliveries store does not answer; the other kinds still show. `lanes`: the job runs alone draw more
 * lanes than beside the other kinds.
 */
export type FixtureData = "normal" | "worst" | "huge" | "storefailed" | "lanes";

const ALL: Record<RunKind, RunRow[]> = { job: JOBS, workflow: WORKFLOWS, delivery: DELIVERIES, deadLetter: DEAD_LETTERS };
const COUNTED: Record<RunKind, boolean> = { job: true, workflow: false, delivery: true, deadLetter: true };

/** The parts of the list for an address, as the service would answer from these runs. */
export const fixtureParts = (search: string, page = 1, data: FixtureData = "normal"): RunsPart[] => {
  const query = runsQuery("de", FIXTURE_APPS);
  const { state } = parseRunsAddress(query, new URLSearchParams(search));
  const kinds = kindsOf(state);
  const limit = kinds.length === 1 ? RUNS_PER_PAGE : RUNS_PREVIEW;
  const offset = kinds.length === 1 ? (page - 1) * RUNS_PER_PAGE : 0;
  return kinds.map((kind) => {
    const source =
      data === "worst"
        ? WORST[kind]
        : data === "huge"
          ? kind === "job"
            ? HUGE
            : []
          : data === "lanes" && kind === "job"
            ? LANES
            : ALL[kind];
    const all = source.filter(
      (row) =>
        (!state.filters.status || row.status === state.filters.status) &&
        (!state.filters.app || row.appId === state.filters.app) &&
        (!state.search || `${row.name} ${row.detail}`.toLowerCase().includes(state.search.toLowerCase())),
    );
    const failed = data === "storefailed" && kind === "delivery";
    return {
      kind,
      rows: failed ? [] : all.slice(offset, offset + limit),
      total: data === "worst" ? WORST_TOTALS[kind] : COUNTED[kind] ? all.length : null,
      more: data === "worst" ? WORST_TOTALS[kind] === null || (WORST_TOTALS[kind] ?? 0) > all.length : offset + limit < all.length,
      error: failed ? "connect ECONNREFUSED 10.0.0.12:5432" : null,
    };
  });
};

const NOW = Date.parse("2026-11-24T09:44:10.000Z");

/** Key figures of the window, as the stores would count them. */
const fixtureFigures = (search: string, data: FixtureData): RunFigures => {
  const kinds = kindsOf(parseRunsAddress(runsQuery("de", FIXTURE_APPS), new URLSearchParams(search)).state);
  const worst = data === "worst";
  return {
    ...(kinds.includes("job")
      ? {
          job: worst
            ? { succeeded: 9_876_543, failed: 12_345, running: 0, stuck: 321, p95DurationMs: 2 * 86_400_000 }
            : { succeeded: 1_284, failed: 7, running: 1, stuck: 1, p95DurationMs: 12_400 },
        }
      : {}),
    ...(kinds.includes("delivery")
      ? {
          delivery: worst
            ? { total: 0, delivered: 0, failed: 0, active: 0, suppressed: 0 }
            : { total: 1_502, delivered: 1_468, failed: 3, active: 2, suppressed: 29 },
        }
      : {}),
  };
};

/** The job lanes of the window, drawn from the job rows: one lane per source, spread over the day as real traces are. */
const fixtureTimeline = (rows: RunRow[]) => {
  const fromMs = NOW - 24 * 3_600_000;
  const lanes = new Map<string, JobTimelineRow>();
  for (const [index, row] of rows.entries()) {
    const lane = lanes.get(row.detail) ?? { source: row.detail, label: row.detail, intervals: [] };
    const from = Math.max(fromMs, NOW - index * 29 * 60_000 - 60_000);
    const [traceId = "", spanId = ""] = row.ref.id.split(":");
    lane.intervals.push({
      from,
      to: row.durationMs === null ? NOW : Math.min(NOW, from + Math.max(row.durationMs, 216_000)),
      state: row.status === "running" ? "running" : row.status === "failed" ? "error" : "ok",
      traceId,
      spanId,
      name: row.name,
      startedAt: row.at,
      durationMs: row.durationMs,
      statusMessage: row.status === "failed" ? "Zeitüberschreitung nach 30 s" : null,
    });
    lanes.set(row.detail, lane);
  }
  return { rows: [...lanes.values()].slice(0, 12), fromMs, toMs: NOW, shown: rows.length, total: rows.length };
};

/** The runs view for an address: its parts, the figures of its kinds, and the job lanes when only jobs show. */
export const fixtureList = (search: string, page = 1, data: FixtureData = "normal"): RunsList => {
  const parts = fixtureParts(search, page, data);
  const kinds = kindsOf(parseRunsAddress(runsQuery("de", FIXTURE_APPS), new URLSearchParams(search)).state);
  const onlyJobs = kinds.length === 1 && kinds[0] === "job";
  return { parts, figures: fixtureFigures(search, data), timeline: onlyJobs ? fixtureTimeline(parts[0]?.rows ?? []) : null };
};

const MINUTE_JOBS = [
  { name: "Postfach abgleichen", source: "mail:imap-sync", appId: "mail" },
  { name: "Vorschaubilder erzeugen", source: "files:thumbnails", appId: "files" },
  { name: "Suchindex nachziehen", source: "notebooks:reindex", appId: "notebooks" },
];

/** Successful job runs counted per minute: three jobs over 80 minutes, newest first. */
export const fixtureMinutes = (page = 1, data: FixtureData = "normal"): TraceSuccessMinutes => {
  const all =
    data === "worst"
      ? [
          {
            at: new Date(NOW - 10_000).toISOString(),
            source: "files:thumbnails:workspace-7f3a9c2e-1b4d-4e8a-9c0d-2b6f1e3a5d7c:regenerate-all",
            name: "Vorschaubilder für alle Dateien im Ordner „Angebote 2026 / Kunden mit Rahmenvertrag / Nachträge“ neu erzeugen",
            appId: "werkstatt",
            category: "job" as const,
            count: 1_234_567,
            avgDurationMs: 0,
            maxDurationMs: 86_400_000 * 3,
            p95DurationMs: null,
          },
          {
            at: new Date(NOW - 70_000).toISOString(),
            ...MINUTE_JOBS[0]!,
            category: "job" as const,
            count: 3,
            avgDurationMs: 613_000,
            maxDurationMs: 36_840_000,
            p95DurationMs: 1_023_000,
          },
        ]
      : Array.from({ length: 240 }, (_, index) => {
          const job = MINUTE_JOBS[index % 3]!;
          return {
            at: new Date(Math.floor((NOW - Math.floor(index / 3) * 60_000) / 60_000) * 60_000).toISOString(),
            ...job,
            category: "job" as const,
            count: [42, 3, 118][index % 3]! + (index % 5),
            avgDurationMs: [380, 1_620, 52][index % 3]!,
            maxDurationMs: [910, 4_100, 140][index % 3]!,
            p95DurationMs: [800, 3_200, 100][index % 3]!,
          };
        });
  const count = all.reduce((sum, row) => sum + row.count, 0);
  return {
    minutes: all.slice((page - 1) * RUNS_PER_PAGE, page * RUNS_PER_PAGE),
    total: all.length,
    count,
    avgDurationMs: data === "worst" ? 0 : 520,
    maxDurationMs: data === "worst" ? 86_400_000 * 3 : 4_100,
    p95DurationMs: data === "worst" ? null : 3_200,
  };
};

export const fixtureJobRecord: RunRecord = {
  kind: "job",
  span: {
    traceId: "0".repeat(32),
    spanId: "3".repeat(16),
    traceparent: null,
    spanKey: null,
    parentSpanId: null,
    name: "Suchindex nachziehen",
    source: "notebooks:reindex",
    appId: "notebooks",
    category: "job",
    kind: "internal",
    status: "error",
    statusMessage: "Zeitüberschreitung nach 30 s beim Lesen von Notizbuch „Handbuch“",
    attributes: { notebook: "Handbuch", attempt: 3, maxAttempts: 3, since: "2026-11-24T09:05:00Z" },
    summary: null,
    eventCount: 2,
    startedAt: at(9),
    endedAt: at(8.5),
    durationMs: 30_012,
    updatedAt: at(8.5),
  } as never,
  events: [
    {
      id: "e1",
      traceId: "0".repeat(32),
      spanId: "3".repeat(16),
      name: "index.start",
      severity: "info",
      attributes: null,
      body: null,
      occurredAt: at(9),
    },
    {
      id: "e2",
      traceId: "0".repeat(32),
      spanId: "3".repeat(16),
      name: "index.timeout",
      severity: "error",
      attributes: null,
      body: "30 s",
      occurredAt: at(8.5),
    },
  ] as never,
};

export const fixtureSchedules: SyncScheduleRow[] = [
  {
    appId: "mail",
    appName: "Mail",
    schedulerId: "mail-maintenance",
    id: "nightly-calendar-sync",
    cron: "0 3 * * *",
    timezone: "Europe/Berlin",
    misfire: "skip",
    nextRunAt: "2026-11-25T02:00:00.000Z",
    configurationError: null,
    runNumber: 41,
    failureCount: 0,
    lastError: null,
    lastRunId: null,
    lastCompletedAt: "2026-11-24T02:00:12.000Z",
    handlerAvailable: true,
    createdAt: "2026-10-01T08:00:00.000Z",
    updatedAt: "2026-11-24T02:00:12.000Z",
    meta: null,
  } as never,
];
