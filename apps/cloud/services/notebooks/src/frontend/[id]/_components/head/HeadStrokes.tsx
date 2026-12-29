import { useLocale } from "@k2b/ui";
import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../../messages";
import { EachHeading } from "./EachHeading";
import type { NoteHeadStore } from "./head-store";
import { CONTENTS_FROM, type HeadHeading } from "./note-head";

type Props = {
  head: NoteHeadStore;
  surface: () => HTMLElement | undefined;
  /** The part of the page the note scrolls in; another element takes its place when the editor takes over. */
  scroller: () => HTMLElement | undefined;
  /** The heading the reader is at. */
  current: string | null;
  onOpen: (id: string) => void;
};

/**
 * The contents once they are out of view: a short line for each heading at the note's right edge. The pointer or the
 * keyboard turns them into the list, in which a line and its entry mark each other; a finger opens it with a tap.
 */
export function HeadStrokes(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [away, setAway] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  /** The key of the heading whose line and entry mark each other. */
  const [marked, setMarked] = createSignal<number | null>(null);
  const headings = props.head.headings;
  let box: HTMLElement | undefined;
  let button: HTMLButtonElement | undefined;
  let list: HTMLUListElement | undefined;
  /** The press began with a finger. Safari's click does not say so itself. */
  let finger = false;
  /**
   * The mouse has another place than before. Browsers also report one that rests where the list opens, as entering and
   * Safari as moving; it takes no mark from the keyboard.
   */
  let moved = false;
  let mouse = "";
  onMount(() => {
    const onMove = (event: PointerEvent) => {
      const place = `${event.clientX} ${event.clientY}`;
      moved = place !== mouse;
      mouse = place;
    };
    window.addEventListener("pointermove", onMove, { capture: true, passive: true });
    onCleanup(() => window.removeEventListener("pointermove", onMove, true));
  });

  let frame: number | undefined;
  const look = () => {
    frame = undefined;
    const page = props.scroller()?.getBoundingClientRect();
    // Contents in the text (`:::toc`) are contents too. What the editor does not draw, because it is far away, is out of view.
    const contents = [...(props.surface()?.querySelectorAll<HTMLElement>(".nb-contents, .notebook-book-toc") ?? [])];
    const seen = (element: HTMLElement) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      return height > 0 && bottom >= page!.top + 20 && top <= page!.bottom;
    };
    setAway(page !== undefined && !contents.some(seen));
  };
  const soon = () => {
    frame ??= requestAnimationFrame(look);
  };
  onMount(() => {
    const surface = props.surface();
    if (!surface) return;
    // A scroll does not bubble; taken on its way down it is heard from every scroller the note gets.
    surface.addEventListener("scroll", soon, { capture: true, passive: true });
    const sizes = new ResizeObserver(soon);
    sizes.observe(surface);
    onCleanup(() => {
      surface.removeEventListener("scroll", soon, true);
      sizes.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    });
  });
  createEffect(() => {
    headings();
    soon();
  });

  // The text draws its own contents when it gets to them: the editor asks the server for each block first.
  createEffect(() => {
    const surface = props.surface();
    if (!surface || !props.head.ownContents()) return;
    const drawn = new MutationObserver(soon);
    drawn.observe(surface, { childList: true, subtree: true });
    onCleanup(() => drawn.disconnect());
  });

  const close = (focus = false) => {
    if (focus && list?.contains(document.activeElement)) button?.focus();
    setOpen(false);
    setMarked(null);
  };
  // Another note is open now, whose headings have keys of their own.
  createEffect(on(props.head.noteId, () => close(), { defer: true }));
  const mark = ({ key, id }: HeadHeading) => {
    setMarked(key);
    list?.querySelector(`[data-nb-stroke-to="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const nearest = (y: number) => {
    let found: { heading: HeadHeading; distance: number } | undefined;
    const strokes = button?.querySelectorAll<HTMLElement>("[data-stroke]") ?? [];
    for (const [index, heading] of headings().entries()) {
      const stroke = strokes[index];
      if (!stroke) continue;
      const place = stroke.getBoundingClientRect();
      const distance = Math.abs(place.top + place.height / 2 - y);
      if (!found || distance < found.distance) found = { heading, distance };
    }
    return found?.heading;
  };
  const pick = (heading: HeadHeading) => {
    close();
    props.onOpen(heading.id);
  };
  const step = (event: KeyboardEvent) => {
    if (event.key === "Escape" && open()) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    const entries = [...(list?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = entries.indexOf(document.activeElement as HTMLButtonElement);
    const start = Math.max(
      0,
      headings().findIndex((heading) => heading.id === props.current),
    );
    entries[at < 0 ? start : Math.min(entries.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };

  return (
    <Show when={away() && headings().length >= CONTENTS_FROM}>
      <nav
        ref={box}
        class="nb-strokes"
        aria-label={t().contents}
        data-open={open() ? "" : undefined}
        onPointerEnter={(event) => event.pointerType !== "touch" && setOpen(true)}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch" && !box?.contains(document.activeElement)) close();
        }}
        onFocusOut={(event) => {
          if (!(event.relatedTarget instanceof Node && box?.contains(event.relatedTarget))) close();
        }}
        onKeyDown={step}
      >
        <button
          ref={button}
          type="button"
          class="nb-strokes-lines"
          aria-expanded={open()}
          aria-label={t().contents}
          onFocus={(event) => event.currentTarget.matches(":focus-visible") && setOpen(true)}
          onPointerDown={(event) => (finger = event.pointerType === "touch")}
          onPointerMove={(event) => {
            const heading = moved && event.pointerType !== "touch" && nearest(event.clientY);
            if (heading) mark(heading);
          }}
          onClick={(event) => {
            const heading = nearest(event.clientY);
            // The keyboard's press has no place; a finger is too wide for one line.
            if (finger || event.detail === 0 || !heading) setOpen(!open());
            else pick(heading);
          }}
        >
          <EachHeading headings={headings()}>
            {(heading) => (
              <span
                data-stroke={heading().id}
                data-current={props.current === heading().id ? "" : undefined}
                data-marked={marked() === heading().key ? "" : undefined}
              />
            )}
          </EachHeading>
        </button>
        <Show when={open()}>
          <ul ref={list}>
            <EachHeading headings={headings()}>
              {(heading) => (
                <li data-depth={heading().depth}>
                  <button
                    type="button"
                    data-nb-stroke-to={heading().id}
                    aria-current={props.current === heading().id ? "location" : undefined}
                    data-marked={marked() === heading().key ? "" : undefined}
                    onPointerMove={() => moved && setMarked(heading().key)}
                    onFocus={() => setMarked(heading().key)}
                    onClick={() => pick(heading())}
                  >
                    <span class="nb-nm">{heading().text || t().untitled}</span>
                    <Show when={heading().changed}>
                      <span class="nb-dot" title={t().changedSinceYesterday} />
                      <span class="nb-sr">{` · ${t().changedSinceYesterday}`}</span>
                    </Show>
                  </button>
                </li>
              )}
            </EachHeading>
          </ul>
        </Show>
      </nav>
    </Show>
  );
}
