import { describe, expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";

const until = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 50 && !predicate(); attempt++) await Bun.sleep(10);
  expect(predicate()).toBe(true);
};

describe("duplicate a note", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const setup = async (trees = 0) => {
    const dom = createDomTestHarness();
    const { prompts, toast, LocaleProvider } = await import("@k2b/ui");
    const navigation = await import("../../../lib/soft-navigation");
    const { useNoteActions } = await import("../sidebar/NoteTree");
    const { useDuplicateNote } = await import("./duplicate-note");
    const form = spyOn(prompts, "form").mockResolvedValue({ targetNotebookId: "target" });
    const error = spyOn(prompts, "error").mockResolvedValue(undefined);
    const toastError = spyOn(toast, "error").mockImplementation(() => ({ dismiss() {}, update() {} }));
    const navigate = spyOn(navigation, "navigateToNotebookNote").mockResolvedValue(undefined);
    const originalFetch = globalThis.fetch;
    const copies: { path: string; body: unknown }[] = [];
    let failList = false;
    let failCopy = false;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.includes("/copy")) {
          copies.push({ path, body: JSON.parse(String(init?.body)) });
          return failCopy ? Response.json({}, { status: 403 }) : Response.json({ id: "copied", notebookId: "target" });
        }
        if (failList) return Response.json({ message: "Cannot load notebooks" }, { status: 503 });
        return Response.json({
          data: [
            { id: "book01", name: "Source", icon: null },
            { id: "target", name: "Target", icon: "ti-book" },
          ],
          pagination: { has_next: false },
        });
      },
      { preconnect: originalFetch.preconnect },
    );
    const treeActions: ReturnType<typeof useNoteActions>[] = [];
    let standalone!: ReturnType<typeof useDuplicateNote>;
    function Harness() {
      for (let index = 0; index < trees; index++) treeActions.push(useNoteActions("book01"));
      standalone = useDuplicateNote("book01");
      return null;
    }
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Harness, {});
          },
        }),
      dom.root,
    );
    return {
      dom,
      copies,
      form,
      error,
      toastError,
      navigate,
      treeActions,
      standalone,
      dispose,
      failList: () => {
        failList = true;
      },
      failCopy: () => {
        failCopy = true;
      },
      cleanup() {
        dispose();
        globalThis.fetch = originalFetch;
        form.mockRestore();
        error.mockRestore();
        toastError.mockRestore();
        navigate.mockRestore();
        dom.cleanup();
      },
    };
  };
  for (const trees of [0, 2]) {
    test(`a note copies once with ${trees} mounted trees and navigates to the result`, async () => {
      const view = await setup(trees);
      try {
        void view.standalone.duplicate("note01");
        await until(() => view.navigate.mock.calls.length === 1);
        expect(view.form).toHaveBeenCalledTimes(1);
        expect(view.form.mock.calls[0]?.[0]).toMatchObject({
          title: "Notiz duplizieren",
          fields: {
            targetNotebookId: {
              default: "book01",
              options: [
                { id: "book01", label: "Source", icon: "ti ti-notebook" },
                { id: "target", label: "Target", icon: "ti ti-book" },
              ],
            },
          },
        });
        expect(view.copies).toEqual([
          { path: expect.stringContaining("/api/notebooks/book01/notes/note01/copy"), body: { targetNotebookId: "target" } },
        ]);
        expect(view.navigate).toHaveBeenCalledWith("/app/notebooks/target/notes/copied");
      } finally {
        view.cleanup();
      }
    });
  }
  test("the tree uses the same prompt and copy flow", async () => {
    const view = await setup(1);
    try {
      await view.treeActions[0]!.handleCopy({
        id: "tree01",
        title: "Tree note",
        parentId: null,
        lockedAt: null,
        position: 0,
        hasChildren: false,
        createdAt: "2026-10-13T19:30:00.000Z",
        updatedAt: "2026-10-16T19:18:00.000Z",
      });
      await until(() => view.navigate.mock.calls.length === 1);
      expect(view.form).toHaveBeenCalledTimes(1);
      expect(view.copies[0]?.path).toContain("/notes/tree01/copy");
    } finally {
      view.cleanup();
    }
  });
  test("cancel and notebook-loading failures do not copy", async () => {
    const view = await setup();
    try {
      view.form.mockResolvedValueOnce(null);
      await view.standalone.duplicate("note01");
      expect(view.copies).toHaveLength(0);
      view.failList();
      await view.standalone.duplicate("note01");
      expect(view.error).toHaveBeenCalledWith("Cannot load notebooks");
      expect(view.form).toHaveBeenCalledTimes(1);
      expect(view.copies).toHaveLength(0);
      expect(view.navigate).not.toHaveBeenCalled();
    } finally {
      view.cleanup();
    }
  });
  test("a failed copy reports the error without navigating", async () => {
    const view = await setup();
    try {
      view.failCopy();
      void view.standalone.duplicate("note01");
      await until(() => view.toastError.mock.calls.length === 1);
      expect(view.toastError).toHaveBeenCalledWith("Die Notiz konnte nicht dupliziert werden");
      expect(view.navigate).not.toHaveBeenCalled();
    } finally {
      view.cleanup();
    }
  });
});
