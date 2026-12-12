import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { NOTES_NOW, notesContext, sampleNotes } from "../notes/notes-list.fixture";

const domTest = isServer ? test.skip : test;
for (const mode of ["read", "edit"] as const)
  domTest(`a failed editor import in ${mode} keeps the preview, page controls and retry`, async () => {
    const dom = createDomTestHarness();
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: dom.window.sessionStorage });
    delegateEvents(["click"], dom.document);
    const loader = await import("./editor/load-editor");
    const { default: Workspace } = await import("./NoteWorkspace");
    const load = spyOn(loader, "loadNoteEditor").mockRejectedValue(new Error("offline"));
    const ctx = notesContext(sampleNotes());
    const noteId = "N00000";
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
            note: {
              details: null,
              images: [],
              look: { icon: null, cover: null },
              preview: { text, me: ctx.userId, historyIncomplete: false, annotations: null, mode: "rich" },
              editor: {
                noteId,
                noteTitle: "Test",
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
                initialHref: "/app/notebooks/Lager1/notes/N00000",
                initialDetail: {
                  noteId,
                  noteTitle: "Test",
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
      expect(dom.root.textContent).toContain("The editor could not load.");
      expect(dom.root.querySelectorAll(".nb-pill .nb-seg a")).toHaveLength(3);
      expect(dom.root.querySelector(".nb-fab button")).not.toBeNull();
      expect(dom.root.querySelector(".nb-pill-tools-room")).toBeNull();
      expect(dom.document.body.textContent).not.toContain("Part of this page could not load");
      dom.root.querySelector<HTMLButtonElement>('[data-k2-part="Failed"] button')!.click();
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      dispose?.();
      load.mockRestore();
      if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
      dom.cleanup();
    }
  });
