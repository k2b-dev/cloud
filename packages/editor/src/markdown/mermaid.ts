import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, type EditorView, WidgetType } from "@codemirror/view";
import mermaid, { type MermaidConfig } from "mermaid";
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  blockWidgetLineNavigationExtension,
  type CursorZoneState,
  cursorZoneStateField,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { drawnBlockRemoved, onDrawnBlockRemoved, showBlockSource } from "./_lib/drawn-block";
import { codeFenceLanguage } from "./lib/markdown-fences";
import { MermaidEditorPreview, type MermaidPreviewState } from "./mermaid-preview";
import { renderMermaid } from "./mermaid-render";

const isDarkTheme = () => document.documentElement.classList.contains("dark");

/** Cached SVGs carry theme colors, so a theme switch must not reuse them. */
const svgCacheKey = (code: string) => `${isDarkTheme() ? "dark" : "light"}\n${code}`;

export type MermaidOptions = {
  /** The host's rendering policy and theme colors. */
  configuration: (options: { dark: boolean }) => MermaidConfig;
  /** Heading and file name used by the fullscreen/export controls. */
  title?: (markdown: string) => string | null;
  /** Locale of detached widget roots; omitted uses the inherited UI locale. */
  locale?: string;
};

const svgCaches = new WeakMap<MermaidOptions["configuration"], Map<string, { svg: string; timestamp: number }>>();
const SVG_CACHE_MAX = 50;

/** Single-pass min-by-timestamp over the cache. The previous
 *  `Array.from(...).sort()[0]` allocated + sorted the whole map
 *  on every overflow; this is O(n) with no allocation. */
const evictOldestSvg = (globalSvgCache: Map<string, { svg: string; timestamp: number }>): void => {
  let oldestKey: string | undefined;
  let oldestTs = Number.POSITIVE_INFINITY;
  for (const [key, entry] of globalSvgCache) {
    if (entry.timestamp < oldestTs) {
      oldestTs = entry.timestamp;
      oldestKey = key;
    }
  }
  if (oldestKey !== undefined) globalSvgCache.delete(oldestKey);
};

/** Mermaid draws into an element with this id, which must be unique in the page. */
let renders = 0;
const nextRenderId = () => `mermaid-${++renders}-${Date.now()}`;

class MermaidWidget extends WidgetType {
  constructor(
    private code: string,
    private options: MermaidOptions,
    private globalSvgCache: Map<string, { svg: string; timestamp: number }>,
  ) {
    super();
  }

  override eq(other: MermaidWidget) {
    return other.code === this.code;
  }

  override toDOM(view: EditorView) {
    const container = document.createElement("div");
    container.className = "cm-mermaid-widget !m-0";
    container.setAttribute("contenteditable", "false");
    const edit = () => showBlockSource(view, container);
    // At fit a press edits the source, as it always has. Zoomed in, a press
    // may start a pan, so only a click without dragging edits.
    const zoomedIn = () => container.querySelector(".k2b-zoom-pan[data-zoomed]") !== null;
    const onControl = (event: Event) => event.target instanceof Element && event.target.closest("button") !== null;
    container.onmousedown = (event) => {
      if (onControl(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!zoomedIn()) edit();
    };
    container.onclick = (event) => {
      if (!onControl(event) && zoomedIn()) edit();
    };

    const wrapper = document.createElement("div");
    wrapper.className = "rounded border border-[var(--ui-border)] bg-[var(--ui-surface)] overflow-hidden";
    wrapper.style.height = "min(30vh, 400px)";
    wrapper.style.minHeight = "200px";

    const cached = this.globalSvgCache.get(svgCacheKey(this.code));
    // Cache hit: show the SVG straight away and skip mermaid.render. The key is
    // the theme plus `this.code`, so a re-render would produce the same SVG.
    // Bump the timestamp so the LRU reflects "recently used".
    if (cached) cached.timestamp = Date.now();
    const [state, setState] = createSignal<MermaidPreviewState>(cached ? { kind: "ready", svg: cached.svg } : { kind: "loading" });
    const dispose = render(
      () =>
        createComponent(MermaidEditorPreview, {
          state,
          title: () => this.options.title?.(view.state.doc.toString()) ?? null,
          configuration: this.options.configuration,
          locale: this.options.locale,
          exportSvg: () => this.renderExportSvg(),
        }),
      wrapper,
    );
    // Only schedule the expensive mermaid.render (~50–200ms Dagre layout)
    // when there is nothing cached to display.
    let drawn = true;
    const timer = cached
      ? undefined
      : setTimeout(
          () =>
            void this.renderDiagram((state) => {
              if (drawn) setState(state);
            }),
          500,
        );
    // The pending drawing keeps a reference to the element; a removed one must not render into a detached node.
    onDrawnBlockRemoved(container, () => {
      drawn = false;
      clearTimeout(timer);
      dispose();
    });

    container.appendChild(wrapper);
    return container;
  }

  /** The code block was deleted or changed, or it scrolled out of the drawn part of the note. */
  override destroy(dom: HTMLElement) {
    drawnBlockRemoved(dom);
  }

  private async renderDiagram(setState: (state: MermaidPreviewState) => void) {
    try {
      const cacheKey = svgCacheKey(this.code);
      const { svg } = await renderMermaid(mermaid, this.options.configuration({ dark: isDarkTheme() }), nextRenderId(), this.code);

      this.globalSvgCache.set(cacheKey, { svg, timestamp: Date.now() });

      if (this.globalSvgCache.size > SVG_CACHE_MAX) evictOldestSvg(this.globalSvgCache);

      setState({ kind: "ready", svg });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Exports need SVG text labels: HTML labels (foreignObject) taint a canvas and
   *  render poorly outside a browser. */
  private async renderExportSvg(): Promise<string> {
    const config = this.options.configuration({ dark: isDarkTheme() });
    return (await renderMermaid(mermaid, { ...config, htmlLabels: false }, nextRenderId(), this.code)).svg;
  }

  override ignoreEvent() {
    return true;
  }

  override get estimatedHeight() {
    // The frame is min(30vh, 400px), with a 200px minimum; it includes its border.
    return Math.max(200, Math.min(window.innerHeight * 0.3, 400));
  }
}

export const mermaidExtension = (options: MermaidOptions): Extension => {
  let globalSvgCache = svgCaches.get(options.configuration);
  if (!globalSvgCache) {
    globalSvgCache = new Map();
    svgCaches.set(options.configuration, globalSvgCache);
  }
  const cache = globalSvgCache;
  const decorate = (state: EditorState): CursorZoneState => {
    const decorations: Range<Decoration>[] = [];
    const atomicDecorations: Range<Decoration>[] = [];
    const ranges: { from: number; to: number }[] = [];
    const cursor = revealedSelection(state)?.main;

    syntaxTree(state).iterate({
      enter: ({ type, from, to }) => {
        if (type.name === "FencedCode") {
          const text = state.doc.sliceString(from, to);
          const lines = text.split("\n");
          const language = codeFenceLanguage(lines[0] ?? "");

          if (language === "mermaid") {
            ranges.push({ from, to });
            if (selectionIntersectsRange(cursor, from, to)) return false;
            const code = lines.slice(1, -1).join("\n");
            const decoration = Decoration.replace({
              widget: new MermaidWidget(code, options, cache),
              block: true,
            }).range(from, to);
            decorations.push(decoration);
            atomicDecorations.push(decoration);
          }
        }
      },
    });

    return {
      decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
      atomicDecorations: atomicDecorations.length > 0 ? RangeSet.of(atomicDecorations, true) : Decoration.none,
      ranges,
      hasSyntax: ranges.length > 0,
    };
  };

  const mermaidField = cursorZoneStateField(decorate);

  return [mermaidField, blockWidgetLineNavigationExtension(mermaidField, (value) => value.atomicDecorations)];
};
