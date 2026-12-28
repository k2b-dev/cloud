import { Icon, tipText } from "@k2b/ui/v2";
import { createEffect, createMemo, createRenderEffect, createSignal, type JSX, mapArray, on, onCleanup, onMount, Show } from "solid-js";
import { useMessages } from "./messages";
import type { PhotoKey } from "./photos";
import type { Pictures } from "./pictures";
import { SmallPicture } from "./SmallPicture";
import { columnsIn, type StripPlace, tileCorner, tilesInSight } from "./stripWindow";

/** So much of the strip fades at a side where more pictures follow. The one with the focus stays clear of it. */
const fade = 44;
/** The place that adds pictures. An `id` of the caller can be any text. */
const add = Symbol("add");
type Stop = PhotoKey | typeof add;

/** The small picture of a photo that is there. It is drawn from the file. */
const DrawnPicture = (props: { source: Blob; pictures: Pictures }) => {
  const { source, pictures } = props;
  onMount(() => pictures.thumbs.see(source, true));
  onCleanup(() => pictures.thumbs.see(source, false));
  /** The same small picture may stand in two places at once, so each one draws its own copy. */
  const copy = (from: HTMLCanvasElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = from.width;
    canvas.height = from.height;
    canvas.getContext("2d")?.drawImage(from, 0, 0);
    return canvas;
  };
  return (
    <Show keyed when={pictures.thumbs.of(source)}>
      {(small) => (small === "failed" ? <Icon name="photo-off" /> : copy(small))}
    </Show>
  );
};
/** The small picture that the caller has. Its place stays quiet where there is none. */
const GivenPicture = (props: { address?: string }) => {
  const [isFailed, setFailed] = createSignal(false);
  // The same address in a new list changes nothing. Another one, such as after a save, is another try.
  const address = createMemo(() => props.address);
  createRenderEffect(on(address, () => setFailed(false), { defer: true }));
  return (
    <Show when={!isFailed() && address()} fallback={<Icon name="photo" />}>
      {(address) => <SmallPicture address={address()} onFailed={() => setFailed(true)} />}
    </Show>
  );
};

type TileProps = {
  key: PhotoKey;
  pictures: Pictures;
  tabStop: boolean;
  onChosen?: () => void;
  ref: (tile: HTMLButtonElement) => void;
};

const Tile = (props: TileProps) => {
  const t = useMessages();
  // Neither changes for a tile.
  const { key, pictures } = props;
  const isOpen = () => pictures.shown().key === key;
  const edits = () => pictures.edits(key);
  const says = () => {
    const [failed, unsaved] = [edits()?.saving.failure(), edits()?.session.unsaved()];
    const state = failed ? t().pictureFailed : unsaved ? t().pictureUnsaved : undefined;
    return [pictures.nameOf(key), isOpen() && t().pictureOpen, state].filter(Boolean).join(", ");
  };
  /** The address, as long as the photo is in the list. */
  const thumbnail = () => {
    const photo = pictures.find(key);
    return photo?.source ? undefined : photo?.thumbnail;
  };
  return (
    <button
      ref={props.ref}
      type="button"
      class="luma-tile"
      aria-label={says()}
      aria-current={isOpen() ? "true" : undefined}
      tabindex={props.tabStop ? 0 : -1}
      data-k2-tip={tipText(pictures.nameOf(key))}
      onClick={() => {
        props.onChosen?.();
        pictures.choose(key);
      }}
    >
      {typeof key === "string" ? <GivenPicture address={thumbnail()} /> : <DrawnPicture source={key} pictures={pictures} />}
      <Show when={edits()?.saving.failure() || edits()?.session.unsaved()}>
        <span class="luma-dot" data-failed={edits()?.saving.failure() ? "" : undefined} />
      </Show>
    </button>
  );
};

/** What scrolls the panel that a list stands in. */
const scrollerOf = (list: HTMLElement): HTMLElement => {
  for (let place = list.parentElement; place; place = place.parentElement)
    if (/auto|scroll/.test(getComputedStyle(place).overflowY)) return place;
  return document.documentElement;
};

/**
 * All pictures, as buttons that open them. The arrow keys, Home and End move the focus, and Enter opens. In one row, it
 * scrolls. With `rows`, as in a panel, all of them stand below each other. `@k2b/ui/v2` has no row of small pictures: a
 * `TileButton` shows its name below the picture, and as a choice it would open each picture that an arrow key passes.
 *
 * A folder may have thousands of pictures, so only the tiles in sight and a few beside them are in the page. All have one
 * size, which gives each one its place. The tile where the Tab key arrives is always there.
 */
export const Strip = (props: { pictures: Pictures; rows?: boolean; onChosen?: () => void; onAdd?: () => void }) => {
  const t = useMessages();
  const { keys, placeOf, shown } = props.pictures;
  const gap = props.rows ? 8 : 4;
  let list!: HTMLDivElement;
  let tiles!: HTMLUListElement;
  let addTile: HTMLButtonElement | undefined;
  /** What scrolls: the row itself, or the panel around the rows. */
  let scroller!: HTMLElement;
  const [fades, setFades] = createSignal("");
  const [place, setPlace] = createSignal<StripPlace>(
    { tile: 0, gap, from: 0, length: 0 },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  /** Where the Tab key arrives: the tile that has the focus, otherwise the open picture. */
  const [focused, setFocused] = createSignal<Stop>();
  const tabStop = createMemo(() => {
    const now = focused();
    return typeof now === "symbol" || (now !== undefined && placeOf(now) >= 0) ? now : shown().key;
  });
  /** The tile that gets the focus next. It has to be in the page first. */
  const [next, setNext] = createSignal<PhotoKey>();
  const inPage = createMemo(
    () => {
      const { first, end } = tilesInSight(keys().length, place());
      const needed = new Set(Array.from({ length: end - first }, (_, at) => first + at));
      for (const key of [tabStop(), next()]) if (key !== undefined && typeof key !== "symbol") needed.add(placeOf(key));
      needed.delete(-1);
      return [...needed].toSorted((a, b) => a - b).map((at) => keys()[at]!);
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]) },
  );
  /** All tiles, and the way to add more behind them. */
  const count = () => keys().length + (props.onAdd ? 1 : 0);
  const room = () => {
    const { tile, columns } = place();
    const lines = columns ? Math.ceil(count() / columns) : count();
    const length = `${Math.max(0, lines * (tile + gap) - gap)}px`;
    return columns ? { height: length } : { width: length, height: `${tile}px` };
  };
  const corner = (at: number) => {
    const { left, top } = tileCorner(at, place());
    return { left: `${left}px`, top: `${top}px` };
  };

  const look = () => {
    const tile = list.querySelector<HTMLElement>(".luma-tile")?.offsetWidth ?? 0;
    if (props.rows) {
      const [box, seen] = [tiles.parentElement!.getBoundingClientRect(), scroller.getBoundingClientRect()];
      setPlace({ tile, gap, columns: columnsIn(box.width, tile, gap), from: seen.top - box.top, length: scroller.clientHeight });
      return;
    }
    const { scrollLeft, clientWidth, scrollWidth } = list;
    setPlace({ tile, gap, from: scrollLeft, length: clientWidth });
    setFades([scrollLeft > 1 && "start", scrollLeft + clientWidth < scrollWidth - 1 && "end"].filter(Boolean).join(" "));
  };
  /** Scrolls the row, and nothing around it, until a tile is clear of both ends. */
  const bring = (at: number) => {
    if (at >= 0 && !props.rows) {
      const { left } = tileCorner(at, place());
      const start = left - fade;
      const end = left + place().tile + fade;
      // The browser keeps a place before the first tile and one after the last tile within the row.
      if (start < list.scrollLeft) list.scrollLeft = start;
      else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = Math.ceil(end - list.clientWidth);
    }
    look();
  };
  const placeOfStop = (stop: Stop | undefined) => (stop === add ? keys().length : placeOf(stop));
  const bringOpen = () => bring(placeOf(shown().key));

  onMount(() => {
    scroller = props.rows ? scrollerOf(list) : list;
    look();
    /**
     * Where the panel was scrolled to for the open picture to be in its middle. The panel grows while it opens, so this is done
     * again until the person scrolls.
     */
    let placed: number | undefined;
    const lookAtPanel = () => {
      look();
      const { tile, from, length } = place();
      if (!tile || !length) return;
      // A panel that grew may have come to its end.
      const rest = placed === undefined ? scroller.scrollTop : Math.min(placed, scroller.scrollHeight - length);
      if (Math.abs(scroller.scrollTop - rest) > 1) return;
      const { top } = tileCorner(placeOf(shown().key), place());
      scroller.scrollTop += top + tile / 2 - (from + length / 2);
      placed = scroller.scrollTop;
      look();
    };
    let width = -1;
    // Also when the row gets its width only later. Who is on the way through the row with the keys stays where they are.
    const lookAtRow = () => {
      const { tile, from, length } = place();
      look();
      // More pictures behind the last one are no reason to scroll.
      if (list.clientWidth === width) return;
      const at = list.querySelector(":focus-visible") ? placeOfStop(focused()) : placeOf(shown().key);
      const { left } = tileCorner(at, place());
      // A person who scrolled to other pictures stays there.
      if (width <= 0 || (left + tile > from && left < from + length)) bring(at);
      width = list.clientWidth;
    };
    let frame = 0;
    const watch = new ResizeObserver(() => {
      if (!props.rows) return lookAtRow();
      // The rows give the panel its height, and it must not change again within this frame.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(lookAtPanel);
    });
    watch.observe(list);
    if (props.rows) {
      watch.observe(scroller);
      scroller.addEventListener("scroll", look, { passive: true });
    }
    onCleanup(() => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", look);
    });
  });
  // Not when the open photo has arrived: the person may look at others by then.
  const opened = createMemo(() => shown().key);
  createEffect(on(opened, bringOpen, { defer: true }));
  /** With other pictures in front, what a person sees stays where it is. */
  createEffect(
    on(keys, (_, before) => {
      if (!before) return;
      const { columns, from } = place();
      const [direction, corner] = columns ? (["scrollTop", "top"] as const) : (["scrollLeft", "left"] as const);
      const isSeen = (at: number) => tileCorner(at, place())[corner] + place().tile > from;
      const at = before.findIndex((key, at) => isSeen(at) && placeOf(key) >= 0);
      if (at >= 0) {
        const moved = tileCorner(placeOf(before[at]!), place())[corner] - tileCorner(at, place())[corner];
        if (moved) scroller[direction] += moved;
      }
      look();
    }),
  );

  const goTo = (at: number) => {
    const key = keys()[at];
    // The one with the focus has to stay in the page until the next one has it.
    setNext(() => key);
    const tile = key === undefined ? addTile : byKey.get(key);
    tile?.focus({ preventScroll: !props.rows });
    setNext(undefined);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // A panel that has just opened may not have its final width yet.
    look();
    const at = placeOfStop(focused());
    const row = place().columns ?? 0;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row, Home: -at, End: count() };
    const step = steps[event.key];
    if (at < 0 || step === undefined) return;
    event.preventDefault();
    goTo(Math.max(0, Math.min(count() - 1, at + step)));
  };
  /** A mouse wheel only turns up and down. */
  const wheel = (event: WheelEvent) => {
    if (props.rows || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    list.scrollLeft += event.deltaY;
  };

  const byKey = new Map<PhotoKey, HTMLButtonElement>();
  const items = mapArray(inPage, (key) => {
    onCleanup(() => byKey.delete(key));
    return (
      <li
        style={corner(placeOf(key))}
        aria-posinset={placeOf(key) + 1}
        aria-setsize={keys().length}
        onFocusIn={() => setFocused(() => key)}
      >
        <Tile
          ref={(tile) => byKey.set(key, tile)}
          key={key}
          pictures={props.pictures}
          tabStop={tabStop() === key}
          onChosen={props.onChosen}
        />
      </li>
    );
  });
  // By hand, because `For` may take a tile out and put it back when the ones around it change, and the focus in it would be lost.
  const put = (items: readonly JSX.Element[]) => {
    const wanted = items.filter((item) => item instanceof HTMLElement);
    const left = new Set<Element>(wanted);
    for (const item of [...tiles.children]) if (!left.has(item)) item.remove();
    for (const [at, item] of wanted.entries()) if (tiles.children[at] !== item) tiles.insertBefore(item, tiles.children[at] ?? null);
  };
  /** Not when the whole window loses the focus: the tile has it again when the person comes back. */
  const leave = ({ target, relatedTarget }: FocusEvent) => {
    if (target !== document.activeElement && !(relatedTarget instanceof Node && list.contains(relatedTarget))) setFocused(undefined);
  };

  return (
    <nav
      class="luma-strip"
      aria-label={t().pictures}
      onKeyDown={keyDown}
      // Not for a press: the row would move between the press and the release, and the release would meet another picture.
      onFocusIn={({ target }) => target instanceof HTMLElement && target.matches(":focus-visible") && bring(placeOfStop(focused()))}
      onFocusOut={leave}
    >
      <div
        ref={(element) => {
          list = element;
          element.addEventListener("wheel", wheel, { passive: false });
        }}
        class="luma-tiles"
        data-rows={props.rows ? "" : undefined}
        data-fade={fades()}
        onScroll={look}
      >
        <div class="luma-tiles-room" style={room()}>
          <ul
            ref={(element) => {
              tiles = element;
              createRenderEffect(() => put(items()));
            }}
          />
          <Show when={props.onAdd}>
            <button
              ref={addTile}
              type="button"
              class="luma-tile luma-tile-add"
              style={corner(keys().length)}
              aria-label={t().addPictures}
              data-k2-tip={tipText(t().addPictures)}
              tabindex={tabStop() === add ? 0 : -1}
              onFocusIn={() => setFocused(add)}
              onClick={() => {
                props.onChosen?.();
                props.onAdd?.();
              }}
            >
              <Icon name="plus" />
            </button>
          </Show>
        </div>
      </div>
    </nav>
  );
};
