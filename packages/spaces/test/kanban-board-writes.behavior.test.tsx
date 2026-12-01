import { describe, expect, mock, test } from "bun:test";
import { createComponent, createMemo, createSignal, untrack } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import type { SpaceColumn, SpaceItem } from "@/contracts";
import { createDomTestHarness } from "../../ui/test/dom";
import type { KanbanBucketInitial } from "../src/frontend/[id]/_components/kanban/types";

// What the board shows after its own writes: a card that a write answered stays where the write put it, also when the
// column reads that follow leave it out, and a task reopened into Overdue takes the place the server's order gives it.
const USER_ID = "77777777-7777-4777-8777-777777777777";
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const item = (id: string, columnId: string, extra: Partial<SpaceItem> = {}): SpaceItem => ({
  id,
  spaceId: "Space1",
  columnId,
  title: id,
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
  createdAt: "2026-08-30T10:00:00.000Z",
  updatedAt: "2026-08-30T10:00:00.000Z",
  assignees: [],
  tags: [],
  ...extra,
});

/** Every item the server knows, by id; a move answers with the item in its new status, open again. */
const known = new Map<string, SpaceItem>();
const calls: string[] = [];
/** An assignment the server refuses, so the board offers to try it again. */
let refuseAssign = false;
/** Column reads wait until the test answers them with a page. */
const waitingReads: ((items: SpaceItem[]) => void)[] = [];
const answerReads = (items: SpaceItem[]) => {
  for (const answer of waitingReads.splice(0)) answer(items);
};
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: {
      [":id"]: {
        items: {
          filter: {
            $post: () =>
              new Promise<Response>((resolve) =>
                waitingReads.push((items) => resolve(response({ items, page: 1, pageSize: 30, totalPages: 1, total: items.length }))),
              ),
          },
          [":itemId"]: {
            move: {
              $post: async ({ param, json }: { param: { itemId: string }; json: { columnId: string; completed?: boolean } }) => {
                calls.push(`move:${param.itemId}`);
                const moved = { ...known.get(param.itemId)!, columnId: json.columnId, completedAt: json.completed ? ago(0) : null };
                known.set(param.itemId, moved);
                return response(moved);
              },
            },
            $patch: async ({ param }: { param: { itemId: string } }) => {
              calls.push(`assign:${param.itemId}`);
              if (refuseAssign) return new Response(JSON.stringify({ message: "Assignment refused" }), { status: 500 });
              return response({
                ...known.get(param.itemId)!,
                assignees: [{ id: USER_ID, kind: "user", displayName: "Valentin", avatarHash: null }],
              });
            },
          },
        },
      },
    },
  }));
}

const key = (target: EventTarget, value: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true }));
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
};
const bucket = (
  key: string,
  label: string,
  kind: KanbanBucketInitial["kind"],
  columnId: string | null,
  isDone: boolean,
  items: SpaceItem[],
): KanbanBucketInitial => ({ key, label, color: null, kind, columnId, isDone, items, page: 1, totalPages: 1, total: items.length });

/** Renders the board on a document of its own and hands back its parts; `close` takes it down again. */
const renderBoard = async (columns: SpaceColumn[], initialBuckets: KanbanBucketInitial[]) => {
  calls.length = 0;
  known.clear();
  for (const entry of initialBuckets.flatMap((one) => one.items)) known.set(entry.id, entry);
  const dom = createDomTestHarness();
  // The board gives the focus back after a keyboard drop through CSS.escape, which Happy DOM keeps on its window.
  const previousCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
  // Each case has a document of its own: it takes every event the board handles through Solid's delegation.
  delegateEvents(["click", "focusin", "focusout", "keydown"], dom.document);
  dom.root.className = "k2b-ui";
  const { default: KanbanBoard } = await import("../src/frontend/[id]/_components/kanban/KanbanBoard.port");
  const { defaultFilter } = await import("../src/frontend/[id]/_components/filter/types");
  const { attachCommandShortcuts } = await import("../../cloud/src/browser/command-shortcuts");
  const { runContextAwareCommand } = await import("@k2b/cloud/browser/commands");
  const stopKeyboard = attachCommandShortcuts((command) => void runContextAwareCommand(command));
  const dispose = render(
    () =>
      createComponent(KanbanBoard, {
        spaceId: "Space1",
        baseUrl: "/app/spaces/Space1?view=kanban",
        columns,
        tags: [],
        filter: defaultFilter,
        folded: new Set<string>(),
        onToggleFolded: () => undefined,
        selectedItemId: "",
        initialBuckets,
        pageSize: 30,
        canWrite: true,
        currentUserId: USER_ID,
        wormholes: [],
      }),
    dom.root,
  );
  const cardsIn = (bucketKey: string) =>
    [...dom.root.querySelectorAll<HTMLElement>(`[data-spaces-kanban-column="${bucketKey}"] [data-spaces-kanban-card]`)].map(
      (card) => card.dataset.itemId,
    );
  /** Picks a card up by its grip, walks it with the arrow keys and drops it. */
  const moveByKeys = async (itemId: string, keys: string[]) => {
    const grip = dom.root.querySelector<HTMLElement>(`[data-spaces-kanban-grip="${itemId}"]`)!;
    grip.focus();
    key(grip, " ");
    for (const arrow of keys) key(grip, arrow);
    key(grip, " ");
    await flush();
  };
  const close = async () => {
    answerReads([]);
    await flush();
    stopKeyboard();
    dispose();
    if (previousCss) Object.defineProperty(globalThis, "CSS", previousCss);
    else Reflect.deleteProperty(globalThis, "CSS");
    dom.cleanup();
  };
  return { dom, cardsIn, moveByKeys, close };
};

describe("Spaces Kanban writes", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const twoColumns: SpaceColumn[] = [
    { id: "Col001", spaceId: "Space1", name: "Open", color: null, rank: "1024", isDone: false },
    { id: "Col002", spaceId: "Space1", name: "Later", color: null, rank: "2048", isDone: false },
  ];

  test.each(["assign", "move"] as const)("a card stays after %s when the column reads that follow leave it out", async (action) => {
    const card = item("Item04", "Col001", { title: "Book the stage" });
    const board = await renderBoard(twoColumns, [
      bucket("column:Col001", "Open", "column", "Col001", false, [card]),
      bucket("column:Col002", "Later", "column", "Col002", false, []),
    ]);
    try {
      const region = board.dom.root.querySelector<HTMLElement>('[role="region"][aria-label="Kanban"]')!;
      region.focus();
      key(region, "ArrowDown");
      expect((board.dom.document.activeElement as HTMLElement).dataset.itemId).toBe("Item04");
      await flush();
      if (action === "assign") {
        key(board.dom.document.activeElement!, "m");
        await flush();
      } else await board.moveByKeys("Item04", ["ArrowRight"]);
      expect(calls).toEqual([`${action}:Item04`]);
      // the reads after the write hold no card at all (another filter, a page that moved on): the card stays
      expect(waitingReads.length).toBeGreaterThan(0);
      answerReads([]);
      await flush();
      expect([...board.cardsIn("column:Col001"), ...board.cardsIn("column:Col002")]).toEqual(["Item04"]);
      expect(board.cardsIn(action === "move" ? "column:Col002" : "column:Col001")).toEqual(["Item04"]);
    } finally {
      await board.close();
    }
  });

  // A failed write offers "Try again" in the page's toast, which outlives the board: a new filter, a reload of the view or
  // another view mounts a new board. The old board's retry must then do nothing (review of #4983, finding 2).
  test("a retry offered by a board that is gone does nothing", async () => {
    calls.length = 0;
    known.clear();
    refuseAssign = true;
    const card = item("Item04", "Col001", { title: "Book the stage" });
    known.set(card.id, card);
    const dom = createDomTestHarness();
    const previousCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
    delegateEvents(["click", "focusin", "focusout", "keydown"], dom.document);
    dom.root.className = "k2-ui k2b-ui";
    const { Workspace } = await import("@k2b/ui/v2");
    const { default: KanbanBoard } = await import("../src/frontend/[id]/_components/kanban/KanbanBoard.port");
    const { defaultFilter } = await import("../src/frontend/[id]/_components/filter/types");
    const { attachCommandShortcuts } = await import("../../cloud/src/browser/command-shortcuts");
    const { runContextAwareCommand } = await import("@k2b/cloud/browser/commands");
    const stopKeyboard = attachCommandShortcuts((command) => void runContextAwareCommand(command));
    const [shown, setShown] = createSignal(true);
    // the page's Workspace owns the one toaster; the board is one of its parts
    const dispose = render(
      () =>
        createComponent(Workspace, {
          get children() {
            // the board stands while `shown`; when it leaves, its owner is disposed, as a remount does
            return createMemo(() =>
              shown()
                ? untrack(() =>
                    createComponent(KanbanBoard, {
                      spaceId: "Space1",
                      baseUrl: "/app/spaces/Space1?view=kanban",
                      columns: twoColumns,
                      tags: [],
                      filter: defaultFilter,
                      folded: new Set<string>(),
                      onToggleFolded: () => undefined,
                      selectedItemId: "",
                      initialBuckets: [
                        bucket("column:Col001", "Open", "column", "Col001", false, [card]),
                        bucket("column:Col002", "Later", "column", "Col002", false, []),
                      ],
                      pageSize: 30,
                      canWrite: true,
                      currentUserId: USER_ID,
                      wormholes: [],
                    }),
                  )
                : null,
            );
          },
        }),
      dom.root,
    );
    const retry = () =>
      [...dom.document.querySelectorAll<HTMLButtonElement>(".k2-toast button")].find(
        (button) => button.textContent?.trim() === "Try again",
      );
    try {
      const region = dom.root.querySelector<HTMLElement>('[role="region"][aria-label="Kanban"]')!;
      region.focus();
      key(region, "ArrowDown");
      key(dom.document.activeElement!, "m");
      for (let attempt = 0; attempt < 20 && !retry(); attempt++) await flush();
      expect(calls).toEqual(["assign:Item04"]);
      // the toast belongs to the page: it stays when the board leaves
      setShown(false);
      await flush();
      expect(dom.root.querySelector('[role="region"][aria-label="Kanban"]')).toBeNull();
      expect(retry()).toBeDefined();
      retry()!.click();
      await flush();
      expect(calls).toEqual(["assign:Item04"]);
    } finally {
      refuseAssign = false;
      stopKeyboard();
      dispose();
      if (previousCss) Object.defineProperty(globalThis, "CSS", previousCss);
      else Reflect.deleteProperty(globalThis, "CSS");
      dom.cleanup();
    }
  });

  // Overdue lists the most urgent first, then the earliest due (the server's `urgency` order, design QA 01.12.). A task
  // reopened from Done joins Overdue in that place at once, and keeps it after the server answered.
  test("a task reopened into Overdue takes its place by urgency, then by due date", async () => {
    const columns: SpaceColumn[] = [
      { id: "Col001", spaceId: "Space1", name: "Open", color: null, rank: "1024", isDone: false },
      { id: "Col002", spaceId: "Space1", name: "Done", color: null, rank: "2048", isDone: true },
    ];
    const done = (id: string, priority: SpaceItem["priority"], daysLate: number) =>
      item(id, "Col002", { priority, deadline: ago(daysLate), completedAt: ago(0) });
    const late = (id: string, priority: SpaceItem["priority"], daysLate: number) =>
      item(id, "Col001", { priority, deadline: ago(daysLate) });
    const board = await renderBoard(columns, [
      bucket("column:Col001", "Open", "column", "Col001", false, []),
      // the server's order: high before low; among the highs the earlier due first
      bucket("virtual:overdue", "Overdue", "overdue", null, false, [
        late("High5", "high", 5),
        late("High1", "high", 1),
        late("Low10", "low", 10),
      ]),
      bucket("column:Col002", "Done", "column", "Col002", true, [
        done("Urgent1", "urgent", 1),
        done("High3", "high", 3),
        done("Low20", "low", 20),
        done("None30", null, 30),
      ]),
    ]);
    try {
      // From Done, ArrowLeft passes Overdue (it takes no drop) and lands in Open; the open, late task shows under Overdue.
      await board.moveByKeys("Urgent1", ["ArrowLeft"]);
      expect(board.cardsIn("virtual:overdue")).toEqual(["Urgent1", "High5", "High1", "Low10"]);
      await board.moveByKeys("High3", ["ArrowLeft"]);
      expect(board.cardsIn("virtual:overdue")).toEqual(["Urgent1", "High5", "High3", "High1", "Low10"]);
      await board.moveByKeys("Low20", ["ArrowLeft"]);
      await board.moveByKeys("None30", ["ArrowLeft"]);
      const expected = ["Urgent1", "High5", "High3", "High1", "Low20", "Low10", "None30"];
      expect(board.cardsIn("virtual:overdue")).toEqual(expected);
      expect(calls).toEqual(["move:Urgent1", "move:High3", "move:Low20", "move:None30"]);
      // the reads after the writes leave the board's copy as it is, in the server's order
      answerReads([]);
      await flush();
      expect(board.cardsIn("virtual:overdue")).toEqual(expected);
      expect(board.cardsIn("column:Col001")).toEqual([]);
    } finally {
      await board.close();
    }
  });
});
