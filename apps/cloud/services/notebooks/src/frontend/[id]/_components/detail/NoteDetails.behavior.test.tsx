import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import {
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  NOTE_ACTION_EVENT,
  RECONNECT_EVENT,
  SYNC_STATE_EVENT,
  TASKS_UPDATE_EVENT,
} from "./events";

/** Waits for a condition; the test's own timeout bounds it. */
const until = async (predicate: () => boolean) => {
  while (!predicate()) await Bun.sleep(10);
};

const now = "2026-10-16T19:30:00.000Z";

describe("the note details on v2: recovery and the menu's actions", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  let Panel: typeof import("./NoteDetails").default;
  let LocaleProvider: typeof import("@k2b/ui").LocaleProvider;
  beforeAll(async () => {
    dom = createDomTestHarness();
    ({ LocaleProvider } = await import("@k2b/ui"));
    ({ default: Panel } = await import("./NoteDetails"));
    // This DOM lays nothing out and knows no overflow, so a VirtualList scrolls with the page, whose view has no height:
    // the page lends it a tall view, and the list draws every row it holds, as in a tall pane.
    Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this === this.ownerDocument.documentElement ? 4_000 : 0;
      },
    });
  }, 30_000);
  beforeEach(() => {
    setSystemTime(new Date(now));
  });
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
  });
  afterAll(() => dom.cleanup());

  const renderPanel = (initiallyOpen = true, overrides: Partial<Parameters<typeof Panel>[0]> = {}) =>
    render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Panel, {
              mode: "edit",
              initiallyOpen,
              taskProgress: { done: 0, total: 0 },
              attachments: [],
              backlinks: [],
              backlinksTotal: 0,
              relations: { outgoing: [], tags: [] },
              currentNotebookId: "Book01",
              namedBlocks: [],
              notebookId: "Book01",
              noteId: "Note01",
              noteTitle: "Plan",
              contentMd: "# Plan",
              lockedAt: null,
              historyIncomplete: false,
              isLocked: false,
              canWrite: true,
              currentUserId: "me",
              dateConfig: { locale: "de", timeZone: "UTC" },
              ...overrides,
            });
          },
        }),
      dom.root,
    );
  const button = (label: string) =>
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
  const offlineNotice = () => button("Erneut verbinden") ?? null;
  const pane = () => dom.root.querySelector('[data-k2-part="Pane"]');

  test("the toggle opens and closes the pane and tells the workspace its state", async () => {
    const states: boolean[] = [];
    const onState = (event: Event) => {
      if (event instanceof CustomEvent) states.push(event.detail.isOpen);
    };
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    const dispose = renderPanel(false);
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
    const dispose = renderPanel();
    let attempts = 0;
    const onReconnect = () => {
      attempts++;
    };
    window.addEventListener(RECONNECT_EVENT, onReconnect);
    try {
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

  test("an ended session does not promise a resend or offer a reconnect that cannot work", async () => {
    const dispose = renderPanel();
    try {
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

  test("copying and saving the text use the editor's text, and the saved one while no editor takes the request", async () => {
    const { clipboard, files } = await import("@k2b/stdlib/browser");
    const copied = spyOn(clipboard, "copy").mockResolvedValue(undefined);
    const downloaded = spyOn(files, "downloadFileFromContent").mockImplementation(() => {});
    const ask = (action: string) => window.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action } }));
    const take = (event: Event) => event.preventDefault();
    const dispose = renderPanel(false);
    try {
      ask("copy");
      ask("markdown");
      expect(copied.mock.calls).toEqual([["# Plan"]]);
      expect(downloaded.mock.calls).toEqual([["# Plan", "Plan.md", "text/markdown"]]);
      // a running editor takes the request and answers with its own text
      window.addEventListener(EDITOR_COPY_EVENT, take);
      window.addEventListener(EDITOR_DOWNLOAD_EVENT, take);
      ask("copy");
      ask("markdown");
      expect(copied).toHaveBeenCalledTimes(1);
      expect(downloaded).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(EDITOR_COPY_EVENT, take);
      window.removeEventListener(EDITOR_DOWNLOAD_EVENT, take);
      dispose();
      copied.mockRestore();
      downloaded.mockRestore();
    }
  });

  test("the note's tasks follow the text, and a note without tasks has no such row", async () => {
    const dispose = renderPanel(true, { taskProgress: { done: 1, total: 2 } });
    const tasks = () => dom.root.querySelector(".nb-dsec h3 .nb-end")?.textContent;
    try {
      expect(tasks()).toBe("1 von 2 Aufgaben");
      window.dispatchEvent(new CustomEvent(TASKS_UPDATE_EVENT, { detail: { done: 2, total: 3 } }));
      expect(tasks()).toBe("2 von 3 Aufgaben");
      window.dispatchEvent(new CustomEvent(TASKS_UPDATE_EVENT, { detail: { done: 0, total: 0 } }));
      expect(tasks()).toBeUndefined();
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
      updatedAt: now,
    }));
    const dispose = renderPanel(true, { backlinks: links, backlinksTotal: 100 });
    try {
      dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="linkedBy"]')!.click();
      // the list draws the rows in view; every link became a row once, drawn or not
      await until(() => dom.root.querySelectorAll(".nb-links a.nb-rw").length > 0);
      expect(reads).toBe(100);
    } finally {
      dispose();
    }
  });

  test("backlinks to identically named notebooks keep distinct destinations in a single list", async () => {
    const link = (index: number, notebookId: string) => ({
      noteId: `n${index}`,
      title: `Notiz ${index}`,
      notebookId,
      notebookName: "Handbuch",
      updatedAt: now,
    });
    const dispose = renderPanel(true, {
      backlinks: [link(1, "Book02"), link(2, "Book02"), link(3, "Book03")],
      backlinksTotal: 3,
    });
    try {
      dom.root.querySelector<HTMLButtonElement>('.nb-ix button[data-view="linkedBy"]')!.click();
      await until(() => dom.root.querySelectorAll(".nb-links a.nb-rw").length === 3);
      expect(dom.root.querySelector(".nb-links :is(.nb-grp, input)")).toBeNull();
      expect([...dom.root.querySelectorAll(".nb-links a.nb-rw")].map((row) => row.getAttribute("href"))).toEqual([
        "/app/notebooks/Book02/notes/n1",
        "/app/notebooks/Book02/notes/n2",
        "/app/notebooks/Book03/notes/n3",
      ]);
      expect([...dom.root.querySelectorAll(".nb-links .nb-mt")].map((node) => node.textContent)).toEqual([
        "Handbuch",
        "Handbuch",
        "Handbuch",
      ]);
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
    const dispose = renderPanel(true, {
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
      const list = () => dom.root.querySelector('[data-k2-part="List"][aria-label="Anhänge"]');
      await until(() => Boolean(list()));
      const rows = [...list()!.querySelectorAll('[data-k2-part="Row"]')];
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
