import { describe, expect, spyOn, test } from "bun:test";
import { completionStatus } from "@codemirror/autocomplete";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import type { InferResponseType } from "hono/client";
import { createSignal } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import * as Y from "yjs";
import type { apiClient } from "@/api/client";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { chooseCell } from "../../../../../../../../../packages/ui/test/table-field";
import { EDITOR_ADD_TAG_EVENT, EDITOR_INSERT_ATTACHMENT_EVENT } from "../detail/events";
import { TASK_TOGGLE_EVENT } from "../head/head-events";
import type { NoteEditorProps } from "./NoteEditor";
import { NOTE_EDITOR_MAX_LENGTH } from "./table-structure";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const { default: NoteEditor } = await import("./NoteEditor");
    const { LocaleProvider } = await import("@k2b/ui");
    const { yjs } = await import("../../../lib/yjs");
    const offline = await import("../../../lib/yjs/offline");
    const { noteHeadOf } = await import("../head/note-head.fixture");
    return { NoteEditor, LocaleProvider, yjs, offline, noteHeadOf };
  } finally {
    dom.cleanup();
  }
};
const loaded = isServer ? undefined : await load();

type Api = typeof apiClient;
type Tags = InferResponseType<Api[":id"]["tags"]["$get"], 200>;
type Attachments = InferResponseType<Api[":id"]["attachments"]["$get"], 200>;
type PageTemplates = InferResponseType<Api[":id"]["page-templates"]["$get"], 200>;
type Annotations = InferResponseType<Api["notes"][":noteId"]["annotations"]["$get"], 200>;
type VersionBefore = InferResponseType<Api[":id"]["notes"][":noteId"]["version-before"]["$get"], 200>;
type Preview = InferResponseType<Api[":id"]["notes"][":noteId"]["block-preview"]["$post"], 200>;
/** The notebook API as the editor and its details read it for an empty notebook; each body has its route's response type. */
type Answer = [RegExp, () => Response | Promise<Response>];
const routes = (markdown: string): Answer[] => [
  [/\/api\/notebooks\/Book01\/tags$/, () => Response.json([] satisfies Tags)],
  [/\/api\/notebooks\/Book01\/attachments$/, () => Response.json([] satisfies Attachments)],
  [/\/api\/notebooks\/Book01\/page-templates$/, () => Response.json([] satisfies PageTemplates)],
  [
    /\/api\/notebooks\/notes\/Note01\/annotations$/,
    () =>
      Response.json({
        text: markdown,
        contentHash: "hash0",
        cursor: null,
        restoreRevision: "0",
        items: [],
        nextCursor: null,
      } satisfies Annotations),
  ],
  [/\/api\/notebooks\/Book01\/notes\/Note01\/version-before$/, () => Response.json({ version: null } satisfies VersionBefore)],
];

const mount = async (markdown: string, preview?: Preview, more: Answer[] = [], props: Partial<NoteEditorProps> = {}, before = () => {}) => {
  const dom = createDomTestHarness();
  delegateEvents(["click", "mousedown"], dom.document);
  const previousBindings = new Map<string, PropertyDescriptor | undefined>();
  // NodeFilter: the pill's v2 hint reads its text with a tree walker; the harness binds browser globals one by one.
  for (const name of ["sessionStorage", "HTMLAnchorElement", "PopStateEvent", "Window", "NodeFilter"] as const) {
    previousBindings.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  }
  const href = "/app/notebooks/Book01/notes/Note01?mode=write";
  window.history.replaceState({}, "", href);
  const { NoteEditor, LocaleProvider, yjs, noteHeadOf } = loaded!;
  // The editor and its sources reach the notebook API through fetch: each answer has its route's response type, and a
  // request outside the table or an error the editor only logs (a completion source that throws) fails the test.
  const unexpected: string[] = [];
  const answers = [...routes(markdown), ...more];
  if (preview) answers.push([/\/api\/notebooks\/Book01\/notes\/Note01\/block-preview$/, () => Response.json(preview)]);
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
        const route = answers.find(([path]) => path.test(url.pathname));
        if (route) return route[1]();
        unexpected.push(url.pathname);
        return new Response(null, { status: 404 });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  const logged = spyOn(console, "error");
  // Keep the real editor, collaboration binding, attachment event and ScrollArea handlers;
  // only the network provider is inert. No service is contacted by this fixture.
  let options: Parameters<typeof yjs.createYjsProvider>[0] | undefined;
  const provider = spyOn(yjs, "createYjsProvider").mockImplementation((opts) => {
    options = opts;
    return {
      connect() {},
      reconnectNow() {},
      resume() {
        return "resumed";
      },
      dispose() {},
      hasUnsentChanges: () => false,
      restoreRevision: () => opts.initialRestoreRevision ?? null,
      canStructure: () => false,
      isUndoing: () => false,
      groupUndo: () => () => {},
      canUndo: () => !!opts.undoManager?.undoStack.length,
      canRedo: () => !!opts.undoManager?.redoStack.length,
      undo: async () => {
        opts.undoManager?.undo();
        return null;
      },
      redo: async () => {
        opts.undoManager?.redo();
        return null;
      },
      setInverseHandler: () => {},
      recoveryInput: () => ({
        state: Y.encodeStateAsUpdate(opts.doc),
        text: opts.doc.getText("codemirror").toString(),
        pending: [],
        baseCursor: null,
      }),
      beginAction: () => {
        throw new Error("Structure is unavailable in this fixture");
      },
    };
  });
  const device = spyOn(loaded!.offline, "openNotebookDocument").mockImplementation(async (options) => {
    options.doc.transact(() => options.doc.getText("codemirror").insert(0, markdown), "remote");
    const provider = loaded!.yjs.createYjsProvider({ ...options, initialRestoreRevision: "0" });
    return {
      provider,
      recovery: false,
      pending: false,
      refresh: async () => {},
      retry: async () => {},
      discard: async () => {},
      flush: async () => true,
      dispose: () => provider.dispose(),
    };
  });
  before();
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <NoteEditor
          noteId="Note01"
          noteTitle="Note"
          notebookId="Book01"
          noteLockedAt={null}
          historyIncomplete={false}
          notebookName="Book"
          appUrl="http://localhost"
          userId="User01"
          displayName="Reader"
          canWrite
          initialContent={markdown}
          initialRichMode="rich"
          initialHref={href}
          initialDetail={{
            noteId: "Note01",
            noteTitle: "Note",
            contentMd: null,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            lockedAt: null,
            historyIncomplete: false,
            isLocked: false,
            tags: [],
            head: noteHeadOf(markdown, { noteId: "Note01" }),
            namedBlocks: [],
          }}
          {...props}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  await Promise.resolve();
  const view = EditorView.findFromDOM(dom.root.querySelector<HTMLElement>(".cm-editor")!)!;
  const surface = view.dom.closest<HTMLElement>(".k2b-scroll-area")!;
  return {
    dom,
    view,
    surface,
    provider: () => options!,
    async [Symbol.asyncDispose]() {
      dispose();
      // Focus-out cleanup queues a measurement in the shared editor. Let it run
      // before removing this document, just as when the real page stays mounted.
      await Promise.resolve();
      device.mockRestore();
      provider.mockRestore();
      network.mockRestore();
      const errors = logged.mock.calls;
      logged.mockRestore();
      for (const [name, previous] of previousBindings) {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else Reflect.deleteProperty(globalThis, name);
      }
      dom.cleanup();
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    },
  };
};

describe("Notebook attachment and recovery surface integration", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("native destinations stay native while a note link can still open its heading in this editor", async () => {
    await using app = await mount("# Notes", {
      markdown: "# Notes",
      blocks: [],
      headings: [{ id: "heading-notes", line: 1 }],
      diagnostics: [],
    });
    const anchor = document.createElement("a");
    anchor.href = "/app/notebooks/Book01/notes/Note01#heading-notes";
    app.dom.root.append(anchor);
    // Let the editor see the real click and stop the native action afterwards so the test stays on this page.
    const taken = () => {
      let handled = false;
      window.addEventListener(
        "click",
        (event) => {
          handled = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      anchor.click();
      return handled;
    };
    anchor.setAttribute("data-nav-document", "");
    expect(taken()).toBe(false);
    anchor.removeAttribute("data-nav-document");
    document.head.insertAdjacentHTML("beforeend", '<base target="_blank">');
    expect(taken()).toBe(false);
    anchor.target = "_SELF";
    anchor.href = "note://Note01#notes";
    expect(taken()).toBe(true);
    await Promise.resolve();
    expect(location.hash).toBe("#heading-notes");
  });

  test.each(["| Item | Cost |\n| --- | ---: |\n| Paper | 4 |", "Item | Cost\n--- | ---:\nPaper | 4"])(
    "the actual attachment event inserts after the table without changing its source (%s)",
    async (table) => {
      await using app = await mount(`Intro\n\n${table}\n\nFollowing prose.`);
      app.view.dispatch({ selection: { anchor: app.view.state.doc.toString().indexOf("Paper") } });
      window.dispatchEvent(
        new CustomEvent(EDITOR_INSERT_ATTACHMENT_EVENT, { detail: { id: "File01", kind: "file", filename: "invoice.pdf" } }),
      );
      expect(app.view.state.doc.toString()).toBe(`Intro\n\n${table}\n\n[invoice.pdf](attach://File01)\n\nFollowing prose.`);
    },
  );

  test.each([
    ["a text", "Intro\n\nEnd of note", "Intro\n\nEnd of note\n\n#"],
    ["a line of tags keeps its line", "Intro\n\n#ware #rampe/nord", "Intro\n\n#ware #rampe/nord #"],
    ["a line of tags before blank lines", "Intro\n\n#ware\n\n", "Intro\n\n#ware #\n\n"],
    ["a heading is no line of tags", "# Ware", "# Ware\n\n#"],
    ["an empty note", "", "#"],
    ["a bare # is taken up again", "Intro\n\n#", "Intro\n\n#"],
  ])("a tag from the details starts at the note's end with its list open: %s", async (_, markdown, expected) => {
    await using app = await mount(markdown);
    app.view.dispatch({ selection: { anchor: 0 } });
    window.dispatchEvent(new CustomEvent(EDITOR_ADD_TAG_EVENT));
    expect(app.view.state.doc.toString()).toBe(expected);
    expect(app.view.state.selection.main.head).toBe(expected.trimEnd().length);
    expect(app.view.hasFocus).toBe(true);
    await Promise.resolve();
    expect(completionStatus(app.view.state)).not.toBeNull();
  });

  test("the details' tags follow the note's text: a tag typed after \"+ Tag\", and its undo", async () => {
    await using app = await mount("Intro\n\n#ware");
    const { default: NoteDetails } = await import("../detail/NoteDetails");
    const { LocaleProvider } = loaded!;
    const panel = document.body.appendChild(document.createElement("div"));
    const dispose = render(
      () => (
        <LocaleProvider locale="de">
          <NoteDetails
            mode="edit"
            initiallyOpen
            attachments={[]}
            tags={["ware"]}
            namedBlocks={[]}
            notebookId="Book01"
            noteId="Note01"
            noteTitle="Note"
            contentMd={"Intro\n\n#ware"}
            lockedAt={null}
            historyIncomplete={false}
            isLocked={false}
            canWrite
            currentUserId="User01"
            dateConfig={{ locale: "de", timeZone: "UTC" }}
          />
        </LocaleProvider>
      ),
      panel,
    );
    const chips = () => [...panel.querySelectorAll(".nb-chip")].map((chip) => chip.textContent?.trim());
    const until = async (expected: string[]) => {
      while (chips().join() !== expected.join()) await Bun.sleep(10);
    };
    try {
      expect(chips()).toEqual(["ware", "+ Tag"]);
      [...panel.querySelectorAll<HTMLButtonElement>(".nb-chip")].at(-1)!.click();
      const end = app.view.state.selection.main.head;
      app.view.dispatch({ changes: { from: end, insert: "rampe" }, userEvent: "input.type" });
      expect(app.view.state.doc.toString()).toBe("Intro\n\n#ware #rampe");
      await until(["ware", "rampe", "+ Tag"]);
      app.provider().undoManager!.undo();
      await until(["ware", "+ Tag"]);
    } finally {
      dispose();
      panel.remove();
    }
  });

  test("what stands under the title follows the page while the note is written, keeps its buttons and never touches the text", async () => {
    const { headState, noteHeadHtml } = await import("../head/note-head");
    const { noteHeadOf } = loaded!;
    const html = (by: string, at: string) =>
      noteHeadHtml(
        headState(
          noteHeadOf("# Plan\n\n- [ ] Pack", {
            noteAuthors: { createdBy: null, lastEditedBy: { kind: "user", id: by, displayName: by, avatarHash: null } },
            updatedAt: at,
          }),
        ),
        { now: "2026-01-01T10:00:00Z", timeZone: "UTC", locale: "en" },
      );
    const [head, setHead] = createSignal(html("Ada Renz", "2026-01-01T09:00:00Z"));
    await using app = await mount("# Plan\n\nText", undefined, [], { noteHead: (noteId) => (noteId === "Note01" ? head() : null) });
    const part = () => app.view.contentDOM.querySelector<HTMLButtonElement>('[data-nb-part="change"]');
    const button = part()!;
    expect(button.lastElementChild?.textContent).toBe("Ada Renz · last changed Jan 1, 09:00");
    app.view.dispatch({ changes: { from: app.view.state.doc.length, insert: " more" }, userEvent: "input.type" });
    setHead(html("Ben Roth", "2026-01-01T10:04:00Z"));
    await Promise.resolve();
    expect(part()).toBe(button);
    expect(button.lastElementChild?.textContent).toBe("Ben Roth · last changed Jan 1, 10:04");
    expect(app.view.contentDOM.querySelectorAll(".nb-head")).toHaveLength(1);
    expect(app.view.state.doc.toString()).toBe("# Plan\n\nText more");
  });

  test("a task checked in the panel changes the text while someone types in its line, and one undo takes it back", async () => {
    await using app = await mount("# Plan\n\n- [ ] Pack\n- [ ] Load");
    const toggle = (index: number) => {
      const event = new CustomEvent(TASK_TOGGLE_EVENT, { cancelable: true, detail: { index } });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const text = () => app.view.state.doc.toString();
    // The panel knows the tasks as they were sent last; the line grew since.
    app.view.dispatch({ changes: { from: text().indexOf("- [ ] Load"), insert: "Later\n" }, userEvent: "input.type" });
    app.view.dispatch({ changes: { from: text().length, insert: " the van" }, userEvent: "input.type" });
    expect(toggle(1)).toBe(true);
    expect(text()).toBe("# Plan\n\n- [ ] Pack\nLater\n- [x] Load the van");
    app.provider().undoManager!.undo();
    expect(text()).toBe("# Plan\n\n- [ ] Pack\nLater\n- [ ] Load the van");
    expect(toggle(0)).toBe(true);
    expect(text()).toContain("- [x] Pack");
  });

  test("another note loads under the page's progress line; the open note keeps its text without a message over it", async () => {
    const answer = Promise.withResolvers<Response>();
    await using app = await mount("# Notes", undefined, [[/\/api\/notebooks\/Book01\/route-state$/, () => answer.promise]]);
    const pending = () => document.documentElement.hasAttribute("data-nav-pending");
    const anchor = document.createElement("a");
    anchor.href = "/app/notebooks/Book01/notes/Note02";
    app.dom.root.append(anchor);
    expect(pending()).toBe(false);
    anchor.click();
    while (!pending()) await Bun.sleep(5);
    // longer than the wait after which a message once covered the note
    await Bun.sleep(200);
    expect(app.dom.root.querySelector('[aria-busy="true"], .ti-loader-2')).toBeNull();
    expect(app.view.state.doc.toString()).toBe("# Notes");
    answer.resolve(new Response(null, { status: 503 }));
    while (pending()) await Bun.sleep(5);
    expect(app.dom.root.textContent).toContain("Could not open the note");
  });

  test("a new note selects its title, also after the page swap moved the focus, but not while somebody writes elsewhere", async () => {
    const open = async (tag: "h1" | "main" | "input", newNote: boolean) => {
      let before: HTMLElement | undefined;
      const app = await mount("# Meeting\n\nText", undefined, [], {}, () => {
        if (newNote) sessionStorage.setItem("notebooks.selectInitialTitle", "Note01");
        before = document.body.appendChild(document.createElement(tag));
        before.tabIndex = tag === "input" ? 0 : -1;
        if (tag === "main") before.dataset.navRoot = "";
        before.focus();
      });
      await Bun.sleep(20);
      const { from, to } = app.view.state.selection.main;
      const result = { selected: app.view.state.sliceDoc(from, to), stays: document.activeElement === before };
      before?.remove();
      await app[Symbol.asyncDispose]();
      return result;
    };
    expect(await open("h1", true)).toEqual({ selected: "Meeting", stays: false });
    expect(await open("main", true)).toEqual({ selected: "Meeting", stays: false });
    expect(await open("h1", false)).toEqual({ selected: "", stays: true });
    expect(await open("input", true)).toEqual({ selected: "", stays: true });
  });

  test("the attachment picker remains available while a table cell has focus", async () => {
    await using app = await mount("| Item | Cost |\n| --- | ---: |\n| Paper | 4 |");
    const cell = app.view.contentDOM.querySelector<HTMLElement>(".k2b-ste-cell");
    if (!cell) throw new Error("Missing editable cell");
    chooseCell(cell);
    await Promise.resolve();
    const insert = document.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!;
    insert.click();
    await app.dom.settlePopupTimers();
    const menu = document.getElementById(insert.getAttribute("aria-controls")!);
    const item = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []).find((entry) =>
      entry.textContent?.includes("Attach file or image"),
    );
    expect(item).toBeDefined();
    expect(item?.matches(":disabled, [aria-disabled=true]")).toBe(false);
    insert.click();
    await app.dom.settlePopupTimers();
  });

  test("a deleted passage that undo brings back takes the comment being written for it back", async () => {
    await using app = await mount("Before the passage after it.");
    // the live note is open, so every change below reaches the shared text at once
    await Bun.sleep(20);
    const marked = () => app.view.dom.querySelector(".cm-annotation-draft")?.textContent;
    app.view.dispatch({ selection: { anchor: 11, head: 18 } });
    const shortcut = new KeyboardEvent("keydown", { key: "m", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    expect(runScopeHandlers(app.view, shortcut, "editor")).toBe(true);
    expect(marked()).toBe("passage");
    app.view.dispatch({ changes: { from: 0, to: app.view.state.doc.length, insert: "Rest" } });
    await Promise.resolve();
    expect(marked()).toBeUndefined();
    // Elsewhere the same words are another passage; between its old neighbours they are this one again.
    app.view.dispatch({ changes: { from: 4, insert: " of a passage" } });
    await Promise.resolve();
    expect(marked()).toBeUndefined();
    app.view.dispatch({ changes: { from: 0, to: app.view.state.doc.length, insert: "Now before the passage after it." } });
    await Promise.resolve();
    expect(marked()).toBeUndefined();
    app.view.dispatch({ changes: { from: 0, to: app.view.state.doc.length, insert: "Before the passage after it." } });
    await Promise.resolve();
    expect(marked()).toBe("passage");
  });

  test("the actual blank surface handler leaves preserved input selectable and recovery controls operable", async () => {
    await using app = await mount("Beginning\n\nEnd of note");
    app.view.dispatch({ selection: { anchor: 2 } });
    app.view.focus();
    const interrupted = `Interrupted input ${"x".repeat(NOTE_EDITOR_MAX_LENGTH)}`;
    app.view.dispatch({ changes: { from: 2, insert: interrupted }, userEvent: "input.type" });
    await Promise.resolve();
    const recovery = app.surface.querySelector<HTMLTextAreaElement>(".k2b-ste-recovery");
    if (!recovery) throw new Error("Missing preserved input");
    expect(recovery.value).toBe(interrupted);
    expect(app.view.state.doc.toString()).toBe("Beginning\n\nEnd of note");
    expect(recovery.closest(".cm-editor")).toBeNull();
    recovery.focus();
    recovery.setSelectionRange(0, 17);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    recovery.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(recovery);
    expect(recovery.value.slice(recovery.selectionStart, recovery.selectionEnd)).toBe("Interrupted input");
    expect(app.view.state.selection.main.head).toBe(2);

    const discard = Array.from(app.surface.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.textContent?.includes("Discard"),
    );
    if (!discard) throw new Error("Missing discard control");
    const controlPress = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    discard.dispatchEvent(controlPress);
    expect(controlPress.defaultPrevented).toBe(false);
    expect(app.view.state.selection.main.head).toBe(2);
    discard.click();
    expect(app.surface.querySelector(".k2b-ste-recovery")).toBeNull();

    const blankPress = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    app.surface.dispatchEvent(blankPress);
    expect(blankPress.defaultPrevented).toBe(true);
    expect(app.view.hasFocus).toBe(true);
    expect(app.view.state.selection.main.head).toBe(app.view.state.doc.length);
  });
});
