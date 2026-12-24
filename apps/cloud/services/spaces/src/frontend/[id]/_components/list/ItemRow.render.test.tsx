import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { SpaceItem } from "@/contracts";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "spaces-item-row-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: ItemRow } = await import("./ItemRow.port");
const { createLeavingItems } = await import("../shared/leaving");
const { LocaleProvider } = await import("@k2b/ui");

const task = (overrides: Partial<SpaceItem> = {}): SpaceItem => ({
  id: "Item01",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Confirm room booking",
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: null,
  createdAt: "2026-08-20T10:00:00.000Z",
  updatedAt: "2026-08-20T10:00:00.000Z",
  assignees: [],
  tags: [],
  ...overrides,
});

// A row's parts by the port's cells (space-list.port.css): the lead is the tick or the event's mark before the title,
// the quiet note follows the title (on the phone it starts with the row's when, which the wide row shows in its column).
const leadOf = (html: string) => html.slice(html.indexOf('class="sl-when'), html.indexOf('class="sl-tm"'));
const quietLineOf = (html: string) => /class="sl-meta"[^>]*>(?:<span class="sl-show-p"[^>]*>[^<]*<\/span>)?([^<]*)</.exec(html)?.[1] ?? "";

const renderRow = (item: SpaceItem, canWrite = true, locale = "en", columnColor: string | null = null, agenda = false) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(ItemRow, {
          item,
          spaceId: item.spaceId,
          columns: [{ id: "Col001", spaceId: item.spaceId, name: "To Do", color: columnColor, rank: "1024", isDone: false }],
          tags: [],
          isSelected: false,
          baseUrl: "/app/spaces/Space1",
          dateConfig: { timeZone: "Europe/Berlin", locale },
          canWrite,
          agenda,
          currentUserId: "33333333-3333-4333-8333-333333333333",
          isListed: () => true,
          leaving: createLeavingItems<SpaceItem>(),
          list: () => undefined,
          retryToast: () => {},
          toast: Object.assign(() => "", { dismiss: () => {} }),
        });
      },
    }),
  );

test("disables list completion while a task has active blockers, and says why beside it", () => {
  const html = renderRow(task({ activeBlockerCount: 1 }));

  // the tick at the row's start (#4656) shows its state, closed
  expect(html).toMatch(/<input(?=[^>]*type="checkbox")(?=[^>]*disabled)[^>]*>/);
  expect(html).toContain("1 open dependency");
});

test.each([1, 3])("renders the German blocked-by label with %s blockers", (count) => {
  const html = renderRow(task({ activeBlockerCount: count }), true, "de");

  expect(html).toContain(count === 1 ? "1 offene Abhängigkeit" : `${count} offene Abhängigkeiten`);
  expect(html).not.toContain("open dependenc");
});

test("names a read-only task's toggle by the task alone, so an open task is not announced as completed", () => {
  const html = renderRow(task(), false);

  // the tick (#4656) is named by the title it points to, closed for a reader
  const title = /id="([^"]+)"[^>]*>Confirm room booking</.exec(html)?.[1];
  expect(html).toMatch(new RegExp(`<input(?=[^>]*type="checkbox")(?=[^>]*aria-labelledby="${title}")(?=[^>]*disabled)[^>]*>`));
  expect(html).not.toContain("Completed:");
});

test.each([
  ["earlier today at 09:00", "2026-10-09T07:00:00Z", false],
  ["today in Berlin but yesterday in UTC", "2026-10-08T22:30:00Z", false],
  ["yesterday", "2026-10-08T07:00:00Z", true],
])("only calls a past-day deadline overdue: %s", (_label, deadline, overdue) => {
  setSystemTime(new Date("2026-10-09T12:00:00Z"));
  try {
    const html = renderRow(task({ deadline }));
    expect(html.includes("Overdue")).toBe(overdue);
  } finally {
    setSystemTime();
  }
});

// Approved mockup v6 (frame "list"): the row form of My work without the Space – the tick, the title and after it the
// status and tags, then the people and urgency only for High and Urgent.
test("a list row has the row form of My work: tick, status and tags, people and urgency at the end", () => {
  const html = renderRow(
    task({
      priority: "urgent",
      tags: [{ id: "Tag001", spaceId: "Space1", name: "venue", color: "#6366f1" }],
      assignees: [
        { id: "33333333-3333-4333-8333-333333333333", kind: "user" as const, displayName: "Robin Example", avatarHash: null },
        { id: "44444444-4444-4444-8444-444444444444", kind: "user" as const, displayName: "Kim Example", avatarHash: null },
      ],
    }),
  );
  const lead = leadOf(html);
  // A task leads with its round tick (#4656) and nothing else: its one symbol is the tick's check.
  expect(lead).toContain('type="checkbox"');
  expect(lead.match(/class="ti ti-/g)).toHaveLength(1);
  expect(lead).toContain('class="ti ti-check sl-check"');
  expect(lead).not.toContain('data-k2-part="Mark"');
  expect(lead).not.toContain('data-k2-part="Avatar"');
  const line = quietLineOf(html);
  expect(line.startsWith("To Do · ")).toBe(true);
  expect(line.endsWith("venue")).toBe(true);
  expect(line).not.toMatch(/Urgent|Robin|Kim/);
  // No source comment ever reaches the row as text.
  expect(html).not.toMatch(/k2b-ui gap|\/\/ /);
  expect(html).toContain('data-k2-part="Avatar.Stack"');
  expect(html).toMatch(/class="sl-state sl-bad[^"]*"[^>]*>.*?Urgent/s);
});

// Ported from the approved mockup v6 (frame "list", space-list.port.css): one row in columns, in this order: when · the
// tick or the event's mark · the title with its quiet note after it · the people or "Nobody" · urgency (High and Urgent
// only, a dot and a word) · the row's deeds.
test("a list row is the mockup's row: when, tick, title and note, people or Nobody, urgency, deeds", () => {
  setSystemTime(new Date("2026-11-30T09:40:00Z"));
  try {
    const html = renderRow(
      task({
        priority: "urgent",
        deadline: "2026-11-26",
        deadlineAllDay: true,
        tags: [{ id: "Tag001", spaceId: "Space1", name: "venue", color: "#6366f1" }],
        assignees: [{ id: "44444444-4444-4444-8444-444444444444", kind: "user" as const, displayName: "Kim Example", avatarHash: null }],
        createdAt: "2026-11-29T10:00:00.000Z",
        updatedAt: "2026-11-29T10:00:00.000Z",
      }),
      true,
      "en",
      null,
      true,
    );
    const cells = [...html.matchAll(/class="(sl-[a-z]+)(?: [^"]*)?"/g)].map(([, name]) => name ?? "");
    expect(cells.filter((name) => ["sl-it", "sl-when", "sl-tick", "sl-tm", "sl-people", "sl-urg", "sl-acts"].includes(name))).toEqual([
      "sl-it",
      "sl-when",
      "sl-tick",
      "sl-tm",
      "sl-people",
      "sl-urg",
      "sl-acts",
    ]);
    // a late day in the colour of what is wrong; the title opens the item; the note says status and tags
    expect(html).toMatch(/class="sl-when sl-bad"[^>]*>Thu 26</);
    const title = html.match(/<a\b[^>]*>Confirm room booking<\/a>/)?.[0] ?? "";
    expect(title).toMatch(/\sclass="sl-t\s*"/);
    expect(title).toContain(' href="/app/spaces/Space1?item=Item01"');
    expect(html).toMatch(/class="sl-meta"[^>]*>(?:<span[^>]*>[^<]*<\/span>)?To Do · venue</);
    expect(html).toMatch(/class="sl-state sl-bad\s*"[^>]*><span class="sl-dot"[^>]*><\/span>Urgent</);
    expect(html).toContain('aria-label="More actions for “Confirm room booking”"');
    // nobody on it reads "Nobody", quiet, where the people stand
    expect(renderRow(task(), true, "en", null, true)).toMatch(/class="sl-people"[^>]*><span class="sl-nob"[^>]*>Nobody</);
  } finally {
    setSystemTime();
  }
});

// The frame's list in its details: an event that has ended reads quiet ("past"), a late task's phone note says how late
// ("4 days late", where the wide row says its day in its column), and a writer's row offers "Due" among its deeds.
test("a past event reads quiet, a late task says how late on the phone, and a writer's task row offers Due", () => {
  setSystemTime(new Date("2026-11-30T09:40:00Z"));
  try {
    const past = renderRow(task({ startsAt: "2026-11-30T08:30:00.000Z", endsAt: "2026-11-30T09:00:00.000Z" }), true, "en", null, true);
    expect(past).toMatch(/<li class="sl-it[^"]*\bsl-past\b/);
    const coming = renderRow(task({ startsAt: "2026-11-30T13:00:00.000Z", endsAt: "2026-11-30T14:00:00.000Z" }), true, "en", null, true);
    expect(coming).not.toMatch(/\bsl-past\b/);
    const late = renderRow(task({ deadline: "2026-11-26", deadlineAllDay: true }), true, "en", null, true);
    expect(late).toMatch(/class="sl-show-p"[^>]*>4 days late/);
    expect(late).toMatch(/class="sl-acts"[\s\S]*?>Due</);
    expect(renderRow(task({ deadline: "2026-11-26", deadlineAllDay: true }), false, "en", null, true)).not.toMatch(/>Due</);
  } finally {
    setSystemTime();
  }
});

// Grouped by day, the group names the day and a timed task shows its time of day, as an event does (mockup v6, "12:00").
test("in a list grouped by day a timed task shows its time, a date-only one none", () => {
  // The rows are on the frozen day, so none of them is late; on the real clock they would turn late after that day.
  setSystemTime(new Date("2026-11-30T09:40:00Z"));
  try {
    const timed = renderRow(task({ deadline: "2026-11-30T11:00:00.000Z" }), true, "en", null, true);
    expect(timed).toMatch(/class="sl-when[^"]*"[^>]*>12:00</);
    // An event keeps its bare calendar mark.
    const event = renderRow(task({ startsAt: "2026-11-30T09:00:00.000Z", endsAt: "2026-11-30T10:00:00.000Z" }), true, "en", null, true);
    expect(leadOf(event)).toContain('class="ti ti-calendar-event"');
    const dateOnly = renderRow(task({ deadline: "2026-11-30", deadlineAllDay: true }), true, "en", null, true);
    expect(dateOnly).not.toMatch(/>\d{1,2}:\d{2}</);
    // The Overdue group holds many days: an overdue row says its day, short as the mockup's column ("Thu 26", "17 Aug").
    expect(renderRow(task({ deadline: "2026-11-26T15:00:00.000Z" }), true, "en", null, true)).toMatch(
      /class="sl-when sl-bad"[^>]*>Thu 26</,
    );
    expect(renderRow(task({ deadline: "2026-08-17T15:00:00.000Z" }), true, "en", null, true)).toMatch(
      /class="sl-when sl-bad"[^>]*>17 Aug</,
    );
  } finally {
    setSystemTime();
  }
});

test("shows whoever works on the task once, first, as on it, with their picture", () => {
  const mira = { id: "44444444-4444-4444-8444-444444444444", kind: "user" as const, displayName: "Mira Beck", avatarHash: null };
  const html = renderRow(
    task({
      assignees: [
        { id: "33333333-3333-4333-8333-333333333333", kind: "user" as const, displayName: "Valentin Kolb", avatarHash: null },
        mira,
      ],
      claim: {
        id: "55555555-5555-4555-8555-555555555555",
        actor: { kind: "user", id: mira.id },
        displayName: mira.displayName,
        avatarHash: null,
        claimedAt: "2026-10-02T07:12:00.000Z",
      },
    }),
  );
  // The stack at the row's end: whoever works on it first, with their picture, named as on it; then the others.
  expect(html).toContain('aria-label="Mira Beck is on it, Valentin Kolb"');
  expect(html).toMatch(/data-place="1" role="img" aria-label="Mira Beck"/);
  expect(html.match(/aria-label="Mira Beck"/g)).toHaveLength(1);
  // The quiet line names nobody: the faces do.
  expect(quietLineOf(html)).not.toMatch(/Mira|Valentin/);
});

test("shows a claim holder even when the task has no assignees", () => {
  const html = renderRow(
    task({
      assignees: [],
      claim: {
        id: "55555555-5555-4555-8555-555555555555",
        actor: { kind: "service_account", id: "44444444-4444-4444-8444-444444444444" },
        displayName: "Task worker",
        avatarHash: null,
        claimedAt: "2026-10-02T07:12:00.000Z",
      },
    }),
  );
  expect(html).toContain('aria-label="Task worker"');
  expect(html).toContain("Task worker is on it");
});

test("a running event names its end today, and a past one its day", () => {
  const night = task({ startsAt: "2026-12-22T21:00:00Z", endsAt: "2026-12-23T08:00:00Z" });
  const whenOf = (html: string) => /class="sl-when[^"]*"[^>]*>([^<]*)</.exec(html)?.[1];
  try {
    setSystemTime(new Date("2026-12-23T02:30:00Z"));
    const running = renderRow(night, true, "de", null, true);
    expect(whenOf(running)).toBe("bis 09:00");
    expect(quietLineOf(running)).toBe("To Do");
    setSystemTime(new Date("2026-12-24T02:30:00Z"));
    const past = renderRow(night, true, "de", null, true);
    expect(whenOf(past)).toMatch(/^Di\.? 22$/);
    expect(quietLineOf(past)).toBe("22:00–09:00 · To Do");
  } finally {
    setSystemTime();
  }
});

test("a day of the next year keeps its day in the narrow column, a far one its month and year, and its day on request", () => {
  setSystemTime(new Date("2026-12-23T10:00:00Z"));
  try {
    const rowOf = (deadline: string) => renderRow(task({ deadline, deadlineAllDay: true }), true, "de");
    const whenOf = (deadline: string) => /class="sl-when[^"]*"[^>]*>([^<]*)</.exec(rowOf(deadline))?.[1];
    expect(whenOf("2027-01-09")).toBe("9. Jan.");
    expect(whenOf("2027-10-04")).toBe("Okt. 2027");
    // the pointer and the phone's line, which has the room, say the whole date
    expect(rowOf("2027-10-04")).toContain('title="04.10.2027"');
    expect(rowOf("2027-10-04")).toMatch(/class="sl-show-p"[^>]*>04\.10\.2027/);
  } finally {
    setSystemTime();
  }
});

test("SSR renders a German all-day deadline as the same calendar day", () => {
  setSystemTime(new Date("2025-10-24T12:00:00Z"));
  try {
    const item = task({ deadline: "2025-10-24", deadlineAllDay: true });
    const html = renderRow(item, true, "de");
    // the day in the row's narrow column, short ("Fr 24"), never the next day or the deadline's moment in UTC
    expect(html).toMatch(/class="sl-when[^"]*"[^>]*>Fr\.? 24</);
    expect(html).not.toContain("17:00");
    expect(renderRow(item, true, "de")).toBe(html);
  } finally {
    setSystemTime();
  }
});

test("a status colour never reaches the row's style", () => {
  // Since mockup v6 the row leads with a bare kind mark and shows the status by name; its colour (free input) never
  // reaches the row's style, valid or not.
  expect(renderRow(task(), true, "en", "#ef4444")).not.toContain("--k2-c:#ef4444");
  for (const color of ["#ef4444;position:fixed;inset:0", "red;background:url(https://example.org/x.png)", "#ef4444}body{display:none"]) {
    const html = renderRow(task(), true, "en", color);
    expect(html).not.toMatch(/position:\s*fixed|url\(|display:\s*none/);
    expect(html).not.toContain("--k2-c:");
  }
});
