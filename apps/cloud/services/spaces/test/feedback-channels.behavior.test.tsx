import { afterAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { ShowToast } from "@k2b/ui/v2";
import { createComponent, createRoot } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { SpaceItem } from "../src/contracts";
import { buttonNamed, fieldControl, installV2Globals, sendDialog, writeMarkdownField } from "./v2-dom";

/** Stands in for the page's v2 toast and keeps what it was asked to show and to close. */
const listToast = () => {
  const shown: Array<{ id: string; message: string; options?: Parameters<ShowToast>[1]; dismissed: boolean }> = [];
  const toast: ShowToast = Object.assign(
    (message: string, options?: Parameters<ShowToast>[1]) => {
      const id = String(shown.length + 1);
      shown.push({ id, message, options, dismissed: false });
      return id;
    },
    {
      dismiss: (id: string) => {
        const notice = shown.find((entry) => entry.id === id);
        if (notice) notice.dismissed = true;
      },
    },
  );
  return { shown, toast };
};

const now = "2026-10-03T10:00:00.000Z";
const item: SpaceItem = {
  id: "Item01",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Book the venue",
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
  createdBy: "user",
  createdAt: now,
  updatedAt: now,
  assignees: [],
  tags: [],
};
/** A row's done toggle, found by its name. */
/** A task's tick at the start of its row (#4656), named by the task's title. */
const checkInput = (root: ParentNode, title: string) =>
  Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
    (input) => document.getElementById(input.getAttribute("aria-labelledby") ?? "")?.textContent === title,
  ) ?? null;
const flush = async () => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
};
/** The lines the shared polite status region of `@k2b/ui` reads, once its announcement delay has passed. */
const announcements = async (document: Document) => {
  await new Promise((resolve) => setTimeout(resolve, 150));
  return [...document.querySelectorAll('[data-k2b-live] [role="status"] > div')].map((line) => line.textContent);
};

/** What the foot of the open dialog says, such as why it was not saved. */
const dialogStatus = () => document.querySelector('[role="dialog"] [role="status"]')?.textContent?.trim();

let completionAnswers: Response[] = [];
const completions: unknown[] = [];
const moves: unknown[] = [];
let createAnswers: Response[] = [];
const creations: Array<{ spaceId: string; title: unknown }> = [];
/** Every created item as the API received it. */
const created: unknown[] = [];
let linkAnswers: Response[] = [];
/** Every link the API was asked to add. */
const addedLinks: unknown[] = [];
const commentAnswer = () => Response.json({ message: "Comments are closed for this item" }, { status: 409 });

describe("Spaces feedback channels", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }
  // One document for the file: Solid delegates events to the document that was current when a module loaded.
  const dom = createDomTestHarness();
  afterAll(() => dom.cleanup());
  mock.module("@/api/client", () => ({
    apiClient: {
      [":id"]: {
        items: {
          $post: async ({ param, json }: { param: { id: string }; json: { title?: unknown } }) => {
            creations.push({ spaceId: param.id, title: json.title });
            created.push(json);
            return createAnswers.shift() ?? Response.json({ ...item, spaceId: param.id, title: json.title });
          },
          [":itemId"]: {
            $patch: async () => Response.json({ message: "Spaces is unavailable" }, { status: 503 }),
            completed: {
              $post: async ({ json }: { json: unknown }) => {
                completions.push(json);
                return completionAnswers.shift() ?? Response.json({ ...item, completedAt: now });
              },
            },
            move: {
              $post: async ({ json }: { json: unknown }) => {
                moves.push(json);
                return Response.json(item);
              },
            },
            comments: { $post: async () => commentAnswer() },
            links: {
              $post: async ({ json }: { json: unknown }) => {
                addedLinks.push(json);
                return linkAnswers.shift() ?? Response.json({ ok: true });
              },
            },
          },
        },
      },
    },
  }));

  test("a ticked item confirms itself, and a failed tick offers Retry instead of an error dialog", async () => {
    const { prompts } = await import("@k2b/ui");
    const dialogs = spyOn(prompts, "error").mockResolvedValue(undefined);
    const { shown, toast: notify } = listToast();
    const failures = () => shown.filter((notice) => notice.options?.status === "bad");
    const successes = () => shown.filter((notice) => notice.options?.status === "ok");
    const { default: ItemRow } = await import("../src/frontend/[id]/_components/list/ItemRow.port");
    const { createRetryToasts } = await import("../src/frontend/lib/feedback");
    const { createLeavingItems } = await import("../src/frontend/[id]/_components/shared/leaving");
    const dispose = render(
      () =>
        createComponent(ItemRow, {
          item,
          spaceId: item.spaceId,
          columns: [],
          isSelected: false,
          baseUrl: "/app/spaces/Space1",
          canWrite: true,
          currentUserId: "33333333-3333-4333-8333-333333333333",
          isListed: () => true,
          leaving: createLeavingItems<SpaceItem>(),
          list: () => dom.root,
          retryToast: createRetryToasts(notify),
          toast: notify,
        }),
      dom.root,
    );
    const tick = () => checkInput(dom.root, "Book the venue")!;

    completions.length = 0;
    completionAnswers = [Response.json({ message: "Spaces is unavailable" }, { status: 503 })];
    tick().click();
    await flush();
    expect(dialogs).not.toHaveBeenCalled();
    // the page's v2 toast offers "Try again" itself (its own words), and pressing it closes the toast
    expect(failures().map((notice) => notice.message)).toEqual(["Spaces is unavailable"]);
    const retry = failures()[0]!.options?.retry;
    if (!retry) throw new Error("The error toast has no Retry");
    retry();
    // closed as Retry starts, not when it settles
    expect(failures()[0]!.dismissed).toBe(true);
    await flush();
    expect(completions).toEqual([{ completed: true }, { completed: true }]);
    expect(failures()).toHaveLength(1);
    // The row stays in the list and shows its new state; only a screen reader is told, because the row may move.
    expect(successes()).toEqual([]);
    expect(await announcements(dom.document)).toEqual(["Item completed"]);

    dispose();
    dialogs.mockRestore();
  });

  test("a row the filter now hides is confirmed with Undo that reopens the same item", async () => {
    const { shown: successes, toast: notify } = listToast();
    const { default: ItemRow } = await import("../src/frontend/[id]/_components/list/ItemRow.port");
    const { createRetryToasts } = await import("../src/frontend/lib/feedback");
    const { createLeavingItems } = await import("../src/frontend/[id]/_components/shared/leaving");
    const dispose = render(
      () =>
        createComponent(ItemRow, {
          item,
          spaceId: item.spaceId,
          columns: [],
          isSelected: false,
          baseUrl: "/app/spaces/Space1",
          canWrite: true,
          currentUserId: "33333333-3333-4333-8333-333333333333",
          // The list shows only active items, so the completed row is gone after the refresh.
          isListed: () => false,
          leaving: createLeavingItems<SpaceItem>(),
          list: () => dom.root,
          retryToast: createRetryToasts(notify),
          toast: notify,
        }),
      dom.root,
    );

    completions.length = 0;
    checkInput(dom.root, "Book the venue")!.click();
    await flush();
    expect(successes.map((notice) => [notice.message, notice.options?.status])).toEqual([["Item completed", "ok"]]);
    const undo = successes[0]!.options?.undo;
    if (!undo) throw new Error("The success toast has no Undo");

    dispose();
    // Undo still works once the row is gone, because it names the item itself, and puts it back in its status and place.
    moves.length = 0;
    undo();
    await flush();
    expect(completions).toEqual([{ completed: true }]);
    expect(moves).toEqual([{ columnId: item.columnId, rank: "1024", completed: false }]);
  });

  test("a failed create keeps its dialog open with the reason and the Space it was opened for", async () => {
    const { createItemController } = await import("../src/frontend/[id]/_components/sidebar/create-item");
    installV2Globals(dom);
    const assign = spyOn(dom.window.location, "assign").mockImplementation(() => {});
    let spaceId = "SpaceA";
    let controller: ReturnType<typeof createItemController> | undefined;
    const dispose = render(() => {
      controller = createItemController({
        get space() {
          return { id: spaceId, name: "Website relaunch", color: "#2563eb" };
        },
        columns: [{ id: "Col001", spaceId: "SpaceA", name: "Open", color: null, rank: "1024", isDone: false }],
        tags: [],
      });
      return null;
    }, dom.root);

    creations.length = 0;
    createAnswers = [Response.json({ message: "Spaces is unavailable" }, { status: 503 })];
    const created = controller!.createItem({ returnTo: "/app/mail/inbox" });
    await flush();
    const title = dom.document.querySelector<HTMLTextAreaElement>('textarea[placeholder="What needs to be done?"]')!;
    title.value = "Order name labels";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    sendDialog(dom);
    await flush();

    // The form stays with the input and the reason; nothing is retried from a toast.
    expect(dialogStatus()).toBe("Not saved. Spaces is unavailable");
    expect(title.value).toBe("Order name labels");
    expect(dom.document.querySelectorAll('[data-k2-part="Toast"]')).toHaveLength(0);
    expect(assign).not.toHaveBeenCalled();

    // A later compose command selects another Space before the user submits again.
    spaceId = "SpaceB";
    sendDialog(dom);
    await created;
    expect(creations).toEqual([
      { spaceId: "SpaceA", title: "Order name labels" },
      { spaceId: "SpaceA", title: "Order name labels" },
    ]);
    expect(assign).toHaveBeenCalledWith(new URL("/app/mail/inbox", dom.window.location.href).href);
    expect(dom.document.querySelector('[data-k2-part="Toast"]')?.textContent).toContain("Task created");

    dispose();
    // A closing v2 dialog finishes its focus work a moment later, while the window still exists.
    await Bun.sleep(20);
    assign.mockRestore();
  });

  test("a failed edit keeps its dialog open, so a later inline change is never overwritten by a stale Retry", async () => {
    const { openEditItemDialog } = await import("../src/frontend/[id]/_components/shared/editItem");
    installV2Globals(dom);
    const columns = [{ id: "Col001", spaceId: item.spaceId, name: "Open", color: null, rank: "1024", isDone: false }];

    const saved = openEditItemDialog({
      space: { id: item.spaceId, name: "Website relaunch", color: "#2563eb" },
      item: { ...item, columnId: "Col001" },
      columns,
      tags: [],
      currentUserId: "33333333-3333-4333-8333-333333333333",
    });
    await flush();
    const title = dom.document.querySelector<HTMLTextAreaElement>('textarea[name="title"]')!;
    title.value = "Another title";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    sendDialog(dom);
    await flush();

    expect(dialogStatus()).toBe("Not saved. Spaces is unavailable");
    expect(dom.document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dom.document.querySelectorAll('[data-k2-part="Toast"]')).toHaveLength(0);

    buttonNamed(dom, "Cancel")!.click();
    expect(await saved).toBeNull();
    await Bun.sleep(20);
  });

  // One generated event of a series, edited on its own ("Only this event"): the dialog stores it as an override of that
  // event, as the calendar does, with the series' people unless the form changed them; the series is not touched.
  test("an occurrence edited on its own is stored as an override of its event", async () => {
    const { openEditItemDialog } = await import("../src/frontend/[id]/_components/shared/editItem");
    installV2Globals(dom);
    const columns = [{ id: "Col001", spaceId: item.spaceId, name: "Open", color: null, rank: "1024", isDone: false }];
    const person = { id: "44444444-4444-4444-8444-444444444444", kind: "user" as const, displayName: "Kim Example", avatarHash: null };
    created.length = 0;
    const saved = openEditItemDialog({
      space: { id: item.spaceId, name: "Website relaunch", color: "#2563eb" },
      item: {
        ...item,
        columnId: "Col001",
        startsAt: "2026-12-01T13:00:00.000Z",
        endsAt: "2026-12-01T14:00:00.000Z",
        assignees: [person],
        recurrence: null,
      },
      columns,
      tags: [],
      currentUserId: "33333333-3333-4333-8333-333333333333",
      occurrence: {
        seriesItemId: "Item99",
        recurrenceId: "2026-12-01T13:00:00.000Z",
        seen: { rrule: "FREQ=DAILY", dtstart: "2026-11-30T13:00:00.000Z", exdate: ["2026-12-04T13:00:00.000Z"] },
      },
    });
    await flush();
    sendDialog(dom);
    await flush();
    expect(await saved).not.toBeNull();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      recurringEventId: "Item99",
      recurrenceId: "2026-12-01T13:00:00.000Z",
      expectedRecurrence: { rrule: "FREQ=DAILY", dtstart: "2026-11-30T13:00:00.000Z", exdate: [] },
      startsAt: "2026-12-01T13:00:00.000Z",
      endsAt: "2026-12-01T14:00:00.000Z",
      assigneeIds: [person.id],
    });
    expect((created[0] as { recurrence?: unknown }).recurrence).toBeUndefined();
    await Bun.sleep(20);
  });

  test("a Retry toast closes with its component, and a failure after it is gone shows none", async () => {
    const { shown: notices, toast } = listToast();
    const { createRetryToasts } = await import("../src/frontend/lib/feedback");
    const [retryToast, dispose] = createRoot((dispose) => [createRetryToasts(toast), dispose] as const);
    for (let failure = 0; failure < 5; failure++) retryToast("The list could not be refreshed", () => {}, { keep: failure === 4 });
    // the rail shows three: the two oldest are closed as newer ones arrive
    expect(notices.map((notice) => notice.dismissed)).toEqual([true, true, false, false, false]);
    expect(notices.map((notice) => [notice.options?.status, notice.options?.keep ?? false])).toEqual([
      ["bad", false],
      ["bad", false],
      ["bad", false],
      ["bad", false],
      ["bad", true],
    ]);
    dispose();
    // the component closes the three that can still be open, also the kept one
    expect(notices.map((notice) => notice.dismissed)).toEqual([true, true, true, true, true]);
    retryToast("The list could not be refreshed", () => {});
    expect(notices).toHaveLength(5);
  });

  test("a slow Retry closes its toast as it starts, so a component that goes meanwhile leaves no toast behind", async () => {
    const { shown: notices, toast } = listToast();
    const { createRetryToasts } = await import("../src/frontend/lib/feedback");
    const [retryToast, dispose] = createRoot((dispose) => [createRetryToasts(toast), dispose] as const);
    let runs = 0;
    // a request that stalls: its Promise never settles
    retryToast(
      "The link could not be saved",
      () => {
        runs++;
        return new Promise(() => {});
      },
      { keep: true },
    );
    const retry = notices[0]!.options?.retry;
    if (!retry) throw new Error("The error toast has no Retry");
    void retry();
    expect(runs).toBe(1);
    expect(notices[0]!.dismissed).toBe(true);
    // the detail pane closes while the request still hangs: nothing stays, nothing new is shown
    dispose();
    await flush();
    expect(notices).toHaveLength(1);
    expect(notices[0]!.dismissed).toBe(true);
  });

  test("a link that could not be added stays in its open form with the reason, and adding again sends what the fields say", async () => {
    installV2Globals(dom);
    const { default: ItemLinksSection } = await import("../src/frontend/[id]/_components/detail/ItemLinksSection.port");
    let changed = 0;
    const dispose = render(
      () =>
        createComponent(ItemLinksSection, {
          spaceId: item.spaceId,
          itemId: item.id,
          references: [],
          links: [],
          canEdit: true,
          onChanged: () => changed++,
        }),
      dom.root,
    );
    const type = (label: string, value: string) => {
      const input = fieldControl(dom, label)!;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const alerts = () =>
      [...dom.document.querySelectorAll('[role="dialog"] [data-k2-part="Notice"]')].map((alert) => alert.textContent?.trim());

    addedLinks.length = 0;
    linkAnswers = [Response.json({ message: "Links are closed for this item" }, { status: 409 })];
    buttonNamed(dom, "Add link")!.click();
    await flush();
    type("URL", "https://example.com/old");
    sendDialog(dom);
    for (let attempt = 0; attempt < 20 && alerts().length === 0; attempt++) await flush();
    // the form stays open with what was typed and the reason; no toast offers to send the old link again
    expect(alerts()).toEqual(["Links are closed for this item"]);
    expect(fieldControl(dom, "URL")!.value).toBe("https://example.com/old");
    expect(dom.document.querySelectorAll('[data-k2-part="Toast"]')).toHaveLength(0);
    expect(changed).toBe(0);

    // the person corrects the address and adds again: the new fields are sent, and the form closes
    type("URL", "https://example.com/new");
    type("Label", "Venue");
    sendDialog(dom);
    for (let attempt = 0; attempt < 20 && dom.document.querySelector('[role="dialog"]'); attempt++) await flush();
    expect(addedLinks).toEqual([
      { url: "https://example.com/old", label: null },
      { url: "https://example.com/new", label: "Venue" },
    ]);
    expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
    expect(changed).toBe(1);

    // opened again, the form starts empty and without the old reason
    buttonNamed(dom, "Add link")!.click();
    await flush();
    expect(fieldControl(dom, "URL")!.value).toBe("");
    expect(alerts()).toEqual([]);

    dispose();
    await Bun.sleep(20);
  });

  test("a rejected comment stays in the composer with the reason under it", async () => {
    const { prompts } = await import("@k2b/ui");
    const dialogs = spyOn(prompts, "error").mockResolvedValue(undefined);
    const { default: CommentsSection } = await import("../src/frontend/[id]/_components/detail/CommentsSection.port");
    const dispose = render(
      () =>
        createComponent(CommentsSection, {
          spaceId: item.spaceId,
          itemId: item.id,
          itemTitle: "Count stock",
          recurrenceId: null,
          comments: [],
          total: 0,
          loading: false,
          hasMore: false,
          loadingMore: false,
          refreshing: false,
          loadingRows: 1,
          loaded: true,
          onLoadMore: () => {},
          onRetry: () => {},
          currentUserId: "user",
          onUpdate: () => {},
          canWrite: true,
        }),
      dom.root,
    );
    await writeMarkdownField(dom, "Add comment", "Can we move this to Friday?");
    buttonNamed(dom, "Post comment")!.click();
    for (let attempt = 0; attempt < 20 && !dom.root.textContent?.includes("Comments are closed"); attempt++) await flush();

    expect(dom.root.textContent).toContain("Comments are closed for this item");
    // the draft stays: "Post comment" can still be pressed
    expect(buttonNamed(dom, "Post comment")?.disabled).toBe(false);
    expect(dialogs).not.toHaveBeenCalled();
    // the reason stands at the composer, and no toast says it again
    expect(dom.document.querySelectorAll(".k2-toast").length).toBe(0);

    dispose();
    dialogs.mockRestore();
  });
});
