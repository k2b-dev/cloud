import { Icon, tipText } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { useMessages } from "./messages";
import type { Pictures } from "./pictures";

/** So much of the strip fades at a side where more pictures follow. The one with the focus stays clear of it. */
const fade = 44;

type TileProps = { source: Blob; pictures: Pictures; tabStop: boolean; onChosen?: () => void };

const Tile = (props: TileProps) => {
  const t = useMessages();
  // Neither changes for a tile.
  const { source, pictures } = props;
  let tile!: HTMLButtonElement;
  const isOpen = () => pictures.shown().source === source;
  const edits = () => pictures.edits(source);
  const says = () => {
    const [failed, unsaved] = [edits()?.saving.failure(), edits()?.session.unsaved()];
    const state = failed ? t().pictureFailed : unsaved ? t().pictureUnsaved : undefined;
    return [pictures.nameOf(source), isOpen() && t().pictureOpen, state].filter(Boolean).join(", ");
  };
  const small = () => pictures.thumbs.of(source);
  onMount(() => {
    const watch = new IntersectionObserver((entries) => pictures.thumbs.see(source, entries.at(-1)?.isIntersecting ?? false));
    watch.observe(tile);
    onCleanup(() => {
      watch.disconnect();
      pictures.thumbs.see(source, false);
    });
  });
  /** The same small picture may stand in two places at once, so each one draws its own copy. */
  const copy = (from: HTMLCanvasElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = from.width;
    canvas.height = from.height;
    canvas.getContext("2d")?.drawImage(from, 0, 0);
    return canvas;
  };
  return (
    <button
      ref={tile}
      type="button"
      class="luma-tile"
      aria-label={says()}
      aria-current={isOpen() ? "true" : undefined}
      tabindex={props.tabStop ? 0 : -1}
      data-k2-tip={tipText(pictures.nameOf(source))}
      onClick={() => {
        props.onChosen?.();
        pictures.choose(source);
      }}
    >
      <Show keyed when={small()}>
        {(small) => (small === "failed" ? <Icon name="photo-off" /> : copy(small))}
      </Show>
      <Show when={edits()?.saving.failure() || edits()?.session.unsaved()}>
        <span class="luma-dot" data-failed={edits()?.saving.failure() ? "" : undefined} />
      </Show>
    </button>
  );
};

/**
 * All pictures, as buttons that open them. The arrow keys, Home and End move the focus, and Enter opens. In one row, it
 * scrolls. With `rows`, as in a panel, all of them stand below each other. `@k2b/ui/v2` has no row of small pictures: a
 * `TileButton` shows its name below the picture, and as a choice it would open each picture that an arrow key passes.
 */
export const Strip = (props: { pictures: Pictures; rows?: boolean; onChosen?: () => void; onAdd?: () => void }) => {
  const t = useMessages();
  const { sources, shown } = props.pictures;
  let list!: HTMLUListElement;
  const [fades, setFades] = createSignal("");
  /** Where the Tab key arrives: the tile that has the focus, otherwise the open picture. */
  const [focused, setFocused] = createSignal<Blob | "add">();
  const tabStop = () => {
    const now = focused();
    return now === "add" || (now && sources().includes(now)) ? now : shown().source;
  };

  const look = () => {
    const { scrollLeft, clientWidth, scrollWidth } = list;
    setFades([scrollLeft > 1 && "start", scrollLeft + clientWidth < scrollWidth - 1 && "end"].filter(Boolean).join(" "));
  };
  /** Scrolls the row, and nothing around it, until a tile is clear of both ends. */
  const bring = (tile: HTMLElement | null) => {
    if (tile && !props.rows) {
      const start = tile.offsetLeft - fade;
      const end = tile.offsetLeft + tile.offsetWidth + fade;
      // The browser keeps a place before the first tile and one after the last tile within the row.
      if (start < list.scrollLeft) list.scrollLeft = start;
      else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = Math.ceil(end - list.clientWidth);
    }
    look();
  };
  const bringOpen = () => bring(list.querySelector<HTMLElement>("[aria-current]"));
  onMount(() => {
    // Also when the row gets its width only later. Who is on the way through the row with the keys stays where they are.
    const watch = new ResizeObserver(() => {
      const focused = list.querySelector<HTMLElement>(":focus-visible");
      if (focused) bring(focused);
      else bringOpen();
    });
    watch.observe(list);
    onCleanup(() => watch.disconnect());
  });
  createEffect(on(() => shown().source, bringOpen, { defer: true }));
  createEffect(on(sources, look, { defer: true }));

  const keys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const tiles = [...list.querySelectorAll<HTMLElement>("button")];
    const at = tiles.findIndex((tile) => tile === document.activeElement);
    const row = props.rows ? tiles.filter((tile) => tile.offsetTop === tiles[0]?.offsetTop).length : 0;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row, Home: -at, End: tiles.length };
    const step = steps[event.key];
    if (at < 0 || step === undefined) return;
    event.preventDefault();
    tiles[Math.max(0, Math.min(tiles.length - 1, at + step))]?.focus({ preventScroll: !props.rows });
  };
  /** A mouse wheel only turns up and down. */
  const wheel = (event: WheelEvent) => {
    if (props.rows || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    list.scrollLeft += event.deltaY;
  };

  return (
    <nav class="luma-strip" aria-label={t().pictures}>
      <ul
        ref={(element) => {
          list = element;
          element.addEventListener("wheel", wheel, { passive: false });
        }}
        class="luma-tiles"
        data-rows={props.rows ? "" : undefined}
        data-fade={fades()}
        onScroll={look}
        onKeyDown={keys}
        // Not for a press: the row would move between the press and the release, and the release would meet another picture.
        onFocusIn={({ target }) => target instanceof HTMLElement && target.matches(":focus-visible") && bring(target)}
        onFocusOut={(event) => !(event.relatedTarget instanceof Node && list.contains(event.relatedTarget)) && setFocused(undefined)}
      >
        <For each={sources()}>
          {(source) => (
            <li onFocusIn={() => setFocused(source)}>
              <Tile source={source} pictures={props.pictures} tabStop={tabStop() === source} onChosen={props.onChosen} />
            </li>
          )}
        </For>
        <Show when={props.onAdd}>
          <li onFocusIn={() => setFocused("add")}>
            <button
              type="button"
              class="luma-tile luma-tile-add"
              aria-label={t().addPictures}
              data-k2-tip={tipText(t().addPictures)}
              tabindex={tabStop() === "add" ? 0 : -1}
              onClick={() => {
                props.onChosen?.();
                props.onAdd?.();
              }}
            >
              <Icon name="plus" />
            </button>
          </li>
        </Show>
      </ul>
    </nav>
  );
};
