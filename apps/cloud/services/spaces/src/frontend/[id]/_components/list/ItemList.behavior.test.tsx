import { afterEach, beforeEach, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { installV2Globals } from "../../../../../test/v2-dom";
import type { ItemGroupBy, SpaceColumn, SpaceItem, SpaceTag } from "../../../../contracts";
import { COLLAPSE_MS, createLeavingItems, LEAVE_DELAY_MS, type LeavingItems } from "../shared/leaving";
import { SPACES_DATA_INVALIDATED_EVENT, type SpacesDataInvalidation } from "../workspace/workspace-events";

const domTest = isServer ? test.skip : test;
const USER = "33333333-3333-4333-8333-333333333333";
const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To Do", color: null, rank: "1024", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "Doing", color: null, rank: "2048", isDone: false },
  { id: "Col009", spaceId: "Space1", name: "Done", color: null, rank: "9000", isDone: true },
];

const task = (id: string, title: string, columnId: string, rank: string): SpaceItem => ({
  id,
  spaceId: "Space1",
  columnId,
  title,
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
  rank,
  completedAt: null,
  createdBy: null,
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
  assignees: [],
  tags: [],
  claim: null,
});

/** The server: completing moves a task to the done status, as Spaces does; moving sets status, rank, and completion. */
let server: Map<string, SpaceItem>;
let requests: { path: string; body: Record<string, unknown> }[];
let dom: DomTestHarness;
let dispose: (() => void) | undefined;
let fetchSpy: ReturnType<typeof spyOn> | undefined;

beforeEach(() => {
  server = new Map(
    [
      task("TaskA", "Draft agenda", "Col001", "1024"),
      task("TaskB", "Book room", "Col002", "2048"),
      task("TaskC", "Send invites", "Col002", "3072"),
    ].map((item) => [item.id, item]),
  );
  requests = [];
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  fetchSpy?.mockRestore();
  jest.useRealTimers();
  dom?.cleanup();
});

const order = (items: SpaceItem[]) =>
  items.sort(
    (a, b) =>
      Number(columns.find((c) => c.id === a.columnId)!.rank) - Number(columns.find((c) => c.id === b.columnId)!.rank) ||
      Number(a.rank) - Number(b.rank),
  );

let leaving: LeavingItems<SpaceItem>;
/** Whether the next list reads fail, as when the connection drops after a change is in. */
let refreshFails = false;

/** Renders the list as the list route wires it, under a filter that shows open tasks or every task. */
const mount = async (
  status: "active" | "all",
  options: { groupBy?: ItemGroupBy; tags?: SpaceTag[]; groupCounts?: Record<string, number> } = {},
) => {
  dom = createDomTestHarness();
  // the list's v2 toast reads its text with the DOM's NodeFilter
  installV2Globals(dom);
  refreshFails = false;
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input), "http://localhost/").pathname;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        requests.push({ path, body });
        const id = path.split("/")[5]!;
        const current = server.get(id)!;
        const next = path.endsWith("/completed")
          ? {
              ...current,
              completedAt: body.completed ? "2026-10-10T09:00:00.000Z" : null,
              columnId: body.completed ? "Col009" : "Col001",
              rank: "99999",
            }
          : {
              ...current,
              columnId: String(body.columnId),
              rank: String(body.rank),
              completedAt: body.completed ? "2026-10-10T09:00:00.000Z" : null,
            };
        server.set(id, next);
        return Response.json(next);
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const listed = () => order([...server.values()].filter((item) => status === "all" || !item.completedAt));
  const [items, setItems] = createSignal(listed());
  const refresh = (event: Event) =>
    (event as CustomEvent<SpacesDataInvalidation>).detail.cover(
      Promise.resolve().then(() => {
        if (refreshFails) throw new Error("offline");
        setItems(listed());
      }),
    );
  window.addEventListener(SPACES_DATA_INVALIDATED_EVENT, refresh);
  const { default: ItemList } = await import("./ItemList.port");
  const { useToast } = await import("@k2b/ui/v2");
  const disposeRender = render(() => {
    leaving = createLeavingItems<SpaceItem>();
    // the pane's toast, as ItemsPane gives it
    const toast = useToast();
    return (
      <ItemList
        items={items()}
        groupCounts={options.groupCounts}
        columns={columns}
        tags={options.tags ?? []}
        spaceId="Space1"
        groupBy={options.groupBy ?? "none"}
        baseUrl="/app/spaces/Space1"
        host={() => dom.root}
        canWrite
        currentUserId={USER}
        leaving={leaving}
        toast={toast}
      />
    );
  }, dom.root);
  dispose = () => {
    disposeRender();
    window.removeEventListener(SPACES_DATA_INVALIDATED_EVENT, refresh);
  };
};

/** Lets the requests, the refresh, and the reactions to them run; the clock stands still. */
const settle = async () => {
  for (let step = 0; step < 50; step += 1) await Promise.resolve();
};
/** A task's tick at the start of its row (#4656), by the task's title, which names it. */
const box = (title: string) =>
  [...dom.root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
    (input) => document.getElementById(input.getAttribute("aria-labelledby") ?? "")?.textContent === title,
  ) ?? null;
const done = (toggle: HTMLInputElement) => toggle.checked;
const titles = () => [...dom.root.querySelectorAll(".sl-it .sl-t")].map((element) => element.textContent);
/** The groups of the ported list (space-list.port.css): a section with its head; the head's first words name it. */
const sectionsNow = () => [...dom.root.querySelectorAll<HTMLElement>("section.sl-grp")];
const nameOf = (section: Element) => section.querySelector("h3")?.firstChild?.textContent ?? null;
/** The Undo of the page's open v2 toast. */
const undoButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.k2-toast[data-type="success"] button')].find(
    (button) => button.textContent?.trim() === "Undo",
  ) ?? null;

// Mockup v6: a task's round tick leads its row (#4656) and is the only tick; an event leads with its mark and has none.
domTest("a task's tick leads its row, named by its title, and there is no tick at the row's end", async () => {
  await mount("active");
  for (const title of ["Draft agenda", "Book room", "Send invites"]) {
    const tick = box(title);
    expect(tick).not.toBeNull();
    const row = tick!.closest(".sl-it")!;
    // the port's root says it is port markup (data-port, #4731/#4721)
    expect(row.closest(".sl-port")?.hasAttribute("data-port")).toBe(true);
    // and the row, a port component of its own (ItemRow.port.tsx), says so at its root
    expect(row.getAttribute("data-port")).toBe("");
    // before the title in the row
    const name = document.getElementById(tick!.getAttribute("aria-labelledby") ?? "")!;
    expect(tick!.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.querySelector("button[aria-pressed]")).toBeNull();
  }
});

// Solid listens for delegated clicks on the document of the first test, so the test that needs them comes first.
domTest("hands keyboard focus to the next task's box when a ticked task leaves, and ignores the box while its change runs", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Book room")!.focus();
  box("Book room")!.click();
  // A second press before the change is in neither unticks the box nor sends again. A browser's click can be
  // cancelled; happy-dom's `click()` cannot, so the test sends one that can.
  box("Book room")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(done(box("Book room")!)).toBe(true);
  // while the change is on its way the tick says so (#4656 `saving`)
  expect(box("Book room")!.getAttribute("aria-busy")).toBe("true");
  await settle();
  expect(requests).toHaveLength(1);
  expect(document.activeElement).toBe(box("Book room"));
  jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  await settle();
  expect(titles()).toEqual(["Draft agenda", "Send invites"]);
  expect(document.activeElement).toBe(box("Send invites"));
});

domTest("keeps a task ticked off under the open filter in place, done, then collapses it and confirms with Undo", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Book room")!.click();
  // The tick shows at once: the box is filled and the title struck through.
  expect(done(box("Book room")!)).toBe(true);

  await settle();
  expect(requests).toEqual([{ path: "/api/spaces/Space1/items/TaskB/completed", body: { completed: true } }]);
  // The refresh no longer lists the task, but the row stays where it was, done.
  expect(titles()).toEqual(["Draft agenda", "Book room", "Send invites"]);
  expect(done(box("Book room")!)).toBe(true);
  expect(undoButton()).not.toBeNull();

  jest.advanceTimersByTime(LEAVE_DELAY_MS - 1);
  jest.advanceTimersByTime(1);
  jest.advanceTimersByTime(COLLAPSE_MS);
  expect(titles()).toEqual(["Draft agenda", "Send invites"]);
});

domTest("lets the reader tick several tasks in a row without a row moving, then collapses them together", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Draft agenda")!.click();
  await settle();
  jest.advanceTimersByTime(600);
  // Another tick is not held up by the first, and its refresh does not take the first row away.
  box("Send invites")!.click();
  await settle();
  expect(requests.map((request) => request.path)).toEqual([
    "/api/spaces/Space1/items/TaskA/completed",
    "/api/spaces/Space1/items/TaskC/completed",
  ]);
  expect(titles()).toEqual(["Draft agenda", "Book room", "Send invites"]);
  // The first row's moment has passed, but the reader is still ticking: no row moves under the pointer.
  jest.advanceTimersByTime(300);
  // Moving the mouse over the list, maybe towards the next task, keeps them in place too; a finger moves nothing.
  const move = (pointerType: string) =>
    dom.root.firstElementChild!.dispatchEvent(
      new dom.window.PointerEvent("pointermove", { bubbles: true, pointerType }) as unknown as Event,
    );
  move("mouse");
  jest.advanceTimersByTime(LEAVE_DELAY_MS - 1);
  move("touch");
  jest.advanceTimersByTime(1);
  jest.advanceTimersByTime(COLLAPSE_MS);
  expect(titles()).toEqual(["Book room"]);
});

domTest("Undo puts a leaving task back exactly, in its status and position, and the row stays", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Book room")!.click();
  await settle();
  jest.advanceTimersByTime(LEAVE_DELAY_MS + 50);

  undoButton()!.click();
  // The row opens again at once, while the server restores the task.
  expect(done(box("Book room")!)).toBe(false);
  await settle();
  expect(requests.at(-1)).toEqual({
    path: "/api/spaces/Space1/items/TaskB/move",
    body: { columnId: "Col002", rank: "2048", completed: false },
  });
  expect(undoButton()).toBeNull();
  jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  expect(titles()).toEqual(["Draft agenda", "Book room", "Send invites"]);
  expect(done(box("Book room")!)).toBe(false);
});

domTest("Undo after the row has gone brings the task back in its place", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Book room")!.click();
  await settle();
  jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  expect(titles()).toEqual(["Draft agenda", "Send invites"]);

  undoButton()!.click();
  // Nothing is held for a row the list no longer shows, so a list that became empty keeps its empty state meanwhile.
  expect(leaving.held().size).toBe(0);
  await settle();
  expect(requests.at(-1)?.path).toBe("/api/spaces/Space1/items/TaskB/move");
  expect(titles()).toEqual(["Draft agenda", "Book room", "Send invites"]);
});

domTest("unticking a task while it leaves is its Undo", async () => {
  await mount("active");
  jest.useFakeTimers();
  box("Book room")!.click();
  await settle();
  box("Book room")!.click();
  expect(done(box("Book room")!)).toBe(false);
  await settle();
  expect(requests.map((request) => request.path)).toEqual([
    "/api/spaces/Space1/items/TaskB/completed",
    "/api/spaces/Space1/items/TaskB/move",
  ]);
  expect(undoButton()).toBeNull();
  jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  expect(titles()).toEqual(["Draft agenda", "Book room", "Send invites"]);
});

domTest(
  "a task that stays in the list shows its new state, keeps focus where it does not move, and is announced instead of a toast",
  async () => {
    await mount("all");
    jest.useFakeTimers();
    box("Send invites")!.focus();
    box("Send invites")!.click();
    await settle();
    jest.advanceTimersByTime(100);
    expect(done(box("Send invites")!)).toBe(true);
    expect(document.activeElement).toBe(box("Send invites"));
    expect(undoButton()).toBeNull();
    expect(document.body.textContent).toContain("Item completed");
    jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  },
);

domTest("keeps a ticked task in its group while it leaves, also among the overdue tasks, and unticking it is its Undo", async () => {
  for (const item of server.values()) server.set(item.id, { ...item, deadline: "2026-10-01T10:00:00.000Z" });
  await mount("active", { groupBy: "deadline" });
  jest.useFakeTimers();
  const groups = () =>
    sectionsNow().map((section) => ({
      group: nameOf(section),
      titles: [...section.querySelectorAll(".sl-it .sl-t")].map((element) => element.textContent),
    }));
  expect(groups()).toEqual([{ group: "Overdue", titles: ["Draft agenda", "Book room", "Send invites"] }]);
  const ticked = box("Book room")!;
  ticked.focus();
  ticked.click();
  await settle();
  // Done, the task would no longer count as overdue, but it stays where the reader ticked it, with focus.
  expect(groups()).toEqual([{ group: "Overdue", titles: ["Draft agenda", "Book room", "Send invites"] }]);
  expect(box("Book room")).toBe(ticked);
  expect(done(ticked)).toBe(true);
  expect(document.activeElement).toBe(ticked);

  ticked.click();
  await settle();
  expect(requests.map((request) => request.path)).toEqual([
    "/api/spaces/Space1/items/TaskB/completed",
    "/api/spaces/Space1/items/TaskB/move",
  ]);
  expect(undoButton()).toBeNull();
  jest.advanceTimersByTime(LEAVE_DELAY_MS + COLLAPSE_MS);
  expect(groups()).toEqual([{ group: "Overdue", titles: ["Draft agenda", "Book room", "Send invites"] }]);
});

// Mockup v6 (frame "list"): a day of its own for each of the next seven days, then one "Later" whose rows say their date
// and whose count adds up the server's counts of those days; nobody on a task reads "Nobody" where the people stand.
domTest(
  "the days after the next seven stand in Later with their dates and its count adds up theirs; nobody assigned reads Nobody",
  async () => {
    setSystemTime(new Date("2026-11-30T09:40:00.000Z"));
    try {
      const days = { TaskA: "2026-12-02T11:00:00.000Z", TaskB: "2026-12-07T11:00:00.000Z", TaskC: "2026-12-10T11:00:00.000Z" };
      for (const item of server.values()) server.set(item.id, { ...item, deadline: days[item.id as keyof typeof days] });
      await mount("active", {
        groupBy: "deadline",
        groupCounts: { "date:2026-12-02": 1, "date:2026-12-07": 1, "date:2026-12-10": 4 },
      });
      const sections = sectionsNow();
      expect(sections.map(nameOf)).toEqual(["Wednesday", "Later"]);
      // a day's head says its date after the count, quietly (mockup "Wednesday 2 2 Dec"); Later spans many days and says none
      expect(sections.map((section) => section.querySelector("h3 .sl-d")?.textContent ?? null)).toEqual(["Dec 2", null]);
      const later = sections[1]!;
      expect(later.querySelector("h3 em")?.textContent).toBe("5");
      const rows = [...later.querySelectorAll(".sl-it")].map((row) => row.textContent ?? "");
      expect(rows.length).toBe(2);
      // a later row says its day in the row's column, as the mockup's Later ("Mon 7", "Thu 10")
      expect(rows[0]).toContain("Mon 7");
      expect(rows[1]).toContain("Thu 10");
      expect(rows.every((row) => row.includes("Nobody"))).toBe(true);
    } finally {
      setSystemTime();
    }
  },
);

// Mockup v6 (frame "list"): "now" stands between today's rows by their time, only in Today.
domTest("the now line stands in Today between the rows before and after now, and nowhere else", async () => {
  setSystemTime(new Date("2026-11-30T10:40:00.000Z"));
  try {
    const times = { TaskA: "2026-11-30T07:00:00.000Z", TaskB: "2026-11-30T11:30:00.000Z", TaskC: "2026-12-01T09:00:00.000Z" };
    for (const item of server.values()) server.set(item.id, { ...item, deadline: times[item.id as keyof typeof times] });
    await mount("active", { groupBy: "deadline" });
    const lines = [...dom.root.querySelectorAll(".sl-now")];
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.getAttribute("aria-label")).toMatch(/^Now \d{2}:\d{2}$/);
    expect(nameOf(line.closest("section.sl-grp")!)).toBe("Today");
    // after the row of 07:00, before the row of 11:30
    expect(line.previousElementSibling?.textContent).toContain("Draft agenda");
    expect(line.nextElementSibling?.textContent).toContain("Book room");
  } finally {
    setSystemTime();
  }
});

domTest("collapses a group with its last task, header and gap included, then lets it go", async () => {
  await mount("active", { groupBy: "column" });
  jest.useFakeTimers();
  const section = (name: string) => sectionsNow().find((candidate) => nameOf(candidate) === name) ?? null;
  box("Draft agenda")!.click();
  await settle();
  expect(section("To Do")).not.toBeNull();
  jest.advanceTimersByTime(LEAVE_DELAY_MS);
  // A group that keeps tasks stays open.
  jest.advanceTimersByTime(COLLAPSE_MS);
  expect(section("To Do")).toBeNull();
  expect(titles()).toEqual(["Book room", "Send invites"]);
});

domTest("shares the Undo between the rows of a task listed under several tags", async () => {
  const tags: SpaceTag[] = [
    { id: "Tag001", spaceId: "Space1", name: "One", color: "#ff0000" },
    { id: "Tag002", spaceId: "Space1", name: "Two", color: "#00ff00" },
  ];
  server.set("TaskB", { ...server.get("TaskB")!, tags });
  await mount("active", { groupBy: "tag", tags });
  jest.useFakeTimers();
  const boxes = () =>
    [...dom.root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter(
      (input) => document.getElementById(input.getAttribute("aria-labelledby") ?? "")?.textContent === "Book room",
    );
  expect(boxes()).toHaveLength(2);
  boxes()[0]!.click();
  await settle();
  expect(boxes().map(done)).toEqual([true, true]);
  // Unticking the task under the other tag restores it exactly, as the toast's Undo does.
  boxes()[1]!.click();
  await settle();
  expect(requests.map((request) => request.path)).toEqual([
    "/api/spaces/Space1/items/TaskB/completed",
    "/api/spaces/Space1/items/TaskB/move",
  ]);
  expect(undoButton()).toBeNull();
  expect(boxes().map(done)).toEqual([false, false]);
});

domTest("still confirms a completion with Undo when the list cannot be read again", async () => {
  await mount("active");
  jest.useFakeTimers();
  refreshFails = true;
  box("Book room")!.click();
  await settle();
  expect(requests).toHaveLength(1);
  expect(undoButton()).not.toBeNull();
  // the refresh failure stands beside it in the page's v2 toast, with its own "Try again"
  expect(document.querySelector('.k2-toast[data-type="error"]')?.textContent).toContain("Try again");
  refreshFails = false;
  undoButton()!.click();
  await settle();
  expect(requests.at(-1)?.path).toBe("/api/spaces/Space1/items/TaskB/move");
});

domTest("headers use full filtered counts, including zero, and fall back to visible rows when absent", async () => {
  await mount("active", { groupBy: "column", groupCounts: { Col001: 57, Col002: 0 } });
  const counts = () => sectionsNow().map((section) => section.querySelector("h3 em")?.textContent);
  expect(counts()).toEqual(["57", "0"]);
  dispose!();
  dispose = undefined;
  fetchSpy?.mockRestore();
  dom.cleanup();
  await mount("active", { groupBy: "column" });
  expect(counts()).toEqual(["1", "2"]);
});
