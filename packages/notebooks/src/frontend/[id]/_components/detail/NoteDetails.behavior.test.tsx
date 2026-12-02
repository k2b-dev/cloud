import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, setSystemTime, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../ui/test/dom";
import { DETAIL_PANEL_STATE_EVENT, DETAIL_PANEL_TOGGLE_EVENT, RECONNECT_EVENT, SYNC_STATE_EVENT, TOC_UPDATE_EVENT } from "./events";

const now = "2026-10-16T19:30:00.000Z";
/** Waits for a condition; the test's own timeout bounds it. */
const until = async (predicate: () => boolean) => {
  while (!predicate()) await Bun.sleep(10);
};
const activity = (index: number) => ({
  id: `activity${index}`,
  actor: { kind: "user", id: `user${index}`, displayName: `Author ${index}`, avatarHash: null },
  action: "note.edited",
  metadata: {},
  occurrenceCount: 1,
  lastOccurredAt: "2026-10-16T19:18:00.000Z",
});

describe("the note details on v2: recovery and pagination", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  let answer: (url: URL) => Response | Promise<Response>;
  let requests: URL[];
  const originalFetch = globalThis.fetch;
  beforeAll(() => {
    dom = createDomTestHarness();
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        // The comments list reads its own route when a comment changes; it is not what these tests count.
        if (url.pathname === "/api/notebooks/Book01/notes/Note01/comments/page")
          return Response.json({ items: [], page: 1, perPage: 30, total: 0, hasNext: false });
        expect(url.pathname).toBe("/api/notebooks/overview/activity");
        expect(url.searchParams.get("notebook")).toBe("Book01");
        expect(["Note01", "Note02"]).toContain(url.searchParams.get("note") ?? "");
        requests.push(url);
        return answer(url);
      },
      { preconnect: originalFetch.preconnect },
    );
  });
  beforeEach(() => {
    setSystemTime(new Date(now));
    requests = [];
    answer = () => Response.json({ data: [], nextCursor: null });
  });
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
  });
  afterAll(() => {
    globalThis.fetch = originalFetch;
    dom.cleanup();
  });

  const renderPanel = async (initiallyOpen = true) => {
    const { LocaleProvider } = await import("@k2b/ui");
    const { default: Panel } = await import("./NoteDetails");
    const initialResponse = await answer(new URL("http://localhost/api/notebooks/overview/activity?notebook=Book01&note=Note01"));
    const initialActivity = initialResponse.ok ? await initialResponse.json() : null;
    return render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Panel, {
              mode: "edit",
              initialActivity,
              initiallyOpen,
              fullWidth: false,
              tocItems: [],
              taskProgress: { done: 0, total: 0 },
              attachments: [],
              backlinks: [],
              backlinksTotal: 0,
              relations: { outgoing: [], tags: [] },
              accessVisible: false,
              canManageAccess: false,
              namedBlocks: [],
              currentNotebookId: "Book01",
              notebookId: "Book01",
              noteId: "Note01",
              noteTitle: "Plan",
              contentMd: "# Plan",
              createdAt: "2026-10-13T19:30:00.000Z",
              updatedAt: "2026-10-16T19:18:00.000Z",
              lockedAt: null,
              historyIncomplete: false,
              isLocked: false,
              canWrite: true,
              currentUserId: "me",
              initialCommentsPage: { items: [], page: 1, perPage: 30, total: 0, hasNext: false },
              dateConfig: { locale: "de", timeZone: "UTC" },
              now: "2026-10-16T19:30:00.000Z",
            });
          },
        }),
      dom.root,
    );
  };
  const button = (label: string) =>
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
  const section = (title: string) =>
    // a v2 Section, or a section the details port draws (note-details.port.css), whose title leads its h3
    [...dom.root.querySelectorAll<HTMLElement>('[data-k2-part="Section"], .nb-dsec')].find(
      (item) => item.querySelector("h3")?.firstChild?.textContent?.trim() === title,
    );
  const rows = () => [...(section("Aktivität")?.querySelectorAll<HTMLElement>('[data-k2-part="Row"]') ?? [])];
  const lastRow = () => rows().at(-1);
  // The note's own creation closes the timeline: its second line says so.
  const created = () => rows().find((row) => row.querySelector(".k2-row-l2")?.textContent?.trim() === "Notiz erstellt") ?? null;
  // Each logged row names the person on its first line.
  const authors = () =>
    rows()
      .filter((row) => row !== created())
      .map((row) => row.querySelector(".k2-row-title")?.textContent?.trim());
  // The last edit and by whom: the meta line in the head.
  const header = () => dom.root.querySelector('[data-k2-part="Pane"] .nb-dhead .nb-ometa > span')?.textContent ?? "";
  const offlineNotice = () => button("Erneut verbinden") ?? null;
  const pane = () => dom.root.querySelector('[data-k2-part="Pane"]');

  test("a failed server activity read waits for an explicit retry, even after a live invalidation", async () => {
    const { WORKSPACE_EVENT } = await import("../sidebar/workspace-events");
    answer = () => Response.json({ message: "Unavailable" }, { status: 503 });
    const dispose = await renderPanel();
    try {
      expect(button("Erneut versuchen")).toBeDefined();
      const covered: Promise<void>[] = [];
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_EVENT, {
          detail: {
            event: { v: 1, type: "note.updated", notebookId: "Book01", note: { id: "Note01" } },
            cover: (p: Promise<void>) =>
              covered.push(
                p.catch((error: unknown) => {
                  // Retrying via a source change rejects the old socket coverage; the live adapter handles that cancellation.
                  expect(error instanceof Error && error.name).toBe("AbortError");
                }),
              ),
          },
        }),
      );
      await Bun.sleep(0);
      expect(requests).toEqual([]);
      answer = () => Response.json({ data: [activity(0)], nextCursor: null });
      button("Erneut versuchen")!.click();
      await until(() => authors().includes("Author 0"));
      await Promise.all(covered);
      expect(requests).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  test("the toggle opens and closes the pane and tells the workspace its state", async () => {
    const states: boolean[] = [];
    const onState = (event: Event) => {
      if (event instanceof CustomEvent) states.push(event.detail.isOpen);
    };
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    const dispose = await renderPanel(false);
    try {
      expect(pane()).toBeNull();
      window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));
      await until(() => pane() !== null);
      [...dom.root.querySelectorAll<HTMLButtonElement>('button[aria-label="Notizdetails schließen"]')][0]!.click();
      await until(() => pane() === null);
      expect(states).toEqual([false, true, false]);
    } finally {
      dispose();
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    }
  });

  test("a manual reconnect becomes available again after five seconds without a connected event", async () => {
    const dispose = await renderPanel();
    let attempts = 0;
    const onReconnect = () => {
      attempts++;
    };
    window.addEventListener(RECONNECT_EVENT, onReconnect);
    try {
      expect(requests).toHaveLength(0);
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null } }));
      const reconnect = () => button("Erneut verbinden")!;
      jest.useFakeTimers();
      reconnect().click();
      expect(attempts).toBe(1);
      expect(reconnect().disabled).toBe(true);
      jest.advanceTimersByTime(4_999);
      expect(reconnect().disabled).toBe(true);
      jest.advanceTimersByTime(1);
      expect(reconnect().disabled).toBe(false);
      expect(offlineNotice()).not.toBeNull();
      reconnect().click();
      expect(attempts).toBe(2);
    } finally {
      dispose();
      window.removeEventListener(RECONNECT_EVENT, onReconnect);
    }
  });

  test("sync states and outlines sent while typing keep the header and outline elements", async () => {
    answer = () => Response.json({ data: [activity(0)], nextCursor: null });
    const outline = [
      { id: "ziele", text: "Ziele", level: 2 },
      { id: "termine", text: "Termine", level: 2 },
    ];
    const sendOutline = (items: typeof outline) => window.dispatchEvent(new CustomEvent(TOC_UPDATE_EVENT, { detail: items }));
    const outlineRows = () => [...(section("Inhalt")?.querySelectorAll(".k2-row") ?? [])];
    const elements = () => [dom.root.querySelector('[data-k2-part="Pane"] .nb-dhead .nb-ometa > span'), ...outlineRows()];
    const dispose = await renderPanel();
    try {
      await until(() => header().includes("Author 0"));
      sendOutline(outline);
      await until(() => outlineRows().length === 2);
      const before = elements();
      // Typing sends a new sync state on every step and a new outline after every pause, mostly with equal content.
      // Each element rendered again would restyle the whole page through the shared `:has()` rules.
      for (let step = 0; step < 3; step++) {
        window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: true, lastSavedAt: null } }));
        sendOutline(outline.map((item) => ({ ...item })));
      }
      sendOutline([outline[0]!, { ...outline[1]!, text: "Termine und Orte" }]);
      const after = elements();
      expect(after.length).toBe(before.length);
      expect(after.every((element, index) => element === before[index])).toBe(true);
      expect(after.at(-1)?.textContent).toContain("Termine und Orte");
      expect(after[0]?.textContent).toContain("Author 0");
    } finally {
      dispose();
    }
  });

  test("an ended session does not promise a resend or offer a reconnect that cannot work", async () => {
    const dispose = await renderPanel();
    try {
      expect(requests).toHaveLength(0);
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null, ended: true } }));
      await Bun.sleep(0);
      // The editor's own recovery bar owns this case.
      expect(offlineNotice()).toBeNull();
      expect(button("Erneut verbinden")).toBeUndefined();
      window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: false, lastSavedAt: null } }));
      await Bun.sleep(0);
      expect(offlineNotice()).not.toBeNull();
    } finally {
      dispose();
    }
  });

  test("a new comment or a saved change of this note reads its activity again; other notes do not", async () => {
    const { WORKSPACE_EVENT } = await import("../sidebar/workspace-events");
    const { notebook, other } = { notebook: "Book01", other: "Note02" };
    let rows = 1;
    answer = () => Response.json({ data: Array.from({ length: rows }, (_, i) => activity(i)), nextCursor: null });
    const send = (event: Record<string, unknown>) => {
      const covered: Promise<void>[] = [];
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_EVENT, {
          detail: { cursor: null, event: { v: 1, ...event }, cover: (p: Promise<void>) => covered.push(p) },
        }),
      );
      return covered.length;
    };
    const dispose = await renderPanel();
    try {
      await until(() => authors().length === 1);
      rows = 2;
      // The comments list covers the same event; the activity log is the second reader.
      expect(send({ type: "note.comments.changed", notebookId: notebook, noteId: "Note01", noteShortId: null })).toBe(2);
      await until(() => authors().length === 2);
      rows = 3;
      expect(send({ type: "note.updated", notebookId: notebook, note: { id: "Note01" } })).toBe(1);
      await until(() => authors().length === 3);
      expect(send({ type: "note.comments.changed", notebookId: notebook, noteId: other, noteShortId: null })).toBe(0);
      await Bun.sleep(30);
      expect(requests).toHaveLength(2);
    } finally {
      dispose();
    }
  });

  test("a saved change by someone else names them in the header, and a failed refresh retries the refresh", async () => {
    const { WORKSPACE_EVENT } = await import("../sidebar/workspace-events");
    let editor = { name: "Alice Example", at: "2026-10-16T19:18:00.000Z" };
    let failing = false;
    answer = () =>
      failing
        ? Response.json({ message: "Unavailable" }, { status: 503 })
        : Response.json({
            data: [{ ...activity(0), actor: { ...activity(0).actor, displayName: editor.name }, lastOccurredAt: editor.at }],
            nextCursor: null,
          });
    const updated = () =>
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_EVENT, {
          detail: {
            cursor: null,
            event: { v: 1, type: "note.updated", notebookId: "Book01", note: { id: "Note01" } },
            // The workspace socket owns a failed coverage; the panel shows its own error row.
            cover: (coverage: Promise<void>) => void coverage.catch(() => undefined),
          },
        }),
      );
    const dispose = await renderPanel();
    try {
      await until(() => header().includes("Alice Example"));
      editor = { name: "Bob Example", at: "2026-10-16T19:25:00.000Z" };
      updated();
      await until(() => header().includes("Bob Example"));

      // The refresh fails: the rows stay, and Retry reads the newest page again, not an older one.
      failing = true;
      updated();
      await until(() => Boolean(dom.root.querySelector('[role="alert"]')));
      expect(authors()).toEqual(["Bob Example"]);
      failing = false;
      editor = { name: "Cleo Example", at: "2026-10-16T19:28:00.000Z" };
      button("Neu laden")!.click();
      await until(() => header().includes("Cleo Example"));
      expect(dom.root.querySelector('[role="alert"]')).toBeNull();
      expect(requests.every((url) => !url.searchParams.has("cursor"))).toBe(true);

      // Newer comments push the edit off the first page; the header keeps the newest edit it saw.
      answer = () =>
        Response.json({
          data: [{ ...activity(1), action: "comment.created", lastOccurredAt: "2026-10-16T19:29:00.000Z" }],
          nextCursor: "older",
        });
      updated();
      await until(() => authors().includes("Author 1"));
      expect(header()).toContain("Cleo Example");
    } finally {
      dispose();
    }
  });

  test("retrying a failed live refresh preserves the loaded activity pages", async () => {
    const { WORKSPACE_EVENT } = await import("../sidebar/workspace-events");
    let failing = false;
    let refreshed = false;
    answer = (url) => {
      if (failing) return Response.json({ message: "Unavailable" }, { status: 503 });
      if (url.searchParams.has("cursor")) return Response.json({ data: [activity(5)], nextCursor: null });
      return Response.json({
        data: Array.from({ length: 5 }, (_, index) => {
          const item = activity(index);
          return refreshed && index === 0 ? { ...item, actor: { ...item.actor, displayName: "Refreshed author" } } : item;
        }),
        nextCursor: "older",
      });
    };
    const dispose = await renderPanel();
    try {
      button("1 weitere anzeigen")!.click();
      button("Ältere laden")!.click();
      await until(() => authors().length === 6);
      failing = true;
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_EVENT, {
          detail: {
            cursor: null,
            event: { v: 1, type: "note.updated", notebookId: "Book01", note: { id: "Note01" } },
            cover: (coverage: Promise<void>) => void coverage.catch(() => undefined),
          },
        }),
      );
      await until(() => Boolean(dom.root.querySelector("[role=alert]")));
      expect(authors()).toHaveLength(6);
      failing = false;
      refreshed = true;
      button("Neu laden")!.click();
      await until(() => authors().includes("Refreshed author"));
      expect(authors()).toEqual(["Refreshed author", "Author 1", "Author 2", "Author 3", "Author 4", "Author 5"]);
      expect(requests.map((url) => url.searchParams.get("cursor"))).toEqual(["older", null, null, "older"]);
      expect(dom.root.querySelector("[role=alert]")).toBeNull();
    } finally {
      dispose();
    }
  });

  test("the header names the next note's editor, not the last edit of the note it came from", async () => {
    const { NOTE_SOFT_NAVIGATED_EVENT } = await import("./events");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async (url) => {
      if (url.searchParams.get("note") === "Note01")
        return Response.json({
          data: [{ ...activity(0), actor: { ...activity(0).actor, displayName: "Alice Example" } }],
          nextCursor: null,
        });
      // The next note's log arrives later and holds only a comment.
      await gate;
      return Response.json({ data: [{ ...activity(1), action: "comment.created" }], nextCursor: null });
    };
    const dispose = await renderPanel();
    try {
      await until(() => header().includes("Alice Example"));
      window.dispatchEvent(
        new CustomEvent(NOTE_SOFT_NAVIGATED_EVENT, {
          detail: {
            initialActivity: { data: [{ ...activity(1), action: "comment.created" }], nextCursor: null },
            noteId: "Note02",
            noteTitle: "Lager",
            contentMd: "# Lager",
            historyIncomplete: false,
            createdAt: "2026-10-12T10:00:00.000Z",
            updatedAt: "2026-10-15T10:00:00.000Z",
            lockedAt: null,
            isLocked: false,
            noteAuthors: {
              createdBy: null,
              lastEditedBy: { kind: "user", id: "dana", displayName: "Dana Example", avatarHash: null },
            },
            tocItems: [],
            taskProgress: { done: 0, total: 0 },
            backlinks: [],
            backlinksTotal: 0,
            relations: { outgoing: [], tags: [] },
            attachments: [],
            namedBlocks: [],
          },
        }),
      );
      // While the next note's log loads, the old note's rows are still there; the header already names Dana.
      await until(() => header().includes("Dana Example"));
      release();
      await until(() => authors().includes("Author 1"));
      expect(header()).toContain("Dana Example");
      expect(header()).not.toContain("Alice Example");
    } finally {
      release();
      dispose();
    }
  });

  for (const nextCursor of [null, "still-older"])
    test(`soft navigation retries the next note's failed server activity after older pages (${nextCursor ?? "complete"})`, async () => {
      const { NOTE_SOFT_NAVIGATED_EVENT } = await import("./events");
      let release = () => {};
      const gate = new Promise<void>((done) => {
        release = done;
      });
      answer = async (url) => {
        if (url.searchParams.get("note") === "Note02") {
          await gate;
          return Response.json({ data: [activity(20)], nextCursor: null });
        }
        return url.searchParams.has("cursor")
          ? Response.json({ data: [activity(5)], nextCursor })
          : Response.json({ data: Array.from({ length: 5 }, (_, i) => activity(i)), nextCursor: "older" });
      };
      const dispose = await renderPanel();
      try {
        button("1 weitere anzeigen")!.click();
        button("Ältere laden")!.click();
        await until(() => authors().length === 6);
        window.dispatchEvent(
          new CustomEvent(NOTE_SOFT_NAVIGATED_EVENT, {
            detail: {
              initialActivity: null,
              noteId: "Note02",
              noteTitle: "Lager",
              contentMd: "# Lager",
              historyIncomplete: false,
              createdAt: "2026-10-12T10:00:00.000Z",
              updatedAt: "2026-10-15T10:00:00.000Z",
              lockedAt: null,
              isLocked: false,
              noteAuthors: { createdBy: null, lastEditedBy: null },
              tocItems: [],
              taskProgress: { done: 0, total: 0 },
              backlinks: [],
              backlinksTotal: 0,
              relations: { outgoing: [], tags: [] },
              attachments: [],
              namedBlocks: [],
            },
          }),
        );
        await until(() => Boolean(button("Erneut versuchen")));
        expect(authors()).toEqual([]);
        expect(created()).toBeNull();
        expect(Boolean(button("Ältere laden"))).toBe(false);
        const readsBeforeRetry = requests.length;
        button("Erneut versuchen")!.click();
        await Bun.sleep(0);
        expect(requests.slice(readsBeforeRetry).map((url) => [url.searchParams.get("note"), url.searchParams.get("cursor")])).toEqual([
          ["Note02", null],
        ]);
        expect(section("Aktivität")!.querySelectorAll('[data-k2-part="Loading"] .k2-row').length).toBeGreaterThan(0);
        expect(section("Aktivität")!.querySelector('[data-k2-part="Failed"]')?.textContent ?? null).toBeNull();
        expect(authors()).toEqual([]);
        expect(created()).toBeNull();
        expect(Boolean(button("Ältere laden"))).toBe(false);
        release();
        await until(() => authors().includes("Author 20"));
        expect(authors()).toEqual(["Author 20"]);
        expect(created()).not.toBeNull();
        expect(requests).toHaveLength(readsBeforeRetry + 1);
      } finally {
        release();
        dispose();
      }
    });

  test("a failed older activity page keeps loaded rows and retries the same cursor", async () => {
    let olderAttempts = 0;
    answer = (url) => {
      if (!url.searchParams.has("cursor"))
        return Response.json({ data: Array.from({ length: 5 }, (_, i) => activity(i)), nextCursor: "older" });
      olderAttempts++;
      return olderAttempts === 1
        ? Response.json({ message: "Unavailable" }, { status: 503 })
        : Response.json({ data: [activity(5)], nextCursor: null });
    };
    const dispose = await renderPanel();
    try {
      await until(() => authors().length === 4);
      // Until every entry is loaded and shown, the timeline has no start: no creation row, the rail fades out.
      expect(created()).toBeNull();
      button("1 weitere anzeigen")!.click();
      expect(authors()).toEqual(["Author 0", "Author 1", "Author 2", "Author 3", "Author 4"]);
      expect(created()).toBeNull();
      button("Ältere laden")!.click();
      await until(() => Boolean(dom.root.querySelector('[role="alert"]')));
      expect(authors()).toEqual(["Author 0", "Author 1", "Author 2", "Author 3", "Author 4"]);
      const alert = dom.root.querySelector('[role="alert"]')!;
      expect(alert.textContent).toContain("Neue Einträge laden nicht.");
      // The failure stands after the loaded rows.
      expect(rows().at(-1)!.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(button("Ältere laden")).toBeUndefined();
      button("Neu laden")!.click();
      await until(() => authors().length === 6);
      expect(requests.map((url) => url.searchParams.get("cursor"))).toEqual(["older", "older"]);
      expect(authors()).toEqual(["Author 0", "Author 1", "Author 2", "Author 3", "Author 4", "Author 5"]);
      expect(dom.root.querySelector('[role="alert"]')).toBeNull();
      // Everything is there: the note's creation closes the timeline as its last row.
      const creationRow = created();
      if (!creationRow) throw new Error("Missing note creation row");
      expect(lastRow()).toBe(creationRow);
    } finally {
      dispose();
    }
  });

  test("a sparse activity page with a cursor can load older rows and expands to show them", async () => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async (url) => {
      if (url.searchParams.has("cursor")) await pending;
      return url.searchParams.has("cursor")
        ? Response.json({ data: [activity(4), activity(5)], nextCursor: null })
        : Response.json({ data: Array.from({ length: 4 }, (_, i) => activity(i)), nextCursor: "older" });
    };
    const dispose = await renderPanel();
    try {
      await until(() => authors().length === 4);
      expect(button("Ältere laden")).toBeDefined();
      button("Ältere laden")!.click();
      expect(button("Ältere laden")).toBeUndefined();
      expect(authors()).toHaveLength(4);
      release();
      await until(() => authors().length === 6);
      expect(authors()).toEqual(["Author 0", "Author 1", "Author 2", "Author 3", "Author 4", "Author 5"]);
      expect(button("Weniger anzeigen")).toBeDefined();
      expect(requests.map((url) => url.searchParams.get("cursor"))).toEqual(["older"]);
      expect(button("Ältere laden")).toBeUndefined();
    } finally {
      release();
      dispose();
    }
  });
});
