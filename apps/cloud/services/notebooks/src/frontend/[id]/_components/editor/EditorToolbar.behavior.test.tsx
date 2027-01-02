import { describe, expect, spyOn, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { chooseCell, chosenCell, tableField } from "../../../../../../../../../packages/ui/test/table-field";

const loading = createDomTestHarness();
const { createEditor } = await import("@k2b/editor");
loading.cleanup();

/** The shared editor state the toolbar formats, bound to a test view. */
const editorFor = (view?: import("@codemirror/view").EditorView) => {
  const editor = createEditor();
  if (view) editor.attach(view);
  return editor;
};

/** The button named `label`: by its `aria-label`, or by its words where a v2 menu says its name in them ("Text style: Heading 2"). */
const namedButton = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.replace(/\s+/g, " ").trim()) === label,
  );

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

describe("editor toolbar phone viewport and menus", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const mount = async (coarse = true, height = 508, doc = "word here") => {
    const dom = createDomTestHarness();
    const viewport = Object.assign(new dom.window.EventTarget(), { height, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    Object.defineProperty(dom.document.documentElement, "clientHeight", { configurable: true, value: 844 });
    const media = window.matchMedia("(pointer: coarse)");
    Object.defineProperty(media, "matches", { value: coarse });
    const matchMedia = spyOn(window, "matchMedia").mockReturnValue(media);
    let flowBottom = 844;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectangles = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains("nb-pill")) return originalRect.call(this);
      return new dom.window.DOMRect(0, flowBottom - Number.parseFloat(this.style.marginBottom || "0") - 44, 390, 44);
    });
    const { EditorState } = await import("@codemirror/state");
    const { EditorView } = await import("@codemirror/view");
    const { tableGrid } = await import("@k2b/ui/text-editor");
    const { markdownExtension } = await import("@k2b/editor/markdown");
    const { caretFormat } = await import("./editor-actions");
    const { default: EditorToolbar } = await import("./EditorToolbar");
    const { LocaleProvider } = await import("@k2b/ui");
    const editorHost = dom.document.createElement("div");
    dom.root.append(editorHost);
    const view = new EditorView({
      parent: editorHost,
      state: EditorState.create({ doc, selection: { anchor: 1, head: 4 }, extensions: [markdownExtension(), tableGrid()] }),
    });
    // Focus and keyboard precede the toolbar's listeners, as when switching notes while typing.
    view.focus();
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <EditorToolbar
            connected
            editor={editorFor(view)}
            notebookId="Book01"
            noteId="Note01"
            format={caretFormat(view.state)}
            onUndo={() => {}}
            onRedo={() => {}}
            insert={{ notebookId: "Book01", notebookName: "Budget", openTablePicker: () => {} }}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    const toolbar = dom.root.querySelector<HTMLDivElement>(".nb-pill");
    if (!toolbar) throw new Error("Missing toolbar");
    // Happy DOM has no native popovers. Keep the shim on these menu elements only.
    for (const menu of toolbar.querySelectorAll<HTMLElement>("[popover]")) {
      let open = false;
      const matches = menu.matches.bind(menu);
      Object.defineProperty(menu, "matches", {
        configurable: true,
        value: (selector: string) => (selector === ":popover-open" ? open : matches(selector)),
      });
      menu.showPopover = () => {
        open = true;
      };
      menu.hidePopover = () => {
        open = false;
      };
    }
    return {
      dom,
      view,
      toolbar,
      viewport(values: { height?: number; offsetTop?: number; scale?: number }, event = "resize") {
        Object.assign(viewport, values);
        viewport.dispatchEvent(new dom.window.Event(event));
      },
      windowEvent(event: string, bottom: number) {
        flowBottom = bottom;
        window.dispatchEvent(new Event(event));
      },
      async cleanup() {
        dispose();
        view.destroy();
        // a v2 menu that opened leaves its popup's timers; they run out before the page goes
        await dom.settlePopupTimers();
        rectangles.mockRestore();
        matchMedia.mockRestore();
        dom.cleanup();
      },
    };
  };

  test("mounting with editor focus and an open keyboard lifts immediately", async () => {
    const app = await mount();
    try {
      expect(app.view.hasFocus).toBe(true);
      expect(app.toolbar.style.marginBottom).toBe("336px");
    } finally {
      await app.cleanup();
    }
  });

  test("an open phone keyboard keeps the lift from prose through a nested table cell and toolbar menu", async () => {
    const app = await mount(true, 508, "Prose\n\n| Item | Cost |\n| --- | ---: |\n| Paper | 4 |");
    try {
      expect(app.view.hasFocus).toBe(true);
      expect(app.toolbar.style.marginBottom).toBe("336px");
      const cell = app.view.contentDOM.querySelector<HTMLElement>(".k2b-ste-cell");
      if (!cell) throw new Error("Missing shared table cell");
      chooseCell(cell);
      await Promise.resolve();
      expect(chosenCell(app.view.contentDOM)).toBe(cell);
      expect(app.view.hasFocus).toBe(false);
      expect(app.toolbar.style.marginBottom).toBe("336px");

      const trigger = app.toolbar.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!;
      trigger.dispatchEvent(
        new app.dom.window.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerType: "touch",
        }) as unknown as Event,
      );
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      await Promise.resolve();
      const menu = app.dom.document.getElementById(trigger.getAttribute("aria-controls")!);
      const item = menu?.querySelector<HTMLElement>('[role^="menuitem"]');
      if (!item) throw new Error("Missing toolbar menu item");
      expect(app.dom.document.activeElement === tableField(app.view.contentDOM)).toBe(true);
      expect(app.toolbar.style.marginBottom).toBe("336px");

      const outside = app.dom.document.createElement("button");
      app.dom.root.append(outside);
      outside.focus();
      await Promise.resolve();
      expect(app.toolbar.style.marginBottom).toBe("");
    } finally {
      await app.cleanup();
    }
  });

  test("zooming returns to flow and panning never lifts or scrolls the caret", async () => {
    const app = await mount();
    const dispatch = spyOn(app.view, "dispatch");
    try {
      expect(app.toolbar.style.marginBottom).toBe("336px");
      for (const scale of [2, 0.8]) {
        for (const height of [422, 254]) {
          for (const offsetTop of [0, 300, 80]) {
            app.viewport({ scale, height, offsetTop }, "scroll");
            expect(app.toolbar.style.marginBottom).toBe("");
          }
        }
      }
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      dispatch.mockRestore();
      await app.cleanup();
    }
  });

  test("the hardware-keyboard shortcuts bar and fine pointers stay in flow", async () => {
    for (const [coarse, height] of [
      [true, 789],
      [false, 508],
    ] as const) {
      const app = await mount(coarse, height);
      try {
        expect(app.toolbar.style.marginBottom).toBe("");
      } finally {
        await app.cleanup();
      }
    }
  });

  test("window resize and document scroll refresh the lift", async () => {
    const app = await mount();
    try {
      app.windowEvent("resize", 800);
      expect(app.toolbar.style.marginBottom).toBe("292px");
      app.windowEvent("scroll", 760);
      expect(app.toolbar.style.marginBottom).toBe("252px");
    } finally {
      await app.cleanup();
    }
  });

  test.each([true, false])("both menus preserve the selection and editor focus (coarse: %s)", async (coarse) => {
    const app = await mount(coarse);
    try {
      for (const [label, itemLabel, expectedDoc] of [
        ["Text style: Normal text", "Heading 2", "## word here"],
        ["Insert", "Info", "## word here\n\n:::info\n\n:::\n"],
      ] as const) {
        const trigger = namedButton(app.toolbar, label);
        if (!trigger) throw new Error(`Missing ${label}`);

        // a press as a pointer makes it: pointerdown, mousedown, then a click of one press (detail 1, not a key's 0)
        trigger.dispatchEvent(
          new app.dom.window.PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerType: coarse ? "touch" : "mouse",
          }) as unknown as Event,
        );
        trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
        await Promise.resolve();
        const menu = app.dom.document.getElementById(trigger.getAttribute("aria-controls") || "");
        // a v1 menu's entries are buttons, a v2 menu's are menu items
        const item = Array.from(menu?.querySelectorAll<HTMLElement>('button, [role^="menuitem"]') ?? []).find((entry) =>
          entry.textContent?.includes(itemLabel),
        );
        if (!item) throw new Error(`Missing ${itemLabel}`);
        expect(app.view.hasFocus).toBe(true);
        expect(app.view.state.selection.main.anchor).toBe(label === "Insert" ? 4 : 1);
        expect(app.view.state.selection.main.head).toBe(label === "Insert" ? 7 : 4);

        item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        item.click();
        await Promise.resolve();
        expect(app.view.hasFocus).toBe(true);
        expect(app.view.state.doc.toString()).toBe(expectedDoc);
        expect(app.toolbar.style.marginBottom).toBe(coarse ? "336px" : "");
      }
    } finally {
      await app.cleanup();
    }
  });
});

describe("editor toolbar pointer and keyboard focus", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("keeps keyboard focus styling inside buttons and prevents pointer focus transfer", async () => {
    const dom = createDomTestHarness();
    const style = dom.document.createElement("style");
    style.textContent = `${await read("../../../../../../../../../packages/ui/src/styles/index.css")}\n${await read("../../../../styles/app.css")}`;
    dom.document.head.append(style);
    dom.document.body.classList.add("k2b-ui");
    const { LocaleProvider } = await import("@k2b/ui");
    const { default: EditorToolbar } = await import("./EditorToolbar");
    const dispose = render(
      () => (
        <LocaleProvider locale="de">
          <EditorToolbar
            connected
            editor={editorFor()}
            notebookId="notebook-1"
            noteId="note-1"
            format={{
              bold: false,
              italic: false,
              strikethrough: false,
              highlight: false,
              code: false,
              quote: false,
              codeBlock: false,
              list: null,
              heading: 0,
              indent: false,
              outdent: false,
            }}
            onUndo={() => {}}
            onRedo={() => {}}
            insert={{ notebookId: "Book01", notebookName: "Budget", openTablePicker: () => {} }}
          />
        </LocaleProvider>
      ),
      dom.root,
    );

    try {
      const toolbar = dom.document.querySelector(".notebooks-editor-toolbar");
      const buttons = Array.from(toolbar?.querySelectorAll<HTMLElement>(".k2b-icon-button") ?? []);
      expect(buttons.map((button) => button.getAttribute("aria-label"))).toContain("Fett");
      expect(buttons.length).toBeGreaterThanOrEqual(9);
      for (const button of buttons) {
        button.focus();
        expect(dom.document.activeElement).toBe(button);
        const focused = getComputedStyle(button);
        const label = button.getAttribute("aria-label");
        if (button.tagName === "BUTTON") {
          const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
          button.dispatchEvent(press);
          expect({ label, prevented: press.defaultPrevented }).toEqual({ label, prevented: true });
          expect(dom.document.activeElement).toBe(button);
        }
        expect({ label, outline: focused.outlineStyle, shadow: focused.boxShadow }).toEqual({ label, outline: "none", shadow: "none" });
      }
    } finally {
      dispose();
      dom.cleanup();
    }
  });
});

describe("editor toolbar formats and shortcuts", () => {
  if (isServer) {
    test.skip("needs browser export conditions", () => {});
    return;
  }

  test("pressed formats and current style follow a real editor's caret and selection", async () => {
    const dom = createDomTestHarness();
    const { createSignal } = await import("solid-js");
    const { EditorState } = await import("@codemirror/state");
    const { EditorView } = await import("@codemirror/view");
    const { forceParsing } = await import("@codemirror/language");
    const { markdownExtension } = await import("@k2b/editor/markdown");
    const { caretFormat } = await import("./editor-actions");
    const { default: EditorToolbar, formattingKeymap } = await import("./EditorToolbar");
    const { LocaleProvider } = await import("@k2b/ui");
    const [format, setFormat] = createSignal(caretFormat(EditorState.create()));
    const editorHost = dom.document.createElement("div");
    dom.root.append(editorHost);
    const view = new EditorView({
      parent: editorHost,
      state: EditorState.create({
        extensions: [
          markdownExtension(),
          formattingKeymap({ notebookId: "Book01" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) setFormat(caretFormat(update.state));
          }),
        ],
      }),
    });
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <EditorToolbar
            connected
            editor={editorFor(view)}
            notebookId="Book01"
            noteId="Note01"
            format={format()}
            onUndo={() => {}}
            onRedo={() => {}}
            insert={{ notebookId: "Book01", notebookName: "Budget", openTablePicker: () => {} }}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    const button = (label: string) => {
      const found = namedButton(dom.root, label);
      if (!found) throw new Error(`Missing ${label}`);
      return found;
    };
    const load = (doc: string, anchor: number, head = anchor) => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor, head } });
      forceParsing(view, doc.length, 5000);
      view.dispatch({ selection: { anchor, head } });
      view.focus();
    };
    try {
      // the pill's own toggles; strikethrough, highlight and the numbered list stand in its "⋮" on a fine pointer
      for (const [doc, label, head] of [
        ["**b**", "Bold", 3],
        ["*i*", "Italic", 2],
        ["- item", "Bullet list", 4],
        ["- [ ] item", "Checklist", 8],
        ["`c`", "Inline code", 2],
        ["> q", "Quote", 3],
      ] as const) {
        load(doc, head);
        expect(button(label).getAttribute("aria-pressed")).toBe("true");
        load("plain", 2);
        expect(button(label).getAttribute("aria-pressed")).toBe("false");
      }
      load("## x", 4);
      expect(button("Text style: Heading 2").textContent).toContain("Heading 2");
      for (const [doc, head, style] of [
        ["plain", 2, "Normal text"],
        ["###### x", 8, "Heading 6"],
        ["- item", 4, "Bullet list"],
        ["1. item", 4, "Numbered list"],
        ["- [ ] item", 8, "Checklist"],
        ["> q", 3, "Quote"],
        ["```\ncode\n```", 6, "Code block"],
      ] as const) {
        load(doc, head);
        expect(button(`Text style: ${style}`)).toBeDefined();
      }
      load("plain **bold**", 8, 12);
      expect(button("Bold").getAttribute("aria-pressed")).toBe("true");
      load("word", 2);
      const heading = () =>
        new KeyboardEvent("keydown", { key: "@", code: "Digit2", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
      const first = heading();
      view.contentDOM.dispatchEvent(first);
      expect(first.defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe("## word");
      expect(button("Text style: Heading 2")).toBeDefined();
      view.contentDOM.dispatchEvent(heading());
      expect(view.state.doc.toString()).toBe("word");
      const highlight = new KeyboardEvent("keydown", {
        key: "H",
        keyCode: 72,
        code: "KeyH",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(highlight);
      expect(highlight.defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe("==word==");
      expect(button("Bold").getAttribute("aria-keyshortcuts")).toBe("Control+B");
      // The tooltip names the keys with the shared formatter of @k2b/ui.
      const tooltips = Array.from(dom.root.querySelectorAll('[role="tooltip"]'), (surface) => surface.textContent);
      expect(tooltips).toContain("Bold (Ctrl+B)");
      expect(tooltips).toContain("Checklist (Ctrl+Shift+9)");
      for (const control of dom.root.querySelectorAll(".notebooks-editor-toolbar button, .notebooks-editor-toolbar a")) {
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        control.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
      }
    } finally {
      dispose();
      view.destroy();
      dom.cleanup();
    }
  });
});
