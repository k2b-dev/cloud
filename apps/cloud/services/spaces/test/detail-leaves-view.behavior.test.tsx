import { describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import type { SpaceItem, SpaceWormhole } from "@/contracts";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { buttonNamed, installV2Globals } from "./v2-dom";

// An item that leaves the Space closes its detail. The board, list or calendar beside it reads again because the detail
// says so: without a live connection a deleted card stayed on the board until the page was loaded again.

const now = "2026-09-26T08:00:00.000Z";
const writerId = "33333333-3333-4333-8333-333333333333";
const item: SpaceItem = {
  id: "Item01",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Planning",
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
  createdBy: writerId,
  createdAt: now,
  updatedAt: now,
  assignees: [],
  tags: [],
  claim: null,
};
const detail = {
  item,
  comments: { items: [], page: 1, perPage: 50, total: 0, hasNext: false },
  history: { rows: [], nextCursor: null },
  commentTarget: { itemId: item.id, recurrenceId: null },
  recurringContext: null,
  references: [],
  links: [],
  attachments: [],
  checklist: [],
  blockedBy: [],
  blocks: [],
};
const target = {
  spaceId: "Space2",
  spaceName: "Workshop",
  spaceColor: "#16a34a",
  columnId: "Col009",
  columnName: "Inbox",
  columnIsDone: false,
};
const wormhole: SpaceWormhole = {
  id: "Worm01",
  sourceSpaceId: "Space1",
  color: "#16a34a",
  rank: "1024",
  target,
  createdAt: now,
  updatedAt: now,
};

/** The item whose menu the next call opens. */
let shownDetail = detail;
let asked = "";

let answer: () => Response = () => new Response(null, { status: 500 });
if (!isServer) {
  const send = async () => answer();
  mock.module("@/api/client", () => ({
    apiClient: { [":id"]: { items: { [":itemId"]: { $delete: send, wormholes: { [":wormholeId"]: { $post: send } } } } } },
  }));
}

/** Opens the item, takes the menu entry that starts with `entry`, and returns what the page heard, in order. */
const leave = async (entry: string, confirm?: string) => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  installV2Globals(dom);
  dom.window.history.replaceState(null, "", "/app/spaces/Space1?view=list&item=Item01");
  const { DetailPaneFixture } = await import("./detail-pane");
  const heard: string[] = [];
  const closed = (event: Event) => heard.push(`detail ${(event as CustomEvent<{ itemId: string | null }>).detail.itemId}`);
  const read = (event: Event) => heard.push((event as CustomEvent<{ domains: string[] }>).detail.domains.join("+"));
  window.addEventListener("spaces-detail-navigation", closed);
  window.addEventListener("spaces-data-invalidated", read);
  const dispose = render(
    () =>
      createComponent(DetailPaneFixture, {
        detail: () => shownDetail,
        canWrite: true,
        currentUserId: writerId,
        columns: [{ id: "Col001", spaceId: "Space1", name: "Open", color: "#2563eb", rank: "1024", isDone: false }],
        wormholes: [wormhole],
      }),
    dom.root,
  );
  try {
    buttonNamed(dom, "More item actions")!.click();
    await Bun.sleep(10);
    const row = [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
      element.textContent?.trim().startsWith(entry),
    );
    if (!row) throw new Error(`No entry ${entry} in the item's menu`);
    row.click();
    await Bun.sleep(20);
    if (confirm) {
      const question = dom.document.querySelector<HTMLElement>('[role="alertdialog"]')!;
      asked = question.textContent ?? "";
      [...question.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === confirm)!.click();
      await Bun.sleep(20);
    }
    return heard;
  } finally {
    window.removeEventListener("spaces-detail-navigation", closed);
    window.removeEventListener("spaces-data-invalidated", read);
    dispose();
    await dom.settlePopupTimers();
    await dom.cleanup();
  }
};

describe("an item that leaves the Space from its detail", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("deleting a series asks about all its events, also the changed ones", async () => {
    shownDetail = {
      ...detail,
      item: {
        ...item,
        startsAt: "2026-09-28T09:00:00.000Z",
        endsAt: "2026-09-28T10:00:00.000Z",
        recurrence: { rrule: "FREQ=WEEKLY", dtstart: "2026-09-28T09:00:00.000Z", exdate: [] },
      },
    };
    try {
      await leave("Delete item", "Cancel");
      expect(asked).toContain("All events of this series are deleted, also the ones that were changed on their own.");
    } finally {
      shownDetail = detail;
    }
  });

  test("deleting an event changed on its own asks about only this one", async () => {
    shownDetail = {
      ...detail,
      item: {
        ...item,
        startsAt: "2026-10-05T11:00:00.000Z",
        endsAt: "2026-10-05T12:00:00.000Z",
        recurringEventId: "Series",
        recurrenceId: "2026-10-05T09:00:00.000Z",
      },
    };
    try {
      await leave("Delete item", "Cancel");
      expect(asked).toContain("Only this event is deleted. The other events of the series stay.");
    } finally {
      shownDetail = detail;
    }
  });

  test("deleted: the detail closes and the view reads again without a live update", async () => {
    answer = () => Response.json({ message: "Item deleted" });
    expect(await leave("Delete item", "Delete")).toEqual(["detail null", "view+detail"]);
  });

  test("moved to another Space: the detail closes and the view reads again", async () => {
    answer = () => Response.json({ item, destination: target, removedTagCount: 0, removedAssigneeCount: 0, removedDependencyCount: 0 });
    expect(await leave("Move to")).toEqual(["detail null", "view+detail"]);
  });

  test("a refused delete closes nothing and reads nothing", async () => {
    answer = () => Response.json({ message: "Access denied" }, { status: 403 });
    expect(await leave("Delete item", "Delete")).toEqual([]);
  });
});
