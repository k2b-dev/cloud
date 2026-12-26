import { setDiagnostics } from "@codemirror/lint";
import {
  type EditorState,
  type Extension,
  type Range,
  RangeSet,
  StateEffect,
  StateField,
  type Text,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { query, timed } from "@k2b/stdlib/solid";
import { Button, IconButton } from "@k2b/ui";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import {
  blockWidgetLineNavigationExtension,
  followBlocks,
  holdsDecorations,
  markdownEditorFocused,
  placeMarkdownCaret,
  refreshesMarkdownDecorations,
  revealedRanges,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { drawnBlockRemoved, onDrawnBlockRemoved, showBlockSource } from "./_lib/drawn-block";
import {
  chartBlockFrame,
  type MarkdownChartOptions,
  notebookChartFrameHtml,
  notebookChartHeight,
  parseNotebookChartBlocks,
  renderNotebookChartFigure,
} from "./lib/chart-blocks";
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
  estimatedHeight: number;
  render: (content: HTMLElement, status: string) => void;
};
export type BlockPreviewOptions = {
  source: Accessor<string>;
  readOnly: boolean;
  initialMarkdown: string;
  view: Accessor<EditorView | undefined>;
  enabled: Accessor<boolean>;
  locale: Accessor<string>;
  charts: MarkdownChartOptions;
  messages: (locale: string) => BlockPreviewMessages;
  load: (markdown: string | undefined, pages: ReadonlyMap<number, number>, signal: AbortSignal) => Promise<BlockPreviewResult>;
  subscribe?: (context: { invalidate: () => Promise<void>; active: () => boolean }) => () => void;
  placeholder?: (block: BlockPreviewRange, source: string, locale: string, readOnly: boolean) => BlockPreviewPlaceholder | null;
  /** `block` tells where the block stands whenever it is read: an edit above only moves the drawn preview. */
  enhance?: (content: HTMLElement, view: EditorView, block: BlockPreviewRange, locale: string, source: string) => () => void;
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

/** By block key, because an edit above moves the lines of a query while it is turned. */
type QueryPagerMemory = { focus: { key: string; index: number } | null; heights: Map<string, number> };

const previewEffect = StateEffect.define<BlockState>();

/** The one switch between a block's preview and its source, in the preview's icon group and on the source's first line. */
function SourceToggle(props: { label: string; pressed: boolean; onClick: () => void }) {
  return (
    <IconButton label={props.label} size="sm" variant="ghost" aria-pressed={props.pressed} onClick={props.onClick}>
      <i class="ti ti-code" aria-hidden="true" />
    </IconButton>
  );
}

/** Rests on the revealed block's first line, without taking room from its text; pressing it brings the preview back. */
class SourceToggleWidget extends WidgetType {
  constructor(
    private label: string,
    /** Where the cursor goes to leave the block that holds this position. */
    private exit: (view: EditorView, inside: number) => number | undefined,
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return other instanceof SourceToggleWidget && other.label === this.label;
  }

  override toDOM(view: EditorView) {
    const host = document.createElement("span");
    host.className = "cm-block-source-toggle";
    const dispose = render(
      () => (
        <SourceToggle
          label={this.label}
          pressed
          onClick={() => {
            const exit = this.exit(view, view.posAtDOM(host));
            if (exit === undefined) return;
            view.dispatch({ selection: { anchor: exit }, effects: placeMarkdownCaret.of() });
            view.focus();
          }}
        />
      ),
      host,
    );
    onDrawnBlockRemoved(host, dispose);
    host.addEventListener("mousedown", (event) => event.stopPropagation());
    return host;
  }

  override destroy(dom: HTMLElement) {
    drawnBlockRemoved(dom);
  }
  override ignoreEvent() {
    return true;
  }
}

class QueryBlockWidget extends WidgetType {
  constructor(
    private options: BlockPreviewOptions,
    private block: BlockPreviewRange,
    /** The block's source, with its number among equal ones. */
    private key: string,
    private source: string,
    private headingAt: (view: EditorView, id: string) => number | undefined,
    private snapshot: PreviewSnapshot,
    private html: string | undefined,
    private diagnostic?: string,
    private staleReadOnly = false,
    /** A chart's title, kind and drawn height from its source: the frame stands while its drawing loads or fails. */
    private chart: ChartFrame | null = null,
    private placeholder: BlockPreviewPlaceholder | null = null,
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return (
      other instanceof QueryBlockWidget &&
      other.key === this.key &&
      other.html === this.html &&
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

  override toDOM(view: EditorView) {
    const t = this.options.messages(this.snapshot.locale);
    const wrapper = document.createElement("div");
    wrapper.className = "cm-query-block-widget";
    wrapper.contentEditable = "false";
    wrapper.setAttribute("role", "group");
    wrapper.setAttribute("aria-label", t[this.block.type]);
    // Where the block stands now: the drawing stays while edits above it move the block.
    const line = () => view.state.doc.lineAt(view.posAtDOM(wrapper)).number;
    let removed = false;
    let restoreCharts: (() => void) | undefined;
    let restoreEnhanced: (() => void) | undefined;
    const content = document.createElement("div");
    content.className = "cm-query-block-preview notebook-book-content";
    if (this.html !== undefined && !this.snapshot.failed) {
      content.innerHTML = this.html;
      // A drawn chart gets the same tooltips, table and Copy data as in Book.
      restoreCharts = enhanceNotebookCharts(content, this.snapshot.locale, this.options.charts);
      const { type, closed } = this.block;
      const { source } = this;
      const block: BlockPreviewRange = {
        type,
        closed,
        get line() {
          return line();
        },
        get from() {
          return view.posAtDOM(wrapper);
        },
        get to() {
          return view.posAtDOM(wrapper) + source.length;
        },
      };
      // Host enhancements mount after CodeMirror attaches the preview (for example a themed map).
      queueMicrotask(() => {
        if (removed || !content.isConnected) return;
        restoreEnhanced = this.options.enhance?.(content, view, block, this.snapshot.locale, source);
      });
    } else if (this.placeholder) {
      this.placeholder.render(content, this.snapshot.failed ? t.failed : this.staleReadOnly ? t.savedChanged : t.loading);
    } else if (this.chart) {
      // The frame keeps the drawn chart's height, so loading, a failure or a reload message never moves the note.
      const status = document.createElement("p");
      status.className = "notebook-book-chart__status text-sm text-dimmed";
      status.setAttribute("role", "status");
      status.textContent = this.snapshot.failed ? t.failed : this.staleReadOnly ? t.savedChanged : (this.diagnostic ?? t.loading);
      content.innerHTML = notebookChartFrameHtml(this.chart, "", { locale: this.snapshot.locale });
      const balanceStatus = content.querySelector(".k2b-balance-flow__status p");
      if (balanceStatus) balanceStatus.textContent = status.textContent;
      content.querySelector(".notebook-book-chart__viewport")?.append(status);
    } else {
      content.className += " text-sm text-dimmed";
      content.setAttribute("role", "status");
      content.textContent = this.snapshot.failed ? t.failed : this.staleReadOnly ? t.savedChanged : (this.diagnostic ?? t.loading);
    }
    // A chart's title row already holds its icon group; any other block gets a row of its own above the preview.
    const chartActions = content.querySelector<HTMLElement>(".notebook-book-chart__actions");
    const controls = chartActions ?? document.createElement("div");
    if (chartActions) wrapper.append(content);
    else {
      controls.className = "flex justify-end gap-1 mb-1";
      wrapper.append(controls, content);
    }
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
    // A read-only note cannot take focus; the press itself places the caret.
    const reveal = () => showBlockSource(view, wrapper);
    const dispose = render(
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
          <SourceToggle label={t.showSource} pressed={false} onClick={reveal} />
        </>
      ),
      controls,
    );
    onDrawnBlockRemoved(wrapper, () => {
      removed = true;
      const pagerButtons = [...content.querySelectorAll<HTMLButtonElement>("button[data-query-page]")];
      if (pagerButtons.length > 0) {
        memory.heights.set(this.key, Math.max(memory.heights.get(this.key) ?? 0, content.offsetHeight));
        const focused = pagerButtons.indexOf(document.activeElement as HTMLButtonElement);
        if (focused >= 0) memory.focus = { key: this.key, index: focused };
      }
      dispose();
      restoreCharts?.();
      restoreEnhanced?.();
    });
    // Interactive preview content owns pointer events; never place the editor
    // cursor through a rendered link or control underneath the widget.
    wrapper.addEventListener("mousedown", (event) => event.stopPropagation());
    wrapper.addEventListener("click", (event) => {
      const pager = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-query-page]") : null;
      if (pager) {
        event.preventDefault();
        event.stopPropagation();
        const page = Number(pager.dataset.queryPage);
        if (pager.disabled || !Number.isInteger(page) || page < 1) return;
        // Safari does not focus a clicked button; the page that arrives returns focus to it.
        pager.focus({ preventScroll: true });
        this.snapshot.turnPage(line(), page);
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      const href = anchor?.getAttribute("href");
      if (!href?.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      const heading = this.headingAt(view, href.slice(1));
      if (heading === undefined) {
        content.querySelector(".cm-query-heading-unavailable")?.remove();
        const status = document.createElement("p");
        status.className = "cm-query-heading-unavailable text-sm text-dimmed";
        status.setAttribute("role", "status");
        status.textContent = t.headingUnavailable;
        content.append(status);
        return;
      }
      view.dispatch({ selection: { anchor: heading }, scrollIntoView: true });
      view.focus();
    });
    return wrapper;
  }

  override destroy(dom: HTMLElement) {
    drawnBlockRemoved(dom);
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
    const rows = this.snapshot.failed ? 0 : (this.html?.match(/<tr(?:\s|>)/g)?.length ?? 0);
    // The page buttons of a paged query add a 28px row and its 8px top margin.
    const countHeight = this.html?.includes('<p class="notebook-book-empty">')
      ? 41.6
      : this.html?.includes('class="notebook-query-pager"')
        ? 36
        : 0;
    return rows ? rows * 38 + 85 + countHeight : 140;
  }
}

type BlockState = {
  decorations: DecorationSet;
  sourceToggles: DecorationSet;
  ranges: BlockPreviewRange[];
  revealed: string;
  /** Where the headings of the last preview stand now. */
  headings: { id: string; from: number }[];
};

const sourceToggleLine = Decoration.line({ class: "cm-block-source-line" });

/** The nearest place outside every block; a note that is one block alone has none, and its source stays open. */
const blockExit = (block: BlockPreviewRange, blocks: BlockPreviewRange[], length: number) =>
  [block.to + 1, block.from - 1].find(
    (position) => position >= 0 && position <= length && !blocks.some((other) => position >= other.from && position <= other.to),
  );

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
  let snapshot: PreviewSnapshot = snapshotOf(undefined, false);
  // The last drawing of each block, by its key: an edit elsewhere keeps it in place until the new preview arrives.
  let drawn = new Map<string, string>();
  const headingAt = (view: EditorView, id: string) => view.state.field(field, false)?.headings.find((heading) => heading.id === id)?.from;
  const exitAt = (view: EditorView, inside: number) => {
    const blocks = view.state.field(field, false)?.ranges ?? [];
    const block = blocks.find(({ from, to }) => inside >= from && inside <= to);
    return block && blockExit(block, blocks, view.state.doc.length);
  };
  const build = (state: EditorState, before?: BlockState["headings"]): BlockState => {
    const next = snapshot;
    const document = state.doc.toString();
    const result = next.result?.markdown === document ? next.result : undefined;
    const ranges: Range<Decoration>[] = [];
    const blocks = extractNotebookDirectiveRanges(document);
    const equal = new Map<string, number>();
    const keys = blocks.map((block) => {
      const source = document.slice(block.from, block.to);
      const number = (equal.get(source) ?? 0) + 1;
      equal.set(source, number);
      return `${number}\n${source}`;
    });
    if (result)
      drawn = new Map(
        blocks.flatMap((block, index) => {
          const html = result.blocks.find((entry) => entry.line === block.line)?.html;
          return html === undefined ? [] : [[keys[index]!, html] as const];
        }),
      );
    // A placeholder reserves the height its drawing will take; the note's charts are read once, and only for one.
    let heights: Map<number, number | string | undefined> | undefined;
    const heightAt = (line: number) => {
      heights ??= new Map(
        parseNotebookChartBlocks(document, options.charts).blocks.map((entry) => [
          entry.line,
          notebookChartHeight(entry.input, next.locale),
        ]),
      );
      return heights.get(line);
    };
    const sourceToggles: Range<Decoration>[] = [];
    for (const [index, block] of blocks.entries()) {
      if (selectionIntersectsRange(revealedSelection(state)?.main, block.from, block.to)) {
        if (blockExit(block, blocks, state.doc.length) !== undefined) {
          const line = state.doc.lineAt(block.from);
          const label = options.messages(next.locale).showSource;
          sourceToggles.push(
            sourceToggleLine.range(line.from),
            Decoration.widget({ widget: new SourceToggleWidget(label, exitAt), side: 1 }).range(line.to),
          );
        }
        continue;
      }
      const source = document.slice(block.from, block.to);
      const staleReadOnly = options.readOnly && !!next.result && !result;
      // A saved version that changed says so in place of its blocks; only a chart stays.
      const html = staleReadOnly && block.type !== "chart" ? undefined : drawn.get(keys[index]!);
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
      ranges.push(
        Decoration.replace({
          widget: new QueryBlockWidget(
            options,
            block,
            keys[index]!,
            source,
            headingAt,
            { ...next, result },
            html,
            diagnostic || undefined,
            staleReadOnly,
            chart,
            placeholder,
          ),
          block: true,
        }).range(block.from, block.to),
      );
    }
    return {
      decorations: Decoration.set(ranges, true),
      sourceToggles: Decoration.set(sourceToggles, true),
      ranges: blocks,
      revealed: revealedRanges(state, blocks),
      headings: result
        ? result.headings.flatMap(({ id, line }) => (line >= 1 && line <= state.doc.lines ? [{ id, from: state.doc.line(line).from }] : []))
        : (before ?? []),
    };
  };
  const field = StateField.define<BlockState>({
    create: (state) => build(state),
    update(value, tr) {
      const effect = tr.effects.find((effect) => effect.is(previewEffect));
      if (effect?.is(previewEffect)) return effect.value;
      const headings = tr.docChanged ? value.headings.map(({ id, from }) => ({ id, from: tr.changes.mapPos(from, 1) })) : value.headings;
      const refresh = refreshesMarkdownDecorations(tr);
      if (tr.docChanged) {
        // A changed saved version says so in every block.
        const ranges = options.readOnly || refresh ? null : followBlocks(tr, value.ranges, value.decorations);
        if (!ranges) return build(tr.state, headings);
        return {
          decorations: value.decorations.map(tr.changes),
          sourceToggles: value.sourceToggles.map(tr.changes),
          ranges,
          revealed: value.revealed,
          headings,
        };
      }
      if (!refresh && (holdsDecorations(tr) || !tr.selection)) return value;
      return revealedRanges(tr.state, value.ranges) === value.revealed ? value : build(tr.state, headings);
    },
    provide: (field) => [
      markdownEditorFocused,
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.decorations.from(field, (value) => value.sourceToggles),
      EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
    ],
  });
  const sameBlocks = (a: BlockState, b: BlockState) =>
    RangeSet.eq([a.decorations], [b.decorations]) &&
    RangeSet.eq([a.sourceToggles], [b.sourceToggles]) &&
    a.headings.length === b.headings.length &&
    a.headings.every(({ id, from }, index) => id === b.headings[index]!.id && from === b.headings[index]!.from);
  let shownDiagnostics: BlockPreviewResult["diagnostics"] = [];
  let disposed = false;
  let queued = false;
  onCleanup(() => {
    disposed = true;
  });
  createEffect(() => {
    snapshot = snapshotOf(previews.data(), !!previews.error());
    const view = options.view();
    options.enabled();
    hasBlocks();
    if (!view || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (disposed) return;
      // One change at most, and none when the note already shows all of it: every change costs a layout.
      const specs: TransactionSpec[] = [];
      const blocks = view.state.field(field, false);
      const next = blocks && build(view.state, blocks.headings);
      if (next && !sameBlocks(blocks, next)) specs.push({ effects: previewEffect.of(next) });
      // Marks move with the text until the next preview tells the current ones.
      const diagnostics = !hasBlocks() ? [] : snapshot.result?.markdown === view.state.doc.toString() ? snapshot.result.diagnostics : null;
      if (diagnostics && diagnostics.length + shownDiagnostics.length > 0) {
        shownDiagnostics = diagnostics;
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
    });
  });
  return {
    extension: [
      field,
      // The widget's box lives in app.css: the note's server preview reserves the same box for a chart.
      blockWidgetLineNavigationExtension(field, (value) => value.decorations),
    ],
    listener: EditorView.updateListener.of((event) => {
      if (!event.docChanged) return;
      setReady(false);
      edited = event.state.doc;
      update.debouncedFn();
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
