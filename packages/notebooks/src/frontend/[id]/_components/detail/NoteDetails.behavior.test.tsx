import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, setSystemTime, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../ui/test/dom";
import {
  ACTIVE_HEADING_EVENT,
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_STATUS_EVENT,
  RECONNECT_EVENT,
  SYNC_STATE_EVENT,
  TOC_UPDATE_EVENT,
} from "./events";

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
  let versionReads: URL[];
  let answerVersion: (url: URL) => Response | Promise<Response>;
  let answerBacklinks: () => Response | Promise<Response>;
  let postedComments: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  beforeAll(() => {
    dom = createDomTestHarness();
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://localhost");
        // The comments list reads its own route when a comment changes; it is not what these tests count.
        if (url.pathname === "/api/notebooks/Book01/notes/Note01/comments/page")
          return Response.json({ items: postedComments, page: 1, perPage: 30, total: postedComments.length, hasNext: false });
        if (url.pathname === "/api/notebooks/Book01/notes/Note01/comments" && init?.method === "POST") {
          const content = (JSON.parse(String(init.body)) as { content: string }).content;
          const posted = {
            id: `posted${postedComments.length}`,
            notebookId: "Book01",
            noteId: "Note01",
            authorUserId: "me",
            authorDisplayName: "Anna Becker",
            authorAvatarHash: null,
            content,
            createdAt: now,
            updatedAt: now,
            canEdit: true,
            canDelete: true,
          };
          postedComments = [posted, ...postedComments];
          return Response.json(posted, { status: 201 });
        }
        // The map reads the text of a day ago once when it opens (direction B's dots); counted on its own.
        if (/^\/api\/notebooks\/Book01\/notes\/Note0[12]\/version-before$/.test(url.pathname)) {
          versionReads.push(url);
          return answerVersion(url);
        }
        if (url.pathname === "/api/notebooks/Book01/access/members") return Response.json([]);
        if (url.pathname === "/api/notebooks/Book01/notes/Note01/backlinks") return answerBacklinks();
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
    versionReads = [];
    postedComments = [];
    answer = () => Response.json({ data: [], nextCursor: null });
    answerVersion = () => Response.json({ version: null });
    answerBacklinks = () => Response.json({ data: [], pagination: { total: 0, has_next: false } });
  });
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
  });
  afterAll(() => {
    globalThis.fetch = originalFetch;
    dom.cleanup();
  });

  const renderPanel = async (initiallyOpen = true, overrides: Record<string, unknown> = {}) => {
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
              ...overrides,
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
  // The activity stands under "Mehr zu dieser Notiz" (direction B): the rows open that list when they are asked for.
  const openMore = () => dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="more"]')?.click();
  const rows = () => {
    if (!section("Aktivität")) openMore();
    return [...(section("Aktivität")?.querySelectorAll<HTMLElement>('[data-k2-part="Row"]') ?? [])];
  };
  const lastRow = () => rows().at(-1);
  // The note's own creation closes the timeline: its second line says so.
  const created = () => rows().find((row) => row.querySelector(".k2-row-l2")?.textContent?.trim() === "Notiz erstellt") ?? null;
  // Each logged row names the person on its first line.
  const authors = () =>
    rows()
      .filter((row) => row !== created())
      .map((row) => row.querySelector(".k2-row-title")?.textContent?.trim());
  // The last edit and by whom: the meta line in the head.
  // The map's head says it; an opened list (the activity under "Mehr") goes back to the map first.
  const header = () => {
    dom.root.querySelector<HTMLButtonElement>('.nb-dhead button[aria-label="Zurück"]')?.click();
    return dom.root.querySelector('[data-k2-part="Pane"] .nb-dhead .nb-ometa > span')?.textContent ?? "";
  };
  const offlineNotice = () => button("Erneut verbinden") ?? null;
  const pane = () => dom.root.querySelector('[data-k2-part="Pane"]');

  test("a failed server activity read waits for an explicit retry, even after a live invalidation", async () => {
    const { WORKSPACE_EVENT } = await import("../sidebar/workspace-events");
    answer = () => Response.json({ message: "Unavailable" }, { status: 503 });
    const dispose = await renderPanel();
    try {
      openMore();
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
    const outlineRows = () => [...(section("Inhalt")?.querySelectorAll(".nb-tn") ?? [])];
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
      // the activity and its failure stand under "Mehr zu dieser Notiz"
      await until(() => rows().length > 0 && Boolean(dom.root.querySelector('[role="alert"]')));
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
      openMore();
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
        openMore();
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
        // the next note opens on its map; its activity stands under "Mehr zu dieser Notiz"
        await until(() => Boolean(rows() && button("Erneut versuchen")));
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

  // cloud-dev/notebooks-details-v2 v1, direction B: what the map shows and where the rest of the panel went.
  test("the map reads the text of a day ago once when it opens and marks the sections changed since; new outlines compare again", async () => {
    const { extractOutline } = await import("./toc");
    const yesterday = "# Plan\n## Ziele\nAlt\n## Termine\nMontag";
    answerVersion = () => Response.json({ version: { createdAt: "2026-10-15T08:00:00.000Z", contentMd: yesterday } });
    const dispose = await renderPanel(true, { tocItems: extractOutline("# Plan\n## Ziele\nNeu\n## Termine\nMontag") });
    const dots = () =>
      [...(section("Inhalt")?.querySelectorAll(".nb-tn") ?? [])]
        .filter((row) => row.querySelector(".nb-chg"))
        .map((row) => row.querySelector(".nb-nm")?.textContent);
    const legend = () => section("Inhalt")?.querySelector(".nb-tleg-key")?.hasAttribute("data-shown");
    try {
      await until(() => dots().length > 0);
      expect(dots()).toEqual(["Ziele"]);
      expect(legend()).toBe(true);
      // one read, for the newest version older than a day before now
      expect(versionReads.map((url) => url.searchParams.get("before"))).toEqual(["2026-10-15T19:30:00.000Z"]);
      // the editor sends a new outline after a pause: the comparison runs again here, without a read
      window.dispatchEvent(new CustomEvent(TOC_UPDATE_EVENT, { detail: extractOutline("# Plan\n## Ziele\nNeu\n## Termine\nDienstag") }));
      await until(() => dots().length === 2);
      window.dispatchEvent(new CustomEvent(TOC_UPDATE_EVENT, { detail: extractOutline(yesterday) }));
      await until(() => dots().length === 0);
      expect(legend()).toBe(false);
      // closing and opening the panel again keeps what it read for this note
      dom.root.querySelector<HTMLButtonElement>('button[aria-label="Notizdetails schließen"]')!.click();
      window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));
      await until(() => Boolean(section("Inhalt")));
      await Bun.sleep(20);
      expect(versionReads).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  test("a note without a version from a day ago shows no dots", async () => {
    const { extractOutline } = await import("./toc");
    const dispose = await renderPanel(true, { tocItems: extractOutline("# Plan\n## Ziele\nNeu\n## Termine\nMontag") });
    try {
      await until(() => versionReads.length === 1);
      await Bun.sleep(20);
      expect(section("Inhalt")?.querySelector(".nb-chg[title]")).toBeNull();
    } finally {
      dispose();
    }
  });

  test("a comparison that fails says so, and Retry compares again; the message stays until the answer", async () => {
    const { extractOutline } = await import("./toc");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerVersion = () => Response.json({ message: "Unavailable" }, { status: 503 });
    const dispose = await renderPanel(true, { tocItems: extractOutline("# Plan\n## Ziele\nNeu\n## Termine\nMontag") });
    const failed = () => dom.root.querySelector(".nb-tleg-failed")?.textContent;
    try {
      await until(() => failed() !== undefined);
      expect(failed()).toBe("Der Vergleich lädt nicht.");
      expect(section("Inhalt")?.querySelector(".nb-tn .nb-chg")).toBeNull();
      answerVersion = async () => {
        await gate;
        return Response.json({
          version: { createdAt: "2026-10-15T08:00:00.000Z", contentMd: "# Plan\n## Ziele\nAlt\n## Termine\nMontag" },
        });
      };
      button("Erneut versuchen")!.click();
      await until(() => versionReads.length === 2);
      expect(failed()).toBe("Der Vergleich lädt nicht.");
      release();
      await until(() => failed() === undefined);
      expect(
        [...dom.root.querySelectorAll(".nb-tn")]
          .filter((row) => row.querySelector(".nb-chg"))
          .map((row) => row.querySelector(".nb-nm")?.textContent),
      ).toEqual(["Ziele"]);
      expect(section("Inhalt")?.querySelector(".nb-tleg a")?.textContent?.trim()).toBe("Änderungen ansehen");
    } finally {
      release();
      dispose();
    }
  });

  test("a heading below the drawn levels counts for the nearest one above it: reading, writing, tasks and changes", async () => {
    const { extractOutline } = await import("./toc");
    const text = (deep: string) =>
      `# Plan\n## Halle\n### Rampe\n#### Tor\n- [x] Licht\n##### Schloss\n- [ ] Riegel\n${deep}\n###### Schlüssel\n## Hof\nFrei`;
    answerVersion = () => Response.json({ version: { createdAt: "2026-10-15T08:00:00.000Z", contentMd: text("Alt") } });
    const outline = extractOutline(text("Neu"));
    const schloss = outline.find((item) => item.text === "Schloss")!.id;
    const schluessel = outline.find((item) => item.text === "Schlüssel")!.id;
    const dispose = await renderPanel(true, { tocItems: outline });
    const row = (name: string) =>
      [...dom.root.querySelectorAll<HTMLElement>(".nb-tn")].find((item) => item.querySelector(".nb-nm")?.textContent === name)!;
    const send = (type: string, detail: unknown) => window.dispatchEvent(new CustomEvent(type, { detail }));
    try {
      expect([...dom.root.querySelectorAll(".nb-tn .nb-nm")].map((item) => item.textContent)).toEqual(["Halle", "Rampe", "Tor", "Hof"]);
      expect(row("Tor").querySelector(".nb-tk")?.textContent).toBe("1/2");
      await until(() => row("Tor").querySelector(".nb-chg") !== null);
      expect(dom.root.querySelectorAll(".nb-tn .nb-chg")).toHaveLength(1);
      // reading under the H5 and the H6
      for (const id of [schloss, schluessel]) {
        send(ACTIVE_HEADING_EVENT, { id });
        expect([...dom.root.querySelectorAll(".nb-tn[aria-current]")]).toEqual([row("Tor")]);
      }
      // someone writes under the H6
      send(PRESENCE_STATUS_EVENT, { status: "live" });
      send(PRESENCE_EVENT, [{ userId: "mara", displayName: "Mara Lind", avatarHash: null, color: "#15803d", peerCount: 1 }]);
      send(PRESENCE_LOCATIONS_EVENT, { mara: { writing: true, headingId: schluessel, headingText: "Schlüssel" } });
      expect(row("Tor").querySelector(".nb-faces")).not.toBeNull();
      expect(dom.root.querySelectorAll(".nb-tn .nb-faces")).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  test("opening the backlinks reads each link once, not once per row of the list", async () => {
    let reads = 0;
    const links = Array.from({ length: 100 }, (_, index) => ({
      noteId: `n${index}`,
      get title() {
        reads++;
        return `Notiz ${index}`;
      },
      notebookId: "Book02",
      notebookName: "Handbuch",
      notebookTotal: 100,
      updatedAt: now,
    }));
    const dispose = await renderPanel(true, { backlinks: links, backlinksTotal: 100 });
    try {
      dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="linkedBy"]')!.click();
      await until(() => dom.root.querySelectorAll(".nb-lrows a.nb-rw").length === 100);
      expect(reads).toBe(100);
    } finally {
      dispose();
    }
  });

  test("a link's time follows the clock: past midnight it reads gestern when the list opens or grows, in the same row", async () => {
    const link = (index: number) => ({
      noteId: `n${index}`,
      title: `Notiz ${index}`,
      notebookId: "Book02",
      notebookName: "Handbuch",
      notebookTotal: 2,
      updatedAt: "2026-10-16T20:59:00.000Z",
    });
    answerBacklinks = () => Response.json({ data: [link(2)], pagination: { total: 2, has_next: false } });
    const times = () => [...dom.root.querySelectorAll(".nb-lrows .nb-mt")].map((time) => time.textContent);
    const openList = () => dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="linkedBy"]')!.click();
    const back = () => dom.root.querySelector<HTMLButtonElement>('.nb-dhead button[aria-label="Zurück"]')!.click();
    setSystemTime(new Date("2026-10-16T23:59:00.000Z"));
    const dispose = await renderPanel(true, { backlinks: [link(1)], backlinksTotal: 2 });
    try {
      openList();
      await until(() => times().length === 1);
      expect(times()).toEqual(["vor 3 Std."]);
      const row = dom.root.querySelector(".nb-lrows a.nb-rw");
      // the list grows after midnight
      setSystemTime(new Date("2026-10-17T00:01:00.000Z"));
      [...dom.root.querySelectorAll<HTMLButtonElement>("button.nb-more")].at(-1)!.click();
      await until(() => times().length === 2);
      expect(times()).toEqual(["gestern", "gestern"]);
      expect(dom.root.querySelector(".nb-lrows a.nb-rw")).toBe(row);
      // and the list opens again two days later
      back();
      setSystemTime(new Date("2026-10-18T00:01:00.000Z"));
      openList();
      await until(() => times().length === 2);
      expect(times()).toEqual(["16. Okt.", "16. Okt."]);
    } finally {
      dispose();
    }
  });

  test("two notebooks of the same name are two groups of backlinks", async () => {
    const link = (index: number, notebookId: string) => ({
      noteId: `n${index}`,
      title: `Notiz ${index}`,
      notebookId,
      notebookName: "Handbuch",
      notebookTotal: notebookId === "Book02" ? 2 : 1,
      updatedAt: now,
    });
    const dispose = await renderPanel(true, {
      backlinks: [link(1, "Book02"), link(2, "Book02"), link(3, "Book03")],
      backlinksTotal: 3,
    });
    try {
      dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="linkedBy"]')!.click();
      await until(() => dom.root.querySelector(".nb-grp") !== null);
      expect(
        [...dom.root.querySelectorAll(".nb-lrows > li")].map((item) => item.querySelector(".nb-nm")?.textContent ?? item.textContent),
      ).toEqual(["Handbuch2", "Notiz 1", "Notiz 2", "Handbuch1", "Notiz 3"]);
    } finally {
      dispose();
    }
  });

  test("Enter in the short list's field sends the comment, and the list shows it", async () => {
    const dispose = await renderPanel();
    try {
      const field = dom.root.querySelector<HTMLInputElement>('.nb-cfield input[placeholder="Kommentieren …"]')!;
      field.value = "Rampe 1 ist ab Montag gesperrt.";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await until(() => Boolean(section("Kommentare")?.querySelector(".nb-cm")));
      expect(section("Kommentare")?.querySelector(".nb-cm p")?.textContent).toBe("Rampe 1 ist ab Montag gesperrt.");
      expect(field.value).toBe("");
    } finally {
      dispose();
    }
  });

  test("'Mehr zu dieser Notiz' opens in the panel: who may see it, the properties with the key facts; Back returns to the row", async () => {
    const dispose = await renderPanel(true, {
      accessVisible: true,
      canManageAccess: true,
      initialCommentsPage: { items: [], page: 1, perPage: 30, total: 3, hasNext: false },
      noteAuthors: { createdBy: { kind: "user", id: "paul", displayName: "Paul Wagner", avatarHash: null }, lastEditedBy: null },
    });
    try {
      openMore();
      await until(() => Boolean(section("Eigenschaften")));
      await Bun.sleep(0);
      // the list's head: its way back has the focus, its name, the note it belongs to
      const back = dom.root.querySelector<HTMLButtonElement>('.nb-dhead button[aria-label="Zurück"]')!;
      expect(document.activeElement).toBe(back);
      expect(dom.root.querySelector(".nb-dhead h2")?.textContent).toBe("Mehr zu dieser Notiz");
      expect(dom.root.querySelector(".nb-dhead .nb-ometa")?.textContent).toBe("Plan");
      const properties = section("Eigenschaften")!;
      expect([...properties.querySelectorAll("dt")].map((term) => term.textContent?.trim())).toEqual([
        "Erstellt",
        "Umfang",
        "Kommentare",
        "Größe",
      ]);
      const values = [...properties.querySelectorAll("dd")].map((value) => value.textContent?.replace(/\s+/g, " ").trim());
      expect(values[0]).toBe("Paul Wagner · 13. Okt. 2026");
      expect(values[2]).toBe("3");
      expect(properties.querySelector('a[href="/app/notebooks/Book01/notes/Note01?mode=versions"]')).not.toBeNull();
      expect(section("Zugriff")).toBeDefined();
      expect(dom.root.textContent).toContain("Zugriff verwalten");
      expect(section("Aktivität")).toBeDefined();
      back.click();
      await until(() => Boolean(section("Inhalt") ?? dom.root.querySelector(".nb-ix")));
      await Bun.sleep(0);
      expect(document.activeElement).toBe(dom.root.querySelector('.nb-ix button[data-view="more"]'));
    } finally {
      dispose();
    }
  });

  test("attachments open in the panel with kind and size, files before images", async () => {
    const attachment = (id: string, filename: string, mimeType: string) => ({
      id,
      kind: mimeType.startsWith("image/") ? ("image" as const) : ("file" as const),
      filename,
      mimeType,
      sizeBytes: 4_400_000,
      notebookId: "Book01",
      createdBy: null,
      createdAt: "2026-10-13T19:30:00.000Z",
    });
    const dispose = await renderPanel(true, {
      attachments: [
        attachment("img001", "Rampe.png", "image/png"),
        attachment("pdf001", "Lieferschein.pdf", "application/pdf"),
        attachment("xls001", "Bestand.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
      ],
    });
    try {
      const row = dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="attachments"]')!;
      expect(row.querySelector(".nb-ct")?.textContent).toBe("3");
      row.click();
      await until(() => Boolean(section("Anhänge")));
      const rows = [...section("Anhänge")!.querySelectorAll('[data-k2-part="Row"]')];
      expect(rows.map((item) => item.querySelector(".k2-row-title")?.textContent)).toEqual([
        "Lieferschein.pdf",
        "Bestand.xlsx",
        "Rampe.png",
      ]);
      expect(rows[0]?.querySelector(".k2-row-l2")?.textContent).toBe("PDF · 4,2 MB");
    } finally {
      dispose();
    }
  });
});
