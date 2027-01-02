import { setDiagnostics } from "@codemirror/lint";
import { type EditorState, type Extension, type Range, StateEffect, StateField, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, type WidgetType } from "@codemirror/view";
import { query, timed } from "@k2b/stdlib/solid";
import { Button, IconButton } from "@k2b/ui";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { cursorKey, holdsDecorations, markdownEditorFocused, refreshesMarkdownDecorations } from "./_lib/cursor-zone-field";
import {
  caretPlaces,
  connectDrawnBlock,
  drawInPlace,
  drawnBlockKeys,
  drawnFrom,
  openSourceToggle,
  revealSource,
  SOURCE_TOGGLE,
  showsSource,
  sourceToggleHtml,
  sourceZone,
  toggleHtml,
} from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import {
  chartBlockFrame,
  type MarkdownChartOptions,
  notebookChartFrameHtml,
  notebookChartHeight,
  parseNotebookChartBlocks,
  renderNotebookChartFigure,
} from "./lib/chart-blocks";
import { renderedHeadingLine } from "./lib/heading-anchors";
import { extractNotebookDirectiveRanges } from "./lib/query-blocks";
import { drawnByPage } from "./note-scroller";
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
  estimatedHeight: number;
  html: (status: string) => string;
};
/**
 * What keeps a block up to date that people write in, such as a table of notes. Its element stays for as long as the
 * block shows: a new drawing never replaces it, and a change of its source is only told.
 */
export type LiveBlock = {
  /** `content` holds what the page drew for the block, or nothing. Returns what ends it. */
  connect: (content: HTMLElement, source: string, view: EditorView) => () => void;
  /** Somebody changed the source of the block, which still shows. It runs while the editor updates. */
  changed: (source: string) => void;
  /** Its height while it is not drawn. */
  height: () => number | undefined;
};
type BlockDrawing = {
  /** The kind whose first block in a note keeps its element (`LiveBlock`). */
  liveType?: BlockPreviewRange["type"];
  /** Without it, as in a page without a view, such a block is only drawn. */
  live?: LiveBlock;
  readOnly: boolean;
  charts: MarkdownChartOptions;
  messages: (locale: string) => BlockPreviewMessages;
  placeholder?: (block: BlockPreviewRange, source: string, locale: string, readOnly: boolean) => BlockPreviewPlaceholder | null;
  enhance?: (content: HTMLElement, view: EditorView, block: BlockPreviewRange, locale: string, source: string) => () => void;
};
export type BlockPreviewOptions = BlockDrawing & {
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

/** The switch to a block's source, in the preview's icon group. */
function SourceToggle(props: { label: string; onClick: () => void }) {
  return (
    <IconButton label={props.label} size="sm" variant="ghost" class={SOURCE_TOGGLE} aria-pressed={false} onClick={props.onClick}>
      <i class="ti ti-code" aria-hidden="true" />
    </IconButton>
  );
}

class QueryBlockWidget extends HtmlWidget {
  private dispose?: () => void;
  private restoreCharts?: () => void;
  private restoreMaps?: () => void;
  private destroyed = false;
  private content?: HTMLElement;

  constructor(
    private options: BlockDrawing,
    private block: BlockPreviewRange,
    private source: string,
    /** Tells the block from the others in the note, wherever it stands. */
    private key: string,
    private snapshot: PreviewSnapshot,
    private drawnBlocks: DrawnBlocks,
    private drawing: string | undefined,
    private diagnostic?: string,
    private staleReadOnly = false,
    /** A chart's title, kind and drawn height from its source: the frame stands while its drawing loads or fails. */
    private chart: ChartFrame | null = null,
    private placeholder: BlockPreviewPlaceholder | null = null,
  ) {
    super();
  }

  /** The place in the text is no part of it: text above moves the block, and its element stays with what is open in it. */
  override eq(other: WidgetType) {
    return (
      other instanceof QueryBlockWidget &&
      other.block.type === this.block.type &&
      other.key === this.key &&
      other.drawing === this.drawing &&
      other.diagnostic === this.diagnostic &&
      other.staleReadOnly === this.staleReadOnly &&
      other.chart?.kind === this.chart?.kind &&
      other.chart?.area === this.chart?.area &&
      other.chart?.title === this.chart?.title &&
      other.chart?.subtitle === this.chart?.subtitle &&
      other.placeholder?.key === this.placeholder?.key &&
      other.chart?.height === this.chart?.height &&
      other.snapshot.failed === this.snapshot.failed &&
      other.snapshot.locale === this.snapshot.locale
    );
  }

  override html() {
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
    const body = `<div class="cm-query-block-preview notebook-book-content${quiet ? " text-sm text-dimmed" : ""}"${quiet}>`;
    const toggle = toggleHtml(t.showSource, false);
    // A chart's title row already holds its icon group; any other block gets a row of its own above the preview.
    const actions = '<div class="notebook-book-chart__actions"></div>';
    const inside = content.includes(actions)
      ? `${body}${content.replace(actions, () => actions.replace("</div>", () => `${toggle}</div>`))}</div>`
      : `<div class="flex justify-end gap-1 mb-1">${toggle}</div>${body}${content}</div>`;
    return `<div class="cm-query-block-widget" contenteditable="false" role="group" aria-label="${escapeHtml(t[this.block.type])}">${inside}</div>`;
  }

  protected override connect(wrapper: HTMLElement, view: EditorView) {
    /** Where the block stands now. */
    const from = () => drawnFrom(wrapper, view);
    const { source } = this;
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
    const controls = content.querySelector<HTMLElement>(".notebook-book-chart__actions") ?? (wrapper.firstElementChild as HTMLElement);
    controls.replaceChildren();
    if (this.drawing !== undefined && !this.snapshot.failed) {
      // A drawn chart gets the same tooltips, table and Copy data as in Book.
      this.restoreCharts = enhanceNotebookCharts(content, this.snapshot.locale, this.options.charts);
      // Host enhancements mount after CodeMirror attaches the preview (for example a themed map).
      queueMicrotask(() => {
        if (this.destroyed || !content.isConnected) return;
        this.restoreMaps = this.options.enhance?.(content, view, block, this.snapshot.locale, source);
      });
    }
    this.content = content;
    const memory = this.snapshot.pager;
    // A paged list never gets shorter while it stays open, so turning to a short last page moves nothing below it.
    const height = memory.heights.get(this.key);
    if (height && content.querySelector(".notebook-query-pager")) content.style.minHeight = `${height}px`;
    if (content.querySelector(".notebook-query-pager")) {
      // The replaced widget records its focused button while the editor removes it, after this one is built.
      queueMicrotask(() => {
        const pending = memory.focus;
        if (pending?.key !== this.key) return;
        memory.focus = null;
        // Focus returns only if it was lost with the old buttons; a reader who moved on keeps their place.
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        const buttons = content.querySelectorAll<HTMLButtonElement>("button[data-query-page]");
        const button = buttons[pending.index]?.disabled ? buttons[1 - pending.index] : buttons[pending.index];
        if (button?.isConnected) button.focus({ preventScroll: true });
      });
    }
    this.dispose = render(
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
          <SourceToggle label={t.showSource} onClick={() => revealSource(wrapper, view)} />
        </>
      ),
      controls,
    );
    connectDrawnBlock(wrapper, view);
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
      const { result } = this.drawnBlocks;
      const line = result && renderedHeadingLine(result, href.slice(1), view.state.doc.toString());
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
  }

  protected override disconnect() {
    this.destroyed = true;
    const content = this.content;
    const pagerButtons = content ? [...content.querySelectorAll<HTMLButtonElement>("button[data-query-page]")] : [];
    if (content && pagerButtons.length > 0) {
      const memory = this.snapshot.pager;
      memory.heights.set(this.key, Math.max(memory.heights.get(this.key) ?? 0, content.offsetHeight));
      const focused = pagerButtons.indexOf(document.activeElement as HTMLButtonElement);
      if (focused >= 0) memory.focus = { key: this.key, index: focused };
    }
    this.dispose?.();
    this.restoreCharts?.();
    this.restoreMaps?.();
  }
  override ignoreEvent() {
    return true;
  }
  override get estimatedHeight() {
    // Widget margins, border and padding (34px), the title row beside the chart's 28px controls and the kind's fixed
    // frame (app.css).
    if (this.placeholder) return this.placeholder.estimatedHeight;
    if (this.chart) return 34 + (this.chart.subtitle ? 44 : 28) + 8 + (this.chart.kind === "stat" ? 160 : 288);
    // Query tables have 14px / 21px text, 16px cell padding and row dividers;
    // the 28px source switch, widget padding/border and table spacing add 69px, the space around the frame 16px.
    // The truncated count paragraph inherits 16px / 1.6 text (25.6px) in
    // `.cm-query-block-preview.notebook-book-content` and 1rem block margins
    // from app.css. Its top margin collapses with the table's bottom margin,
    // so it adds one line plus one 16px margin: 41.6px.
    const rows = this.snapshot.failed ? 0 : (this.drawing?.match(/<tr(?:\s|>)/g)?.length ?? 0);
    // The page buttons of a paged query add a 28px row and its 8px top margin.
    const countHeight = this.drawing?.includes('<p class="notebook-book-empty">')
      ? 41.6
      : this.drawing?.includes('class="notebook-query-pager"')
        ? 36
        : 0;
    return rows ? rows * 38 + 85 + countHeight : 140;
  }
}

/** A block that keeps its element while it shows (`LiveBlock`). */
class LiveBlockWidget extends HtmlWidget {
  private end?: () => void;

  constructor(
    private options: BlockDrawing,
    private type: BlockPreviewRange["type"],
    private source: string,
    private drawing: string | undefined,
    private locale: string,
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return other instanceof LiveBlockWidget && other.type === this.type && other.source === this.source && other.locale === this.locale;
  }

  override html() {
    const t = this.options.messages(this.locale);
    const content = this.drawing ?? `<p class="text-sm text-dimmed" role="status">${escapeHtml(t.loading)}</p>`;
    return `<div class="cm-live-block" contenteditable="false" role="group" aria-label="${escapeHtml(t[this.type])}">${sourceToggleHtml(t.showSource)}<div class="cm-live-block-content">${content}</div></div>`;
  }

  protected override connect(wrapper: HTMLElement, view: EditorView) {
    connectDrawnBlock(wrapper, view);
    const content = wrapper.querySelector<HTMLElement>(".cm-live-block-content")!;
    if (this.drawing === undefined) content.replaceChildren();
    this.end = this.options.live?.connect(content, this.source, view);
  }

  override updateDOM(_element: HTMLElement, _view: EditorView, from?: WidgetType) {
    if (!this.options.live || !(from instanceof LiveBlockWidget) || from.type !== this.type || from.locale !== this.locale) return false;
    this.options.live.changed(this.source);
    return true;
  }

  protected override disconnect() {
    this.end?.();
  }

  override ignoreEvent() {
    return true;
  }

  override get estimatedHeight() {
    return this.options.live?.height() ?? Number(/data-height="(\d+)"/.exec(this.drawing ?? "")?.[1] ?? 200);
  }
}

type BlockState = { blocks: DecorationSet; besides: DecorationSet; snapshot: PreviewSnapshot; ranges: BlockPreviewRange[] };

/**
 * The last drawing of each block, by its source and its place among blocks with the same source: an edit elsewhere keeps
 * it until the new preview arrives, so nothing below it moves. `result` is the last one, also while the note's text is
 * ahead of it: a block that stays the same keeps its element, with a menu that is open there, and reads it from here.
 */
type DrawnBlocks = { current: Map<string, string>; result?: BlockPreviewResult };

const buildPreviews = (options: BlockDrawing, state: EditorState, next: PreviewSnapshot, drawnBlocks: DrawnBlocks): BlockState => {
  const document = state.doc.toString();
  const result = next.result?.markdown === document ? next.result : undefined;
  const ranges: Range<Decoration>[] = [];
  const blocks = extractNotebookDirectiveRanges(document);
  drawnBlocks.result = next.result;
  const seen = new Map<string, number>();
  const keys = blocks.map((block) => {
    const source = document.slice(block.from, block.to);
    const nth = seen.get(source) ?? 0;
    seen.set(source, nth + 1);
    return `${nth} ${source}`;
  });
  if (result)
    drawnBlocks.current = new Map(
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
      parseNotebookChartBlocks(document, { ...options.charts, locale: next.locale }).blocks.map((entry) => [
        entry.line,
        notebookChartHeight(entry.input, next.locale),
      ]),
    );
    return heights.get(line);
  };
  // What stands in the text around the blocks: the way back from an open source, and the edge at the caret.
  const besides: Range<Decoration>[] = [];
  for (const [index, block] of blocks.entries()) {
    if (showsSource(state, sourceZone(state, block.from, block.to), "whole")) {
      besides.push(...openSourceToggle(state, block.from, options.messages(next.locale).showSource));
      continue;
    }
    const source = document.slice(block.from, block.to);
    const html = result?.blocks.find((entry) => entry.line === block.line)?.html ?? drawnBlocks.current.get(keys[index]!);
    if (block.type === options.liveType && blocks.find(({ type }) => type === block.type) === block) {
      const drawn = drawInPlace(state, new LiveBlockWidget(options, block.type, source, html, next.locale), block.from, block.to, "whole");
      ranges.push(drawn.block);
      besides.push(...drawn.edges);
      continue;
    }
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
    const widget = new QueryBlockWidget(
      options,
      block,
      source,
      keys[index]!,
      next,
      drawnBlocks,
      html,
      (html === undefined && diagnostic) || undefined,
      options.readOnly && !!next.result && !result,
      chart,
      placeholder,
    );
    const drawn = drawInPlace(state, widget, block.from, block.to, "whole");
    ranges.push(drawn.block);
    besides.push(...drawn.edges);
  }
  return {
    blocks: Decoration.set(ranges, true),
    besides: Decoration.set(besides, true),
    snapshot: next,
    ranges: blocks,
  };
};

/** The blocks of a page without a view: what the editor draws while its first result is `result`. */
export const staticBlockPreviews = (options: BlockDrawing & { locale: string; result: BlockPreviewResult | undefined }): Extension =>
  EditorView.decorations.compute(["doc"], (state) => {
    const snapshot: PreviewSnapshot = {
      result: options.result,
      failed: false,
      locale: options.locale,
      retry: () => {},
      turnPage: () => {},
      pager: { focus: null, heights: new Map() },
    };
    return buildPreviews(options, state, snapshot, { current: new Map() }).blocks;
  });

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
  // The live block of the note asks for what it shows itself.
  const hasBlocks = createMemo(() => {
    const blocks = extractNotebookDirectiveRanges(markdown());
    return blocks.length > (options.live && blocks.some(({ type }) => type === options.liveType) ? 1 : 0);
  });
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
  const drawnBlocks: DrawnBlocks = { current: new Map() };
  const build = (state: EditorState, next: PreviewSnapshot) => buildPreviews(options, state, next, drawnBlocks);
  const field = StateField.define<BlockState>({
    create: (state) => build(state, snapshot),
    update(value, tr) {
      const effect = tr.effects.find((effect) => effect.is(previewEffect));
      if (effect?.is(previewEffect)) return build(tr.state, effect.value);
      if (tr.docChanged || refreshesMarkdownDecorations(tr)) return build(tr.state, value.snapshot);
      if (holdsDecorations(tr)) return value;
      if (tr.selection && value.ranges.length > 0) {
        const places = caretPlaces(
          tr.state,
          value.ranges.map(({ from, to }) => sourceZone(tr.state, from, to)),
        );
        if (cursorKey(tr.startState, places) !== cursorKey(tr.state, places)) return build(tr.state, value.snapshot);
      }
      return value;
    },
    provide: (field) => [
      markdownEditorFocused,
      EditorView.decorations.from(field, (value) => value.blocks),
      EditorView.decorations.from(field, (value) => value.besides),
      EditorView.atomicRanges.of((view) => view.state.field(field).blocks),
    ],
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
      const diagnostics = snapshot.result?.markdown === view.state.doc.toString() ? snapshot.result.diagnostics : [];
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
      if (specs.length > 0) view.dispatch(...specs, { annotations: drawnByPage.of(true) });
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
      // The widget's box lives in app.css: the note's server preview reserves the same box for a chart.
      drawnBlockKeys({ sources: (state) => state.field(field).ranges, selects: "whole" }),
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
  const parsed = parseNotebookChartBlocks(markdown, { ...charts, locale });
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
