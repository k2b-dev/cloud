import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, type EditorView } from "@codemirror/view";
import type { MermaidConfig } from "mermaid";
import { createComponent, createSignal, type Setter } from "solid-js";
import { render } from "solid-js/web";
import {
  blockWidgetLineNavigationExtension,
  type CursorZoneState,
  cursorZoneStateField,
  placeMarkdownCaret,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import { closesCodeFence, codeFenceLanguage, type MarkdownCodeFence, openingCodeFence } from "./lib/markdown-fences";
import { MermaidEditorPreview, type MermaidPreviewState } from "./mermaid-preview";
import { renderMermaid } from "./mermaid-render";
import { markdownMessages } from "./messages";

const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

const isDarkTheme = () => document.documentElement.classList.contains("dark");

/** Cached drawings carry theme colors, so a theme switch must not reuse them. */
const drawingKey = (code: string) => `${isDarkTheme() ? "dark" : "light"}\n${code}`;

export type MermaidOptions = {
  /** The host's rendering policy and theme colors. */
  configuration: (options: { dark: boolean }) => MermaidConfig;
  /** Heading and file name used by the fullscreen/export controls. */
  title?: (markdown: string) => string | null;
  /** Locale of detached widget roots; omitted uses the inherited UI locale. */
  locale?: string;
};

/** What came of a diagram's source: its SVG, or Mermaid's message about a source it cannot draw. */
type Drawing = Exclude<MermaidPreviewState, { kind: "loading" }>;
type DrawingCache = Map<string, { drawing: Drawing; timestamp: number }>;
const drawingCaches = new WeakMap<MermaidOptions["configuration"], DrawingCache>();
const DRAWING_CACHE_MAX = 50;

const drawingCacheOf = (configuration: MermaidOptions["configuration"]): DrawingCache => {
  let cache = drawingCaches.get(configuration);
  if (!cache) {
    cache = new Map();
    drawingCaches.set(configuration, cache);
  }
  return cache;
};

/** Single-pass min-by-timestamp over the cache. The previous
 *  `Array.from(...).sort()[0]` allocated + sorted the whole map
 *  on every overflow; this is O(n) with no allocation. */
const evictOldestDrawing = (cache: DrawingCache): void => {
  let oldestKey: string | undefined;
  let oldestTs = Number.POSITIVE_INFINITY;
  for (const [key, entry] of cache) {
    if (entry.timestamp < oldestTs) {
      oldestTs = entry.timestamp;
      oldestKey = key;
    }
  }
  if (oldestKey !== undefined) cache.delete(oldestKey);
};

interface MermaidBlockParams {
  code: string;
  id: string;
}

/** Mermaid is most of an editor's code: it loads with the first diagram that has to be drawn. */
const loadMermaid = async () => (await import("mermaid")).default;

const failure = (error: unknown): Drawing => ({ kind: "error", message: error instanceof Error ? error.message : String(error) });

/**
 * Draws one diagram in the page's current theme and keeps what came of it for every editor with the same configuration,
 * also that it cannot be drawn. It rejects only where Mermaid itself does not load.
 */
const drawDiagram = async (code: string, { configuration }: Pick<MermaidOptions, "configuration">, id: string): Promise<Drawing> => {
  const cache = drawingCacheOf(configuration);
  const cacheKey = drawingKey(code);
  const mermaid = await loadMermaid();
  const drawing = await renderMermaid(mermaid, configuration({ dark: isDarkTheme() }), id, code).then(
    ({ svg }): Drawing => ({ kind: "ready", svg }),
    failure,
  );
  cache.set(cacheKey, { drawing, timestamp: Date.now() });
  if (cache.size > DRAWING_CACHE_MAX) evictOldestDrawing(cache);
  return drawing;
};

/** A range of source lines, both from 1 and included. */
type LineRange = { from: number; to: number };

/** The source of each closed diagram in `text` that touches `range`, as the editor reads it. */
const diagramsIn = (text: string, range: LineRange): string[] => {
  const codes: string[] = [];
  const lines = text.split("\n");
  let open: { fence: MarkdownCodeFence; at: number } | null = null;
  for (const [at, line] of lines.entries()) {
    if (!open) {
      const fence = at < range.to && openingCodeFence(line);
      if (fence) open = { fence, at };
    } else if (closesCodeFence(line, open.fence)) {
      if (at >= range.from - 1 && codeFenceLanguage(lines[open.at]!.trimStart()) === "mermaid")
        codes.push(lines.slice(open.at + 1, at).join("\n"));
      open = null;
    }
  }
  return codes;
};

let drawnAhead = 0;

/**
 * Draws the diagrams of `text` before an editor shows it, so they stand there from its first frame; `range` names the
 * lines that it shows first. For a diagram that cannot be drawn, the editor shows the error from its first frame.
 */
export const drawDiagramsAhead = async (
  text: string,
  options: Pick<MermaidOptions, "configuration">,
  range: LineRange = { from: 1, to: Number.POSITIVE_INFINITY },
): Promise<void> => {
  const cache = drawingCacheOf(options.configuration);
  const missing = new Set(diagramsIn(text, range).filter((code) => cache.get(drawingKey(code))?.drawing.kind !== "ready"));
  await Promise.allSettled([...missing].map((code) => drawDiagram(code, options, `mermaid-ahead-${drawnAhead++}`)));
};

class MermaidWidget extends HtmlWidget {
  private code: string;
  private id: string;
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private dispose?: () => void;

  constructor(
    { code, id }: MermaidBlockParams,
    private options: MermaidOptions,
    private drawings: DrawingCache,
  ) {
    super();
    this.code = code;
    this.id = `mermaid-${id}`;
  }

  override eq(other: MermaidWidget) {
    return other.code === this.code;
  }

  /** The frame has a fixed height, so the diagram arrives without moving the text below it. */
  override html() {
    const { t } = markdownMessages.resolve([this.options.locale ?? pageLocale()]);
    return `<div class="cm-mermaid-widget !m-0" contenteditable="false"><div class="rounded border border-[var(--ui-border)] bg-[var(--ui-surface)] overflow-hidden" style="height: min(30vh, 400px); min-height: 200px"><div class="flex h-full items-center justify-center gap-2 p-4 text-gray-500"><i class="ti ti-loader animate-spin" aria-hidden="true"></i><span class="text-sm">${escapeHtml(t.loadingDiagram)}</span></div></div></div>`;
  }

  protected override connect(container: HTMLElement, view: EditorView) {
    const edit = () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(container) }, scrollIntoView: true, effects: placeMarkdownCaret.of() });
      view.focus();
    };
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

    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.replaceChildren();

    const cached = this.drawings.get(drawingKey(this.code));
    // Cache hit: show the SVG straight away and skip mermaid.render. The key is
    // the theme plus `this.code`, so a re-render would produce the same SVG.
    // An error shows straight away as well, and the diagram is tried again behind it:
    // Mermaid loads the code of each kind of diagram on its own, and that may have failed.
    // Bump the timestamp so the LRU reflects "recently used".
    if (cached) cached.timestamp = Date.now();
    const [state, setState] = createSignal<MermaidPreviewState>(cached?.drawing ?? { kind: "loading" });
    this.dispose = render(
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
    // when there is no SVG to display.
    if (cached?.drawing.kind !== "ready") this.debouncedRender(setState);
  }

  /** Called by CM when the widget's DOM is being removed (user
   *  deleted the code block, scrolled it out of the viewport, or
   *  the doc changed enough to invalidate the decoration). Without
   *  this, the 500ms debounced timer keeps a reference to the
   *  detached element and renders into a node that is no longer in
   *  the document — wasted work that piles up on rapid edits. */
  protected override disconnect() {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.dispose?.();
    this.dispose = undefined;
  }

  private debouncedRender(setState: Setter<MermaidPreviewState>) {
    if (this.renderTimer) clearTimeout(this.renderTimer);

    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      void this.renderDiagram(setState);
    }, 500);
  }

  private async renderDiagram(setState: Setter<MermaidPreviewState>) {
    const drawing = await drawDiagram(this.code, this.options, `${this.id}-${Date.now()}`).catch(failure);
    // The same error again leaves its details as the person opened them.
    if (this.dispose)
      setState((shown) => (shown.kind === "error" && drawing.kind === "error" && shown.message === drawing.message ? shown : drawing));
  }

  /** Exports need SVG text labels: HTML labels (foreignObject) taint a canvas and
   *  render poorly outside a browser. */
  private async renderExportSvg(): Promise<string> {
    const config = this.options.configuration({ dark: isDarkTheme() });
    return (await renderMermaid(await loadMermaid(), { ...config, htmlLabels: false }, `${this.id}-export-${Date.now()}`, this.code)).svg;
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
  const cache = drawingCacheOf(options.configuration);
  const decorate = (state: EditorState): CursorZoneState => {
    const decorations: Range<Decoration>[] = [];
    const atomicDecorations: Range<Decoration>[] = [];
    const ranges: { from: number; to: number }[] = [];
    const cursor = revealedSelection(state)?.main;
    let widgetId = 0;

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
              widget: new MermaidWidget(
                {
                  code,
                  id: `${from}-${widgetId++}`,
                },
                options,
                cache,
              ),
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
