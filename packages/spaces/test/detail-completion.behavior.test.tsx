import { describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import type { SpaceItem } from "@/contracts";
import { createDomTestHarness } from "../../ui/test/dom";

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

type Answer = { resolve: (response: Response) => void; completed: boolean };
const answers: Answer[] = [];
const complete = mock(
  (input: { json: { completed: boolean } }) =>
    new Promise<Response>((resolve) => answers.push({ resolve, completed: input.json.completed })),
);
if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: { [":id"]: { items: { [":itemId"]: { completed: { $post: complete } } } } },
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
  commentTarget: { itemId: item.id, recurrenceId: null },
  recurringContext: null,
  references: [],
  links: [],
  attachments: [],
  checklist: [],
  blockedBy: [],
  blocks: [],
};

const mountPanel = async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  Object.assign(globalThis, { HTMLInputElement: dom.window.HTMLInputElement, HTMLSlotElement: dom.window.HTMLSlotElement });
  const { DetailPaneFixture } = await import("./detail-pane");
  const dispose = render(
    () => createComponent(DetailPaneFixture, { detail: () => detail, canWrite: true, currentUserId: writerId }),
    dom.root,
  );
  // the head's Mark complete (the foot's stands for it on the phone)
  const done = () => dom.root.querySelector<HTMLButtonElement>(".it-dhead button[data-floats]")!;
  return {
    dom,
    done,
    label: () => done().textContent?.trim(),
    close: async () => {
      await settle();
      dispose();
      dom.cleanup();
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
