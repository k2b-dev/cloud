/** Counts and times what one key or click makes the editor do. The Notebook editor and a bare CodeMirror share it. */
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import type { Line, Text, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

export type EditorWork = {
  /** Changes sent to the editor: the edit itself is one. An empty update, CodeMirror's answer to focus, is none. */
  updates: number;
  /** How often the caret was set. */
  selections: number;
  /** How often a cell's caret was set in the page; each time forces a layout. */
  cellCarets: number;
  /** Changes in which CodeMirror's suggestions say that they found nothing, 100 ms after the last key. */
  suggestions: number;
  /** Changes in which CodeMirror's parser says how far it came: on a slow machine it goes on after the key. */
  lateParses: number;
  /** What the other changes without an edit or a caret carried, for a failure that explains itself. */
  withoutEdit: string[];
  /** Reads that took most of the note at once. */
  noteReads: number;
  /** Everything else that was read, such as the visible lines, as a share of the note. */
  partsRead: number;
  /** Drawn blocks that changed besides the one with the caret, one entry for each change and what it was. */
  otherBlocks: string[];
  /** Changed attributes of the text area itself, besides the height that CodeMirror holds during its own updates. */
  surface: number;
  /** Boxes read from the controls of the toolbar. */
  toolbarBoxes: number;
};

type ReadsNote = { toString(): string };

const wrap = <T extends object, K extends keyof T>(target: T, key: K, replace: (original: T[K]) => T[K]) => {
  const own = Object.getOwnPropertyDescriptor(target, key);
  const original = target[key];
  target[key] = replace(original);
  return () => {
    if (own) Object.defineProperty(target, key, own);
    else delete target[key];
  };
};

/** The text classes of CodeMirror are not exported; the leaf and the branch are the prototypes of a long text and its parts. */
const textPrototypes = (doc: Text) => {
  const found = new Set<Text>();
  const visit = (text: Text) => {
    found.add(Object.getPrototypeOf(text));
    if (text.children) for (const child of text.children) visit(child);
  };
  visit(doc);
  return found;
};

const blockOf = (view: EditorView, node: Node) => {
  let current: Node | null = node;
  while (current && current.parentNode !== view.contentDOM) current = current.parentNode;
  return current instanceof HTMLElement ? current : null;
};

/** CodeMirror keeps the effect private: a list of its sources, none of them with a result. */
const foundNothing = ({ docChanged, selection, effects }: Transaction) =>
  !docChanged &&
  !selection &&
  effects.length === 1 &&
  Array.isArray(effects[0]!.value) &&
  effects[0]!.value.length > 0 &&
  effects[0]!.value.every((source) => typeof source?.source === "function" && source.hasResult?.() === false);

/** The parser's state is not exported either: a tree and the context that reads on. */
const parsedOn = ({ docChanged, selection, effects }: Transaction) =>
  !docChanged && !selection && effects.length === 1 && !!effects[0]!.value?.tree && !!effects[0]!.value?.context;

/** The previews read the text 300 ms after the last key. */
const PREVIEW_PAUSE = 300;

/**
 * Holds back what waits for a pause until the count ends. On a slow machine the pause could otherwise fall between two
 * keys, and the count would depend on the machine.
 */
const holdPauses = () => {
  const { setTimeout: start, clearTimeout: clear } = window;
  const held = new Map<number, () => number>();
  const released = new Map<number, number>();
  let last = 0;
  const hold = (run: () => void, delay = 0) => {
    if (delay < PREVIEW_PAUSE) return start(run, delay);
    held.set(--last, () => start(run, delay));
    return last;
  };
  window.setTimeout = Object.assign(hold, start);
  window.clearTimeout = (id) => {
    const timer = Number(id);
    if (!held.delete(timer)) clear(released.get(timer) ?? timer);
  };
  return () => {
    window.setTimeout = start;
    for (const [id, release] of held) released.set(id, release());
    held.clear();
  };
};

/**
 * Lets the clock stand still while a piece of work runs. CodeMirror stops its parser after 20 ms: on a busy machine that
 * comes in the middle of a key, and the blocks below are drawn without their Markdown until the rest arrives.
 */
export const steadyClock = () => {
  const { now } = Date;
  let time: number | null = null;
  Date.now = () => {
    if (time === null) {
      time = now();
      queueMicrotask(() => {
        time = null;
      });
    }
    return time;
  };
  return () => {
    Date.now = now;
  };
};

/**
 * Starts counting; the returned function ends it. `sources` are further copies of the note's text, such as the shared
 * one. With `typing`, the work that waits for a pause starts after the count.
 */
export const countEditorWork = (
  view: EditorView,
  toolbar: () => Element | null,
  sources: ReadsNote[],
  typing: boolean,
): (() => EditorWork) => {
  const work = {
    updates: 0,
    selections: 0,
    cellCarets: 0,
    suggestions: 0,
    lateParses: 0,
    withoutEdit: [] as string[],
    noteReads: 0,
    characters: 0,
    surface: 0,
    toolbarBoxes: 0,
  };
  const otherBlocks: string[] = [];
  const length = view.state.doc.length;
  const readCharacters = (count: number) => {
    if (count > length * 0.8) work.noteReads++;
    else work.characters += count;
  };
  let nested = false;
  /** Counts only the outermost read: the text hands a read on to its parts. */
  const outermost = <R>(run: () => R, count: (result: R) => number): R => {
    if (nested) return run();
    nested = true;
    try {
      const result = run();
      readCharacters(count(result));
      return result;
    } finally {
      nested = false;
    }
  };
  const restore = [
    ...(typing ? [holdPauses()] : []),
    steadyClock(),
    wrap(
      view,
      "update",
      (original) =>
        function (this: EditorView, transactions) {
          const edits = transactions as readonly Transaction[];
          if (edits.length > 0 && edits.every(parsedOn)) {
            const { noteReads } = work;
            original.call(this, transactions);
            work.lateParses++;
            work.noteReads = noteReads;
            return;
          }
          if (edits.length > 0 && edits.every(foundNothing)) work.suggestions++;
          else if (edits.length > 0) work.updates++;
          if (edits.some((transaction) => transaction.selection)) work.selections++;
          if (!edits.every(foundNothing))
            for (const { docChanged, selection, effects } of edits)
              if (!docChanged && !selection)
                work.withoutEdit.push(effects.map(({ value }) => value?.constructor?.name ?? `${value}`).join(" "));
          return original.call(this, transactions);
        },
    ),
    ...sources.map((source) =>
      wrap(
        source,
        "toString",
        (original) => () =>
          outermost(
            () => original.call(source),
            (text) => text.length,
          ),
      ),
    ),
    ...[...textPrototypes(view.state.doc)].flatMap((prototype) => [
      wrap(
        prototype,
        "sliceString",
        (original) =>
          function (this: Text, from, to, separator) {
            return outermost(
              () => original.call(this, from, to, separator),
              (text) => text.length,
            );
          },
      ),
      wrap(
        prototype,
        "lineAt",
        (original) =>
          function (this: Text, pos) {
            return outermost(
              () => original.call(this, pos),
              (line: Line) => line.length,
            );
          },
      ),
      wrap(
        prototype,
        "line",
        (original) =>
          function (this: Text, number) {
            return outermost(
              () => original.call(this, number),
              (line: Line) => line.length,
            );
          },
      ),
      ...(["iter", "iterRange", "iterLines"] as const).map((key) =>
        wrap(
          prototype,
          key,
          (original: Text[typeof key]) =>
            function (this: Text, ...range: []) {
              const cursor = (original as Text["iter"]).apply(this, range);
              const next = cursor.next;
              let read = 0;
              cursor.next = function (skip) {
                next.call(cursor, skip);
                if (cursor.done) return cursor;
                work.characters += cursor.value.length;
                read += cursor.value.length;
                if (read > length * 0.8) {
                  work.characters -= read;
                  read = Number.NEGATIVE_INFINITY;
                  work.noteReads++;
                }
                return cursor;
              };
              return cursor;
            } as Text[typeof key],
        ),
      ),
    ]),
    // CodeMirror sets its own caret in another way.
    wrap(
      Selection.prototype,
      "setBaseAndExtent",
      (original) =>
        function (this: Selection, ...range) {
          work.cellCarets++;
          return original.apply(this, range);
        },
    ),
    wrap(
      Element.prototype,
      "getClientRects",
      (original) =>
        function (this: Element) {
          if (toolbar()?.contains(this)) work.toolbarBoxes++;
          return original.call(this);
        },
    ),
    wrap(
      Element.prototype,
      "getBoundingClientRect",
      (original) =>
        function (this: Element) {
          if (toolbar()?.contains(this)) work.toolbarBoxes++;
          return original.call(this);
        },
    ),
  ];
  const caretBlock = () => {
    const active = view.dom.ownerDocument.activeElement;
    if (active && active !== view.contentDOM && view.contentDOM.contains(active)) return blockOf(view, active);
    return blockOf(view, view.domAtPos(view.state.selection.main.head).node);
  };
  const collect = (records: MutationRecord[]) => {
    const edited = caretBlock();
    for (const record of records) {
      if (record.target === view.contentDOM) {
        // CodeMirror sets and removes `height`; the older value tells a lock of our own beside it.
        if (record.type === "attributes" && (record.attributeName !== "style" || record.oldValue?.includes("min-height"))) work.surface++;
        for (const [change, nodes] of [
          ["added", record.addedNodes],
          ["removed", record.removedNodes],
        ] as const)
          for (const node of nodes)
            if (node instanceof HTMLElement && node !== edited && !node.classList.contains("cm-line"))
              otherBlocks.push(`${node.className} ${change}`);
        continue;
      }
      const block = blockOf(view, record.target);
      if (block && block !== edited) otherBlocks.push(`${block.className} ${record.attributeName ?? record.type}`);
    }
  };
  const observer = new MutationObserver(collect);
  observer.observe(view.contentDOM, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
  return () => {
    collect(observer.takeRecords());
    observer.disconnect();
    for (const undo of restore.reverse()) undo();
    const { characters, ...counts } = work;
    return { ...counts, partsRead: characters / length, otherBlocks };
  };
};

/** Runs right after the browser finished what it is doing: this task, or this frame with its layout and paint. */
const afterTask = (run: () => void) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    run();
  };
  channel.port2.postMessage(null);
};

/**
 * Times every key from the press until the frame with its result is drawn, without the idle wait for that frame.
 * Chromium holds back the message that ends a task until the frame is drawn, so there the wait can be part of the time.
 * The same clock measures the Notebook editor and the bare CodeMirror.
 */
export const timeKeys = () => {
  const times: number[] = [];
  let pending: { start: number; handled: number } | undefined;
  const press = () => {
    const key = { start: performance.now(), handled: 0 };
    pending = key;
    const handled = () => afterTask(() => (key.handled = performance.now()));
    handled();
    addEventListener("input", handled, { capture: true, once: true });
    requestAnimationFrame(() => {
      const frame = performance.now();
      afterTask(() => {
        const drawn = performance.now();
        // The frame can come before the task's end is noted; then nothing was idle in between.
        times.push(key.handled ? drawn - key.start - Math.max(0, frame - key.handled) : drawn - key.start);
        if (pending === key) pending = undefined;
      });
    });
  };
  addEventListener("keydown", press, true);
  return {
    times: () => times,
    idle: () => !pending,
    stop: () => removeEventListener("keydown", press, true),
  };
};

/**
 * Times from the press, by the time the browser gave the event, to the frame that shows the result. Everything is read
 * in the page. A result that waits for the release of the mouse does not count how long the test held the button.
 */
export const timeUntil = (event: "pointerdown" | "keydown", shown: () => boolean) =>
  new Promise<number>((resolve, reject) => {
    setTimeout(() => reject(new Error(`No result after ${event}; shown: ${shown()}`)), 5000);
    addEventListener(
      event,
      ({ timeStamp }) => {
        let start = timeStamp;
        if (event === "pointerdown") {
          let handled = 0;
          afterTask(() => (handled = performance.now()));
          const release = (up: PointerEvent) => {
            if (handled) start += Math.max(0, up.timeStamp - handled);
          };
          addEventListener("pointerup", release, { capture: true, once: true });
        }
        const look = () => {
          if (shown()) afterTask(() => resolve(performance.now() - start));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  });

/** Every stretch in which the page could not answer, in milliseconds. */
export const watchTasks = () => {
  const stretches: number[] = [];
  let last = performance.now();
  let running = true;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const now = performance.now();
    if (now - last > 1) stretches.push(now - last);
    last = now;
    if (running) channel.port2.postMessage(null);
    else channel.port1.close();
  };
  channel.port2.postMessage(null);
  return () => {
    running = false;
    return stretches;
  };
};

/** The same note in CodeMirror alone, for comparison: plain text, line wrapping, history and the usual keys. */
export const mountBareEditor = (parent: HTMLElement, doc: string) => {
  const port = document.createElement("div");
  port.style.cssText = "flex:1;min-width:0;height:100%;overflow:auto";
  parent.append(port);
  const view = new EditorView({
    parent: port,
    doc,
    extensions: [EditorView.lineWrapping, history(), keymap.of([...historyKeymap, ...defaultKeymap])],
  });
  window.bareEditor = {
    placeCaret(text) {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + text.length }, scrollIntoView: true });
    },
  };
  return () => view.destroy();
};
