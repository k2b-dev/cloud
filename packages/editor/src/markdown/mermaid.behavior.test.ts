import { describe, expect, mock, spyOn, test } from "bun:test";
import { delegateEvents, isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

// happy-dom has no layout for Mermaid; the widget only needs rendered markup.
const renders: { id: string; code: string; htmlLabels: unknown }[] = [];
let htmlLabels: unknown;
mock.module("mermaid", () => ({
  default: {
    initialize: (config: { htmlLabels?: unknown }) => {
      htmlLabels = config.htmlLabels;
    },
    render: async (id: string, code: string) => {
      renders.push({ id, code, htmlLabels });
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40" data-render="${renders.length}"><text>${code}</text></svg>`,
      };
    },
  },
}));

const doc = "# Flow\n\nIntro\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\nOutro";
/** Waits for the widget's 500 ms debounced render, polling so a slow runner does not flake. */
const waitForDiagram = async (root: ParentNode) => {
  for (let waited = 0; waited < 3_000; waited += 20) {
    if (root.querySelector(".cm-mermaid-widget .k2b-zoom-pan svg")) return;
    await Bun.sleep(20);
  }
  throw new Error("Mermaid widget did not render");
};

describe("Mermaid editor widget", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const mount = async (code = "flowchart LR\n  A-->B") => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "keydown", "pointerdown", "pointermove", "pointerup"], dom.document);
    const { EditorState } = await import("@codemirror/state");
    const { forceParsing } = await import("@codemirror/language");
    const { EditorView } = await import("@codemirror/view");
    const { markdownExtension } = await import("./markdown");
    const { mermaidExtension } = await import("./mermaid");
    const view = new EditorView({
      parent: dom.root,
      state: EditorState.create({
        doc: doc.replace("flowchart LR\n  A-->B", code),
        selection: { anchor: 0 },
        extensions: [markdownExtension(), mermaidExtension({ configuration: () => ({}), title: () => "Flow" })],
      }),
    });
    // The first parse has a ~20 ms budget and can stop before the fenced block on a busy machine.
    // forceParsing finishes it and dispatches the tree, so the widget exists before any assertion.
    if (!forceParsing(view, view.state.doc.length, 5000)) throw new Error("Markdown did not finish parsing");
    return { dom, view };
  };

  test("a diagram stays when its widget is drawn a second time before the first element is dropped", async () => {
    const { dom, view } = await mount();
    try {
      await waitForDiagram(dom.root);
      const { EditorView, WidgetType } = await import("@codemirror/view");
      const widgets = view.state.facet(EditorView.decorations).flatMap((set) => {
        const found: InstanceType<typeof WidgetType>[] = [];
        if (typeof set !== "function")
          for (let cursor = set.iter(); cursor.value; cursor.next()) {
            const { widget } = cursor.value.spec;
            if (widget instanceof WidgetType) found.push(widget);
          }
        return found;
      });
      expect(widgets).toHaveLength(1);
      const [first, second] = [widgets[0]!.toDOM(view), widgets[0]!.toDOM(view)];
      expect(second.querySelector(".k2b-zoom-pan svg")).not.toBeNull();
      widgets[0]!.destroy(first);
      expect(first.querySelector(".k2b-zoom-pan svg")).toBeNull();
      expect(second.querySelector(".k2b-zoom-pan svg")).not.toBeNull();
      widgets[0]!.destroy(second);
    } finally {
      view.destroy();
      dom.cleanup();
    }
  });

  test("renders a zoomable diagram with hover controls and disposes it with the widget", async () => {
    const { dom, view } = await mount("flowchart LR\n  C-->D");
    try {
      const widget = () => dom.root.querySelector<HTMLElement>(".cm-mermaid-widget");
      expect(widget()?.textContent).toContain("Loading diagram");
      await waitForDiagram(dom.root);
      const viewport = widget()!.querySelector<HTMLElement>(".k2b-zoom-pan")!;
      expect(viewport.dataset.controls).toBe("hover");
      expect(viewport.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 80 40");
      expect(viewport.querySelector('button[aria-label="Open fullscreen"]')).not.toBeNull();

      view.destroy();
      // The Solid root is gone with the widget: no stray viewport keeps listening.
      expect(dom.document.querySelector(".k2b-zoom-pan")).toBeNull();
    } finally {
      dom.cleanup();
    }
  });

  test("text above moves a diagram with what is open in it, and its button shows the source where it stands now", async () => {
    const { dom, view } = await mount("flowchart LR\n  G-->H");
    try {
      await waitForDiagram(dom.root);
      const widget = dom.root.querySelector<HTMLElement>(".cm-mermaid-widget")!;
      view.dispatch({ changes: { from: 0, insert: "Before\n\n" } });
      expect(dom.root.querySelector(".cm-mermaid-widget") === widget).toBe(true);
      widget.querySelector<HTMLButtonElement>('button[aria-label="Show source"]')!.click();
      expect(dom.root.querySelector(".cm-mermaid-widget")).toBeNull();
      expect(view.state.selection.main.anchor).toBe(view.state.doc.toString().indexOf("```mermaid"));
      view.destroy();
      expect(dom.document.querySelector(".k2b-zoom-pan")).toBeNull();
    } finally {
      dom.cleanup();
    }
  });

  test("a widget destroyed before its debounce never renders", async () => {
    const before = renders.length;
    const { dom, view } = await mount("flowchart LR\n  E-->F");
    view.destroy();
    await Bun.sleep(600);
    expect(renders.length).toBe(before);
    dom.cleanup();
  });

  test("a press marks the diagram at fit; zoomed in, and on its controls, the press is the diagram's own", async () => {
    const { dom, view } = await mount();
    try {
      await waitForDiagram(dom.root);
      const press = (target: Element) =>
        target.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event);
      const widget = dom.root.querySelector<HTMLElement>(".cm-mermaid-widget")!;
      const viewport = widget.querySelector<HTMLElement>(".k2b-zoom-pan")!;
      const zoomIn = widget.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
      press(zoomIn);
      zoomIn.click();
      expect(viewport.dataset.zoomed).toBe("true");
      press(viewport.querySelector("svg")!);
      expect(view.state.selection.main.empty).toBe(true);

      widget.querySelector<HTMLButtonElement>('button[aria-label="Reset zoom"]')!.click();
      expect(viewport.hasAttribute("data-zoomed")).toBe(false);
      press(viewport.querySelector("svg")!);
      const { from, to } = view.state.selection.main;
      expect(view.state.sliceDoc(from, to)).toStartWith("```mermaid");
      expect(widget.isConnected).toBe(true);
      expect(widget.classList.contains("cm-drawn-block--marked")).toBe(true);
    } finally {
      view.destroy();
      dom.cleanup();
    }
  });

  test("exports render SVG text labels", async () => {
    const { dom, view } = await mount("flowchart LR\n  G-->H");
    try {
      await waitForDiagram(dom.root);
      const { files } = await import("@k2b/stdlib/browser");
      const saved: string[] = [];
      const download = spyOn(files, "downloadFileFromContent").mockImplementation((_content, filename) => void saved.push(filename));
      const globals = globalThis as unknown as Record<string, unknown>;
      globals.DOMParser = dom.window.DOMParser;
      globals.XMLSerializer = dom.window.XMLSerializer;
      try {
        dom.root.querySelector<HTMLButtonElement>('button[aria-label="Open fullscreen"]')!.click();
        await Bun.sleep(20);
        const dialog = dom.document.querySelector("dialog")!;
        expect(dialog.querySelector("h2")?.textContent).toBe("Flow");
        expect(dialog.querySelector(".k2b-zoom-pan svg")).not.toBeNull();
        const svgAction = Array.from(dialog.querySelectorAll<HTMLButtonElement>(".k2b-dialog__actions button")).find(
          (button) => button.textContent?.trim() === "Download SVG",
        )!;
        svgAction.click();
        for (let waited = 0; waited < 2_000 && saved.length === 0; waited += 10) await Bun.sleep(10);
        expect(saved).toEqual(["Flow.svg"]);
        const exported = renders.at(-1)!;
        expect(exported.code).toBe("flowchart LR\n  G-->H");
        expect(exported.htmlLabels).toBe(false);
        dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
        await Bun.sleep(20);
      } finally {
        download.mockRestore();
        delete globals.DOMParser;
        delete globals.XMLSerializer;
      }
    } finally {
      view.destroy();
      dom.cleanup();
    }
  });
});
