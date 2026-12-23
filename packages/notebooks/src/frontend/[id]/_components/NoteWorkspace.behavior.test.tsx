import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { NOTES_NOW, notesContext, sampleNotes } from "../notes/notes-list.fixture";
import type { NoteEditorProps } from "./editor/NoteEditor";

const domTest = isServer ? test.skip : test;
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
      const noteId = "N00000";
      const text = "A readable preview";
      const title = "Tourenplanung KW 48";
      let dispose: (() => void) | undefined;
      try {
        dispose = render(
          () =>
            createComponent(Workspace, {
              ctx: { ...ctx, selectedNoteId: noteId },
              mode,
              canEdit: true,
              emptyText: "",
              note: {
                details: null,
                images: [],
                look: { icon: null, cover: null },
                preview: { text, me: ctx.userId, historyIncomplete: false, annotations: null, mode: "rich" },
                editor: {
                  noteId,
                  noteTitle: title,
                  notebookId: ctx.notebook.id,
                  notebookName: ctx.notebook.name,
                  noteLockedAt: null,
                  historyIncomplete: false,
                  appUrl: "https://cloud.example.test",
                  userId: ctx.userId,
                  displayName: "Reader",
                  initialContent: text,
                  initialRichMode: "rich",
                  initialPanelOpen: false,
                  canWrite: true,
                  readOnly: mode === "read",
                  initialHref: "/app/notebooks/Lager1/notes/N00000",
                  initialDetail: {
                    noteId,
                    noteTitle: title,
                    contentMd: text,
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
                },
              },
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
