import { setDiagnostics } from "@codemirror/lint";
import { type EditorState, type Extension, StateEffect, StateField, type Text, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { query, timed } from "@k2b/stdlib/solid";
import { Button } from "@k2b/ui";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { type BlockDrawing, drawnBlocks, noteText, type SourceBlock } from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import {
  chartBlockFrame,
  type MarkdownChartOptions,
  notebookChartFrameHtml,
  notebookChartHeight,
  parseNotebookChartBlocks,
  renderNotebookChartFigure,
} from "./lib/chart-blocks";
import { renderedHeadingLine } from "./lib/heading-anchors";
import { literalMarkdownLines } from "./lib/markdown-context";
import { extractNotebookDirectiveRanges } from "./lib/query-blocks";
import { enhanceNotebookCharts } from "./notebook-charts";

export type BlockPreviewResult = {
  markdown: string;
  blocks: Array<{ line: number; html: string }>;
  diagnostics: Array<{ line: number; message: string }>;
  headings: Array<{ id: string; line: number }>;
};

export type BlockPreviewRange = ReturnType<typeof extractNotebookDirectiveRanges>[number];
export type BlockPreviewMessages = Record<
  BlockPreviewRange["type"] | "loading" | "failed" | "savedChanged" | "reload" | "headingUnavailable" | "showSource" | "retry",
  string
>;
export type BlockPreviewPlaceholder = {
  /** Source identity used when deciding whether the existing widget can be kept. */
  key: string;
  /** The block's own title, for its name. */
  title?: string;
  estimatedHeight: number;
  html: (status: string) => string;
};
type PreviewDrawingOptions = {
  readOnly: boolean;
  charts: MarkdownChartOptions;
  messages: (locale: string) => BlockPreviewMessages;
  placeholder?: (block: BlockPreviewRange, source: string, locale: string, readOnly: boolean) => BlockPreviewPlaceholder | null;
  enhance?: (content: HTMLElement, view: EditorView, block: BlockPreviewRange, locale: string, source: string) => () => void;
};
export type BlockPreviewOptions = PreviewDrawingOptions & {
  source: Accessor<string>;
  /** The blocks of `initialMarkdown` the page already brought show at once. Where it brought all, none is asked for. */
  initial?: { result: BlockPreviewResult; complete: boolean };
  initialMarkdown: string;
  view: Accessor<EditorView | undefined>;
  enabled: Accessor<boolean>;
  locale: Accessor<string>;
  load: (markdown: string | undefined, pages: ReadonlyMap<number, number>, signal: AbortSignal) => Promise<BlockPreviewResult>;
  subscribe?: (context: { invalidate: () => Promise<void>; active: () => boolean }) => () => void;
};

type ChartFrame = NonNullable<ReturnType<typeof chartBlockFrame>>;
type PreviewSnapshot = {
  result?: BlockPreviewResult;
  failed: boolean;
  locale: string;
  retry: () => void;
  /** Shows another page of the query that starts on this line. */
  turnPage: (line: number, page: number) => void;
  /** What a paged query keeps when its widget is replaced: the focused page button and the tallest height shown. */
  pager: QueryPagerMemory;
};

type QueryPagerMemory = { focus: { key: string; index: number } | null; heights: Map<string, number> };

const previewEffect = StateEffect.define<PreviewSnapshot>();

class PreviewDrawing implements BlockDrawing {
  readonly className = "cm-query-block-widget";

  constructor(
    private options: PreviewDrawingOptions,
    private block: BlockPreviewRange,
    private source: string,
    private snapshot: PreviewSnapshot,
    private latest: LatestDrawings,
    private drawing: string | undefined,
    private diagnostic?: string,
    private staleReadOnly = false,
    /** A chart's title, kind and drawn height from its source: the frame stands while its drawing loads or fails. */
    private chart: ChartFrame | null = null,
    private placeholder: BlockPreviewPlaceholder | null = null,
    /** How many headings contents will list, as long as they are not drawn. */
    private headings = 0,
  ) {}

  /** The place in the text is no part of it: text above moves the block, and its element stays with what is open in it. */
  eq(other: PreviewDrawing) {
    return (
      other.block.type === this.block.type &&
      other.drawing === this.drawing &&
      other.diagnostic === this.diagnostic &&
      other.staleReadOnly === this.staleReadOnly &&
      other.chart?.kind === this.chart?.kind &&
      other.chart?.area === this.chart?.area &&
      other.chart?.title === this.chart?.title &&
      other.chart?.subtitle === this.chart?.subtitle &&
      other.placeholder?.key === this.placeholder?.key &&
      other.chart?.height === this.chart?.height &&
      other.headings === this.headings &&
      other.snapshot.failed === this.snapshot.failed &&
      other.snapshot.locale === this.snapshot.locale
    );
  }

  html() {
    const t = this.options.messages(this.snapshot.locale);
    const drawn = this.drawing !== undefined && !this.snapshot.failed ? this.drawing : null;
    const waiting = this.snapshot.failed ? t.failed : this.staleReadOnly ? t.savedChanged : t.loading;
    const status = escapeHtml(this.snapshot.failed || this.staleReadOnly ? waiting : (this.diagnostic ?? waiting));
    let content = drawn ?? this.placeholder?.html(waiting);
    let quiet = "";
    if (content === undefined && this.chart) {
      // The frame keeps the drawn chart's height, so loading, a failure or a reload message never moves the note.
      content = notebookChartFrameHtml(
        this.chart,
        `<p class="notebook-book-chart__status text-sm text-dimmed" role="status">${status}</p>`,
        { locale: this.snapshot.locale },
      ).replace(/(class="k2b-balance-flow__status"[^>]*>\s*<p[^>]*>)[^<]*/, (_match, start: string) => start + status);
    } else if (content === undefined) {
      content = status;
      quiet = ' role="status"';
    }
    // A message stands in the room that the list takes.
    const room = quiet ? ` style="min-height:${this.estimatedHeight - 66}px"` : "";
    const body = `<div class="cm-query-block-preview notebook-book-content${quiet ? " text-sm text-dimmed" : ""}"${quiet}${room}>`;
    // A chart's title row already holds its icon group; any other block gets a row of its own above the preview.
    const row = content.includes('<div class="notebook-book-chart__actions"></div>') ? "" : '<div class="cm-query-block-actions"></div>';
    return `${row}${body}${content}</div>`;
  }

  connect(wrapper: HTMLElement, view: EditorView, from: () => number) {
    const { source } = this;
    let connected = true;
    let restoreCharts: (() => void) | undefined;
    let restoreMaps: (() => void) | undefined;
    const block: BlockPreviewRange = {
      ...this.block,
      get from() {
        return from();
      },
      get to() {
        return from() + source.length;
      },
      get line() {
        return view.state.doc.lineAt(from()).number;
      },
    };
    const t = this.options.messages(this.snapshot.locale);
    const content = wrapper.querySelector<HTMLElement>(".cm-query-block-preview")!;
    const controls = wrapper.querySelector<HTMLElement>(".notebook-book-chart__actions, .cm-query-block-actions")!;
    controls.replaceChildren();
    if (this.drawing !== undefined && !this.snapshot.failed) {
      // A drawn chart gets the same tooltips, table and Copy data as in Book.
      restoreCharts = enhanceNotebookCharts(content, this.snapshot.locale, this.options.charts);
      // Host enhancements mount after CodeMirror attaches the preview (for example a themed map).
      queueMicrotask(() => {
        if (!connected || !content.isConnected) return;
        restoreMaps = this.options.enhance?.(content, view, block, this.snapshot.locale, source);
      });
    }
    const memory = this.snapshot.pager;
    // A paged list never gets shorter while it stays open, so turning to a short last page moves nothing below it.
    const height = memory.heights.get(source);
    if (height && content.querySelector(".notebook-query-pager")) content.style.minHeight = `${height}px`;
    if (content.querySelector(".notebook-query-pager")) {
      // The replaced widget records its focused button while the editor removes it, after this one is built.
      queueMicrotask(() => {
        const pending = memory.focus;
        if (pending?.key !== source) return;
        memory.focus = null;
        // Focus returns only if it was lost with the old buttons; a reader who moved on keeps their place.
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        const buttons = content.querySelectorAll<HTMLButtonElement>("button[data-query-page]");
        const button = buttons[pending.index]?.disabled ? buttons[1 - pending.index] : buttons[pending.index];
        if (button?.isConnected) button.focus({ preventScroll: true });
      });
    }
    const dispose =
      this.staleReadOnly || this.snapshot.failed
        ? render(
            () => (
              <>
                {this.staleReadOnly && (
                  <Button size="xs" variant="ghost" onClick={() => window.location.reload()}>
                    {t.reload}
                  </Button>
                )}
                {this.snapshot.failed && (
                  <Button size="xs" variant="ghost" onClick={this.snapshot.retry}>
                    {t.retry}
                  </Button>
                )}
              </>
            ),
            controls,
          )
        : undefined;
    wrapper.addEventListener("click", (event) => {
      const pager = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-query-page]") : null;
      if (pager) {
        event.preventDefault();
        event.stopPropagation();
        const page = Number(pager.dataset.queryPage);
        if (pager.disabled || !Number.isInteger(page) || page < 1) return;
        // Safari does not focus a clicked button; the page that arrives returns focus to it.
        pager.focus({ preventScroll: true });
        this.snapshot.turnPage(block.line, page);
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      const href = anchor?.getAttribute("href");
      if (!href?.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      const { result } = this.latest;
      const line = result && renderedHeadingLine(result, href.slice(1), noteText(view.state.doc));
      if (!line) {
        content.querySelector(".cm-query-heading-unavailable")?.remove();
        const status = document.createElement("p");
        status.className = "cm-query-heading-unavailable text-sm text-dimmed";
        status.setAttribute("role", "status");
        status.textContent = t.headingUnavailable;
        content.append(status);
        return;
      }
      view.dispatch({ selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true });
      view.focus();
    });
    return () => {
      connected = false;
      const pagerButtons = [...content.querySelectorAll<HTMLButtonElement>("button[data-query-page]")];
      if (pagerButtons.length > 0) {
        memory.heights.set(source, Math.max(memory.heights.get(source) ?? 0, content.offsetHeight));
        const focused = pagerButtons.indexOf(document.activeElement as HTMLButtonElement);
        if (focused >= 0) memory.focus = { key: source, index: focused };
      }
      dispose?.();
      restoreCharts?.();
      restoreMaps?.();
    };
  }

  get estimatedHeight() {
    // Widget margins, border and padding (34px), the title row beside the chart's 28px controls and the kind's fixed
    // frame (app.css).
    if (this.placeholder) return this.placeholder.estimatedHeight;
    if (this.chart) {
      // Bars that need more room than the frame name it, in the placeholder and in the drawing.
      const { height } = this.chart;
      const own = typeof height === "number" ? height : Number(/--notebook-chart-height:([\d.]+)px/.exec(this.drawing ?? "")?.[1] ?? 0);
      return 34 + (this.chart.subtitle ? 44 : 28) + 8 + (this.chart.kind === "stat" ? 160 : Math.max(288, own));
    }
    // Contents and a list of notes are lines of text: the widget's 34px, the 28px row of the source switch and the
    // list's margins around them.
    const lines = this.drawing?.match(/<li[ >]/g)?.length ?? this.headings;
    if (this.block.type === "toc" || lines) return 94 + 25.59 * Math.max(1, lines);
    // Query tables have 14px / 21px text, 16px cell padding and row dividers;
    // the 28px source switch, widget padding/border and table spacing add 69px, the space around the frame 16px.
    // The truncated count paragraph inherits 16px / 1.6 text (25.6px) in
    // `.cm-query-block-preview.notebook-book-content` and 1rem block margins
    // from app.css. Its top margin collapses with the table's bottom margin,
    // so it adds one line plus one 16px margin: 41.6px.
    const rows = this.drawing?.match(/<tr(?:\s|>)/g)?.length ?? 0;
    // The page buttons of a paged query add a 28px row and its 8px top margin.
    const countHeight = this.drawing?.includes('<p class="notebook-book-empty">')
      ? 41.6
      : this.drawing?.includes('class="notebook-query-pager"')
        ? 36
        : 0;
    return rows ? rows * 38 + 85 + countHeight : 140;
  }
}

/**
 * The last drawing of each block, by its source and its place among blocks with the same source: an edit elsewhere keeps
 * it until the new preview arrives, so nothing below it moves. `result` is the last one, also while the note's text is
 * ahead of it: a block that stays the same keeps its element, with a menu that is open there, and reads it from here.
 */
type LatestDrawings = { current: Map<string, string>; result?: BlockPreviewResult };

const findPreviews = (options: PreviewDrawingOptions, state: EditorState, next: PreviewSnapshot, latest: LatestDrawings): SourceBlock[] => {
  const document = noteText(state.doc);
  const result = next.result?.markdown === document ? next.result : undefined;
  const blocks = extractNotebookDirectiveRanges(document);
  const t = options.messages(next.locale);
  latest.result = next.result;
  const seen = new Map<string, number>();
  const keys = blocks.map((block) => {
    const source = document.slice(block.from, block.to);
    const nth = seen.get(source) ?? 0;
    seen.set(source, nth + 1);
    return `${nth} ${source}`;
  });
  if (result)
    latest.current = new Map(
      blocks.flatMap((block, index) => {
        // Without the right to write, only a chart stands beside the message that the saved note has changed.
        const html =
          block.type === "chart" || !options.readOnly ? result.blocks.find((entry) => entry.line === block.line)?.html : undefined;
        return html === undefined ? [] : [[keys[index]!, html] as const];
      }),
    );
  // A placeholder reserves the height its drawing will take; the note's charts are read once, and only for one.
  let heights: Map<number, number | string | undefined> | undefined;
  const heightAt = (line: number) => {
    heights ??= new Map(
      parseNotebookChartBlocks(document, options.charts).blocks.map((entry) => [entry.line, notebookChartHeight(entry.input, next.locale)]),
    );
    return heights.get(line);
  };
  let depths: number[] | undefined;
  /** The headings between the two depths that a contents block names. */
  const headingsIn = (source: string) => {
    if (!depths) {
      const literal = literalMarkdownLines(document);
      depths = document
        .split("\n")
        .flatMap((line, index) => (literal.has(index) ? [] : (/^ {0,3}(#{1,6})[ \t]/.exec(line)?.[1]!.length ?? [])));
    }
    const depth = (key: string, otherwise: number) =>
      Number(new RegExp(`^${key}-depth[ \\t]*:[ \\t]*(\\d)`, "m").exec(source)?.[1] ?? otherwise);
    const [min, max] = [depth("min", 1), depth("max", 6)];
    return depths.filter((heading) => heading >= min && heading <= max).length;
  };
  return blocks.map((block, index) => {
    const source = document.slice(block.from, block.to);
    // The line is for Book's page buttons. Here it would draw a list again for every line that is written above it.
    const html = (result?.blocks.find((entry) => entry.line === block.line)?.html ?? latest.current.get(keys[index]!))?.replace(
      / data-query-line="\d+"/g,
      "",
    );
    const placeholder = options.placeholder?.(block, source, next.locale, state.readOnly) ?? null;
    const frame =
      block.type === "chart" ? chartBlockFrame(source.split("\n").slice(1, block.closed ? -1 : undefined), options.charts) : null;
    // A failed refresh shows the placeholder in place of a kept drawing: it keeps that drawing's height too.
    const height = frame && (html === undefined || next.failed) ? heightAt(block.line) : undefined;
    const chart = frame && height ? { ...frame, height } : frame;
    const diagnostic = result?.diagnostics
      .filter((entry) => entry.line >= block.line && entry.line <= state.doc.lineAt(block.to).number)
      .map((entry) => entry.message)
      .join("\n");
    const title = chart?.title ?? placeholder?.title;
    return {
      from: block.from,
      to: block.to,
      source,
      name: title ? `${t[block.type]}: ${title}` : t[block.type],
      showSource: t.showSource,
      drawing: new PreviewDrawing(
        options,
        block,
        source,
        next,
        latest,
        html,
        (html === undefined && diagnostic) || undefined,
        options.readOnly && !!next.result && !result,
        chart,
        placeholder,
        block.type === "toc" && html === undefined ? headingsIn(source) : 0,
      ),
    };
  });
};

/** The blocks of a page without a view: what the editor draws while its first result is `result`. */
export const staticBlockPreviews = (
  options: PreviewDrawingOptions & { locale: string; result: BlockPreviewResult | undefined },
): Extension => {
  const snapshot: PreviewSnapshot = {
    result: options.result,
    failed: false,
    locale: options.locale,
    retry: () => {},
    turnPage: () => {},
    pager: { focus: null, heights: new Map() },
  };
  return drawnBlocks({ find: (state) => findPreviews(options, state, snapshot, { current: new Map() }) });
};

/** A person holds a button of a block down, or has opened one of its menus. */
const blockInUse = (view: EditorView): boolean =>
  !!view.contentDOM.querySelector('.cm-query-block-widget :is(:active, [aria-haspopup][aria-expanded="true"])');

/** A single Solid-owned canonical query serves all blocks in one editor. */
export function createBlockPreviews(options: BlockPreviewOptions): { extension: Extension; listener: Extension } {
  const [markdown, setMarkdown] = createSignal(options.initialMarkdown.replace(/\r\n?/g, "\n"));
  // The text is read once the person pauses, not on every key.
  let edited: Text | undefined;
  const readEdited = () => {
    if (edited) setMarkdown(edited.toString());
    edited = undefined;
  };
  // The page each query shows, by its source line, while this note is open.
  const [pages, setPages] = createSignal<ReadonlyMap<number, number>>(new Map());
  const pager: QueryPagerMemory = { focus: null, heights: new Map() };
  // Only the queries in the note keep a page; lines left behind by edits are dropped before the next request.
  const currentPages = () => {
    const lines = new Set(
      extractNotebookDirectiveRanges(markdown())
        .filter((block) => block.type === "query")
        .map((block) => block.line),
    );
    return new Map([...pages()].filter(([line]) => lines.has(line)));
  };
  const [ready, setReady] = createSignal(true);
  const hasBlocks = createMemo(() => extractNotebookDirectiveRanges(markdown()).length > 0);
  const previews = query.create({
    source: options.source,
    ...(options.initial?.complete ? { initial: { source: options.source(), data: options.initial.result } } : {}),
    enabled: () => options.enabled() && hasBlocks() && ready(),
    load: (_source, { abortSignal }) => options.load(options.readOnly ? undefined : markdown(), currentPages(), abortSignal),
    subscribe: ({ invalidate }) => options.subscribe?.({ invalidate, active: () => options.enabled() && hasBlocks() }),
  });
  const update = timed.debounce(() => {
    readEdited();
    setReady(true);
    if (hasBlocks()) void previews.invalidate().catch(() => undefined);
    else previews.abort();
  }, 300);
  const turnPage = (line: number, page: number) => {
    readEdited();
    setPages(() => currentPages().set(line, page));
    void previews.invalidate().catch(() => undefined);
  };
  const snapshotOf = (result: BlockPreviewResult | undefined, failed: boolean): PreviewSnapshot => ({
    result,
    failed,
    locale: options.locale(),
    retry: () => {
      readEdited();
      void previews.refresh();
    },
    turnPage,
    pager,
  });
  let snapshot: PreviewSnapshot = snapshotOf(options.initial?.result, false);
  const latest: LatestDrawings = { current: new Map() };
  /** What the blocks are drawn from, besides the text. */
  const field = StateField.define<PreviewSnapshot>({
    create: () => snapshot,
    update: (value, tr) => tr.effects.findLast((effect) => effect.is(previewEffect))?.value ?? value,
  });
  /** Whether the note marks a line with a problem. */
  let marked = false;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  // One change to the editor at most: every change costs a layout.
  let queued: { view: EditorView; previews: boolean } | undefined;
  const show = (view: EditorView, previews: boolean) => {
    if (queued) {
      queued = { view, previews: previews || queued.previews };
      return;
    }
    queued = { view, previews };
    const draw = () => {
      const next = queued!;
      if (disposed) return;
      const { view } = next;
      // A new drawing replaces the element, and with it the press or the menu.
      if (blockInUse(view)) return void setTimeout(draw, 100);
      queued = undefined;
      const specs: TransactionSpec[] = [];
      if (next.previews && view.state.field(field, false)) specs.push({ effects: previewEffect.of(snapshot) });
      const diagnostics = snapshot.result?.markdown === noteText(view.state.doc) ? snapshot.result.diagnostics : [];
      if (marked || diagnostics.length > 0) {
        marked = diagnostics.length > 0;
        specs.push(
          setDiagnostics(
            view.state,
            diagnostics.map((diagnostic) => {
              const line = view.state.doc.line(Math.max(1, Math.min(diagnostic.line, view.state.doc.lines)));
              return { from: line.from, to: line.to, severity: "error", message: diagnostic.message };
            }),
          ),
        );
      }
      if (specs.length > 0) view.dispatch(...specs);
    };
    queueMicrotask(draw);
  };
  createEffect(() => {
    snapshot = snapshotOf(previews.data() ?? options.initial?.result, !!previews.error());
    const view = options.view();
    options.enabled();
    if (view) show(view, true);
  });
  return {
    extension: [
      field,
      drawnBlocks({
        find: (state) => findPreviews(options, state, state.field(field), latest),
        changed: (tr) => tr.effects.some((effect) => effect.is(previewEffect)),
      }),
    ],
    listener: EditorView.updateListener.of((event) => {
      if (!event.docChanged) return;
      setReady(false);
      edited = event.state.doc;
      update.debouncedFn();
      // The edit itself has drawn the previews. The marks of problems belong to one text and go or come back with it.
      if (marked || snapshot.result?.diagnostics.length) show(event.view, false);
    }),
  };
}

/** A local load callback: named tables and formula cells are evaluated without a server. */
export function localChartPreviews(
  markdown: string,
  locale: string,
  charts: MarkdownChartOptions,
  diagnosticMessage: (diagnostic: import("./lib/query-blocks").NotebookBlockDiagnostic) => string,
): BlockPreviewResult {
  const parsed = parseNotebookChartBlocks(markdown, charts);
  return {
    markdown,
    blocks: parsed.blocks.flatMap(({ line, input }) => {
      const html = renderNotebookChartFigure(input, locale);
      return html === null ? [] : [{ line, html }];
    }),
    diagnostics: parsed.diagnostics.map((diagnostic) => ({ line: diagnostic.line, message: diagnosticMessage(diagnostic) })),
    headings: [],
  };
}
