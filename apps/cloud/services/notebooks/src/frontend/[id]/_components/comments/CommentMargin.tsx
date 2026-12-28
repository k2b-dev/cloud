import type { EditorView } from "@codemirror/view";
import { personMarkColor } from "@k2b/ui";
import { type Accessor, batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Annotation } from "../../../../lib/annotation-contracts";
import type { AnnotationMark } from "../../../lib/editor/annotations";
import { repeatsPress } from "../editor/early-input";
import { CommentCard } from "./CommentCard";
import { CommentComposer } from "./CommentComposer";
import { CommentSheet } from "./CommentSheet";
import { CommentKeys, CommentsLoading } from "./comment-controls";
import type { CommentsUi } from "./comments-ui";
import { type CommentsLayout, commentsLayout, groupDots, stackCards } from "./margin-layout";

/** The margin: 24 px beside the text, up to 288 px wide, its head the fixed place for counts, loading and errors. */
const GAP = 24;
const HEAD_TOP = 16;
const HEAD_HEIGHT = 44;
const MIN_TOP = HEAD_TOP + HEAD_HEIGHT + 8;
/** A card stands a little above its passage's first line, where the eye starts reading it. */
const LIFT = 10;
const POPOVER_WIDTH = 340;

type Props = {
  ui: CommentsUi;
  view: Accessor<EditorView | undefined>;
  /** The positioned element around the editor that cards are placed in. */
  host: Accessor<HTMLElement | undefined>;
  /** The note's surface, whose width alone decides the layout. */
  surface: Accessor<HTMLElement | undefined>;
  /** Where the editor places each comment now. */
  marks: Accessor<readonly AnnotationMark[]>;
  /** Changes whenever the editor's geometry may have changed. */
  tick: Accessor<number>;
  /** Asks for the host to grow so the last card stays reachable. */
  onExtent: (bottom: number) => void;
  /** Puts the caret back on a comment's passage. */
  onReturn: (id: string) => void;
  /** Without the editor toolbar (Read), a quiet button lists the comments where no margin shows them. */
  listButton?: boolean;
};

/**
 * Ignore clicks on these when deciding whether a click went "elsewhere" and closes the open comment: the cards and
 * passages, a card's menu, the comments' sheet, a toast (v2, and v1 for the undo of comments-ui), a confirmation and
 * the selection toolbar.
 */
const INSIDE = [
  ".notebook-comment",
  ".notebook-comments-dot",
  ".cm-annotation",
  ".cm-annotation-orphan",
  '[data-k2-part="Menu"]',
  '[data-k2-part="Dialog"]',
  '[data-k2-part="Toast"]',
  ".k2b-toast",
  "dialog",
  ".k2b-selection-toolbar",
].join(", ");

export function CommentMargin(props: Props) {
  const ui = props.ui;
  const t = () => ui.t();
  const [layout, setLayout] = createSignal<CommentsLayout>("compact");
  const [column, setColumn] = createSignal<{ left: number; right: number } | null>(null);
  const [tops, setTops] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [placed, setPlaced] = createSignal<ReadonlyMap<string, number>>(new Map());
  const cards = new Map<string, HTMLElement>();

  onMount(() => {
    const surface = props.surface();
    if (!surface) return;
    const read = () => setLayout(commentsLayout(props.host()));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(surface);
    onCleanup(() => observer.disconnect());
  });

  // Cards beside the text take the place where a table or a chart would go on (app.css); the server says so at first.
  createEffect(() => {
    if (ui.store.projection()) props.surface()?.toggleAttribute("data-comment-cards", ui.visible().length > 0 || !!ui.draft());
  });

  const markOf = (id: string) => props.marks().find((mark) => mark.id === id);
  /** The top of a document position in the host, measured where drawn and estimated from the height map elsewhere. */
  const topOf = (view: EditorView, host: HTMLElement, pos: number) => {
    const at = Math.min(pos, view.state.doc.length);
    const drawn = view.coordsAtPos(at, 1);
    const top = drawn ? drawn.top : view.documentTop + view.lineBlockAt(at).top;
    return top - host.getBoundingClientRect().top;
  };
  const bottomOf = (view: EditorView, host: HTMLElement, pos: number) => {
    const at = Math.min(pos, view.state.doc.length);
    const drawn = view.coordsAtPos(at, -1);
    const bottom = drawn ? drawn.bottom : view.documentTop + view.lineBlockAt(at).bottom;
    return bottom - host.getBoundingClientRect().top;
  };

  /** Measures passages, then the cards, then places them: one read pass, one write pass. */
  let frame = 0;
  const measure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const view = props.view();
      const host = props.host();
      if (!view || !host) return;
      setLayout(commentsLayout(host));
      const hostBox = host.getBoundingClientRect();
      const content = view.contentDOM.getBoundingClientRect();
      setColumn({ left: content.left - hostBox.left, right: content.right - hostBox.left });
      const wants = new Map<string, number>();
      for (const item of ui.visible()) {
        const mark = markOf(item.id);
        if (mark) wants.set(item.id, topOf(view, host, mark.from));
      }
      const draft = ui.draft();
      if (draft) wants.set("__draft", topOf(view, host, draft.from));
      setTops(wants);
      if (layout() !== "wide") return;
      const order = [...wants.keys()].sort((a, b) => wants.get(a)! - wants.get(b)!);
      const focus = draft ? "__draft" : ui.active();
      const stacked = stackCards(
        order.map((id) => ({ want: wants.get(id)! - LIFT, height: cards.get(id)?.offsetHeight ?? 0 })),
        focus ? order.indexOf(focus) : -1,
        MIN_TOP,
      );
      setPlaced(new Map(order.map((id, index) => [id, stacked[index]!])));
      const bottom = Math.max(0, ...order.map((id, index) => stacked[index]! + (cards.get(id)?.offsetHeight ?? 0)));
      props.onExtent(bottom + 120);
    });
  };
  onCleanup(() => cancelAnimationFrame(frame));
  createEffect(on([props.tick, ui.visible, ui.active, ui.draft, ui.editing, layout, props.marks, () => ui.store.items()], () => measure()));
  onMount(() => {
    const observer = new ResizeObserver(() => measure());
    const watch = () => {
      observer.disconnect();
      for (const card of cards.values()) observer.observe(card);
    };
    createEffect(on([ui.visible, ui.draft, ui.active], () => queueMicrotask(watch)));
    onCleanup(() => observer.disconnect());
  });

  // A click elsewhere closes the open comment, as Escape does.
  onMount(() => {
    const onClick = (event: MouseEvent) => {
      if (!ui.active() || repeatsPress()) return;
      // the path as it was dispatched: a toast's Undo or a menu's entry has left the page by the time the click arrives
      if (event.composedPath().some((target) => target instanceof Element && target.matches(INSIDE))) return;
      ui.setActive(null);
    };
    document.addEventListener("click", onClick);
    onCleanup(() => document.removeEventListener("click", onClick));
  });

  // On a phone, comments open in a sheet: the one written, the one tapped, or the list from the toolbar. Where dots
  // stand beside the lines, the list opens the same way and a comment chosen in it opens at its passage: the list
  // closes then, and stays closed once that comment closes.
  const [list, setList] = createSignal(false);
  createEffect(() => {
    if (layout() === "compact" && list() && (ui.active() || ui.draft())) setList(false);
  });
  const sheetOpen = () => (layout() === "phone" ? !!(ui.draft() || ui.active() || list()) : layout() === "compact" && list());
  /**
   * Closing the sheet by hand parks the comment being written, the open one and the list. A sheet that closes
   * because nothing is left to show (or a comment chosen in the list opens at its passage) keeps what is open.
   */
  const onSheetChange = (open: boolean) => {
    if (open || !sheetOpen()) return;
    batch(() => {
      ui.hideDraft();
      ui.setActive(null);
      setList(false);
    });
  };
  // The toolbar's comments button: the list on a phone, the first comment in a popover, or the margin's first card.
  createEffect(
    on(
      ui.listRequest,
      () => {
        const first = ui.visible()[0];
        if (layout() === "phone" || layout() === "compact") setList(true);
        else if (first) cards.get(first.id)?.focus();
      },
      { defer: true },
    ),
  );

  /** Cards keep their identity across reloads, so a reply or edit being typed survives a live update. */
  const visibleIds = createMemo(() => ui.visible().map((item) => item.id), [], { equals: (a, b) => a.join() === b.join() });

  const register = (id: string) => (element: HTMLElement) => {
    cards.set(id, element);
    onCleanup(() => {
      if (cards.get(id) === element) cards.delete(id);
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const articles = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-annotation-card]")];
    const current = articles.findIndex((article) => article.contains(document.activeElement));
    if (
      (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      event.target instanceof HTMLElement &&
      event.target.matches("[data-annotation-card]")
    ) {
      event.preventDefault();
      const next = articles[current + (event.key === "ArrowDown" ? 1 : -1)];
      next?.focus();
    }
    if (event.key === "Escape") {
      const id = ui.active() ?? articles[current]?.dataset.annotationCard;
      if (!id) return;
      event.preventDefault();
      ui.setActive(null);
      props.onReturn(id);
    }
  };

  const failed = () => (
    <>
      <span class="notebook-comments__error">{t().loadFailed}</span>
      <button type="button" class="notebook-comments__retry" onClick={() => void ui.store.refresh()}>
        {t().retry}
      </button>
    </>
  );
  const head = () => (
    <div class="notebook-comments__head" aria-live="polite">
      <Show when={!ui.store.error()} fallback={failed()}>
        <Show when={ui.store.projection()} fallback={<span>{t().loading}</span>}>
          <Show
            when={ui.counts().open || ui.counts().resolved}
            fallback={
              <>
                <span>{t().empty}</span>
                <Show when={ui.canWrite()}>
                  <span class="notebook-comments__hint">
                    {t().emptyHint} <CommentKeys keys="mod+alt+m" />
                  </span>
                </Show>
              </>
            }
          >
            <span>
              <b>{ui.counts().open}</b> {t().openWord}
            </span>
            <Show when={ui.counts().resolved}>
              <button type="button" class="notebook-comments__toggle" onClick={() => ui.setShowResolved(!ui.showResolved())}>
                {ui.showResolved() ? t().hideResolved : t().resolvedCount({ count: ui.counts().resolved })}
              </button>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  );

  const dots = createMemo(() => {
    const at = tops();
    return groupDots(
      ui
        .visible()
        .flatMap((item) => (at.has(item.id) ? [{ item, top: at.get(item.id)! }] : []))
        .map((entry) => ({ ...entry, top: entry.top })),
    );
  });
  const activeItem = createMemo<Annotation | undefined>(() => ui.byId(ui.active()));
  /** Below the passage of the open comment, or of the comment being written; follows the editor's geometry. */
  const popoverTop = (id: string | null) => {
    props.tick();
    const view = props.view();
    const host = props.host();
    const end = id ? markOf(id)?.to : ui.draft()?.to;
    return view && host && end !== undefined ? bottomOf(view, host, end) + 8 : MIN_TOP;
  };
  const color = (item: Annotation) => (item.state === "open" ? personMarkColor(item.author.name) : "#8a8478");

  return (
    <>
      <Show when={props.listButton && (layout() === "compact" || layout() === "phone") && (ui.counts().open || ui.counts().resolved)}>
        <button
          type="button"
          class="notebook-comments-open"
          onClick={() => ui.requestList()}
          aria-label={t().commentsButton({ count: ui.counts().open })}
        >
          <i class="ti ti-message-circle" aria-hidden="true" />
          {ui.counts().open}
        </button>
      </Show>
      <Show when={layout() === "wide" && column()}>
        {(col) => (
          <aside class="notebook-comments" aria-label={t().comments} style={{ left: `${col().right + GAP}px` }} onKeyDown={onKeyDown}>
            <Show
              when={ui.store.projection() && !ui.store.error() && !ui.counts().open && !ui.counts().resolved && !ui.draft()}
              fallback={head()}
            >
              <div class="nb-bare-margin">{head()}</div>
            </Show>
            <Show when={!ui.store.projection() && !ui.store.error()}>
              <For each={[0, 1]}>
                {(index) => (
                  <div
                    class="notebook-comments__skeleton"
                    style={{ top: `${MIN_TOP + index * 96}px` }}
                    aria-hidden={index ? "true" : undefined}
                  >
                    <CommentsLoading rows={1} />
                  </div>
                )}
              </For>
            </Show>
            <Show when={ui.store.projection()}>
              <For each={visibleIds()}>
                {(id) => (
                  <Show when={ui.byId(id)}>
                    {(item) => (
                      <CommentCard
                        ui={ui}
                        item={item()}
                        ref={register(id)}
                        style={{ top: `${placed().get(id) ?? (tops().get(id) ?? MIN_TOP) - LIFT}px` }}
                      />
                    )}
                  </Show>
                )}
              </For>
              <Show when={ui.draft()}>
                <CommentComposer
                  ui={ui}
                  ref={register("__draft")}
                  style={{ top: `${placed().get("__draft") ?? (tops().get("__draft") ?? MIN_TOP) - LIFT}px` }}
                />
              </Show>
            </Show>
          </aside>
        )}
      </Show>
      <Show when={layout() === "compact" && column()}>
        {(col) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: the dots and the popover inside take the keys; Escape returns to the passage.
          <div class="notebook-comments-gutter" onKeyDown={onKeyDown}>
            <For each={dots()}>
              {(group) => (
                <button
                  type="button"
                  class="notebook-comments-dot"
                  data-active={group.some((entry) => entry.item.id === ui.active()) ? "" : undefined}
                  style={{ top: `${group[0]!.top + 2}px`, left: `min(${col().right + 10}px, 100% - 1.75rem)` }}
                  aria-label={t().dots({ count: group.length })}
                  onClick={() => ui.activateFrom(group.map((entry) => entry.item.id))}
                >
                  <For each={group}>{(entry) => <span style={{ background: color(entry.item) }} />}</For>
                  <Show when={group.length > 1}>{group.length}</Show>
                </button>
              )}
            </For>
            <Show when={ui.store.error()}>
              <div class="notebook-comments-popover" style={{ top: `${MIN_TOP}px`, left: `${Math.max(0, col().right - POPOVER_WIDTH)}px` }}>
                <div class="notebook-comment" data-active="" role="alert">
                  {failed()}
                </div>
              </div>
            </Show>
            <Show when={!ui.draft() && activeItem()}>
              {(item) => (
                <div
                  class="notebook-comments-popover"
                  style={{ top: `${popoverTop(item().id)}px`, left: `${Math.max(0, col().right - POPOVER_WIDTH)}px` }}
                >
                  <CommentCard ui={ui} item={item()} />
                </div>
              )}
            </Show>
            <Show when={ui.draft()}>
              <div
                class="notebook-comments-popover"
                style={{ top: `${popoverTop(null)}px`, left: `${Math.max(0, col().right - POPOVER_WIDTH)}px` }}
              >
                <CommentComposer ui={ui} />
              </div>
            </Show>
          </div>
        )}
      </Show>
      <CommentSheet ui={ui} open={sheetOpen()} onOpenChange={onSheetChange} />
    </>
  );
}
