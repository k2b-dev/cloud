import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { MermaidConfig } from "mermaid";
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { codeSpans } from "./_lib/code-spans";
import { type BlockDrawing, drawnBlocks } from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { MermaidEditorPreview, type MermaidPreviewState } from "./mermaid-preview";
import { renderMermaid } from "./mermaid-render";
import { markdownMessages, pageLocale } from "./messages";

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

/** Mermaid is most of an editor's code: it loads with the first diagram that has to be drawn. */
const loadMermaid = async () => (await import("mermaid")).default;

/** Mermaid draws each diagram under a name of its own. */
let drawings = 0;

class DiagramDrawing implements BlockDrawing {
  readonly className = "cm-mermaid-widget !m-0";

  constructor(
    private readonly code: string,
    private readonly options: MermaidOptions,
    private readonly globalSvgCache: Map<string, { svg: string; timestamp: number }>,
  ) {}

  eq(other: DiagramDrawing) {
    return other.code === this.code;
  }

  /** The frame has a fixed height, so the diagram arrives without moving the text below it. */
  html() {
    const { t } = markdownMessages.resolve([this.options.locale ?? pageLocale()]);
    return `<div class="cm-mermaid-frame rounded border border-[var(--ui-border)] bg-[var(--ui-surface)] overflow-hidden" style="height: min(30vh, 400px); min-height: 200px"><div class="flex h-full items-center justify-center gap-2 p-4 text-gray-500"><i class="ti ti-loader animate-spin" aria-hidden="true"></i><span class="text-sm">${escapeHtml(t.loadingDiagram)}</span></div></div>`;
  }

  connect(container: HTMLElement, view: EditorView) {
    const wrapper = container.querySelector<HTMLElement>(".cm-mermaid-frame")!;
    const id = `mermaid-${++drawings}`;
    wrapper.replaceChildren();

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
          exportSvg: () => this.renderExportSvg(id),
        }),
      wrapper,
    );
    let connected = true;
    const show = (next: MermaidPreviewState) => {
      if (connected) setState(next);
    };
    // Only schedule the expensive mermaid.render (~50–200ms Dagre layout) when there is nothing cached to display, and
    // not for a block that is gone again before the person pauses.
    const timer = cached ? undefined : setTimeout(() => void this.renderDiagram(id, show), 500);
    return () => {
      connected = false;
      clearTimeout(timer);
      dispose();
    };
  }

  private async renderDiagram(id: string, show: (state: MermaidPreviewState) => void) {
    try {
      const cacheKey = svgCacheKey(this.code);
      const renderId = `${id}-${Date.now()}`;
      const { svg } = await renderMermaid(await loadMermaid(), this.options.configuration({ dark: isDarkTheme() }), renderId, this.code);

      this.globalSvgCache.set(cacheKey, { svg, timestamp: Date.now() });

      if (this.globalSvgCache.size > SVG_CACHE_MAX) evictOldestSvg(this.globalSvgCache);

      show({ kind: "ready", svg });
    } catch (error) {
      show({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Exports need SVG text labels: HTML labels (foreignObject) taint a canvas and
   *  render poorly outside a browser. */
  private async renderExportSvg(id: string): Promise<string> {
    const config = this.options.configuration({ dark: isDarkTheme() });
    return (await renderMermaid(await loadMermaid(), { ...config, htmlLabels: false }, `${id}-export-${Date.now()}`, this.code)).svg;
  }

  get estimatedHeight() {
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
  const { diagram, showSource } = markdownMessages.resolve([options.locale ?? pageLocale()]).t;
  return drawnBlocks({
    find: (state) =>
      codeSpans(state).fences.flatMap(({ from, to, language, source, code }) =>
        language === "mermaid" ? [{ from, to, source, name: diagram, showSource, drawing: new DiagramDrawing(code, options, cache) }] : [],
      ),
  });
};
