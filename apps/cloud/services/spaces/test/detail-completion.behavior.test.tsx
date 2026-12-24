import { describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import type { SpaceColumn, SpaceItem } from "@/contracts";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { installV2Globals } from "./v2-dom";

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

const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "Open", color: "#2563eb", rank: "1024", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "Review", color: "#f59e0b", rank: "2048", isDone: false },
  { id: "Col003", spaceId: "Space1", name: "Done", color: "#16a34a", rank: "3072", isDone: true },
];

type Answer = { resolve: (response: Response) => void; completed: boolean };
const answers: Answer[] = [];
const complete = mock(
  (input: { json: { completed: boolean } }) =>
    new Promise<Response>((resolve) => answers.push({ resolve, completed: input.json.completed })),
);
const patches: Array<{ json: Record<string, unknown>; resolve: (response: Response) => void }> = [];
const patch = mock((input: { json: Record<string, unknown> }) => {
  return new Promise<Response>((resolve) => patches.push({ json: input.json, resolve }));
});
if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: { [":id"]: { items: { [":itemId"]: { $patch: patch, completed: { $post: complete } } } } },
  }));
}

/** Polls through microtasks until the condition holds; fails instead of waiting on wall-clock time. */
const waitFor = async (condition: () => boolean) => {
  for (let turn = 0; turn < 200 && !condition(); turn++) await Promise.resolve();
  expect(condition()).toBe(true);
};

/** Lets the panel finish what an answer started (announce, refetch) before the DOM goes away. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The detail snapshot of the task, as the server sends it with the page. */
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

const mountPanel = async (overrides: Partial<SpaceItem> = {}) => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  installV2Globals(dom);
  const { DetailPaneFixture } = await import("./detail-pane");
  const shown = { ...detail, item: { ...item, ...overrides } };
  const dispose = render(
    () => createComponent(DetailPaneFixture, { detail: () => shown, canWrite: true, currentUserId: writerId, columns }),
    dom.root,
  );
  const done = () => dom.root.querySelector<HTMLInputElement>('.it-dhead input[type="checkbox"]')!;
  const fact = (label: string) =>
    [...dom.root.querySelectorAll<HTMLElement>(".it-dfacts > div")].find((row) => row.querySelector("dt")?.textContent === label)!;
  return {
    dom,
    done,
    label: () => done().getAttribute("aria-label"),
    status: () => fact("Status").querySelector("button")!.textContent?.trim(),
    /** Opens the status menu and chooses a status by its name. */
    choose: async (status: string) => {
      fact("Status").querySelector("button")!.click();
      await Bun.sleep(10);
      const option = [...dom.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
        (entry) => entry.textContent?.trim() === status,
      );
      if (!option) throw new Error(`No status ${status} in the menu`);
      option.click();
      await Bun.sleep(20);
    },
    question: () => dom.document.querySelector<HTMLElement>('[role="alertdialog"]'),
    close: async () => {
      await settle();
      dispose();
      await dom.settlePopupTimers();
      await dom.cleanup();
    },
  };
};

describe("Spaces completes a task in the detail panel optimistically", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("the task shows done at once, before the server answers, and stays done after it", async () => {
    answers.splice(0);
    const panel = await mountPanel();
    try {
      expect(panel.label()).toBe("Mark complete");
      panel.done().click();
      await waitFor(() => panel.label() === "Reopen");
      expect(answers).toHaveLength(1);
      // Still waiting for the server, the button stays usable.
      expect(panel.done().disabled).toBe(false);
      answers[0]!.resolve(Response.json({ ...item, completedAt: now }));
      await Promise.resolve();
      expect(panel.label()).toBe("Reopen");
    } finally {
      await panel.close();
    }
  });

  test("a refusal puts the task back where it was and shows the server's reason with a retry", async () => {
    answers.splice(0);
    const panel = await mountPanel();
    try {
      panel.done().click();
      await waitFor(() => answers.length === 1);
      expect(panel.label()).toBe("Reopen");
      answers[0]!.resolve(Response.json({ message: "The task is locked." }, { status: 409 }));
      await waitFor(() => panel.label() === "Mark complete");
      await waitFor(() => panel.dom.document.body.textContent?.includes("The task is locked.") === true);
      // the page's v2 toast offers it in its own words
      const retry = [...panel.dom.document.querySelectorAll<HTMLButtonElement>('.k2-toast[data-type="error"] button')].find(
        (button) => button.textContent?.trim() === "Try again",
      );
      expect(retry).toBeDefined();
      // The failed try reconciled nothing; the retry takes the same success path as a first try.
      let reconciled = 0;
      const count = () => reconciled++;
      window.addEventListener("spaces-data-invalidated", count);
      try {
        retry!.click();
        await waitFor(() => answers.length === 2 && panel.label() === "Reopen");
        expect(answers[1]!.completed).toBe(true);
        expect(reconciled).toBe(0);
        answers[1]!.resolve(Response.json({ ...item, completedAt: now }));
        await waitFor(() => reconciled === 1);
      } finally {
        window.removeEventListener("spaces-data-invalidated", count);
      }
    } finally {
      await panel.close();
    }
  });

  test("a status and the tick say the same: a done status ticks the box at once, an open one frees it", async () => {
    patches.splice(0);
    const open = await mountPanel();
    try {
      await open.choose("Review");
      expect(patches.map((sent) => sent.json)).toEqual([{ columnId: "Col002" }]);
      expect([open.status(), open.label()]).toEqual(["Review", "Mark complete"]);
      patches[0]!.resolve(Response.json({ ...item, columnId: "Col002" }));
      await settle();

      await open.choose("Done");
      expect(patches[1]!.json).toEqual({ columnId: "Col003" });
      expect([open.status(), open.label(), open.done().checked]).toEqual(["Done", "Reopen", true]);
      // The server refuses, for example because a task this one waits for was reopened: both go back.
      patches[1]!.resolve(Response.json({ message: "Complete all blocking tasks first" }, { status: 409 }));
      await waitFor(() => open.label() === "Mark complete");
      expect(open.status()).not.toBe("Done");
      expect(open.dom.document.body.textContent).toContain("Complete all blocking tasks first");
    } finally {
      await open.close();
    }

    patches.splice(0);
    const done = await mountPanel({ columnId: "Col003", completedAt: now });
    try {
      expect([done.status(), done.label()]).toEqual(["Done", "Reopen"]);
      await done.choose("Open");
      expect([done.status(), done.label()]).toEqual(["Open", "Mark complete"]);
      patches[0]!.resolve(Response.json(item));
    } finally {
      await done.close();
    }
  });

  test("a done status asks before it takes over somebody else's claim; another open status asks nothing", async () => {
    patches.splice(0);
    const claimId = "55555555-5555-4555-8555-555555555555";
    const panel = await mountPanel({
      claim: {
        id: claimId,
        actor: { kind: "user", id: "44444444-4444-4444-8444-444444444444" },
        displayName: "Mira Beck",
        avatarHash: null,
        claimedAt: now,
      },
    });
    const answer = (label: string) =>
      [...panel.question()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === label)!.click();
    try {
      await panel.choose("Done");
      expect(panel.question()!.textContent).toContain("Claimed by Mira Beck – take over and complete?");
      answer("Cancel");
      await waitFor(() => panel.question() === null);
      expect(patches).toEqual([]);
      expect([panel.status(), panel.label()]).toEqual(["Open", "Mark complete"]);

      await panel.choose("Done");
      answer("Take over and complete");
      await waitFor(() => patches.length === 1);
      expect(patches[0]!.json).toEqual({ columnId: "Col003", claimId, force: true });
      patches[0]!.resolve(Response.json({ ...item, columnId: "Col003", completedAt: now }));
      await settle();
    } finally {
      await panel.close();
    }

    patches.splice(0);
    const next = await mountPanel({
      claim: {
        id: claimId,
        actor: { kind: "user", id: "44444444-4444-4444-8444-444444444444" },
        displayName: "Mira Beck",
        avatarHash: null,
        claimedAt: now,
      },
    });
    try {
      await next.choose("Review");
      expect(next.question()).toBeNull();
      expect(patches.map((sent) => sent.json)).toEqual([{ columnId: "Col002" }]);
      patches[0]!.resolve(Response.json({ ...item, columnId: "Col002" }));
    } finally {
      await next.close();
    }
  });

  test("reopening while completing waits for its turn, and a failed completion does not undo the reopening", async () => {
    answers.splice(0);
    const panel = await mountPanel();
    try {
      panel.done().click();
      await waitFor(() => panel.label() === "Reopen");
      panel.done().click();
      await waitFor(() => panel.label() === "Mark complete");
      // Changes of one task reach the server in order: the reopening waits for the completion's answer.
      expect(answers.map((answer) => answer.completed)).toEqual([true]);
      answers[0]!.resolve(Response.json({ message: "Conflict." }, { status: 409 }));
      await waitFor(() => answers.length === 2);
      expect(panel.label()).toBe("Mark complete");
      expect(answers[1]!.completed).toBe(false);
      answers[1]!.resolve(Response.json({ ...item, completedAt: null }));
      await Promise.resolve();
      expect(panel.label()).toBe("Mark complete");
    } finally {
      await panel.close();
    }
  });
});
