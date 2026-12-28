import { beforeAll, expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../packages/ui/test/dom";
import { NOTES_NOW, notesContext, sampleNotes } from "../notes/notes-list.fixture";
import { PRESENCE_EVENT, RICH_MODE_CHANGED_EVENT, SYNC_STATE_REQUEST_EVENT } from "./detail/events";
import type { NoteEditorProps } from "./editor/NoteEditor";
import type { NoteView } from "./NoteWorkspace";
import { WORKSPACE_EVENT } from "./sidebar/workspace-events";

const domTest = isServer ? test.skip : test;
const noteId = "N00000";
// The first import of the workspace takes seconds on a busy machine; that time belongs to no case.
if (!isServer)
  beforeAll(async () => {
    const dom = createDomTestHarness();
    await import("./NoteWorkspace");
    await dom.cleanup();
  }, 60_000);
/** The open note as the page hands it over. */
const noteView = (
  ctx: ReturnType<typeof notesContext>,
  text: string,
  { mode, details = null, ...editor }: { mode: "read" | "edit"; details?: NoteView["details"] } & Partial<NoteView["editor"]>,
): NoteView => ({
  details,
  images: [],
  look: { icon: null, cover: null },
  text,
  early: {
    parts: [
      `<div data-line="1" class="notebook-note-preview__line">${text}</div>`,
      editor.lastChange?.by
        ? `<div class="nb-title-meta"><span>${editor.lastChange.by.displayName} · last changed Nov 20, 13:00</span></div>`
        : "",
    ],
    lastNumber: "9",
  },
  editor: {
    noteId,
    noteTitle: "Tourenplanung KW 48",
    notebookId: ctx.notebook.id,
    notebookName: ctx.notebook.name,
    noteLockedAt: null,
    historyIncomplete: false,
    appUrl: "https://cloud.example.test",
    userId: ctx.userId,
    displayName: "Reader",
    initialAnnotations: null,
    initialRichMode: "rich",
    initialPanelOpen: false,
    canWrite: true,
    readOnly: mode === "read",
    initialHref: "/app/notebooks/Lager1/notes/N00000",
    initialDetail: {
      noteId,
      noteTitle: "Tourenplanung KW 48",
      noteAuthors: { createdBy: null, lastEditedBy: null },
      createdAt: NOTES_NOW,
      updatedAt: NOTES_NOW,
      lockedAt: null,
      historyIncomplete: false,
      isLocked: false,
      tocItems: [],
      taskProgress: { total: 0, done: 0 },
      attachments: [],
      backlinks: [],
      backlinksTotal: 0,
      relations: { outgoing: [], tags: [] },
      namedBlocks: [],
    },
    ...editor,
  },
});
/** Opens the bar's "⋯"; the button names its menu, since the sidebar has menus of its own. */
const openMenu = async (root: HTMLElement) => {
  const more = root.querySelector<HTMLButtonElement>('.nb-pill-page button[aria-label="More actions"]')!;
  const menu = () => document.getElementById(more.getAttribute("aria-controls") ?? "");
  more.click();
  while (!menu()) await Bun.sleep(5);
  return menu()!;
};
/** The page's own storage, which the sidebar reads as a global; gives the way back. */
const bindSessionStorage = (dom: ReturnType<typeof createDomTestHarness>) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: dom.window.sessionStorage });
  return () => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  };
};
for (const [mode, works] of [
  ["read", true],
  ["edit", true],
  ["read", false],
  ["edit", false],
] as const)
  domTest(
    `a failed editor import in ${mode} keeps the preview and page controls, and ${works ? "the retry brings the editor" : "a second failure offers a fresh page"}`,
    async () => {
      const dom = createDomTestHarness();
      const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
      Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: dom.window.sessionStorage });
      delegateEvents(["click"], dom.document);
      const loader = await import("./editor/load-editor");
      const { default: Workspace } = await import("./NoteWorkspace");
      const load = spyOn(loader, "loadNoteEditor").mockRejectedValue(new Error("offline"));
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const reload = spyOn(dom.window.location, "reload").mockImplementation(() => {});
      const ctx = notesContext(sampleNotes());
      const text = "A readable preview";
      let dispose: (() => void) | undefined;
      try {
        dispose = render(
          () =>
            createComponent(Workspace, {
              ctx: { ...ctx, selectedNoteId: noteId },
              mode,
              canEdit: true,
              emptyText: "",
              note: noteView(ctx, text, { mode }),
            }),
          dom.root,
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(dom.root.textContent).toContain(text);
        const error = "The editor could not load.";
        const notice = dom.root.querySelector('.notebook-note-preview__content > [role="alert"]');
        expect(notice?.textContent).toContain(error);
        expect(notice?.nextElementSibling?.textContent).toBe(text);
        expect(notice?.querySelector("i,svg")).toBeNull();
        // Without the editor nothing offers to write: neither the bar's Bearbeiten nor the asleep tools.
        const pill = dom.root.querySelector(".nb-pill-page")!;
        expect(dom.root.querySelectorAll(".nb-pill")).toHaveLength(1);
        expect(dom.root.querySelector(".nb-edit")).toBeNull();
        const book = pill.querySelector<HTMLAnchorElement>("a.nb-book-link")!;
        expect(book.getAttribute("href")).toBe("/app/notebooks/Lager1/notes/N00000?mode=book");
        expect(book.textContent?.trim()).toBe("Book");
        expect(pill.querySelector('button[aria-label="More actions"]')).not.toBeNull();
        expect(dom.root.querySelector(".nb-pill-tools-room")).toBeNull();
        if (mode === "edit") expect(dom.root.querySelector(".nb-look")?.hasAttribute("inert")).toBe(true);
        expect(dom.document.body.textContent).not.toContain("Part of this page could not load");
        const retry = notice!.querySelector("button")!;
        expect(retry.textContent).toBe("Retry");
        if (works) load.mockResolvedValue((props: NoteEditorProps) => ["The editor", props.pagePill?.({ open: 0, onOpen: () => {} })]);
        retry.click();
        retry.click();
        expect(load).toHaveBeenCalledTimes(2);
        expect(retry.getAttribute("aria-busy")).toBe("true");
        expect(pill.isConnected).toBe(true);
        if (works) {
          // the editor stands in the preview's place and the page has its writing view back
          while (retry.isConnected) await Promise.resolve();
          expect(dom.root.querySelector(".notebook-document-surface")?.textContent).toContain("The editor");
          // (the note that is only shown keeps the server's bar; the editor draws the page half in its own)
          const edit = dom.root.querySelector(mode === "edit" ? ".nb-pill-page .nb-edit" : ".nb-pillrow .nb-edit");
          expect(edit?.getAttribute("aria-pressed")).toBe(mode === "edit" ? "true" : "false");
          return;
        }
        await Promise.resolve();
        await Promise.resolve();
        expect(retry.isConnected).toBe(true);
        expect(retry.getAttribute("aria-busy")).not.toBe("true");
        expect(warn.mock.calls.filter(([message]) => String(message).includes("note editor"))).toHaveLength(2);
        // The same import failed twice, as it does for good once a release replaced the page's code: a fresh page helps.
        expect(retry.textContent).toBe("Reload");
        expect(reload).not.toHaveBeenCalled();
        retry.click();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledTimes(2);
      } finally {
        dispose?.();
        warn.mockRestore();
        reload.mockRestore();
        load.mockRestore();
        if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
        else Reflect.deleteProperty(globalThis, "sessionStorage");
        dom.cleanup();
      }
    },
  );

domTest("what was typed into a note survives a failed editor, its retry and the fresh page", async () => {
  const dom = createDomTestHarness();
  const restoreStorage = bindSessionStorage(dom);
  delegateEvents(["click"], dom.document);
  const loader = await import("./editor/load-editor");
  const { default: Workspace } = await import("./NoteWorkspace");
  const load = spyOn(loader, "loadNoteEditor").mockRejectedValue(new Error("offline"));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const reload = spyOn(dom.window.location, "reload").mockImplementation(() => {});
  const ctx = notesContext(sampleNotes());
  const open = (id: string, lines: string[]) => {
    const view = noteView(ctx, lines.join("\n"), { mode: "edit", noteId: id });
    const rows = lines.map((line, index) => `<div data-line="${index + 1}" class="notebook-note-preview__line">${line}</div>`);
    const note = { ...view, early: { ...view.early, parts: [rows.join("")] } };
    return render(
      () => createComponent(Workspace, { ctx: { ...ctx, selectedNoteId: id }, mode: "edit", canEdit: true, emptyText: "", note }),
      dom.root,
    );
  };
  const typing = () => window.notebookEarlyInput?.typing;
  const notice = () => dom.root.querySelector<HTMLButtonElement>(".nb-editor-error button");
  const failed = async (label: string) => {
    while (notice()?.textContent !== label || notice()?.getAttribute("aria-busy") === "true") await Bun.sleep(1);
  };
  let dispose = open(noteId, ["Tour", "Monday north"]);
  try {
    await failed("Retry");
    const row = dom.root.querySelector('[data-line="2"]')!;
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 7 }));
    typing()!.field.value = "early ";
    notice()!.click();
    await failed("Reload");
    expect(typing()?.field.value).toBe("early ");
    const leaves = () => dom.window.dispatchEvent(new dom.window.Event("beforeunload", { cancelable: true }));
    expect(leaves()).toBe(false);
    notice()!.click();
    expect(reload).toHaveBeenCalledTimes(1);
    // The fresh page gets the letters, so the browser asks nothing.
    expect(leaves()).toBe(true);

    // The fresh page runs its scripts anew, and another person has put a line above the clicked one.
    dispose();
    expect(typing()).toBeNull();
    delete window.notebookEarlyInput;
    dispose = open(noteId, ["Tour", "Bring the keys", "Monday north"]);
    await failed("Retry");
    expect(typing()?.steps).toEqual([{ click: { line: 3, block: false, x: 7, y: 0 } }, { text: "early " }]);

    // Another note gets nothing of it.
    typing()!.field.value = "late";
    dispose();
    dispose = open("N00001", ["Tour", "Monday north"]);
    await failed("Retry");
    expect(typing()).toBeNull();
    expect(dom.document.querySelector("textarea")).toBeNull();
  } finally {
    dispose();
    delete window.notebookEarlyInput;
    load.mockRestore();
    warn.mockRestore();
    reload.mockRestore();
    restoreStorage();
    dom.cleanup();
  }
});

domTest("the last change, the people here and the text's mode are current when the editor takes over", async () => {
  const dom = createDomTestHarness();
  const restoreStorage = bindSessionStorage(dom);
  delegateEvents(["click"], dom.document);
  const loader = await import("./editor/load-editor");
  const { default: Workspace } = await import("./NoteWorkspace");
  const load = spyOn(loader, "loadNoteEditor").mockRejectedValue(new Error("offline"));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const person = (name: string) => ({ kind: "user" as const, id: name, displayName: name, avatarHash: null });
  let saved = { name: "Reader", at: "2026-11-20T12:05:00.000Z" };
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request) => {
        // the sidebar's own reads are not this test's subject
        if (!String(input instanceof Request ? input.url : input).includes("/api/notebooks/overview/activity"))
          return Response.json({ message: "Unavailable" }, { status: 503 });
        return Response.json({
          data: [
            { id: saved.at, actor: person(saved.name), action: "note.edited", metadata: {}, occurrenceCount: 1, lastOccurredAt: saved.at },
          ],
          nextCursor: null,
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  const ctx = notesContext(sampleNotes());
  const text = "# Tour\n\nMonday north";
  const lastEditedBy = person("Ada Renz");
  // The workspace socket and the editor told their state before the bar was drawn again; they tell it once more on request.
  const tell = () => {
    window.dispatchEvent(new CustomEvent(RICH_MODE_CHANGED_EVENT, { detail: { isRich: false } }));
    window.dispatchEvent(
      new CustomEvent(PRESENCE_EVENT, {
        detail: [{ userId: "u-ben", displayName: "Ben Roth", color: "#0f766e", peerCount: 1, joinedAt: NOTES_NOW }],
      }),
    );
  };
  window.addEventListener(SYNC_STATE_REQUEST_EVENT, tell);
  const dispose = render(
    () =>
      createComponent(Workspace, {
        ctx: { ...ctx, selectedNoteId: noteId },
        mode: "edit",
        canEdit: true,
        emptyText: "",
        note: noteView(ctx, text, {
          mode: "edit",
          lastChange: { by: lastEditedBy, at: NOTES_NOW },
          now: NOTES_NOW,
          details: {
            mode: "edit",
            initiallyOpen: false,
            initialActivity: { data: [], nextCursor: null },
            noteAuthors: { createdBy: null, lastEditedBy },
            fullWidth: false,
            tocItems: [],
            taskProgress: { total: 0, done: 0 },
            attachments: [],
            backlinks: [],
            backlinksTotal: 0,
            relations: { outgoing: [], tags: [] },
            namedBlocks: [],
            currentNotebookId: ctx.notebook.id,
            notebookId: ctx.notebook.id,
            noteId,
            noteTitle: "Tour",
            createdAt: NOTES_NOW,
            updatedAt: NOTES_NOW,
            lockedAt: null,
            historyIncomplete: false,
            isLocked: false,
            canWrite: true,
            currentUserId: ctx.userId,
            dateConfig: ctx.dateConfig,
            now: NOTES_NOW,
          },
        }),
      }),
    dom.root,
  );
  const line = () => dom.root.querySelector(".nb-title-meta > span:last-child")?.textContent;
  const shows = async (expected: string) => {
    while (line() !== expected) await Bun.sleep(5);
  };
  const save = (name: string, at: string) => {
    saved = { name, at };
    window.dispatchEvent(
      new CustomEvent(WORKSPACE_EVENT, {
        detail: {
          cursor: null,
          event: { v: 1, type: "note.updated", notebookId: ctx.notebook.id, note: { id: noteId, shortId: noteId } },
          cover: (coverage: Promise<void>) => void coverage.catch(() => undefined),
        },
      }),
    );
  };
  try {
    while (!dom.root.querySelector(".nb-editor-error button")) await Bun.sleep(5);
    expect(line()).toBe("Ada Renz · last changed Nov 20, 13:00");
    // the person's own edit, then a colleague's
    save("Reader", "2026-11-20T12:05:00.000Z");
    await shows("Reader · last changed Nov 20, 13:05");
    save("Ben Roth", "2026-11-20T12:09:00.000Z");
    await shows("Ben Roth · last changed Nov 20, 13:09");

    load.mockResolvedValue((props: NoteEditorProps) => [
      props.liveChange?.(props.noteId)?.by?.displayName,
      props.pagePill?.({ open: 0, onOpen: () => {} }),
    ]);
    dom.root.querySelector<HTMLButtonElement>(".nb-editor-error button")!.click();
    while (dom.root.querySelector(".nb-editor-error")) await Bun.sleep(5);
    expect(dom.root.querySelector(".notebook-document-surface")?.textContent).toStartWith("Ben Roth");
    // the bar the editor draws knows the people here and that the text stands in Markdown
    expect(dom.root.querySelectorAll(".nb-pill-page")).toHaveLength(1);
    expect(dom.root.querySelector(".nb-pill-page .nb-faces")).not.toBeNull();
    const menu = await openMenu(dom.root);
    expect(menu.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toContain("Markdown");
  } finally {
    window.removeEventListener(SYNC_STATE_REQUEST_EVENT, tell);
    dispose();
    await dom.settlePopupTimers();
    network.mockRestore();
    warn.mockRestore();
    load.mockRestore();
    restoreStorage();
    dom.cleanup();
  }
});

for (const canWrite of [true, false])
  domTest(`"⋯" of a note that is only shown ${canWrite ? "leads a writer" : "never leads a reader"} to the version history`, async () => {
    const dom = createDomTestHarness();
    const restoreStorage = bindSessionStorage(dom);
    delegateEvents(["click"], dom.document);
    const loader = await import("./editor/load-editor");
    const { default: Workspace } = await import("./NoteWorkspace");
    const load = spyOn(loader, "loadNoteEditor").mockResolvedValue(() => null);
    const ctx = notesContext(sampleNotes(), canWrite ? "write" : "read");
    const dispose = render(
      () =>
        createComponent(Workspace, {
          ctx: { ...ctx, selectedNoteId: noteId },
          mode: "read",
          canEdit: false,
          emptyText: "",
          note: noteView(ctx, "Text", { mode: "read", canWrite }),
        }),
      dom.root,
    );
    try {
      const menu = await openMenu(dom.root);
      const entries = [...menu.querySelectorAll('[role^="menuitem"]')].map((entry) => entry.textContent?.trim() ?? "");
      expect(entries.some((entry) => entry.startsWith("Print"))).toBe(true);
      expect(entries.includes("Version history")).toBe(canWrite);
    } finally {
      dispose();
      await dom.settlePopupTimers();
      load.mockRestore();
      restoreStorage();
      dom.cleanup();
    }
  });
