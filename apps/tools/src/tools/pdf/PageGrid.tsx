import { type CollectionSelection, Icon } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { isPageKey } from "../../frame/page-keys";
import type { PageRef } from "./document";
import { dropIndex, gridHeight, gridLayout, TILE_EXTRA, tileBox, tilesBetween } from "./grid-layout";
import styles from "./pages.css" with { type: "text" };
import type { Picture, Wanted } from "./previews";

/** What a tile needs to know about its page besides the page itself. */
export type PageFacts = { width: number; height: number; rotation: number; label: string; name: string };

export type PageGridProps = {
  pages: readonly PageRef[];
  facts: (page: PageRef, index: number) => PageFacts;
  selection: CollectionSelection;
  picture: (key: string) => Picture | undefined;
  onWanted: (pages: readonly Wanted[]) => void;
  /** Moves these pages before the page that stands at `index` now. */
  onMove: (keys: ReadonlySet<string>, index: number) => void;
  onRotate: (keys: ReadonlySet<string>, by: 90 | -90) => void;
  label: string;
  noPicture: string;
  dragLabel: (count: number) => string;
};

/** How long a finger rests on a page before it drags it; a shorter touch scrolls or chooses. */
const HOLD_MS = 300;

type Drag = { keys: ReadonlySet<string>; x: number; y: number; index: number };

export default function PageGrid(props: PageGridProps) {
  let grid!: HTMLDivElement;
  const [width, setWidth] = createSignal(0);
  const [view, setView] = createSignal({ top: 0, bottom: 900 });
  const [drag, setDrag] = createSignal<Drag>();
  const layout = createMemo(() => (width() > 0 ? gridLayout(width()) : undefined));
  const keys = createMemo(() => props.pages.map((page) => page.key));
  const at = createMemo(() => new Map(props.pages.map((page, index) => [page.key, index])));

  const range = (spare: number) => {
    const current = layout();
    return current ? tilesBetween(current, props.pages.length, view().top, view().bottom, spare) : { first: 0, last: 0 };
  };
  const rendered = createMemo(() => {
    const { first, last } = range(2);
    const shown = keys().slice(first, last);
    // the focused page stays in the document while the keyboard walks away from the view
    const focused = props.selection.focused();
    return focused && at().has(focused) && !shown.includes(focused) ? [...shown, focused] : shown;
  });

  // the pages in view first, then the rows around them
  createEffect(() => {
    const visible = range(0);
    const near = range(2);
    const indexes = [...Array(near.last - near.first).keys()].map((offset) => near.first + offset);
    const inView = (index: number) => index >= visible.first && index < visible.last;
    indexes.sort((a, b) => Number(inView(b)) - Number(inView(a)));
    props.onWanted(
      indexes.flatMap((index) => {
        const page = props.pages[index];
        return page ? [{ key: page.key, page: page.page }] : [];
      }),
    );
  });

  const measure = () => {
    const box = grid.getBoundingClientRect();
    setWidth(box.width);
    setView({ top: -box.top, bottom: innerHeight - box.top });
  };
  let frame = 0;
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  };
  onMount(() => {
    measure();
    const sizes = new ResizeObserver(later);
    sizes.observe(grid);
    // a scroll does not bubble, and the pane or the window may scroll
    document.addEventListener("scroll", later, { capture: true, passive: true });
    addEventListener("resize", later);
    onCleanup(() => {
      sizes.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", later, { capture: true });
      removeEventListener("resize", later);
    });
  });
  // a notice gone above the grid moves it
  createEffect(on(keys, later));

  /** The pages a gesture on this page acts on: all chosen ones when it is chosen, else it alone. */
  const acted = (key: string): ReadonlySet<string> =>
    props.selection.selected().has(key) ? new Set(props.selection.selected()) : new Set([key]);

  // Dragging with a mouse starts with a move, with a finger or a pen after a short rest.
  let press: { key: string; id: number; x: number; y: number; mouse: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;
  let dragged = false;
  let scrolling = 0;
  let pointer = { x: 0, y: 0 };

  const scroller = () => {
    for (let element = grid.parentElement; element; element = element.parentElement)
      if (element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)) return element;
    return document.scrollingElement!;
  };
  const follow = () => {
    const current = drag();
    const now = layout();
    if (!current || !now) return;
    const box = grid.getBoundingClientRect();
    setDrag({
      ...current,
      x: pointer.x,
      y: pointer.y,
      index: dropIndex(now, props.pages.length, pointer.x - box.left, pointer.y - box.top),
    });
  };
  const autoScroll = () => {
    const by = pointer.y < 90 ? -14 : pointer.y > innerHeight - 90 ? 14 : 0;
    if (by) {
      scroller().scrollBy(0, by);
      follow();
    }
    scrolling = requestAnimationFrame(autoScroll);
  };
  const start = () => {
    if (!press) return;
    dragged = true;
    // the pointer may be gone by now; the drag then ends with the next event
    try {
      grid.setPointerCapture(press.id);
    } catch {}
    setDrag({ keys: acted(press.key), x: pointer.x, y: pointer.y, index: at().get(press.key) ?? 0 });
    follow();
    autoScroll();
  };
  const stop = () => {
    clearTimeout(press?.timer);
    press = undefined;
    cancelAnimationFrame(scrolling);
    setDrag(undefined);
  };
  const down = (event: PointerEvent, key: string) => {
    if (event.button !== 0 || !event.isPrimary) return;
    stop();
    dragged = false;
    const mouse = event.pointerType === "mouse";
    pointer = { x: event.clientX, y: event.clientY };
    press = { key, id: event.pointerId, x: event.clientX, y: event.clientY, mouse };
    if (!mouse) press.timer = setTimeout(start, HOLD_MS);
  };
  const move = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.id) return;
    pointer = { x: event.clientX, y: event.clientY };
    if (drag()) return follow();
    const far = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8;
    if (!far) return;
    if (press.mouse) start();
    else stop();
  };
  const up = () => {
    const current = drag();
    stop();
    if (current) props.onMove(current.keys, current.index);
  };
  onMount(() => {
    // while a finger drags, the page must not scroll with it
    const hold = (event: TouchEvent) => {
      if (drag() && event.cancelable) event.preventDefault();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag() || !isPageKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    grid.addEventListener("touchmove", hold, { passive: false });
    addEventListener("keydown", escape, true);
    onCleanup(() => {
      stop();
      grid.removeEventListener("touchmove", hold);
      removeEventListener("keydown", escape, true);
    });
  });

  // Moving a tile takes the focus from it. It comes back at once, so the next key press finds it: Solid has moved the
  // tiles when the step returns, and the focused one is drawn also out of view.
  const focusNow = () => {
    const key = props.selection.focused();
    const tile = key ? grid.querySelector<HTMLElement>(`[data-key="${key}"]`) : null;
    tile?.focus({ preventScroll: true });
    tile?.scrollIntoView({ block: "nearest" });
  };
  const keyDown = (event: KeyboardEvent, key: string) => {
    if (!isPageKey(event)) return;
    const columns = layout()?.columns ?? 1;
    const index = at().get(key) ?? 0;
    if (event.altKey && event.key.startsWith("Arrow")) {
      event.preventDefault();
      const moved = acted(key);
      const places = [...moved].map((each) => at().get(each) ?? index);
      const first = Math.min(...places);
      const last = Math.max(...places);
      const to =
        event.key === "ArrowLeft"
          ? first - 1
          : event.key === "ArrowRight"
            ? last + 2
            : event.key === "ArrowUp"
              ? first - columns
              : last + 1 + columns;
      props.onMove(moved, Math.max(0, Math.min(to, props.pages.length)));
      return focusNow();
    }
    if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "r") {
      event.preventDefault();
      return props.onRotate(acted(key), event.shiftKey ? -90 : 90);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      return props.selection.toggle(key);
    }
    if (props.selection.keyDown(event, key, columns)) focusNow();
  };

  const insertAt = () => {
    const current = drag();
    const now = layout();
    if (!current || !now) return undefined;
    // at the end of a row the line stands after its last tile, not at the start of the next one
    const endOfRow =
      current.index > 0 &&
      current.index % now.columns === 0 &&
      current.y < grid.getBoundingClientRect().top + tileBox(now, current.index).top;
    const after = endOfRow || current.index === props.pages.length;
    const box = tileBox(now, after ? current.index - 1 : current.index);
    return { left: after ? box.left + box.width + 4 : box.left - 4, top: box.top, height: box.height };
  };

  const tile = (key: string) => {
    let element!: HTMLDivElement;
    const index = () => at().get(key) ?? 0;
    const page = () => props.pages[index()]!;
    const facts = () => props.facts(page(), index());
    const box = () => tileBox(layout()!, index());
    // the picture is drawn as the file has the page, and turned here
    const sheet = () => {
      const room = Math.max(1, Math.min(box().width - 12, box().height - TILE_EXTRA - 4));
      const { width, height } = facts();
      const side = page().turn === 90 || page().turn === 270;
      const [shownWidth, shownHeight] = side ? [height, width] : [width, height];
      const scale = room / Math.max(shownWidth, shownHeight);
      return {
        width: Math.max(1, Math.round(shownWidth * scale)),
        height: Math.max(1, Math.round(shownHeight * scale)),
        inner: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) },
      };
    };
    const picture = () => props.picture(key);
    const url = () => {
      const current = picture();
      return current && "url" in current ? current.url : undefined;
    };
    return (
      <div
        ref={(node) => {
          element = node;
          props.selection.register(key, node);
        }}
        class="pdf-tile"
        role="option"
        data-key={key}
        aria-selected={props.selection.selected().has(key)}
        aria-label={facts().name}
        aria-posinset={index() + 1}
        aria-setsize={props.pages.length}
        tabIndex={(props.selection.focused() ?? keys()[0]) === key ? 0 : -1}
        data-dragged={drag()?.keys.has(key) ? "" : undefined}
        style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }}
        onClick={(event) => {
          if (dragged) {
            dragged = false;
            return;
          }
          element.focus({ preventScroll: true });
          props.selection.select(key, event);
        }}
        onFocus={() => props.selection.markFocused(key)}
        onPointerDown={(event) => down(event, key)}
        onKeyDown={(event) => keyDown(event, key)}
        onContextMenu={(event) => event.preventDefault()}
        onDragStart={(event) => event.preventDefault()}
      >
        <span class="pdf-picture">
          <span class="pdf-sheet" style={{ width: `${sheet().width}px`, height: `${sheet().height}px` }}>
            <Show when={url()} fallback={<Show when={picture()}>{props.noPicture}</Show>}>
              {(source) => (
                <img
                  src={source()}
                  alt=""
                  draggable={false}
                  style={{
                    width: `${sheet().inner.width}px`,
                    height: `${sheet().inner.height}px`,
                    transform: `rotate(${page().turn}deg)`,
                  }}
                />
              )}
            </Show>
          </span>
        </span>
        <span class="pdf-label">{facts().label}</span>
        <span class="pdf-check" aria-hidden="true">
          <Icon name="check" />
        </span>
      </div>
    );
  };

  return (
    <>
      <style>{styles}</style>
      <div
        ref={grid}
        class="pdf-grid"
        role="listbox"
        aria-label={props.label}
        aria-multiselectable="true"
        style={{ height: `${layout() ? gridHeight(layout()!, props.pages.length) : 0}px` }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={stop}
      >
        <Show when={layout()}>
          <For each={rendered()}>{tile}</For>
        </Show>
        <Show when={insertAt()}>
          {(line) => <span class="pdf-insert" style={{ left: `${line().left}px`, top: `${line().top}px`, height: `${line().height}px` }} />}
        </Show>
      </div>
      <Show when={drag()}>
        {(current) => (
          <span
            class="pdf-ghost"
            data-before={current().x > innerWidth / 2 ? "" : undefined}
            style={{ left: `${current().x}px`, top: `${current().y}px` }}
          >
            {props.dragLabel(current().keys.size)}
          </span>
        )}
      </Show>
    </>
  );
}
