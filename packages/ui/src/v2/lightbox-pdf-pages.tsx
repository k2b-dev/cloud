import { createEffect, createRenderEffect, createSignal, Index, type JSX, on, onCleanup, onMount, untrack } from "solid-js";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { type Opened, release, sheetOf } from "./lightbox-pdf-document";
import { tipText } from "./tips";

/** The most a small page takes, in the two columns of `.k2-lightbox-pages`. */
const SMALL = { width: 124, height: 175 };
/** The width a small page is drawn at, sharp on a dense screen too. */
export const SMALL_WIDTH = 2 * SMALL.width;
const COLUMNS = 2;
/** The small pages this far beside the view are drawn too: the next row. */
const NEAR_MARGIN = "200px 0px";
/** The room the current page keeps to the edges of the list when the list follows the document. */
const ROOM = 16;
/** After a person scrolled the list, it stays where it is for this long, whatever the document does. */
const OWN_MS = 1000;

/**
 * The pages of a PDF as small pictures in two columns with their numbers, for the panel of the Lightbox. The current
 * page has the ring and stays in view while the document scrolls. The list is one stop for Tab: the arrow keys, Home
 * and End go through the pages. Only the pictures in view and the row beside them are drawn, after the first page of
 * the document and one at a time (`Opened.later`).
 */
export function PdfPages(props: {
  document: Opened;
  /** Zero-based, as every page here. */
  current: number;
  angle: number;
  /** The pages whose pictures are drawn now; a newer state of the document prepares the same ones. */
  shown: Set<number>;
  onList: (list: HTMLElement | undefined) => void;
  onJump: (page: number) => void;
  onChosen?: () => void;
}): JSX.Element {
  const t = useLightboxMessages();
  const pages = () => props.document.handle.pages;
  let list!: HTMLElement;
  /** Where this list put itself; any other place is the person's. */
  let own = 0;
  let scrolled = Number.NEGATIVE_INFINITY;
  const small = (page: number) => list.querySelector<HTMLElement>(`[data-page="${page}"]`);
  const bring = (page: number) => {
    const box = small(page)?.getBoundingClientRect();
    if (!box) return;
    const edge = list.getBoundingClientRect();
    const above = edge.top + ROOM - box.top;
    const below = box.bottom - edge.bottom + ROOM;
    if (above > 0) list.scrollTop -= above;
    else if (below > 0) list.scrollTop += below;
    own = list.scrollTop;
  };
  createEffect(
    on(
      () => props.current,
      (page) => {
        if (performance.now() - scrolled > OWN_MS) bring(page);
      },
    ),
  );
  onMount(() => props.onList(list));
  onCleanup(() => props.onList(undefined));
  const keys = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { current } = props;
    const last = pages().length - 1;
    const next = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      ArrowUp: current - COLUMNS,
      ArrowDown: current + COLUMNS,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    // also at the first and the last page: the key never turns to the next file
    event.preventDefault();
    event.stopPropagation();
    if (next < 0 || next > last) return;
    props.onJump(next);
    bring(next);
    small(next)?.focus({ preventScroll: true });
  };
  return (
    <nav
      ref={list}
      class="k2-lightbox-pages"
      aria-label={t().pages}
      on:keydown={keys}
      onScroll={() => {
        if (Math.abs(list.scrollTop - own) < 1) return;
        own = list.scrollTop;
        scrolled = performance.now();
      }}
    >
      {/* by number, so a small page keeps its button and the focus on it when a newer state shows */}
      <Index each={pages()}>
        {(page, index) => (
          <button
            type="button"
            aria-label={t().page({ number: index + 1, total: pages().length })}
            data-k2-tip={tipText()}
            data-page={index}
            aria-current={props.current === index ? "page" : undefined}
            tabIndex={props.current === index ? 0 : -1}
            onClick={() => {
              props.onJump(index);
              props.onChosen?.();
            }}
          >
            <SmallPage
              document={props.document}
              index={index}
              ratio={page().width / page().height}
              angle={props.angle}
              shown={props.shown}
            />
            {index + 1}
          </button>
        )}
      </Index>
    </nav>
  );
}

function SmallPage(props: { document: Opened; index: number; ratio: number; angle: number; shown: Set<number> }) {
  const [near, setNear] = createSignal(false);
  const [picture, setPicture] = createSignal<HTMLImageElement>();
  let image!: HTMLSpanElement;
  createEffect(
    on(
      () => [near(), props.document] as const,
      ([visible, opened]) => {
        const made = visible ? opened.small.get(props.index) : undefined;
        setPicture(made);
        if (!visible || made) return;
        const run = new AbortController();
        onCleanup(() => {
          run.abort();
          const drawn = untrack(picture);
          if (drawn) release(drawn);
        });
        void sheetOf(opened.later, props.index, SMALL_WIDTH, run.signal, opened.stop.signal).then(
          (drawn) => drawn && setPicture(drawn.picture),
          () => {
            /* The page number still opens the full page. */
          },
        );
      },
    ),
  );
  createRenderEffect(() => {
    const shown = picture();
    const turned = props.angle % 180 ? Math.min(props.ratio, 1 / props.ratio) : 1;
    if (shown) shown.style.transform = `rotate(${props.angle}deg) scale(${turned})`;
  });
  onMount(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        // fast scrolling can queue several: the last one is true now
        const visible = entries.at(-1)?.isIntersecting ?? false;
        if (visible) props.shown.add(props.index);
        else props.shown.delete(props.index);
        setNear(visible);
      },
      { root: image.closest(".k2-lightbox-pages"), rootMargin: NEAR_MARGIN },
    );
    observer.observe(image);
    onCleanup(() => {
      observer.disconnect();
      props.shown.delete(props.index);
    });
  });
  return (
    <span ref={image} style={{ "aspect-ratio": String(props.ratio), width: `${Math.min(SMALL.width, SMALL.height * props.ratio)}px` }}>
      {picture()}
    </span>
  );
}
