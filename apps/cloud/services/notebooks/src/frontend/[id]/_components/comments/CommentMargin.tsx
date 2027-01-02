import type { EditorView } from "@codemirror/view";
import { CloudAvatar } from "@k2b/cloud/account/ui";
import { type Accessor, batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Annotation } from "../../../../lib/annotation-contracts";
import type { AnnotationMark } from "../../../lib/editor/annotations";
import { repeatsPress } from "../editor/early-input";
import { CommentCard } from "./CommentCard";
import { CommentComposer } from "./CommentComposer";
import { CommentSheet } from "./CommentSheet";
import { focusComment, keepFocus, whereFocused } from "./comment-focus";
import type { CommentsUi } from "./comments-ui";
import { type Band, type CardForm, cardRoom, FACE, FACE_SMALL, groupFaces, placeCards } from "./margin-layout";

/** A card stands a little above its passage's first line, where the eye starts reading it. */
const LIFT = 8;
/** Between a passage and the card that opens over the text. */
const BELOW = 8;
/** So much of the page's bottom edge lies under the note's bar. */
const BAR = 76;
/** The comment being written stands in the same column as the saved ones. */
const DRAFT = "__draft";
/** What may be wider than the text (app.css, `--notebook-room`). */
const WIDE = ".k2b-ste-table, .cm-query-block-widget";

type Face = { ids: string[]; top: number; left: number; small: boolean };
type Places = { cards: ReadonlyMap<string, CardForm>; faces: readonly Face[]; head: boolean };
/** What the page gives the cards; `left` is where those beside the text begin. */
type Room = { phone: boolean; beside: boolean; width: number; left: number };

type Props = {
  ui: CommentsUi;
  view: Accessor<EditorView | undefined>;
  /** The positioned element around the editor that cards are placed in. */
  host: Accessor<HTMLElement | undefined>;
  /** Where the editor places each comment now. */
  marks: Accessor<readonly AnnotationMark[]>;
  /** Changes whenever the editor's geometry may have changed. */
  tick: Accessor<number>;
  /** Asks for the host to grow so the last card stays reachable. */
  onExtent: (bottom: number) => void;
  /** Closes the open comment and goes back to this one's passage. */
  onReturn: (id: string) => void;
  /** Brings a comment's passage into view. */
  onShow: (id: string) => void;
  /** Without the editor toolbar (Read), a quiet button lists the comments where none has room beside the text. */
  listButton?: boolean;
};

/**
 * Ignore clicks on these when deciding whether a click went "elsewhere" and closes the open comment: the cards, faces and
 * passages, a card's menu, the comments' sheet, a toast (v2, and v1 for the undo of comments-ui), a confirmation and
 * the selection toolbar.
 */
const INSIDE = [
  ".notebook-comment",
  ".notebook-comments-face",
  ".cm-annotation",
  ".cm-annotation-orphan",
  '[data-k2-part="Menu"]',
  '[data-k2-part="Dialog"]',
  '[data-k2-part="Toast"]',
  ".k2b-toast",
  "dialog",
  ".k2b-selection-toolbar",
].join(", ");

const samePlaces = (a: Places, b: Places) =>
  a.head === b.head &&
  a.cards.size === b.cards.size &&
  [...a.cards].every(([id, place]) => {
    const other = b.cards.get(id);
    return other?.form === place.form && other.top === place.top && other.left === place.left;
  }) &&
  a.faces.length === b.faces.length &&
  a.faces.every((face, index) => {
    const other = b.faces[index]!;
    return face.top === other.top && face.left === other.left && face.small === other.small && face.ids.join() === other.ids.join();
  });

/** The top of a document position in the host, measured where drawn and estimated from the height map elsewhere. */
const topOf = (view: EditorView, hostTop: number, pos: number) => {
  const at = Math.min(pos, view.state.doc.length);
  return (view.coordsAtPos(at, 1)?.top ?? view.documentTop + view.lineBlockAt(at).top) - hostTop;
};
const bottomOf = (view: EditorView, hostTop: number, pos: number) => {
  const at = Math.min(pos, view.state.doc.length);
  return (view.coordsAtPos(at, -1)?.bottom ?? view.documentTop + view.lineBlockAt(at).bottom) - hostTop;
};

/**
 * Where tables and charts stand: `cells` is where what they show ends, `end` also counts the strip that adds a column. The
 * last track of a table's grid is that strip; on a phone it is an empty margin. Columns that go on pass below it.
 */
const drawnBands = (elements: readonly HTMLElement[], hostBox: DOMRect): (Band & { cells: number; end: number })[] =>
  elements.flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (!box.height) return [];
    // The box of a table always reaches to the note's edge, so its columns count.
    const band = { top: box.top - hostBox.top - 2, bottom: box.bottom - hostBox.top + 2 };
    const right = box.right - hostBox.left;
    const table = element.matches(".k2b-ste-table") && element.querySelector("table");
    if (!table) return [{ ...band, cells: right, end: right }];
    const columns = table.getBoundingClientRect().right - hostBox.left;
    const strip = (element.querySelector(".k2b-ste-addColumn")?.getBoundingClientRect().right ?? 0) - hostBox.left;
    const margin = Number.parseFloat(getComputedStyle(element).gridTemplateColumns.split(" ").at(-1)!) || 0;
    return [{ ...band, cells: Math.min(right - margin, columns), end: Math.min(right, Math.max(columns, strip)) }];
  });

export function CommentMargin(props: Props) {
  const ui = props.ui;
  const t = () => ui.t();
  const [room, setRoom] = createSignal<Room>({ phone: false, beside: false, width: 0, left: 0 });
  const [places, setPlaces] = createSignal<Places>({ cards: new Map(), faces: [], head: false });
  const cards = new Map<string, HTMLElement>();
  let headBox: HTMLElement | undefined;
  let listBox: HTMLButtonElement | undefined;
  let focused: ReturnType<typeof whereFocused> = null;
  /** Where the focus was before other cards were drawn for a new room, which can take it away. */
  let kept: ReturnType<typeof whereFocused> = null;
  /** The side of its passage on which the open card stands; it keeps it while it is open. */
  let side: { id: string; above: boolean } | null = null;
  /** The comments that waited behind a face when their surroundings were drawn last. */
  const waiting = new Set<string>();
  let extent = 0;
  let sizes = "";

  // One pass reads the passages, the cards and what is wide, and one writes the places, all before the browser paints.
  let frame = 0;
  const measure = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const view = props.view();
    const host = props.host();
    if (!view || !host || ui.pressed()) return;
    const width = host.clientWidth;
    const hostBox = host.getBoundingClientRect();
    const content = view.contentDOM.getBoundingClientRect();
    const end = content.right - hostBox.left;
    sizes = sizesOf(host, view);
    focused = whereFocused() ?? kept;
    kept = null;
    const phone = getComputedStyle(host).getPropertyValue("--notebook-comments-layout").trim() === "phone";
    const now: Room = { phone, ...cardRoom(width, end) };
    const before = room();
    // Other cards are drawn then, so the measure starts over with them.
    if (now.beside !== before.beside) waiting.clear();
    if (now.phone !== before.phone || now.beside !== before.beside || now.width !== before.width || now.left !== before.left) {
      kept = focused;
      return void setRoom(now);
    }

    const wideElements = [...view.contentDOM.querySelectorAll<HTMLElement>(WIDE)];
    watchWide(wideElements);
    const bands = drawnBands(wideElements, hostBox);
    // No card stands beside what is wider than the text.
    const wide = bands.filter((band) => band.end > end + 4);
    const head = !!headBox && !wide.some((band) => band.top < headBox!.offsetTop + headBox!.offsetHeight);
    const minTop = head ? headBox!.offsetTop + headBox!.offsetHeight + 8 : 0;

    const marks = new Map(props.marks().map((mark) => [mark.id, mark]));
    const draft = ui.draft();
    const passages = [
      ...ui.visible().flatMap(({ id }) => {
        const mark = marks.get(id);
        return mark ? [{ id, from: mark.from, to: mark.to }] : [];
      }),
      ...(draft ? [{ id: DRAFT, from: draft.from, to: draft.to }] : []),
    ]
      .map((passage) => ({ ...passage, top: topOf(view, hostBox.top, passage.from) }))
      .sort((a, b) => a.top - b.top);
    const height = (id: string) => cards.get(id)?.offsetHeight ?? 0;

    const next = new Map<string, CardForm>();
    let bottom = 0;
    if (now.beside) {
      const pinned = draft ? DRAFT : ui.pinned();
      const stacked = placeCards(
        passages.map(({ id, from, top }) => {
          // The editor draws a table only near the screen.
          if (from >= view.viewport.from && from <= view.viewport.to) waiting.delete(id);
          return { want: top - LIFT, height: height(id), waits: waiting.has(id) };
        }),
        { wide, pinned: passages.findIndex(({ id }) => id === pinned), minTop },
      );
      for (const [index, { id }] of passages.entries()) {
        const { top, beside } = stacked[index]!;
        if (!beside) {
          waiting.add(id);
          continue;
        }
        next.set(id, { form: "beside", top: Math.round(top), left: now.left });
        bottom = Math.max(bottom, top + height(id));
      }
    }

    // The button that opens the list stands at the edge too; a face beside the title waits below it.
    const free = listBox?.isConnected ? listBox.offsetTop + listBox.offsetHeight + 6 : 0;
    const waits = passages.filter(({ id }) => id !== DRAFT && !next.has(id));
    const faces = groupFaces(waits.map(({ id, top }) => ({ id, top: Math.max(free, top - 1) }))).map((group): Face => {
      const top = Math.round(group[0]!.top);
      const beside = [...next].some(([id, place]) => place.top < top + FACE && place.top + height(id) > top);
      const over = bands.find((band) => band.top < top + FACE && band.bottom > top + 1);
      const last = width - FACE - (phone ? 2 : 4);
      bottom = Math.max(bottom, top + FACE);
      const face = { ids: group.map(({ id }) => id), top };
      // A face never covers a cell. Where the margin beside a table is too narrow for it, a small one stands there.
      if (over && over.cells + 1 > last)
        return { ...face, top: top + (FACE - FACE_SMALL) / 2, left: Math.min(Math.ceil(over.cells) + 1, width - FACE_SMALL), small: true };
      const left = Math.max(end + (beside ? 1 : 8), over ? over.end + 4 : 0);
      return { ...face, left: Math.round(Math.min(left, last)), small: false };
    });

    // The open comment whose card has no room beside the text stands over it, below its passage or above it.
    const open = draft ? DRAFT : ui.active();
    const passage = passages.find(({ id }) => id === open);
    const port = host.closest(".k2b-scroll-area")?.getBoundingClientRect();
    if (passage && !next.has(passage.id) && !(phone && draft)) {
      const tall = height(passage.id);
      const below = bottomOf(view, hostBox.top, passage.to) + BELOW;
      const above = passage.top - BELOW - tall;
      if (side?.id !== passage.id && port && tall)
        side = { id: passage.id, above: below + tall > port.bottom - BAR - hostBox.top && above >= port.top - hostBox.top };
      const top = side?.above ? Math.max(0, above) : below;
      const face = faces.find(({ ids }) => ids.includes(passage.id));
      const left = Math.max(8, Math.min(face?.left ?? end, width - now.width - 8));
      next.set(passage.id, { form: "open", top: Math.round(top), left: Math.round(left) });
      bottom = Math.max(bottom, top + tall);
    } else if (!passage || next.has(passage.id)) side = null;

    const found: Places = { cards: next, faces, head };
    if (samePlaces(places(), found)) keepFocus(focused);
    else setPlaces(found);

    // The note keeps its length while a person sees its end, so closing a card there moves nothing.
    const needed = passages.length && !phone ? Math.ceil(bottom + 120) : 0;
    const seen = port ? Math.ceil(port.bottom - hostBox.top) : 0;
    extent = Math.max(needed, Math.min(extent, seen));
    props.onExtent(extent);
  };
  const soon = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  onCleanup(() => cancelAnimationFrame(frame));

  /** The sizes that change with the window and with the text. */
  const sizesOf = (host: HTMLElement, view: EditorView) =>
    `${host.clientWidth} ${view.contentDOM.offsetWidth} ${view.contentDOM.offsetHeight}`;
  // The browser tells new sizes before it paints them: a picture that arrives late, a wider table, a longer answer.
  const page = new ResizeObserver(() => {
    const [host, view] = [props.host(), props.view()];
    if (host && view && sizesOf(host, view) !== sizes) measure();
  });
  const parts = new ResizeObserver(() => measure());
  onCleanup(() => {
    page.disconnect();
    parts.disconnect();
  });
  const watched = new Set<HTMLElement>();
  const watchWide = (elements: readonly HTMLElement[]) => {
    for (const element of watched)
      if (!elements.includes(element)) {
        watched.delete(element);
        parts.unobserve(element);
        for (const table of element.querySelectorAll("table")) parts.unobserve(table);
      }
    for (const element of elements)
      if (!watched.has(element)) {
        watched.add(element);
        parts.observe(element);
        for (const table of element.querySelectorAll("table")) parts.observe(table);
      }
  };
  createEffect(
    on(props.view, (view) => {
      const host = props.host();
      if (!view || !host) return;
      page.disconnect();
      page.observe(host);
      page.observe(view.contentDOM);
      soon();
    }),
  );

  // What a person does shows at once. The rest can come from inside an update of the editor, which must end first.
  createEffect(on([ui.active, ui.pinned, () => ui.draft()?.id, ui.editing, room, ui.pressed], measure));
  createEffect(on([props.tick, ui.visible, props.marks, () => ui.store.items(), ui.store.error, ui.counts], soon));

  // The focus stays with its comment while that one moves or changes its form.
  createEffect(on(places, () => keepFocus(focused), { defer: true }));

  // A press on a comment ends with its click. Without one it ends after the release, or when the mouse comes back without
  // its button from where no release is told.
  onMount(() => {
    let end: ReturnType<typeof setTimeout> | undefined;
    const onEnd = () => ui.setPressed(false);
    const onDown = (event: MouseEvent) => {
      clearTimeout(end);
      ui.setPressed(event.composedPath().some((target) => target instanceof Element && target.matches(".notebook-comments")));
    };
    const onRelease = (event: MouseEvent) => {
      if (!ui.pressed() || (event.type === "mousemove" && event.buttons)) return;
      clearTimeout(end);
      end = setTimeout(onEnd);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("mouseup", onRelease, true);
    window.addEventListener("mousemove", onRelease, true);
    window.addEventListener("click", onEnd);
    onCleanup(() => {
      clearTimeout(end);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mouseup", onRelease, true);
      window.removeEventListener("mousemove", onRelease, true);
      window.removeEventListener("click", onEnd);
    });
  });

  // A click elsewhere closes the open comment, as Escape does. One that began on a comment is none, wherever it ends.
  onMount(() => {
    const onClick = (event: MouseEvent) => {
      if (!ui.active() || ui.pressed() || repeatsPress()) return;
      // the path as it was dispatched: a toast's Undo or a menu's entry has left the page by the time the click arrives
      if (event.composedPath().some((target) => target instanceof Element && target.matches(INSIDE))) return;
      ui.setActive(null);
    };
    document.addEventListener("click", onClick);
    onCleanup(() => document.removeEventListener("click", onClick));
  });

  // The list opens as a dialog, on a phone as a sheet, and a comment chosen in it opens at its passage: the list closes
  // then, and stays closed once that comment closes. On a phone a new comment is written in the same sheet.
  const [list, setList] = createSignal(false);
  createEffect(() => {
    if (!list()) return;
    const chosen = ui.active();
    if (!chosen && !ui.draft()) return;
    setList(false);
    if (!chosen) return;
    ui.open(chosen);
    props.onShow(chosen);
    // once the dialog has given the focus back
    requestAnimationFrame(() => requestAnimationFrame(() => focusComment(chosen)));
  });
  const sheetOpen = () => list() || (room().phone && !!ui.draft());
  /**
   * Closing the sheet by hand parks the comment being written. A sheet that closes because a comment chosen in the list
   * opens at its passage keeps that one open.
   */
  const onSheetChange = (open: boolean) => {
    if (open || !sheetOpen()) return;
    batch(() => {
      ui.hideDraft();
      ui.setActive(null);
      setList(false);
    });
  };
  const showList = () =>
    batch(() => {
      // the list takes the cursor, also out of a comment's field
      ui.close();
      setList(true);
    });
  createEffect(on(ui.listRequest, showList, { defer: true }));

  /** Cards keep their identity across reloads, so a reply or edit being typed survives a live update. */
  const visibleIds = createMemo<string[]>((before) => {
    const ids = ui.visible().map((item) => item.id);
    if (ids.join() === before.join()) return before;
    // A card that changes its place in the order leaves the page for a moment, and the focus with it.
    focused = whereFocused();
    return ids;
  }, []);
  createEffect(on(visibleIds, () => keepFocus(focused), { defer: true }));

  const register = (id: string) => (element: HTMLElement) => {
    cards.set(id, element);
    parts.observe(element);
    onCleanup(() => {
      parts.unobserve(element);
      if (cards.get(id) === element) cards.delete(id);
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const handle = target.matches("[data-annotation-card], .notebook-comments-face");
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && handle) {
      event.preventDefault();
      const handles = [
        ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
          "[data-annotation-card][data-place], .notebook-comments-face",
        ),
      ];
      handles[handles.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
    if (event.key === "Escape") {
      const id = ui.active() ?? whereFocused()?.id;
      if (!id) return;
      event.preventDefault();
      props.onReturn(id);
    }
  };

  const faceAt = (id: string) => places().faces.find(({ ids }) => ids[0] === id);
  const face = (first: Accessor<Annotation>, id: string) => {
    const found = () => faceAt(id)!;
    onCleanup(() => ui.leave(id));
    const people = () => found().ids.flatMap((id) => ui.byId(id) ?? []);
    const open = () => found().ids.includes(ui.active() ?? "");
    const label = () =>
      people().length > 1
        ? `${t().dots({ count: people().length })}: ${[...new Set(people().map((other) => ui.nameOf(other)))].join(", ")}`
        : t().commentBy({ name: ui.nameOf(first()) });
    return (
      <button
        type="button"
        class="notebook-comments-face"
        data-comments={found().ids.join(" ")}
        data-small={found().small ? "" : undefined}
        data-active={open() ? "" : undefined}
        data-hover={found().ids.includes(ui.hover() ?? "") ? "" : undefined}
        data-resolved={people().every((other) => other.state !== "open") ? "" : undefined}
        style={{ top: `${found().top}px`, left: `${found().left}px` }}
        aria-label={label()}
        aria-description={people().length > 1 ? undefined : t().commentOn({ quote: first().quote })}
        aria-expanded={open()}
        onMouseEnter={() => ui.setHover(id)}
        onMouseLeave={() => ui.setHover(null)}
        onFocus={(event) => ui.reach(id, event.currentTarget)}
        onBlur={() => ui.leave(id)}
        // Each press opens the next comment of the line; after the last one the card closes.
        onClick={() => (ui.active() === found().ids.at(-1) && !ui.draft() ? ui.close() : ui.activateFrom(found().ids))}
      >
        <CloudAvatar
          username={first().author.name}
          userId={first().author.id}
          avatarHash={first().author.avatarHash ?? null}
          kind={first().author.kind}
          size="xs"
        />
        <Show when={people().length > 1}>
          <span class="notebook-comments-face__count" aria-hidden="true">
            {people().length}
          </span>
        </Show>
      </button>
    );
  };

  /** What the cards cannot say themselves: that they are loading or could not be loaded, and how many are resolved. */
  const head = () =>
    ui.store.error() ? (
      <span role="alert">
        <span class="notebook-comments__error">{t().loadFailed}</span>{" "}
        <button type="button" class="notebook-comments__retry" onClick={() => void ui.store.refresh()}>
          {t().retry}
        </button>
      </span>
    ) : !ui.store.projection() ? (
      <span>{t().loading}</span>
    ) : ui.counts().resolved ? (
      <button type="button" class="notebook-comments__toggle" onClick={() => ui.setShowResolved(!ui.showResolved())}>
        {ui.showResolved() ? t().hideResolved : t().resolvedCount({ count: ui.counts().resolved })}
      </button>
    ) : null;
  const headed = createMemo(() => !!ui.store.error() || !ui.store.projection() || ui.counts().resolved > 0);

  return (
    <>
      <Show when={!room().beside && (ui.store.error() || (props.listButton && (ui.counts().open || ui.counts().resolved)))}>
        <button
          ref={listBox}
          type="button"
          class="notebook-comments-open"
          data-failed={ui.store.error() ? "" : undefined}
          onClick={() => ui.requestList()}
          aria-label={ui.store.error() ? t().loadFailed : t().commentsButton({ count: ui.counts().open })}
          title={ui.store.error() ? t().loadFailed : undefined}
        >
          <Show when={!ui.store.error()} fallback={<i class="ti ti-message-circle-x" aria-hidden="true" />}>
            <i class="ti ti-message-circle" aria-hidden="true" />
            {ui.counts().open}
          </Show>
        </button>
      </Show>
      <Show when={visibleIds().length || ui.draft() || (room().beside && headed())}>
        <aside
          class="notebook-comments"
          aria-label={t().comments}
          style={{ "--comment-width": `${room().width}px`, "--comment-left": `${room().left}px` }}
          onKeyDown={onKeyDown}
        >
          <Show when={room().beside && headed()}>
            <div
              ref={(element) => {
                headBox = element;
                parts.observe(element);
                onCleanup(() => {
                  parts.unobserve(element);
                  headBox = undefined;
                });
              }}
              class="notebook-comments__head"
              data-shown={places().head ? "" : undefined}
              aria-live="polite"
            >
              {head()}
            </div>
          </Show>
          <For each={visibleIds()}>
            {(id) => (
              <>
                <Show when={faceAt(id) && ui.byId(id)}>{(item) => face(item, id)}</Show>
                <Show when={(room().beside || ui.active() === id) && ui.byId(id)}>
                  {(item) => <CommentCard ui={ui} item={item()} ref={register(id)} place={places().cards.get(id) ?? null} />}
                </Show>
              </>
            )}
          </For>
          <Show when={!room().phone && ui.draft()}>
            <CommentComposer ui={ui} ref={register(DRAFT)} place={places().cards.get(DRAFT) ?? null} />
          </Show>
        </aside>
      </Show>
      <CommentSheet ui={ui} open={sheetOpen()} onOpenChange={onSheetChange} />
    </>
  );
}
