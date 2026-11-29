import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { SpaceItem } from "@/contracts";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "spaces-item-row-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: ItemRow } = await import("./ItemRow");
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

// A row's parts found by what they are, not by the Row's inner classes: its title is what names its link, the lead
// stands between the link and the title, and the quiet line follows the title's line.
const titleId = (html: string) => /aria-labelledby="([^"]+)"/.exec(html)?.[1] ?? "";
const leadOf = (html: string) => {
  const id = titleId(html);
  return html.slice(html.indexOf(`aria-labelledby="${id}"`), html.search(new RegExp(`\\sid="${id}"`)));
};
const quietLineOf = (html: string) =>
  new RegExp(`\\sid="${titleId(html)}"[^>]*>[^<]*</span>(?:<span[^>]*>[^<]*</span>)?</span><span[^>]*>([^<]*)<`).exec(html)?.[1] ?? "";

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
        });
      },
    }),
  );

test("disables list completion while a task has active blockers, and says why beside it", () => {
  const html = renderRow(task({ activeBlockerCount: 1 }));

  // the tick at the row's start (#4656) shows its state, closed
  expect(html).toMatch(/<input(?=[^>]*type="checkbox")(?=[^>]*disabled)[^>]*>/);
  expect(html).toContain("Blocked by 1");
});

test.each([1, 3])("renders the German blocked-by label with %s blockers", (count) => {
  const html = renderRow(task({ activeBlockerCount: count }), true, "de");

  expect(html).toContain(`Blockiert durch ${count}`);
  expect(html).not.toContain("Blocked by");
});

test("names a read-only task's toggle by the task alone, so an open task is not announced as completed", () => {
  const html = renderRow(task(), false);

  // the tick (#4656) is named by the title it points to, closed for a reader
  const title = /id="([^"]+)">Confirm room booking</.exec(html)?.[1];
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

// Approved mockup v6 (frame "list"): the row form of My work without the Space – the kind's mark, the title and under
// it the status and tags, at the end the people and urgency only for High and Urgent, then the tick.
test("a list row has the row form of My work: mark, status and tags, people and urgency at the end", () => {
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
  expect(lead.match(/data-k2-part="Icon"/g)).toHaveLength(1);
  expect(lead).toContain('data-name="check"');
  expect(lead).not.toContain('data-k2-part="Mark"');
  expect(lead).not.toContain('data-k2-part="Avatar"');
  const line = quietLineOf(html);
  expect(line.startsWith("To Do · ")).toBe(true);
  expect(line.endsWith("venue")).toBe(true);
  expect(line).not.toMatch(/Urgent|Robin|Kim/);
  // No source comment ever reaches the row as text.
  expect(html).not.toMatch(/k2b-ui gap|\/\/ /);
  expect(html).toContain('data-k2-part="Avatar.Stack"');
  expect(html).toMatch(/data-k2-part="Chip" data-status="bad"[^>]*>.*?Urgent/s);
});

// Grouped by day, the group names the day and a timed task shows its time of day, as an event does (mockup v6, "12:00").
test("in a list grouped by day a timed task shows its time, a date-only one none", () => {
  const timed = renderRow(task({ deadline: "2026-11-30T11:00:00.000Z" }), true, "en", null, true);
  expect(timed).toMatch(/>12:00</);
  // An event keeps its bare calendar mark.
  const event = renderRow(task({ startsAt: "2026-11-30T09:00:00.000Z", endsAt: "2026-11-30T10:00:00.000Z" }), true, "en", null, true);
  expect(leadOf(event)).toContain('data-name="calendar-event"');
  const dateOnly = renderRow(task({ deadline: "2026-11-30", deadlineAllDay: true }), true, "en", null, true);
  expect(dateOnly).not.toMatch(/>\d{1,2}:\d{2}</);
  // The Overdue group holds many days: an overdue row says its day.
  const late = renderRow(task({ deadline: "2026-08-17T15:00:00.000Z" }), true, "en", null, true);
  expect(late).toMatch(/>Mon, Aug 17(, \d{2}:\d{2})?</);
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

test("SSR renders a German all-day deadline as the same calendar day", () => {
  setSystemTime(new Date("2025-10-24T12:00:00Z"));
  try {
    const item = task({ deadline: "2025-10-24", deadlineAllDay: true });
    const html = renderRow(item, true, "de");
    expect(html).toContain("Fr., 24. Okt.");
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
