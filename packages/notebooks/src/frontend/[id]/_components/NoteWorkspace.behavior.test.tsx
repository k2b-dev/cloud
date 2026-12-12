import { expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../ui/test/dom";
import { NOTES_NOW, notesContext, sampleNotes } from "../notes/notes-list.fixture";

const domTest = isServer ? test.skip : test;
domTest("a failed editor import keeps the preview, removes the inert pill and offers another attempt", async () => {
  const dom = createDomTestHarness();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: dom.window.sessionStorage });
  delegateEvents(["click"], dom.document);
  const reload = await import("@k2b/cloud/browser/reload");
  const { default: Workspace } = await import("./NoteWorkspace");
  const load = spyOn(reload, "importOnDemand").mockResolvedValue(undefined);
  const ctx = notesContext(sampleNotes());
  const noteId = "N00000";
  const text = "A readable preview";
  let dispose: (() => void) | undefined;
  try {
    dispose = render(
      () =>
        createComponent(Workspace, {
          ctx: { ...ctx, selectedNoteId: noteId },
          mode: "edit",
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
    expect(dom.root.querySelector(".nb-pill")).toBeNull();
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
