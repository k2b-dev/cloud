import { describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import type { SpaceItem, SpaceItemReaction } from "@/contracts";
import { createDomTestHarness } from "../../ui/test/dom";

// Write responses carry no reactions (the item contract), so a card that takes a write response keeps the summary it has.
const USER_ID = "77777777-7777-4777-8777-777777777777";
const reacted: SpaceItem = {
  id: "Item04",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Reacted",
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
  reactions: [{ emoji: "👍", count: 1, own: false, people: [] }],
};
const calls: string[] = [];
/** Column reads wait until the test answers them with a page. */
const waitingReads: ((items: SpaceItem[]) => void)[] = [];
const answerReads = (items: SpaceItem[]) => {
  for (const answer of waitingReads.splice(0)) answer(items);
};
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
const waitingReactions: ((reactions: SpaceItemReaction[]) => void)[] = [];
const react =
  (method: "PUT" | "DELETE") =>
  ({ param }: { param: { itemId: string } }) =>
    new Promise<Response>((resolve) => {
      calls.push(`${method}:${param.itemId}`);
      waitingReactions.push((reactions) => resolve(response({ reactions })));
    });

if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: {
      [":id"]: {
        items: {
          // Column reloads wait, so the test sees what the write response left on the board.
          filter: {
            $post: () =>
              new Promise<Response>((resolve) =>
                waitingReads.push((items) => resolve(response({ items, page: 1, pageSize: 30, totalPages: 1, total: items.length }))),
              ),
          },
          [":itemId"]: {
            reactions: { ":emoji": { $put: react("PUT"), $delete: react("DELETE") } },
            move: {
              $post: async ({ param, json }: { param: { itemId: string }; json: { columnId: string } }) => {
                calls.push(`move:${param.itemId}`);
                const { reactions: _reactions, ...written } = reacted;
                return response({ ...written, columnId: json.columnId });
              },
            },
            $patch: async ({ param }: { param: { itemId: string } }) => {
              calls.push(`assign:${param.itemId}`);
              const { reactions: _reactions, ...written } = reacted;
              return response({ ...written, assignees: [{ id: USER_ID, kind: "user", displayName: "Valentin", avatarHash: null }] });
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

describe("Spaces Kanban write responses", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test.each([
    { action: "assign", newerRead: false },
    { action: "move", newerRead: false },
    { action: "move", newerRead: true },
  ])("a card keeps its reactions after $action when a column reload omits it (newer read: $newerRead)", async ({ action, newerRead }) => {
    calls.length = 0;
    const dom = createDomTestHarness();
    // The board gives the focus back after a keyboard drop through CSS.escape, which Happy DOM keeps on its window.
    const previousCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    Object.defineProperty(globalThis, "CSS", { configurable: true, value: dom.window.CSS });
    // Each case has a document of its own: it takes every event the board handles through Solid's delegation, not
    // only those that a module happened to register while it loaded.
    delegateEvents(["click", "focusin", "focusout", "keydown"], dom.document);
    dom.root.className = "k2b-ui";
    const { default: KanbanBoard } = await import("../src/frontend/[id]/_components/kanban/KanbanBoard.port");
    const { defaultFilter } = await import("../src/frontend/[id]/_components/filter/types");
    const { attachCommandShortcuts } = await import("../../cloud/src/browser/command-shortcuts");
    const { runContextAwareCommand } = await import("@k2b/cloud/browser/commands");
    const { invalidateSpacesData } = await import("../src/frontend/[id]/_components/workspace/workspace-events");
    // The open item's detail toggles reactions through this queue, which the card's count reads too.
    const { queueReaction } = await import("../src/frontend/[id]/_components/shared/reactions/reaction-queue");
    const quiet = { failed: () => undefined, limitReached: () => undefined, refreshFailed: () => undefined };
    const toggle = (on: boolean) => queueReaction({ spaceId: "Space1", itemId: "Item04" }, { emoji: "👍", on }, quiet);
    const stopKeyboard = attachCommandShortcuts((command) => void runContextAwareCommand(command));
    const dispose = render(
      () =>
        createComponent(KanbanBoard, {
          spaceId: "Space1",
          baseUrl: "/app/spaces/Space1?view=kanban",
          columns: [
            { id: "Col001", spaceId: "Space1", name: "Open", color: null, rank: "1024", isDone: false },
            { id: "Col002", spaceId: "Space1", name: "Later", color: null, rank: "2048", isDone: false },
          ],
          tags: [],
          filter: defaultFilter,
          folded: new Set<string>(),
          onToggleFolded: () => undefined,
          selectedItemId: "",
          initialBuckets: [
            {
              key: "column:Col001",
              label: "Open",
              color: null,
              kind: "column",
              columnId: "Col001",
              isDone: false,
              items: [reacted],
              page: 1,
              totalPages: 1,
              total: 1,
            },
            {
              key: "column:Col002",
              label: "Later",
              color: null,
              kind: "column",
              columnId: "Col002",
              isDone: false,
              items: [],
              page: 1,
              totalPages: 1,
              total: 0,
            },
          ],
          pageSize: 30,
          canWrite: true,
          currentUserId: USER_ID,
          wormholes: [],
        }),
      dom.root,
    );
    try {
      // A card shows its reactions as one count chip (approved board, mockup v6, #4711); the item's detail toggles them.
      const countNow = () =>
        dom.root.querySelector<HTMLElement>('article:has([data-item-id="Item04"]) [data-spaces-reaction-count]')?.textContent;
      /** A reload of the board's columns, answered with these items. */
      const reload = async (items: SpaceItem[]) => {
        const coverage = invalidateSpacesData(["view"]);
        await flush();
        expect(waitingReads).toHaveLength(2);
        answerReads(items);
        await coverage;
      };
      expect(countNow()).toBe("👍 1");
      if (newerRead) {
        // Another tab reacted; the newer read shows it, and a later one that takes it back shows that.
        await reload([{ ...reacted, reactions: [{ emoji: "👍", count: 2, own: true, people: [] }] }]);
        expect(countNow()).toBe("👍 2");
        await reload([reacted]);
        expect(countNow()).toBe("👍 1");
      }
      const board = dom.root.querySelector<HTMLElement>('[role="region"][aria-label="Kanban"]')!;
      board.focus();
      key(board, "ArrowDown");
      expect((dom.document.activeElement as HTMLElement).dataset.itemId).toBe("Item04");
      await flush();
      if (action === "assign") key(dom.document.activeElement!, "m");
      else {
        const grip = dom.root.querySelector<HTMLElement>('[data-spaces-kanban-grip="Item04"]')!;
        grip.focus();
        key(grip, " ");
        key(grip, "ArrowRight");
        key(grip, " ");
      }
      await flush();
      expect(calls).toEqual([`${action}:Item04`]);
      // The write response leaves out reactions; the card keeps the ones it had.
      expect(countNow()).toBe("👍 1");
      expect(waitingReads).toHaveLength(2);
      answerReads([]);
      await flush();
      // No loaded page contains the card now, but its board copy keeps the last known count.
      expect(dom.root.querySelector('[data-item-id="Item04"]')).not.toBeNull();
      expect(countNow()).toBe("👍 1");
      // A saved reaction's answer (the detail toggles through the queue the card reads) survives the reads that follow
      // it and leave the card out: first the person's 👍, then taking it back.
      toggle(true);
      expect(calls).toEqual([`${action}:Item04`, "PUT:Item04"]);
      waitingReactions.shift()!([{ emoji: "👍", count: 2, own: true, people: [] }]);
      await flush();
      expect(waitingReads).toHaveLength(2);
      answerReads([]);
      await flush();
      expect(countNow()).toBe("👍 2");
      toggle(false);
      expect(calls).toEqual([`${action}:Item04`, "PUT:Item04", "DELETE:Item04"]);
      waitingReactions.shift()!(reacted.reactions!);
      await flush();
      expect(waitingReads).toHaveLength(2);
      answerReads([]);
      await flush();
      expect(countNow()).toBe("👍 1");
      // A column that holds the card wins over the board copy and the last saved answer.
      await reload([{ ...reacted, reactions: [{ emoji: "👍", count: 2, own: true, people: [] }] }]);
      expect(countNow()).toBe("👍 2");
      // A later read that leaves the card out keeps that newer read, not the board copy or an older answer.
      await reload([]);
      expect(countNow()).toBe("👍 2");
      // The newer read's own reaction is what the next toggle takes back.
      toggle(false);
      expect(calls.at(-1)).toBe("DELETE:Item04");
    } finally {
      for (const answer of waitingReactions.splice(0)) answer(reacted.reactions!);
      await flush();
      answerReads([]);
      await flush();
      stopKeyboard();
      dispose();
      if (previousCss) Object.defineProperty(globalThis, "CSS", previousCss);
      else Reflect.deleteProperty(globalThis, "CSS");
      dom.cleanup();
    }
  });
});
