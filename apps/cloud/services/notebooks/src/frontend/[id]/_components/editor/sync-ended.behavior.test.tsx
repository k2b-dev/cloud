import { describe, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { createCodeMirror } from "solid-codemirror";
import { createRoot, Show } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import * as Y from "yjs";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { chooseCell, tableField } from "../../../../../../../../../packages/ui/test/table-field";
import type { YjsProviderOptions } from "../../../lib/yjs";
import type { YjsProviderError } from "../../../lib/yjs/provider";
import { notebookWorkspaceMessages } from "../../messages";
import {
  ACTIVE_HEADING_EVENT,
  JUMP_TO_PARTICIPANT_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  type PresenceLocationsEventDetail,
  SIDEBAR_FILTER_CHANGED_EVENT,
  SYNC_STATE_EVENT,
  SYNC_STATE_REQUEST_EVENT,
  type SyncStateEventDetail,
} from "../detail/events";

const refreshCurrentPath = mock(async () => "refreshed" as const);
/** The shown note as the server answers for it now: 404 once it is in the trash. */
const noteGet = mock(async () => Response.json({}));
const noteDelete = mock(async (): Promise<Response> => Response.json({ message: "deleted", notes: 1 }));
const load = async () => {
  const dom = createDomTestHarness();
  try {
    const nav = await import("@k2b/ssr/nav");
    mock.module("@k2b/ssr/nav", () => ({ ...nav, refreshCurrentPath }));
    const sync = await import("./sync-ended");
    const { formattingKeymap } = await import("./EditorToolbar");
    const { markdownExtension } = await import("@k2b/editor/markdown");
    mock.module("@/api/client", () => ({
      apiClient: {
        ":id": {
          "route-state": { $get: routeGet },
          // The next note asks for its document ahead; the providers of these tests need none.
          notes: {
            ":noteId": {
              $get: noteGet,
              $delete: noteDelete,
              "table-action": { $post: tablePost },
              document: { $get: async () => new Response(null, { status: 503 }) },
            },
          },
        },
        notes: {
          ":noteId": {
            annotations: {
              $get: async ({ param }: { param: { noteId: string } }) =>
                Response.json({
                  text: savedTexts.get(param.noteId) ?? annotationText,
                  contentHash: "fixture-hash",
                  cursor: null,
                  restoreRevision: "0",
                  items: [],
                  nextCursor: null,
                }),
            },
          },
        },
      },
    }));
    const { default: NoteEditor } = await import("./NoteEditor");
    const { yjs } = await import("../../../lib/yjs");
    const offline = await import("../../../lib/yjs/offline");
    const softNavigation = await import("../../../lib/soft-navigation");
    const ui = await import("@k2b/ui");
    const { tableHost, runMenuAction } = await import("@k2b/ui/text-editor");
    const { clipboard } = await import("@k2b/stdlib/browser");
    const { noteHeadOf } = await import("../head/note-head.fixture");
    const { useTrashedNotes } = await import("../sidebar/trashed-notes");
    return {
      useTrashedNotes,
      noteHeadOf,
      ...sync,
      ...ui,
      ...softNavigation,
      NoteEditor,
      yjs,
      offline,
      clipboard,
      formattingKeymap,
      markdownExtension,
      tableHost,
      runMenuAction,
    };
  } finally {
    dom.cleanup();
  }
};
const detail = (id: string) => ({
  noteId: id,
  noteTitle: id,
  contentMd: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  lockedAt: null,
  historyIncomplete: false,
  isLocked: false,
  head: loaded!.noteHeadOf("", { noteId: id }),
});
/** The saved text the route state answers for each note; tests set it to model a save by someone else. */
const savedTexts = new Map<string, string>();
const routeGet = mock(async ({ query: { href } }: { query: { href: string } }) => {
  const id = new URL(href, "http://localhost").pathname.split("/").at(-1)!;
  return Response.json({
    kind: "ok",
    state: {
      href,
      note: { id, title: id, lockedAt: null, historyIncomplete: false, contentMd: savedTexts.get(id) ?? null },
      detail: detail(id),
      firstView: { early: null, annotations: null },
    },
  });
});
const tablePost = mock(async () => Response.json({ changed: false }));
const loaded = isServer ? undefined : await load();
const markdown = "# Keep me\n\nUnsaved **words**.";
let annotationText = markdown;
const tableMarkdown = `${markdown}\n\n| Item | Cost |\n| --- | ---: |\n| Paper | 4 |\n| Ink | 2 |\n`;
const notePath = "/app/notebooks/Book01/Note01?mode=write";
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

/** Lets timers run until the condition holds or the deadline passes. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const waitFor = async (condition: () => boolean, timeoutMs: number) => {
  for (const deadline = performance.now() + timeoutMs; !condition() && performance.now() < deadline; ) await nextTask();
};

const mount = ({
  pending: initialPending = true,
  locale = "en",
  lastSavedAt = null,
}: {
  pending?: boolean;
  locale?: string;
  lastSavedAt?: string | null;
} = {}) => {
  let pending = initialPending;
  const dom = createDomTestHarness();
  delegateEvents(["click"], dom.document);
  const { createSyncEnded, SyncEndedBar, LocaleProvider, clipboard, prompts, toast, formattingKeymap, markdownExtension } = loaded!;
  const resume = mock(() => {});
  const opened = spyOn(window, "open").mockReturnValue(null);
  const copied = spyOn(clipboard, "copy").mockResolvedValue(undefined);
  const confirmed = spyOn(prompts, "confirm").mockResolvedValue(false);
  const success = spyOn(toast, "success").mockImplementation(() => ({ dismiss: () => {}, update: () => {} }));
  const failure = spyOn(toast, "error").mockImplementation(() => ({ dismiss: () => {}, update: () => {} }));
  refreshCurrentPath.mockClear();
  let sync!: ReturnType<typeof createSyncEnded>;
  let mirror!: ReturnType<typeof createCodeMirror>;
  const dispose = render(() => {
    sync = createSyncEnded({
      messages: () => notebookWorkspaceMessages.resolve([locale]).t,
      hasUnsentChanges: () => pending,
      resume,
      focusEditor: () => mirror.editorView()?.focus(),
    });
    mirror = createCodeMirror({ value: markdown });
    mirror.createExtension(markdownExtension());
    mirror.createExtension(sync.extension);
    mirror.createExtension(() => (sync.ended() ? [] : formattingKeymap({ notebookId: "Book01" })));
    return (
      <LocaleProvider locale={locale}>
        <div ref={mirror.ref} />
        <Show when={sync.ended()}>
          {(ended) => (
            <SyncEndedBar
              sync={sync}
              ended={ended()}
              markdown={() => mirror.editorView()!.state.doc.toString()}
              noteHref={() => notePath}
              lastSavedAt={lastSavedAt}
              dateConfig={{ locale, timeZone: "UTC" }}
            />
          )}
        </Show>
      </LocaleProvider>
    );
  }, dom.root);
  const button = (label: string) => {
    const found = Array.from(dom.root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
    );
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  };
  return {
    dom,
    sync,
    mirror,
    resume,
    opened,
    copied,
    confirmed,
    success,
    failure,
    button,
    bar: () => dom.root.querySelector<HTMLElement>("[data-sync-ended]")!,
    end: (code: YjsProviderError["code"]) => sync.end({ code, message: "server reason" }),
    setPending: (value: boolean) => {
      pending = value;
      sync.refresh();
    },
    [Symbol.dispose]: () => {
      const resumed = resume.mock.calls.length;
      dispose();
      window.dispatchEvent(new Event("focus"));
      expect(resume).toHaveBeenCalledTimes(resumed);
      for (const spy of [opened, copied, confirmed, success, failure]) spy.mockRestore();
      dom.cleanup();
    },
  };
};

const editorHref = "/app/notebooks/Book01/notes/Note01?mode=write#heading-keep-me";
const otherHref = "/app/notebooks/Book01/notes/Other1?mode=write";
const beforeUnloadPrevented = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const mountNoteEditor = async ({
  pending: initialPending = true,
  readOnly = false,
  recoveryText,
  initialContent = markdown,
  initialRichMode = "source",
  documentUnavailable = false,
  documentRetryGate,
  deviceCopy = false,
}: {
  pending?: boolean;
  readOnly?: boolean;
  recoveryText?: string;
  initialContent?: string;
  initialRichMode?: "rich" | "source";
  documentUnavailable?: boolean;
  documentRetryGate?: Promise<void>;
  /** Pending device text from an earlier session that the live note no longer accepts. */
  deviceCopy?: boolean;
} = {}) => {
  let pending = initialPending;
  annotationText = initialContent;
  const dom = createDomTestHarness();
  delegateEvents(["click"], dom.document);
  const previousBindings = new Map<string, PropertyDescriptor | undefined>();
  // NodeFilter: the pill's v2 hint reads its text with a tree walker; the harness binds browser globals one by one.
  for (const name of ["sessionStorage", "HTMLAnchorElement", "PopStateEvent", "Window", "NodeFilter"] as const) {
    previousBindings.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  }
  window.history.replaceState({ shown: true }, "", editorHref);
  const { NoteEditor, LocaleProvider, yjs, prompts } = loaded!;
  const providers: Array<{
    opts: YjsProviderOptions;
    dispose: ReturnType<typeof mock>;
    reconnectNow: ReturnType<typeof mock>;
    connect: ReturnType<typeof mock>;
    undo: ReturnType<typeof mock>;
    beginAction: ReturnType<typeof mock>;
    replay: (text?: string) => void;
  }> = [];
  const provider = spyOn(yjs, "createYjsProvider").mockImplementation((opts) => {
    let ready = false;
    const dispose = mock(() => {});
    const reconnectNow = mock(() => {});
    const connect = mock(() => {});
    const undo = mock(async () => {
      opts.undoManager?.undo();
      return null;
    });
    const beginAction = mock(() => {
      if (!ready) throw new Error("The editor must finish synchronizing before changing the table structure");
      return { applied: Promise.resolve(), cancel: () => {} };
    });
    const originalReady = opts.onReady;
    opts.onReady = () => {
      ready = true;
      originalReady?.();
    };
    const replay = (text = initialContent) => {
      opts.onConnectionChange?.(true);
      const shared = opts.doc.getText("codemirror");
      const prefix = text.endsWith(initialContent) ? text.slice(0, text.length - initialContent.length) : "";
      if (prefix) opts.doc.transact(() => shared.insert(0, prefix), "remote");
      ready = true;
      opts.onReady?.();
    };
    providers.push({ opts, dispose, reconnectNow, connect, undo, beginAction, replay });
    return {
      reconnectNow,
      connect,
      resume: () => "resumed",
      dispose,
      hasUnsentChanges: () => pending || (!ready && !!opts.undoManager?.undoStack.length),
      restoreRevision: () => (ready ? "0" : (opts.initialRestoreRevision ?? null)),
      canStructure: () => ready && !pending,
      isUndoing: () => false,
      groupUndo: () => () => {},
      canUndo: () => !!opts.undoManager?.undoStack.length,
      canRedo: () => !!opts.undoManager?.redoStack.length,
      undo,
      redo: async () => {
        opts.undoManager?.redo();
        return null;
      },
      setInverseHandler: () => {},
      recoveryInput: () => ({
        state: Y.encodeStateAsUpdate(opts.doc),
        text: recoveryText ?? opts.doc.getText("codemirror").toString(),
        pending: [],
        baseCursor: null,
      }),
      beginAction,
    };
  });
  const confirmed = spyOn(prompts, "confirm").mockResolvedValue(false);
  routeGet.mockClear();
  refreshCurrentPath.mockClear();
  tablePost.mockClear();
  const device = spyOn(loaded!.offline, "openNotebookDocument").mockImplementation(async (options) => {
    if (options.memoryOnly) await documentRetryGate;
    if (documentUnavailable) throw new loaded!.offline.NotebookAuthorizationError(0);
    options.doc.transact(() => options.doc.getText("codemirror").insert(0, options.noteId === "Note01" ? initialContent : ""), "remote");
    const provider = loaded!.yjs.createYjsProvider({ ...options, initialRestoreRevision: "0" });
    if (deviceCopy) options.onDeviceState?.({ pending: true, saved: true, failed: false, recovery: true });
    return {
      provider,
      recovery: deviceCopy,
      pending: false,
      refresh: async () => {
        const response = await routeGet({ query: { href: window.location.pathname + window.location.search } });
        if (!response.ok) throw new Error("Saved note unavailable");
        const body = await response.json();
        if (body.kind !== "ok") {
          window.location.reload();
          return;
        }
        const content = body.state.note.contentMd;
        if (content === null) return;
        const text = options.doc.getText("codemirror");
        options.doc.transact(() => {
          text.delete(0, text.length);
          text.insert(0, content);
        }, "remote");
      },
      retry: async () => {},
      discard: async () => {},
      flush: async () => true,
      dispose: () => provider.dispose(),
    };
  });
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <NoteEditor
          noteId="Note01"
          noteTitle="Keep me"
          notebookId="Book01"
          noteLockedAt={null}
          historyIncomplete={false}
          notebookName="Book"
          appUrl="http://localhost"
          userId="User01"
          displayName="Reader"
          dateConfig={{ locale: "en", timeZone: "UTC" }}
          initialContent={initialContent}
          initialRichMode={initialRichMode}
          initialHref={editorHref.split("#")[0]!}
          initialDetail={detail("Note01")}
          readOnly={readOnly}
          canWrite={!readOnly}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  await flush();
  const view = () => EditorView.findFromDOM(dom.root.querySelector<HTMLElement>(".cm-editor")!)!;
  return {
    dom,
    providers,
    confirmed,
    view,
    authorizeDocument: () => {
      documentUnavailable = false;
    },
    setPending: (value: boolean) => {
      pending = value;
      providers.at(-1)?.opts.onUnsentChange?.();
    },
    end: () => providers.at(-1)!.opts.onFatal?.({ code: "NOTE_LOCKED", message: "locked" }),
    [Symbol.dispose]: () => {
      dispose();
      for (const [name, previous] of previousBindings) {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else Reflect.deleteProperty(globalThis, name);
      }
      device.mockRestore();
      provider.mockRestore();
      confirmed.mockRestore();
      dom.cleanup();
    },
  };
};

const tableCell = (editor: Awaited<ReturnType<typeof mountNoteEditor>>, row = 1, column = 0) => {
  const cell = editor.dom.root.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${row}"][data-c="${column}"]`);
  if (!cell) throw new Error(`Missing table cell ${row}, ${column}`);
  return cell;
};

const reasons = [
  ["SESSION_EXPIRED", "Session expired"],
  ["LOGIN_REQUIRED", "Session expired"],
  // the notice above the text gives this reason, not the bar
  ["NOTE_NOT_FOUND", null],
  ["ACCESS_REVOKED", "Access changed"],
  ["ACCESS_DENIED", "Access changed"],
  ["NOTE_LOCKED", "Note locked"],
  ["STORAGE_EXHAUSTED", "Storage is full"],
  ["BACKPRESSURE", "Connection closed"],
] as const;

/** The bar says the save state and then the reason (`reasons` holds it in English), or nothing more when there is none. */
const expectStopped = (bar: Element, state: string, reason: string | null, locale = "en") => {
  const label = bar.querySelector(".k2b-toolbar__label")?.textContent;
  if (reason === null) expect(label).toBe(state);
  else expect(label).toStartWith(`${state}. ${locale === "en" ? reason : ""}`);
};

describe("sync ended editor recovery", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("ending sync while completion waits for the typing pause preserves its state and closes suggestions", async () => {
    using editor = await mountNoteEditor({ pending: false });
    await flush();
    const type = (text: string) => {
      const end = editor.view().state.doc.length;
      editor.view().dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length }, userEvent: "input.type" });
    };
    const settleCompletion = async () => {
      for (let step = 0; step < 3; step++) {
        jest.advanceTimersByTime(100);
        await flush();
      }
    };
    jest.useFakeTimers();
    setSystemTime(new Date("2026-10-01T10:00:00.000Z"));
    try {
      type("\n/");
      await settleCompletion();
      expect(completionStatus(editor.view().state)).toBe("active");
      closeCompletion(editor.view());
      type("\n/");
      expect(completionStatus(editor.view().state)).toBe("pending");
      editor.end();
      await settleCompletion();
      expect(editor.view().state.readOnly).toBe(true);
      expect(completionStatus(editor.view().state)).toBeNull();
      expect(editor.view().state.doc.toString()).toBe(`${markdown}\n/\n/`);
    } finally {
      jest.useRealTimers();
      setSystemTime();
    }
  });

  test("ended sync copies the preserved input from before a conflicting remote merge", async () => {
    const preserved = "| Item | New column |\n| --- | --- |\n| Paper | My offline input |";
    using editor = await mountNoteEditor({ recoveryText: preserved });
    const { opts } = editor.providers[0]!;
    // The initial authorized snapshot is already present.
    opts.onReady?.();
    const copied = spyOn(loaded!.clipboard, "copy").mockResolvedValue(undefined);
    const success = spyOn(loaded!.toast, "success").mockImplementation(() => ({ dismiss() {}, update() {} }));
    try {
      editor.end();
      const copy = Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Copy text");
      expect(copy).toBeDefined();
      copy!.click();
      await flush();
      expect(copied).toHaveBeenCalledWith(preserved);
      expect(editor.view().state.doc.toString()).toBe(markdown);
    } finally {
      copied.mockRestore();
      success.mockRestore();
    }
  });

  test("a device copy shows one red pill with copy, keep and discard, and no second recovery row", async () => {
    using editor = await mountNoteEditor({ deviceCopy: true });
    await flush();
    const pill = editor.dom.root.querySelector('[data-sync-ended] .k2b-toolbar[data-tone="danger"]')!;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain("Changes not saved. Copy on this device");
    const named = (label: string) =>
      Array.from(editor.dom.root.querySelectorAll("button")).filter((button) => button.getAttribute("aria-label") === label);
    // The pill holds every action once; the old row with its second Copy text is gone.
    expect(named("Copy text")).toHaveLength(1);
    expect(named("Keep on this device")).toHaveLength(1);
    expect(named("Discard device changes")).toHaveLength(1);
    expect(named("Reload")).toHaveLength(0);
    expect(editor.dom.root.querySelector("[data-notebook-device-state]")).toBeNull();
    named("Discard device changes")[0]!.click();
    await flush();
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["NOTE_NOT_FOUND", false, "This note is in the trash or was deleted", ["Copy text", "Reload"]],
    ["NOTE_NOT_FOUND", true, "This note is in the trash or was deleted", ["Copy text", "Keep on this device", "Discard device changes"]],
    ["ACCESS_REVOKED", false, "Access changed", ["Copy text", "Reload"]],
    ["BACKPRESSURE", false, "Connection closed", ["Copy text", "Reload"]],
  ] as const)("%s with a device copy %p says why exactly once, and how to go on", async (code, deviceCopy, reason, ways) => {
    using editor = await mountNoteEditor({ deviceCopy, pending: false });
    editor.providers[0]!.opts.onFatal?.({ code, message: "ended" });
    await flush();
    expect(editor.dom.root.textContent!.split(reason)).toHaveLength(2);
    expect(editor.dom.root.querySelectorAll("[data-sync-ended]")).toHaveLength(1);
    const pill = editor.dom.root.querySelector("[data-sync-ended]")!;
    const actions = Array.from(pill.querySelectorAll(".k2b-toolbar__action"), (button) => button.getAttribute("aria-label"));
    expect(actions).toEqual([...ways]);
  });

  test("the red pill announces its message to screen readers at once", async () => {
    using editor = await mountNoteEditor({ pending: false });
    editor.providers[0]!.opts.onReady?.();
    const assertive = () => document.querySelector('[data-k2b-live] [data-politeness="assertive"]')?.textContent ?? "";
    editor.end();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(assertive()).toContain("All changes saved.");
  });

  test("ended sync before the first replay copies the visible edits instead of the empty Yjs document", async () => {
    using editor = await mountNoteEditor({ pending: false });
    editor.view().dispatch({ changes: { from: 0, insert: "My first words. " }, userEvent: "input.type" });
    const edited = `My first words. ${markdown}`;
    const copied = spyOn(loaded!.clipboard, "copy").mockResolvedValue(undefined);
    const success = spyOn(loaded!.toast, "success").mockImplementation(() => ({ dismiss() {}, update() {} }));
    try {
      editor.end();
      const copy = Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Copy text");
      expect(copy).toBeDefined();
      copy!.click();
      await flush();
      expect(copied).toHaveBeenCalledWith(edited);
      expect(editor.view().state.doc.toString()).toBe(edited);
      expect(editor.providers[0]!.opts.doc.getText("codemirror").toString()).toBe(editor.view().state.doc.toString());
      expect(beforeUnloadPrevented()).toBe(true);
    } finally {
      copied.mockRestore();
      success.mockRestore();
    }
  });

  test("reading a note connects nothing; the first keystroke connects and stays on screen as it was typed", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const instance = editor.providers[0]!;
    expect(instance.connect).not.toHaveBeenCalled();
    expect(editor.view().state.doc.toString()).toBe(markdown);
    const end = editor.view().state.doc.length;
    editor.view().dispatch({ changes: { from: end, insert: " More" }, userEvent: "input.type" });
    editor.view().dispatch({ changes: { from: end + 5, insert: "!" }, userEvent: "input.type" });
    expect(instance.connect).toHaveBeenCalledTimes(1);
    expect(editor.view().state.doc.toString()).toBe(`${markdown} More!`);
    // Until the live note arrives, the typed words are unsent: leaving asks first.
    expect(beforeUnloadPrevented()).toBe(true);

    const ytext = instance.opts.doc.getText("codemirror");
    // The replay arrives as remote updates, as the provider applies them.
    // Replay of the same snapshot is idempotent.
    instance.opts.onReady?.();
    expect(ytext.toString()).toBe(`${markdown} More!`);
    // From now on every keystroke goes to Yjs.
    editor.view().dispatch({ changes: { from: 0, insert: "> " }, userEvent: "input.type" });
    expect(ytext.toString()).toBe(`> ${markdown} More!`);
    expect(instance.connect).toHaveBeenCalledTimes(1);
  });

  test.each([tableMarkdown, `${markdown}\n\nItem | Cost\n--- | ---:\nPaper | 4\nInk | 2\n`])(
    "editable table focus connects once without typing; structure waits for replay and preserves source (%s)",
    async (initialContent) => {
      using editor = await mountNoteEditor({ pending: false, initialContent, initialRichMode: "rich" });
      const instance = editor.providers[0]!;
      const { tableHost, runMenuAction } = loaded!;
      const structure = () => editor.view().state.facet(tableHost)!.structure!;
      await flush();
      expect(instance.connect).not.toHaveBeenCalled();
      expect(editor.view().state.doc.toString()).toBe(initialContent);
      expect(structure().available()).toBe(false);

      chooseCell(tableCell(editor));
      await flush();
      expect(instance.connect).toHaveBeenCalledTimes(1);
      expect(beforeUnloadPrevented()).toBe(false);
      expect(editor.view().state.doc.toString()).toBe(initialContent);
      expect(instance.opts.doc.getText("codemirror").toString()).toBe(initialContent);
      expect(structure().available()).toBe(false);
      // The same action path as the menu cannot send anything before replay.
      runMenuAction(editor.view(), tableCell(editor).closest<HTMLElement>(".k2b-ste-table")!, "colRight");
      expect(instance.beginAction).not.toHaveBeenCalled();
      expect(tablePost).not.toHaveBeenCalled();
      chooseCell(tableCell(editor, 1, 1));
      await flush();
      expect(instance.connect).toHaveBeenCalledTimes(1);

      const live = `Added by Ada\n\n${initialContent}`;
      instance.replay(live);
      await flush();
      expect(structure().available()).toBe(true);
      expect(editor.view().state.doc.toString()).toBe(live);
      expect(instance.opts.doc.getText("codemirror").toString()).toBe(live);
      expect(instance.opts.undoManager!.undoStack).toHaveLength(0);
      expect(beforeUnloadPrevented()).toBe(false);
      runMenuAction(editor.view(), tableCell(editor, 1, 1).closest<HTMLElement>(".k2b-ste-table")!, "colRight");
      await flush();
      expect(instance.beginAction).toHaveBeenCalledTimes(1);
      expect(tablePost).toHaveBeenCalledTimes(1);
      // This response reports no change; focusing, replay and the request never rewrite the source.
      expect(editor.view().state.doc.toString()).toBe(live);
      expect(instance.connect).toHaveBeenCalledTimes(1);
    },
  );

  test("leaving after table startup without edits does not wait for replay or ask about unsaved text", async () => {
    using editor = await mountNoteEditor({ pending: false, initialContent: tableMarkdown, initialRichMode: "rich" });
    const instance = editor.providers[0]!;
    await flush();
    chooseCell(tableCell(editor));
    await flush();
    expect(instance.connect).toHaveBeenCalledTimes(1);
    expect(beforeUnloadPrevented()).toBe(false);
    const navigation = loaded!.requestSoftNoteNavigation(otherHref);
    await flush();
    expect(routeGet).toHaveBeenCalledTimes(1);
    expect(await navigation).toEqual({ kind: "applied", href: otherHref });
    expect(editor.confirmed).not.toHaveBeenCalled();
    expect(instance.dispose).toHaveBeenCalledTimes(1);
  });

  test("cell edits during table startup still rebase onto replay and undo through the provider", async () => {
    using editor = await mountNoteEditor({ pending: false, initialContent: tableMarkdown, initialRichMode: "rich" });
    const instance = editor.providers[0]!;
    await flush();
    chooseCell(tableCell(editor));
    await flush();
    expect(beforeUnloadPrevented()).toBe(false);
    const field = tableField(editor.dom.root);
    field.textContent = "Paper draft";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(beforeUnloadPrevented()).toBe(true);
    expect(editor.view().state.doc.toString()).toBe(tableMarkdown.replace("Paper", "Paper draft"));
    const live = `Added by Ada\n\n${tableMarkdown}`;
    instance.replay(live);
    await flush();
    expect(editor.view().state.doc.toString()).toBe(live.replace("Paper", "Paper draft"));
    try {
      await undoFromToolbar(editor.dom.root);
    } finally {
      await editor.dom.settlePopupTimers();
    }
    expect(instance.undo).toHaveBeenCalledTimes(1);
    expect(editor.view().state.doc.toString()).toBe(live);
    expect(instance.opts.doc.getText("codemirror").toString()).toBe(live);
    expect(instance.connect).toHaveBeenCalledTimes(1);
  });

  test.each(["readonly", "ended"] as const)("%s table focus cannot start collaboration", async (state) => {
    using editor = await mountNoteEditor({
      pending: false,
      readOnly: state === "readonly",
      initialContent: tableMarkdown,
      initialRichMode: "rich",
    });
    await flush();
    if (state === "ended") editor.end();
    tableCell(editor).focus();
    chooseCell(tableCell(editor));
    await flush();
    expect(editor.view().state.readOnly).toBe(true);
    for (const instance of editor.providers) expect(instance.connect).not.toHaveBeenCalled();
    expect(tablePost).not.toHaveBeenCalled();
    expect(editor.view().state.doc.toString()).toBe(tableMarkdown);
    expect(beforeUnloadPrevented()).toBe(false);
  });

  test("opening another note right after the first keystroke waits until the server confirmed the words", async () => {
    using editor = await mountNoteEditor({ pending: true });
    const instance = editor.providers[0]!;
    editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: " Last words." }, userEvent: "input.type" });
    routeGet.mockClear();
    const navigation = loaded!.requestSoftNoteNavigation(otherHref);
    await flush();
    // The other note does not load while the words exist only on screen.
    expect(routeGet).not.toHaveBeenCalled();
    expect(instance.dispose).not.toHaveBeenCalled();
    const ytext = instance.opts.doc.getText("codemirror");
    // Replay of the same snapshot is idempotent.
    instance.opts.onReady?.();
    expect(ytext.toString()).toBe(`${markdown} Last words.`);
    // In Yjs, but not yet confirmed: the other note still waits.
    await flush();
    expect(routeGet).not.toHaveBeenCalled();
    editor.setPending(false);
    await navigation;
    expect(routeGet).toHaveBeenCalledTimes(1);
    expect(editor.confirmed).not.toHaveBeenCalled();
  });

  test("edits another person made since the note was saved stay, and the first edits land where they were typed", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const instance = editor.providers[0]!;
    editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: " Mine." }, userEvent: "input.type" });
    const ytext = instance.opts.doc.getText("codemirror");
    instance.opts.doc.transact(() => ytext.insert(0, "Intro from Ada\n\n"), "remote");
    instance.opts.onReady?.();
    expect(editor.view().state.doc.toString()).toBe(`Intro from Ada\n\n${markdown} Mine.`);
    expect(ytext.toString()).toBe(editor.view().state.doc.toString());
    // A remote edit after the catch-up reaches the editor through Yjs.
    instance.opts.doc.transact(() => ytext.insert(0, "# "), "remote");
    expect(editor.view().state.doc.toString().startsWith("# Intro from Ada")).toBe(true);
  });

  test("device retry and the tab-only choice cannot open overlapping sessions", async () => {
    using editor = await mountNoteEditor({ pending: false, documentUnavailable: true });
    const action = (label: string) =>
      Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === label)!;
    action("Retry saving").click();
    expect(action("Edit in this tab only").disabled).toBe(true);
    await flush();
    expect(action("Edit in this tab only").disabled).toBe(false);
  });

  test("tab-only typing starts while the server retry is still waiting", async () => {
    const gate = Promise.withResolvers<void>();
    using editor = await mountNoteEditor({ pending: false, documentUnavailable: true, documentRetryGate: gate.promise });
    try {
      Array.from(editor.dom.root.querySelectorAll("button"))
        .find((button) => button.textContent?.trim() === "Edit in this tab only")!
        .click();
      await flush();
      expect(editor.view().contentDOM.contentEditable).toBe("true");
      editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: " While waiting." }, userEvent: "input.type" });
      expect(editor.view().state.doc.toString()).toContain(" While waiting.");
      expect(beforeUnloadPrevented()).toBe(true);
    } finally {
      gate.resolve();
      await flush();
    }
  });

  test("tab-only recovery copies the typed words when retry cannot merge them", async () => {
    using editor = await mountNoteEditor({ pending: false, documentUnavailable: true });
    const action = (label: string) =>
      Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === label)!;
    action("Edit in this tab only").click();
    await flush();
    await waitFor(() => editor.view().contentDOM.contentEditable === "true", 1000);
    editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: " Mine." }, userEvent: "input.type" });
    const typed = editor.view().state.doc.toString();
    const lazy = await import("../../../lib/yjs/lazy-collab");
    const diff = spyOn(lazy, "rebaseOnto").mockReturnValue(null);
    const copied = spyOn(loaded!.clipboard, "copy").mockResolvedValue(undefined);
    try {
      editor.authorizeDocument();
      action("Retry saving").click();
      await flush();
      expect(editor.dom.root.querySelector("[data-sync-ended]")).not.toBeNull();
      expect(editor.view().state.doc.toString()).toBe(typed);
      const recovery = editor.dom.root.querySelector("[data-sync-ended]")!;
      Array.from(recovery.querySelectorAll("button"))
        .find((button) => button.textContent?.trim() === "Copy text")!
        .click();
      await flush();
      expect(copied).toHaveBeenCalledWith(typed);
      expect(beforeUnloadPrevented()).toBe(true);
      expect(editor.providers[0]!.connect).not.toHaveBeenCalled();
    } finally {
      diff.mockRestore();
      copied.mockRestore();
    }
  });

  test("first edits survive a remote rewrite whose text diff runs out of time", async () => {
    // A text diff that takes too long gives up (lazy-collab's timeout). Typed words must then still be in the note,
    // never only in a toast.
    const lazy = await import("../../../lib/yjs/lazy-collab");
    const diff = spyOn(lazy, "changesBetween").mockReturnValue(null);
    try {
      using editor = await mountNoteEditor({ pending: false });
      const instance = editor.providers[0]!;
      // Ada rewrites the note at the same time, from the state before these words were typed.
      const ada = new Y.Doc();
      Y.applyUpdate(ada, Y.encodeStateAsUpdate(instance.opts.doc));
      const before = Y.encodeStateVector(ada);
      ada.transact(() => {
        const text = ada.getText("codemirror");
        text.delete(0, text.length);
        text.insert(0, "Rewritten by Ada.");
      });
      editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: " Mine." }, userEvent: "input.type" });
      const ytext = instance.opts.doc.getText("codemirror");
      Y.applyUpdate(instance.opts.doc, Y.encodeStateAsUpdate(ada, before), "remote");
      instance.opts.onReady?.();
      expect(editor.view().state.doc.toString()).toContain("Mine.");
      expect(ytext.toString()).toContain("Mine.");
      expect(ytext.toString()).toContain("Rewritten by Ada.");
      expect(editor.view().state.doc.toString()).toBe(ytext.toString());
    } finally {
      diff.mockRestore();
    }
  });

  test("before the first edit, a save by someone else replaces the shown text without connecting", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const instance = editor.providers[0]!;
    const updated = () =>
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: { cursor: null, event: { v: 1, type: "note.updated", notebookId: "Book01", note: { id: "Note01" } }, cover: () => {} },
        }),
      );
    savedTexts.set("Note01", `${markdown}\n\nAdded by Ada.`);
    try {
      updated();
      for (let tick = 0; tick < 10; tick++) await flush();
      expect(editor.view().state.doc.toString()).toBe(`${markdown}\n\nAdded by Ada.`);
      expect(instance.connect).not.toHaveBeenCalled();
      // Once the person types, the live note decides; a later save no longer replaces the text.
      editor.view().dispatch({ changes: { from: 0, insert: "Mine " }, userEvent: "input.type" });
      savedTexts.set("Note01", "Something else");
      updated();
      for (let tick = 0; tick < 10; tick++) await flush();
      expect(editor.view().state.doc.toString()).toBe(`Mine ${markdown}\n\nAdded by Ada.`);
      const ytext = instance.opts.doc.getText("codemirror");
      instance.opts.onReady?.();
      expect(ytext.toString()).toBe(`Mine ${markdown}\n\nAdded by Ada.`);
    } finally {
      savedTexts.clear();
    }
  });

  test("before the first edit, a workspace replay reset covers the new saved text", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const coverages: Promise<void>[] = [];
    savedTexts.set("Note01", `${markdown}\n\nSaved during a long disconnect.`);
    try {
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: {
            cursor: "reset-head",
            event: {
              v: 1,
              type: "workspace.invalidated",
              notebookId: "Book01",
              reason: "unknown",
              scopes: ["notebook", "tree", "tags", "references", "permissions"],
            },
            cover: (read: Promise<void>) => coverages.push(read),
          },
        }),
      );
      await Promise.all(coverages);
      expect(routeGet).toHaveBeenCalledTimes(1);
      expect(editor.view().state.doc.toString()).toBe(`${markdown}\n\nSaved during a long disconnect.`);
      expect(editor.providers[0]!.connect).not.toHaveBeenCalled();
    } finally {
      savedTexts.clear();
    }
  });

  test("Undo keys before the live socket arrives undo device-backed edits", async () => {
    using editor = await mountNoteEditor({ pending: false });
    editor.view().dispatch({ changes: { from: 0, insert: "Draft " }, userEvent: "input.type" });
    // CodeMirror reports a failing key command to the console instead of throwing.
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        const key = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", keyCode: 90, ...modifier, bubbles: true, cancelable: true });
        editor.view().contentDOM.dispatchEvent(key);
      }
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
    expect(editor.view().state.doc.toString()).toBe(markdown);
    expect(editor.providers[0]!.undo).toHaveBeenCalled();
    expect(editor.providers[0]!.opts.doc.getText("codemirror").toString()).toBe(editor.view().state.doc.toString());
  });

  test("a note locked by someone else before the first edit opens again as the server shows it", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const reload = spyOn(window.location, "reload").mockImplementation(() => {});
    routeGet.mockImplementationOnce(async () => Response.json({ kind: "fallback", reason: "readonly" }));
    try {
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: { cursor: null, event: { v: 1, type: "note.updated", notebookId: "Book01", note: { id: "Note01" } }, cover: () => {} },
        }),
      );
      for (let tick = 0; tick < 10; tick++) await flush();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(editor.providers[0]!.connect).not.toHaveBeenCalled();
    } finally {
      reload.mockRestore();
    }
  });

  test("before the first edit, a deleted note reopens, a lost history shows, and a failed read tries again", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const reload = spyOn(window.location, "reload").mockImplementation(() => {});
    const event = (body: Record<string, unknown>) =>
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: { cursor: null, event: { v: 1, notebookId: "Book01", ...body }, cover: () => {} },
        }),
      );
    try {
      event({ type: "note.updated", note: { id: "Note01", historyIncomplete: true } });
      for (let tick = 0; tick < 10; tick++) await flush();
      expect(editor.dom.root.textContent).toContain(notebookWorkspaceMessages.resolve(["en"]).t.historyIncompleteTitle);

      // One failed read is retried by the note itself.
      routeGet.mockImplementationOnce(async () => new Response("unavailable", { status: 503 }));
      savedTexts.set("Note01", `${markdown}\n\nSaved by Ada.`);
      event({ type: "note.updated", note: { id: "Note01" } });
      // The retry waits about a second; poll for its result within a bounded deadline.
      const retried = `${markdown}\n\nSaved by Ada.`;
      await waitFor(() => editor.view().state.doc.toString() === retried, 5000);
      expect(editor.view().state.doc.toString()).toBe(retried);

      event({ type: "note.deleted", noteId: "Note01" });
      expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      expect(editor.providers[0]!.connect).not.toHaveBeenCalled();
    } finally {
      savedTexts.clear();
      reload.mockRestore();
    }
  });

  test("before the first edit, a note that went to the trash with the note above it reopens", async () => {
    using _editor = await mountNoteEditor({ pending: false });
    const event = async (scopes: string[]) => {
      const coverages: Promise<void>[] = [];
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: {
            cursor: null,
            event: { v: 1, type: "workspace.invalidated", notebookId: "Book01", reason: "bulk", scopes },
            cover: (read: Promise<void>) => coverages.push(read),
          },
        }),
      );
      await Promise.all(coverages);
    };
    // Another note was deleted: this one stays open.
    await event(["tree", "permissions"]);
    expect(refreshCurrentPath).not.toHaveBeenCalled();
    noteGet.mockImplementationOnce(async () => new Response(null, { status: 404 }));
    await event(["tree", "permissions"]);
    expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
  });

  test("the page that deletes its own note waits for the answer, also when the news of it comes first", async () => {
    using _editor = await mountNoteEditor({ pending: false });
    const news = () =>
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: { cursor: null, event: { v: 1, type: "note.deleted", notebookId: "Book01", noteId: "Note01" }, cover: () => {} },
        }),
      );
    const answer = Promise.withResolvers<Response>();
    noteDelete.mockImplementationOnce(() => answer.promise);
    const { trashed, dispose } = createRoot((dispose) => ({
      trashed: loaded!.useTrashedNotes("Book01", { openNoteId: () => "Note01" }),
      dispose,
    }));
    try {
      const deleting = trashed.moveToTrash({
        id: "Note01",
        parentId: null,
        title: "Mine",
        position: 0,
        hasChildren: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        lockedAt: null,
      });
      news();
      expect(refreshCurrentPath).not.toHaveBeenCalled();
      // The server refused: the next news counts again.
      answer.resolve(Response.json({ message: "refused" }, { status: 500 }));
      await deleting;
      news();
      expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  test("Undo takes back the edits made before the live note arrived as one step", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const instance = editor.providers[0]!;
    for (const word of [" one", " two"])
      editor.view().dispatch({ changes: { from: editor.view().state.doc.length, insert: word }, userEvent: "input.type" });
    const ytext = instance.opts.doc.getText("codemirror");
    // The replay arrives as remote updates, as the provider applies them.
    // Replay of the same snapshot is idempotent.
    instance.opts.onReady?.();
    expect(ytext.toString()).toBe(`${markdown} one two`);
    try {
      await undoFromToolbar(editor.dom.root);
    } finally {
      await editor.dom.settlePopupTimers();
    }
    expect(instance.undo).toHaveBeenCalledTimes(1);
    expect(ytext.toString()).toBe(markdown);
    expect(editor.view().state.doc.toString()).toBe(markdown);
  });

  test("a note that is only read reports itself saved and connected, so no offline notice appears", async () => {
    using editor = await mountNoteEditor({ pending: false });
    expect(editor.providers[0]!.connect).not.toHaveBeenCalled();
    const states: SyncStateEventDetail[] = [];
    const listener = (event: Event) => states.push((event as CustomEvent<SyncStateEventDetail>).detail);
    window.addEventListener(SYNC_STATE_EVENT, listener);
    try {
      window.dispatchEvent(new Event(SYNC_STATE_REQUEST_EVENT));
      expect(states.at(-1)).toMatchObject({ connected: true, ended: false });
      expect(beforeUnloadPrevented()).toBe(false);
    } finally {
      window.removeEventListener(SYNC_STATE_EVENT, listener);
    }
  });

  test("a late panel receives sync and presence, requests reconnect and jumps without moving selection", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const instance = editor.providers[0]!;
    setSystemTime(new Date("2026-10-01T10:00:00.000Z"));
    const { opts } = instance;
    expect(opts.awareness.getLocalState()?.user).toBeUndefined();
    const syncStates: SyncStateEventDetail[] = [];
    const locations: PresenceLocationsEventDetail[] = [];
    const active: Array<string | null> = [];
    const onSync = (event: Event) => syncStates.push((event as CustomEvent<SyncStateEventDetail>).detail);
    const onLocations = (event: Event) => locations.push((event as CustomEvent<PresenceLocationsEventDetail>).detail);
    const onActive = (event: Event) => active.push((event as CustomEvent<{ id: string | null }>).detail.id);
    window.addEventListener(SYNC_STATE_EVENT, onSync);
    window.addEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
    window.addEventListener(ACTIVE_HEADING_EVENT, onActive);
    try {
      // The initial authorized snapshot is already present.
      opts.onConnectionChange?.(true);
      opts.onReady?.();
      const saved = syncStates.at(-1);
      expect(saved?.connected).toBe(true);
      expect(saved?.lastSavedAt).toEqual(expect.any(String));
      const text = opts.doc.getText("codemirror");
      const remoteId = opts.doc.clientID + 1;
      opts.awareness.getStates().set(remoteId, {
        user: { userId: "jana" },
        cursor: { head: Y.createRelativePositionFromTypeIndex(text, text.length) },
      });
      window.dispatchEvent(new Event(SYNC_STATE_REQUEST_EVENT));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(syncStates.at(-1)).toEqual(saved);
      expect(locations.at(-1)?.jana).toEqual({ writing: true, headingId: "keep-me", headingText: "Keep me" });
      expect(active).toHaveLength(1);
      const view = editor.view();
      const before = view.state.selection;
      const scroll = spyOn(EditorView, "scrollIntoView");
      try {
        window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId: "jana" } }));
        expect(scroll).toHaveBeenCalledWith(text.length, { y: "center" });
        expect(view.state.selection.eq(before)).toBe(true);
        window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId: "missing" } }));
        expect(scroll).toHaveBeenCalledTimes(1);
      } finally {
        scroll.mockRestore();
      }
      // the bar tells of the connection once the note is written, which starts it
      view.dispatch({ changes: { from: view.state.doc.length, insert: "." } });
      opts.onConnectionChange?.(false);
      const status = () => editor.dom.root.querySelector(".nb-pill-status");
      while (!status()?.querySelector("button")) await Bun.sleep(10);
      expect(status()!.textContent).toMatch(/^Offline · last saved \d\d:\d\d/);
      status()!.querySelector("button")!.click();
      expect(instance.reconnectNow).toHaveBeenCalledTimes(1);
      opts.awareness.getStates().set(remoteId, { user: { userId: "jana" }, cursor: null });
      opts.awareness.emit("change", [{ added: [], updated: [remoteId], removed: [] }, "test"]);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(locations.at(-1)?.jana?.writing).toBe(false);
    } finally {
      setSystemTime();
      window.removeEventListener(SYNC_STATE_EVENT, onSync);
      window.removeEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
      window.removeEventListener(ACTIVE_HEADING_EVENT, onActive);
    }
  });

  test("the storage notice survives retries until pending changes are saved", async () => {
    using editor = await mountNoteEditor();
    const { opts } = editor.providers[0]!;
    opts.onError?.({ code: "STORAGE_EXHAUSTED", message: "storage full" });
    const notice = editor.dom.root.querySelector('[role="alert"]');
    expect(notice?.textContent).toContain("Live editing is unavailable");
    opts.onReady?.();
    expect(notice?.isConnected).toBe(true);
    editor.setPending(false);
    expect(notice?.isConnected).toBe(false);
  });

  test("soft requests ask before replacing the editor, cancel keeps text, confirm leaves once", async () => {
    using editor = await mountNoteEditor();
    const instance = editor.providers[0]!;
    expect(instance.opts.initialRestoreRevision).toBe("0");
    expect(instance.opts.doc.getText("codemirror").toString()).toBe(markdown);
    const view = editor.view();
    editor.end();
    let answer!: (leave: boolean) => void;
    editor.confirmed.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const cancelled = loaded!.requestSoftNoteNavigation(otherHref);
    const alsoCancelled = loaded!.requestSoftNoteNavigation(otherHref);
    await flush();
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(routeGet).not.toHaveBeenCalled();
    expect(instance.dispose).not.toHaveBeenCalled();
    answer(false);
    expect(await cancelled).toEqual({ kind: "superseded" });
    expect(await alsoCancelled).toEqual({ kind: "superseded" });
    expect(editor.view()).toBe(view);
    expect(view.state.doc.toString()).toBe(markdown);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(editorHref);

    editor.confirmed.mockResolvedValue(true);
    await loaded!.navigateToNotebookNote(otherHref);
    expect(editor.confirmed).toHaveBeenCalledTimes(2);
    expect(routeGet).toHaveBeenCalledTimes(1);
    expect(instance.dispose).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search).toBe(otherHref);
    expect(editor.providers).toHaveLength(2);
    expect(editor.providers[1]!.opts.initialRestoreRevision).toBe("0");
    expect(editor.providers[1]!.opts.doc.getText("codemirror").toString()).toBe("");
    // The old guard is removed along with its editor instance.
    await loaded!.navigateToNotebookNote("/app/notebooks/Book01/notes/Third1?mode=write");
    expect(editor.confirmed).toHaveBeenCalledTimes(2);
  });

  // note-preview.browser.test.ts covers the question itself: the page navigation asks before the editor hears of a traversal.
  const arrive = (href: string) => {
    window.history.replaceState({ back: true }, "", href);
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  };

  test("a Back or Forward that was let through opens its note without asking again", async () => {
    using editor = await mountNoteEditor();
    editor.end();
    const length = window.history.length;
    arrive(otherHref);
    await waitFor(() => editor.providers.length === 2, 3000);
    expect(editor.confirmed).not.toHaveBeenCalled();
    expect(routeGet).toHaveBeenCalledTimes(1);
    expect(editor.providers[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search).toBe(otherHref);
    expect(window.history.state).toMatchObject({ back: true });
    expect(window.history.length).toBe(length);
  });

  test("a failed Back gives its entry to the open note, with the filter chosen since, until the retry replaces it", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const view = editor.view();
    const filtered = "/app/notebooks/Book01/notes/Note01?mode=write&view=recents#heading-keep-me";
    window.history.replaceState(window.history.state, "", filtered);
    window.dispatchEvent(new Event(SIDEBAR_FILTER_CHANGED_EVENT));
    const length = window.history.length;
    routeGet.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    arrive(otherHref);
    const retry = () => Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Retry");
    await waitFor(() => !!retry(), 3000);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(filtered);
    expect(editor.view()).toBe(view);
    retry()!.click();
    await waitFor(() => window.location.pathname + window.location.search === otherHref, 3000);
    expect(window.location.pathname + window.location.search).toBe(otherHref);
    expect(window.history.state).toMatchObject({ back: true });
    expect(window.history.length).toBe(length);
  });

  test("a cancelled request that manages its own history leaves the address and history alone", async () => {
    using editor = await mountNoteEditor();
    editor.end();
    const length = window.history.length;
    const state = window.history.state;
    const observed = mock(() => {});
    window.addEventListener("popstate", observed);
    try {
      // The sidebar asks with push: false and changes the history itself only when the note opened.
      expect(await loaded!.requestSoftNoteNavigation(otherHref, { push: false })).toEqual({ kind: "superseded" });
    } finally {
      window.removeEventListener("popstate", observed);
    }
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(window.history.length).toBe(length);
    expect(window.history.state).toBe(state);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(editorHref);
    expect(observed).not.toHaveBeenCalled();
  });

  test("typing while another note loads cancels it and preserves the edit", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const gate = Promise.withResolvers<Response>();
    const before = window.location.href;
    const view = editor.view();
    routeGet.mockImplementationOnce(() => gate.promise);
    const opening = loaded!.requestSoftNoteNavigation(otherHref);
    await flush();
    expect(routeGet).toHaveBeenCalledTimes(1);
    view.dispatch({ changes: { from: view.state.doc.length, insert: "New words" }, userEvent: "input.type" });
    gate.resolve(Response.json({ kind: "fallback", reason: "readonly" }));
    expect(await opening).toEqual({ kind: "superseded" });
    expect(window.location.href).toBe(before);
    expect(editor.view()).toBe(view);
    expect(view.state.doc.toString()).toEndWith("New words");
  });

  test("a temporary failure keeps the note and its address until retry succeeds", async () => {
    using editor = await mountNoteEditor({ pending: false });
    const view = editor.view();
    const before = window.location.href;
    routeGet.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    expect(await loaded!.requestSoftNoteNavigation(otherHref)).toEqual({ kind: "superseded" });
    await flush();
    expect(window.location.href).toBe(before);
    expect(editor.view()).toBe(view);
    const retry = Array.from(editor.dom.root.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    retry?.click();
    await waitFor(() => window.location.pathname + window.location.search === otherHref, 3000);
    expect(editor.view()).not.toBe(view);
    expect(routeGet).toHaveBeenCalledTimes(2);
  });

  test("a confirmed search navigation that fails keeps warning before unload", async () => {
    using editor = await mountNoteEditor();
    const view = editor.view();
    editor.end();
    editor.confirmed.mockResolvedValue(true);
    routeGet.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    const detail: { target: { href: string }; handled?: Promise<boolean> } = { target: { href: otherHref } };
    window.dispatchEvent(new CustomEvent("cloud.search.navigate", { detail }));
    await expect(detail.handled).rejects.toThrow("Note navigation failed");
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(editor.view()).toBe(view);
    expect(beforeUnloadPrevented()).toBe(true);
  });

  test("a heading of the shown note opens in place without asking", async () => {
    using editor = await mountNoteEditor();
    const view = editor.view();
    editor.end();
    const heading = "/app/notebooks/Book01/notes/Note01?mode=write#heading-other";
    expect(await loaded!.requestSoftNoteNavigation(heading)).toEqual({ kind: "applied", href: heading });
    expect(editor.confirmed).not.toHaveBeenCalled();
    expect(editor.providers[0]!.dispose).not.toHaveBeenCalled();
    expect(editor.view()).toBe(view);
  });

  test.each(["/app/notebooks/Book01/notes/Note01", "/app/notebooks/Book01/notes/Note01?mode=write#heading-other"])(
    "an anchor to the shown note keeps unsent text without asking: %s",
    async (href) => {
      using editor = await mountNoteEditor();
      const view = editor.view();
      editor.end();
      const link = document.createElement("a");
      link.href = href;
      editor.dom.root.append(link);
      link.click();
      await flush();
      expect(editor.confirmed).not.toHaveBeenCalled();
      expect(beforeUnloadPrevented()).toBe(true);
      expect(editor.view()).toBe(view);
      expect(view.state.doc.toString()).toBe(markdown);
      expect(routeGet).not.toHaveBeenCalled();
    },
  );

  test("an anchor to another note asks once through soft navigation and cancel keeps the editor", async () => {
    using editor = await mountNoteEditor();
    const view = editor.view();
    editor.end();
    const link = document.createElement("a");
    link.href = otherHref;
    const clicked = mock(() => {});
    link.addEventListener("click", clicked);
    editor.dom.root.append(link);
    link.click();
    await flush();
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(editor.view()).toBe(view);
    expect(view.state.doc.toString()).toBe(markdown);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(editorHref);
    expect(routeGet).not.toHaveBeenCalled();
    expect(beforeUnloadPrevented()).toBe(true);
  });

  test("changing the shown note's presentation mode asks before document fallback", async () => {
    using editor = await mountNoteEditor();
    editor.end();
    const href = "/app/notebooks/Book01/notes/Note01?mode=readonly";
    expect(await loaded!.requestSoftNoteNavigation(href)).toEqual({ kind: "superseded" });
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(beforeUnloadPrevented()).toBe(true);
    editor.confirmed.mockResolvedValue(true);
    expect(await loaded!.requestSoftNoteNavigation(href)).toEqual({ kind: "fallback" });
    expect(editor.confirmed).toHaveBeenCalledTimes(2);
    expect(beforeUnloadPrevented()).toBe(false);
  });

  test("a confirmed navigation superseded by the shown note restores the unsent text warning", async () => {
    using editor = await mountNoteEditor();
    const view = editor.view();
    editor.end();
    editor.confirmed.mockResolvedValue(true);
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    routeGet.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const leaving = loaded!.requestSoftNoteNavigation(otherHref);
    await started.promise;
    expect(beforeUnloadPrevented()).toBe(false);
    expect(await loaded!.requestSoftNoteNavigation(editorHref)).toEqual({ kind: "applied", href: editorHref });
    expect(await leaving).toEqual({ kind: "superseded" });
    expect(beforeUnloadPrevented()).toBe(true);
    expect(editor.view()).toBe(view);
    expect(view.state.doc.toString()).toBe(markdown);
    expect(editor.providers[0]!.dispose).not.toHaveBeenCalled();
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    response.resolve(Response.json({ kind: "fallback", reason: "superseded request" }));
    await flush();
    editor.confirmed.mockResolvedValue(false);
    expect(await loaded!.requestSoftNoteNavigation(otherHref)).toEqual({ kind: "superseded" });
    expect(editor.confirmed).toHaveBeenCalledTimes(2);
  });

  test("a confirmed navigation superseded by another pending leave keeps leave confirmed", async () => {
    using editor = await mountNoteEditor();
    editor.end();
    editor.confirmed.mockResolvedValue(true);
    const firstStarted = Promise.withResolvers<void>();
    const firstResponse = Promise.withResolvers<Response>();
    const secondStarted = Promise.withResolvers<void>();
    const secondResponse = Promise.withResolvers<Response>();
    routeGet.mockImplementationOnce(() => {
      firstStarted.resolve();
      return firstResponse.promise;
    });
    routeGet.mockImplementationOnce(() => {
      secondStarted.resolve();
      return secondResponse.promise;
    });
    const first = loaded!.requestSoftNoteNavigation(otherHref);
    await firstStarted.promise;
    const second = loaded!.requestSoftNoteNavigation("/app/notebooks/Book01/notes/Third1?mode=write");
    await secondStarted.promise;
    expect(await first).toEqual({ kind: "superseded" });
    expect(beforeUnloadPrevented()).toBe(false);
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    firstResponse.resolve(Response.json({ kind: "fallback", reason: "superseded request" }));
    secondResponse.resolve(Response.json({ kind: "fallback", reason: "failed request" }));
    expect(await second).toEqual({ kind: "fallback" });
    await flush();
  });

  test("soft navigation without unsent text proceeds without a prompt", async () => {
    using editor = await mountNoteEditor({ pending: false });
    editor.end();
    expect(await loaded!.requestSoftNoteNavigation(otherHref)).toEqual({ kind: "applied", href: otherHref });
    expect(editor.confirmed).not.toHaveBeenCalled();
    expect(editor.providers[0]!.dispose).toHaveBeenCalledTimes(1);
    editor.setPending(true);
    editor.end();
    expect(await loaded!.requestSoftNoteNavigation(editorHref)).toEqual({ kind: "superseded" });
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(routeGet).toHaveBeenCalledTimes(1);

    using reader = await mountNoteEditor({ readOnly: true });
    reader.confirmed.mockClear();
    expect(reader.providers).toHaveLength(0);
    expect(reader.dom.root.querySelector("[data-sync-ended]")).toBeNull();
    expect(await loaded!.requestSoftNoteNavigation(otherHref)).toEqual({ kind: "fallback" });
    expect(reader.confirmed).not.toHaveBeenCalled();
  });

  test("a confirmed leave asks no later guard again", async () => {
    using editor = mount();
    expect(await editor.sync.confirmLeave()).toBe(true);
    editor.end("NOTE_LOCKED");
    editor.confirmed.mockResolvedValue(true);
    expect(await editor.sync.confirmLeave()).toBe(true);
    expect(await editor.sync.confirmLeave()).toBe(true);
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
    expect(editor.sync.shouldConfirmLeave()).toBe(false);
  });

  test("a confirmed Reload is not asked about again", async () => {
    using editor = mount();
    editor.end("NOTE_LOCKED");
    editor.confirmed.mockResolvedValue(true);
    editor.button("Reload").click();
    await flush();
    expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
    expect(editor.sync.shouldConfirmLeave()).toBe(false);
    expect(editor.confirmed).toHaveBeenCalledTimes(1);
  });

  test.each(reasons)("%s says since when nothing is saved", (code, title) => {
    for (const [locale, pending, expected] of [
      ["en", true, "Changes not saved · last saved 21:58"],
      ["en", false, "All changes saved · last saved 21:58"],
      ["de", true, "Nicht gespeichert · zuletzt gespeichert 21:58"],
      ["de", false, "Alles gespeichert · zuletzt gespeichert 21:58"],
    ] as const) {
      using editor = mount({ locale, pending, lastSavedAt: "2026-11-30T21:58:00Z" });
      editor.end(code);
      expectStopped(editor.bar(), expected, title, locale);
    }
  });

  test.each(reasons)("%s keeps pending text read-only and offers the recovery actions", async (code, title) => {
    using editor = mount();
    editor.mirror.editorView()!.focus();
    editor.end(code);
    expect(refreshCurrentPath).not.toHaveBeenCalled();
    expect(editor.mirror.editorView()!.state.readOnly).toBe(true);
    expect(editor.dom.root.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
    expect(editor.mirror.editorView()!.state.doc.toString()).toBe(markdown);
    expectStopped(editor.bar(), "Changes not saved", title);
    expect(editor.bar().querySelector(".k2b-toolbar")?.getAttribute("data-tone")).toBe("danger");
    const originalBar = editor.bar();
    const originalEnd = editor.sync.ended();
    editor.end(code);
    expect(editor.sync.ended()).toBe(originalEnd);
    expect(editor.bar()).toBe(originalBar);
    const signIn = code === "SESSION_EXPIRED" || code === "LOGIN_REQUIRED";
    expect(editor.bar().querySelectorAll(".k2b-toolbar__action")).toHaveLength(signIn ? 1 : 2);
    await flush();
    expect(document.activeElement).toBe(editor.button(signIn ? "Sign in again" : "Copy text"));
    if (signIn) {
      editor.button("Sign in again").click();
      expect(editor.opened).toHaveBeenCalledTimes(1);
      const [href, target, features] = editor.opened.mock.calls[0]!;
      const url = new URL(String(href), window.location.href);
      expect(url.pathname).toBe("/auth/login");
      expect(url.searchParams.get("redirectTo")).toBe(notePath);
      expect(target).toBe("_blank");
      expect(features).toBe("noopener");
    } else {
      editor.button("Copy text").click();
      await flush();
      expect(editor.copied).toHaveBeenCalledWith(markdown);
      expect(editor.success).toHaveBeenCalled();
      editor.button("Reload").click();
      await flush();
      expect(editor.confirmed).toHaveBeenCalledWith("Reload the note? Changes that are not saved will be lost.", {
        title: "Reload",
        icon: "ti ti-refresh",
        variant: "danger",
        confirmText: "Reload",
      });
      expect(refreshCurrentPath).not.toHaveBeenCalled();
      editor.confirmed.mockResolvedValue(true);
      editor.button("Reload").click();
      await flush();
      expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
    }
  });

  test.each(reasons)("%s uses the same model with all changes saved", async (code, title) => {
    using editor = mount({ pending: false });
    editor.end(code);
    expectStopped(editor.bar(), "All changes saved", title);
    expect(editor.mirror.editorView()!.state.readOnly).toBe(true);
    expect(refreshCurrentPath).not.toHaveBeenCalled();
    expect(editor.bar().querySelector(".k2b-toolbar")?.getAttribute("data-tone")).toBe("danger");
    if (code === "SESSION_EXPIRED" || code === "LOGIN_REQUIRED") {
      expect(editor.bar().querySelectorAll(".k2b-toolbar__action")).toHaveLength(1);
      editor.button("Sign in again").click();
      expect(editor.opened).toHaveBeenCalledTimes(1);
    } else {
      editor.button("Reload").click();
      await flush();
      expect(editor.confirmed).not.toHaveBeenCalled();
      expect(refreshCurrentPath).toHaveBeenCalledTimes(1);
    }
  });

  test.each(["SESSION_EXPIRED", "LOGIN_REQUIRED"] as const)("%s resumes on focus or visibility and ready restores editing", (code) => {
    using editor = mount();
    editor.end(code);
    for (let count = 1; count <= 2; count++) {
      window.dispatchEvent(new Event("focus"));
      expect(editor.resume).toHaveBeenCalledTimes(count);
    }
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(editor.resume).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(editor.resume).toHaveBeenCalledTimes(3);
    editor.sync.ready();
    expect(editor.bar()).toBeNull();
    expect(editor.mirror.editorView()!.state.readOnly).toBe(false);
    expect(editor.dom.root.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("true");
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(editor.resume).toHaveBeenCalledTimes(3);
  });

  test("formatting shortcuts cannot change a note after sync ended", () => {
    using editor = mount();
    const view = editor.mirror.editorView()!;
    view.dispatch({ selection: { anchor: 2, head: 6 } });
    view.focus();
    const boldKey = () =>
      new KeyboardEvent("keydown", { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(boldKey());
    expect(view.state.doc.toString()).not.toBe(markdown);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: markdown }, selection: { anchor: 2, head: 6 } });
    editor.end("SESSION_EXPIRED");
    view.focus();
    view.contentDOM.dispatchEvent(boldKey());
    expect(view.state.doc.toString()).toBe(markdown);
    editor.sync.ready();
    view.contentDOM.dispatchEvent(boldKey());
    expect(view.state.doc.toString()).not.toBe(markdown);
  });

  test("the save state follows late echoes and edits after the end", () => {
    using editor = mount();
    editor.end("BACKPRESSURE");
    const bar = editor.bar();
    editor.setPending(false);
    expect(editor.bar()).toBe(bar);
    expect(bar.textContent).toContain("All changes saved. Connection closed");
    expect(bar.querySelector(".k2b-toolbar")?.getAttribute("data-tone")).toBe("danger");
    editor.setPending(true);
    expect(bar.textContent).toContain("Changes not saved. Connection closed");
    editor.sync.ready();
    editor.setPending(false);
    expect(editor.sync.ended()).toBeNull();
  });

  test("resuming hands focus from the bar back to the note", async () => {
    using editor = mount();
    editor.end("SESSION_EXPIRED");
    await flush();
    expect(document.activeElement).toBe(editor.button("Sign in again"));
    editor.sync.ready();
    expect(editor.mirror.editorView()!.hasFocus).toBe(true);

    const outside = document.createElement("button");
    editor.dom.root.append(outside);
    editor.end("SESSION_EXPIRED");
    await flush();
    outside.focus();
    editor.sync.ready();
    expect(document.activeElement).toBe(outside);
  });

  test("a link to another app follows its normal way, and the browser asks about unsent changes", async () => {
    using editor = await mountNoteEditor();
    const link = document.createElement("a");
    link.href = "/app/settings";
    const followed = mock((event: Event) => event.preventDefault());
    link.addEventListener("click", followed);
    editor.dom.root.append(link);
    editor.end();
    link.click();
    await flush();
    expect(followed).toHaveBeenCalledTimes(1);
    expect(editor.confirmed).not.toHaveBeenCalled();
    expect(beforeUnloadPrevented()).toBe(true);
    editor.setPending(false);
    expect(beforeUnloadPrevented()).toBe(false);
  });

  test("non-sign-in errors do not resume on focus", () => {
    using editor = mount();
    editor.end("NOTE_LOCKED");
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(editor.resume).not.toHaveBeenCalled();
  });

  test("German recovery labels and failed copying use the application messages", async () => {
    using editor = mount({ locale: "de" });
    editor.end("STORAGE_EXHAUSTED");
    expect(editor.bar().textContent).toContain("Nicht gespeichert. Speicher ist voll");
    editor.copied.mockRejectedValue(new Error("clipboard unavailable"));
    editor.button("Text kopieren").click();
    await flush();
    expect(editor.failure).toHaveBeenCalled();
    editor.button("Neu laden").click();
    await flush();
    expect(editor.confirmed.mock.calls[0]?.[0]).toBe("Notiz neu laden? Nicht gespeicherte Änderungen gehen verloren.");
    editor.end("SESSION_EXPIRED");
    editor.button("Erneut anmelden").click();
    expect(editor.opened).toHaveBeenCalledTimes(1);
  });
});

async function undoFromToolbar(root: ParentNode) {
  const buttons = Array.from(root.querySelectorAll("button"));
  const trigger = buttons.find((button) =>
    (button.getAttribute("aria-label") ?? button.textContent?.replace(/\s+/g, " ").trim())?.startsWith("Text style:"),
  );
  if (!trigger) throw new Error("Missing Text menu");
  trigger.click();
  await flush();
  const menu = trigger.ownerDocument.getElementById(trigger.getAttribute("aria-controls")!);
  const undo = Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []).find((el) => el.textContent?.includes("Undo"));
  if (!undo) throw new Error("Missing Undo in " + trigger.getAttribute("aria-label") + ": " + menu?.textContent);
  undo.click();
  await flush();
}
