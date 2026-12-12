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
      const head = Array.from(dom.root.querySelectorAll('[data-k2-part="Bar"]')).find((bar) =>
        Array.from(bar.querySelectorAll("button")).some((button) => button.textContent?.trim() === "View"),
      );
      expect(head?.textContent).toContain(title);
      expect(head?.textContent).toContain("Last updated");
      const [edit, read, book] = dom.root.querySelectorAll<HTMLAnchorElement>(".nb-pill .nb-seg a");
      expect(edit?.getAttribute("aria-disabled")).toBe("true");
      expect(edit?.getAttribute("aria-description")).toBe(error);
      expect(edit?.hasAttribute("href")).toBe(false);
      expect(edit?.hasAttribute("aria-current")).toBe(false);
      expect(read?.getAttribute("aria-current")).toBe("page");
      expect(book?.getAttribute("href")).toContain("book");
      expect(dom.root.querySelector('.nb-pill button[aria-label="More actions"]')).not.toBeNull();
      expect(dom.root.querySelector(".nb-fab-btn")).not.toBeNull();
      const [phoneEdit, phoneRead, phoneBook] = dom.root.querySelectorAll<HTMLButtonElement>('.nb-fab [role="menuitemradio"]');
      expect(phoneEdit?.disabled).toBe(true);
      expect(phoneEdit?.textContent).toContain(error);
      expect(phoneRead?.getAttribute("aria-checked")).toBe("true");
      expect(phoneBook?.disabled).toBe(false);
      expect(dom.root.querySelector(".nb-pill-tools-room")).toBeNull();
      expect(dom.document.body.textContent).not.toContain("Part of this page could not load");
      const retry = notice!.querySelector("button")!;
      expect(retry.textContent).toBe("Retry");
      retry.click();
      retry.click();
      expect(load).toHaveBeenCalledTimes(2);
      expect(retry.getAttribute("aria-busy")).toBe("true");
      expect(read?.getAttribute("aria-current")).toBe("page");
      expect(head?.isConnected).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(retry.isConnected).toBe(true);
      expect(retry.getAttribute("aria-busy")).not.toBe("true");
    } finally {
      dispose?.();
      load.mockRestore();
      if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
      dom.cleanup();
    }
  });
