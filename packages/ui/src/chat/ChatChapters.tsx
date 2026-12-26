import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, on, onCleanup, Show, untrack } from "solid-js";
import { createScrollFade } from "../layout/scroll-fade";
import {
  CHAPTER_PITCH,
  chapterAt,
  chapterForKey,
  chapterRail,
  chapterWindow,
  MIN_CHAPTERS,
  readingChapter,
  revealedScrollTop,
} from "./chat-chapters";
import { useChatMessages } from "./chat-messages";

export type ChatChapter = {
  /** The `anchorId` of the timeline item this chapter starts with. Unique within `chapters`. */
  anchorId: string | number;
  /** What the person asked: the name of the mark and the first lines of its card. */
  title: string;
  /** What kind of entry this is, spoken before the title, such as "Message". */
  kind?: string;
  /** How the answer begins, below the title in the card. */
  text?: string;
  /** Small facts at the end of the card, such as the number of files. */
  details?: readonly { icon: string; label: string }[];
  /** A step inside a chapter, such as a message sent while the answer was still running: a shorter mark. */
  minor?: boolean;
};

export type ChatChaptersProps = {
  /** All chapters of the conversation in reading order, also the ones whose messages are not loaded yet. */
  chapters: readonly ChatChapter[];
  /** The function `ChatTimeline` hands to `scrollToAnchorRef`. It returns `false` while the message is not loaded. */
  scrollToAnchor: (anchorId: string | number) => boolean;
  /**
   * Loads the history up to a chapter that is not loaded yet; its mark pulses meanwhile. Resolve with `false` when it
   * cannot be loaded and say so in the chat: the marks only stop pulsing.
   */
  onLoad?: (anchorId: string | number) => boolean | Promise<boolean>;
  /** The name of the navigation for assistive technology. */
  label?: string;
};

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * The chapter marks of a long conversation, for the `navigation` slot of `ChatTimeline`: one short line per question at
 * the start edge of the chat, at most half as high as the reading area and in its middle. A mark names its chapter while
 * the pointer or the focus is on it and jumps there when pressed. The marks scroll on their own: the wheel over them
 * never moves the chat.
 */
export function ChatChapters(props: ChatChaptersProps): JSX.Element {
  const t = useChatMessages();
  const cardId = `chat-chapter-${createUniqueId()}`;
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const [rail, setRail] = createSignal<HTMLDivElement>();
  let card: HTMLDivElement | undefined;
  /** The height of the area the conversation is read in; 0 until the browser has laid it out. */
  const [readingHeight, setReadingHeight] = createSignal(0);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [current, setCurrent] = createSignal<string>();
  const [loading, setLoading] = createSignal<string>();
  /** The mark whose card is open: under the pointer, or with the keyboard's focus. */
  const [shown, setShown] = createSignal<string>();
  /** The mark the Tab key reaches: the last focused one, else the current one. */
  const [focused, setFocused] = createSignal<string>();
  /** Where a mouse or a pen stands over the marks, from the rail's top edge. */
  let pointer: number | undefined;
  let jump = 0;
  /** The chapter the last jump led to and where its message came to stand. */
  let landed: { id: string; top: number } | undefined;

  // `chapters={turns().map(…)}` builds the list again at every read.
  const chapters = createMemo(() => props.chapters);
  const ids = createMemo(() => chapters().map((chapter) => String(chapter.anchorId)));
  const places = createMemo(() => new Map(ids().map((id, index) => [id, index])));
  const placeOf = (id: string | undefined) => (id === undefined ? undefined : places().get(id));
  const layout = createMemo(() => chapterRail(ids().length, readingHeight()));
  const tabStop = createMemo(() => placeOf(focused()) ?? placeOf(current()) ?? 0);
  /** Only the marks near the visible part of the rail are drawn, and the one the Tab key reaches. */
  const drawn = createMemo<string[]>((before) => {
    const { from, to } = chapterWindow(ids().length, scrollTop(), layout().height);
    const near = ids().slice(from, to);
    const stop = ids()[tabStop()];
    const marks = stop === undefined || (tabStop() >= from && tabStop() < to) ? near : tabStop() < from ? [stop, ...near] : [...near, stop];
    if (focused() === undefined) return marks;
    // An element that moves in the document loses the focus: while it is on a mark, the marks that stay keep their
    // order and the new ones follow.
    const added = new Set(marks);
    return [...before.filter((id) => added.delete(id)), ...added];
  }, []);

  createScrollFade(rail, () => true);

  const timeline = () => root()?.closest<HTMLElement>(".k2b-chat-timeline__viewport") ?? undefined;
  const anchorTop = (viewport: HTMLElement, id: string) => {
    const anchor = viewport.querySelector(`[data-chat-anchor="${CSS.escape(id)}"]`);
    return anchor ? anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top : undefined;
  };
  /** Jumps to a loaded chapter and holds it as the current one. */
  const land = (chapter: ChatChapter) => {
    if (!props.scrollToAnchor(chapter.anchorId)) return false;
    const id = String(chapter.anchorId);
    const viewport = timeline();
    const top = viewport && anchorTop(viewport, id);
    landed = top === undefined ? undefined : { id, top };
    setCurrent(id);
    return true;
  };
  const readPosition = () => {
    const viewport = timeline();
    if (!viewport) return;
    setReadingHeight(viewport.clientHeight);
    const top = viewport.getBoundingClientRect().top;
    // After a jump its chapter stays the current one until the chat moves, also when the next question of a short
    // answer already stands above the reading line, or the chat ends before the chapter reaches the top.
    if (landed && places().has(landed.id)) {
      const now = anchorTop(viewport, landed.id);
      if (now !== undefined && Math.abs(now - landed.top) <= 1) {
        setCurrent(landed.id);
        return;
      }
    }
    landed = undefined;
    if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8) {
      setCurrent(ids().at(-1));
      return;
    }
    const anchors = [...viewport.querySelectorAll<HTMLElement>("[data-chat-anchor]")].flatMap((node) => {
      const id = node.dataset.chatAnchor ?? "";
      return places().has(id) ? [{ id, top: node.getBoundingClientRect().top - top }] : [];
    });
    setCurrent(readingChapter(anchors, viewport.clientHeight));
  };

  let frame: number | undefined;
  const readSoon = () => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      readPosition();
    });
  };
  createEffect(() => {
    const viewport = timeline();
    if (!viewport) return;
    untrack(readPosition);
    viewport.addEventListener("scroll", readSoon, { passive: true });
    const sizes = new ResizeObserver(readSoon);
    sizes.observe(viewport);
    const content = viewport.querySelector(".k2b-chat-timeline__content");
    if (content) sizes.observe(content);
    onCleanup(() => {
      viewport.removeEventListener("scroll", readSoon);
      sizes.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    });
  });
  createEffect(on(ids, readSoon, { defer: true }));

  const reveal = (index: number) => {
    const element = rail();
    if (!element) return;
    element.scrollTop = revealedScrollTop(index, ids().length, element.scrollTop, layout().height);
    setScrollTop(element.scrollTop);
  };
  // The current mark stays in view while the chat scrolls; while a person points at the marks or walks through them
  // with the keyboard, they stay where they are.
  createEffect(() => {
    const index = placeOf(current());
    layout();
    const element = rail();
    if (index === undefined || !element || pointer !== undefined || element.querySelector(":focus-visible")) return;
    untrack(() => reveal(index));
  });

  const point = () => {
    const element = rail();
    if (!element || pointer === undefined) return;
    const index = chapterAt(ids().length, element.scrollTop, pointer);
    setShown(index === undefined ? undefined : ids()[index]);
  };
  const follow = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    // A finger covers the marks and leaves no hover behind.
    if (event.pointerType === "touch") return;
    pointer = event.clientY - event.currentTarget.getBoundingClientRect().top;
    point();
  };
  const leave = () => {
    pointer = undefined;
    setShown(undefined);
  };

  const chapterOf = (id: string | undefined) => {
    const index = placeOf(id);
    return index === undefined ? undefined : chapters()[index];
  };
  const preview = createMemo(() => chapterOf(shown()));
  // The card stands beside its mark and stays inside the reading area.
  createEffect(() => {
    const index = placeOf(shown());
    if (index === undefined || !preview() || !card) return;
    const { top } = layout();
    const height = card.offsetHeight;
    const middle = top + index * CHAPTER_PITCH + CHAPTER_PITCH / 2 - scrollTop();
    card.style.top = `${Math.round(Math.max(8, Math.min(readingHeight() - height - 8, middle - height / 2)) - top)}px`;
  });

  const open = async (chapter: ChatChapter) => {
    const own = ++jump;
    const id = String(chapter.anchorId);
    setShown(undefined);
    if (land(chapter)) {
      setLoading(undefined);
      return;
    }
    if (!props.onLoad) return;
    setLoading(id);
    try {
      if (!(await props.onLoad(chapter.anchorId)) || own !== jump) return;
      // The timeline draws the loaded messages and keeps the reading place first.
      await nextFrame();
      await nextFrame();
      if (own === jump) land(chapter);
    } finally {
      if (own === jump) setLoading(undefined);
    }
  };
  onCleanup(() => {
    jump += 1;
  });

  const move = (event: KeyboardEvent) => {
    if (event.key === "Escape" && shown() !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      setShown(undefined);
      return;
    }
    const next = chapterForKey(event.key, tabStop(), ids().length, layout().height);
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    // The keyboard names the chapter now, not a mouse that rests on the marks.
    pointer = undefined;
    setFocused(ids()[next]);
    reveal(next);
    rail()?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true });
  };

  return (
    <Show when={ids().length >= MIN_CHAPTERS}>
      <div ref={setRoot} class="k2b-chat-chapters">
        <Show when={layout().height > 0}>
          <nav
            class="k2b-chat-chapters__nav"
            aria-label={props.label ?? t().jumpInChat}
            style={{ top: `${layout().top}px`, height: `${layout().height}px` }}
            // on the marks themselves: a dialog around them hears Escape before Solid's delegated handlers
            on:keydown={move}
            onFocusOut={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
              setFocused(undefined);
              if (pointer === undefined) setShown(undefined);
            }}
          >
            <div
              ref={setRail}
              class="k2b-chat-chapters__rail"
              data-scroll-fade-mode="both"
              data-scrolls={layout().scrolls ? "" : undefined}
              onPointerMove={follow}
              onPointerLeave={leave}
              // The chat takes a wheel or a finger that moves up as "stop following the answer"; over the marks it is not.
              onWheel={(event) => layout().scrolls && event.stopPropagation()}
              onTouchStart={(event) => layout().scrolls && event.stopPropagation()}
              onTouchMove={(event) => layout().scrolls && event.stopPropagation()}
              onScroll={(event) => {
                setScrollTop(event.currentTarget.scrollTop);
                point();
              }}
            >
              <div class="k2b-chat-chapters__marks" style={{ height: `${ids().length * CHAPTER_PITCH}px` }}>
                <For each={drawn()}>
                  {(id) => {
                    const index = () => placeOf(id) ?? 0;
                    const chapter = () => chapterOf(id);
                    const name = () => [chapter()?.kind, chapter()?.title].filter(Boolean).join(": ");
                    return (
                      <button
                        type="button"
                        class="k2b-chat-chapters__mark"
                        style={{ top: `${index() * CHAPTER_PITCH}px` }}
                        tabIndex={index() === tabStop() ? 0 : -1}
                        aria-label={name()}
                        aria-current={current() === id ? "location" : undefined}
                        aria-busy={loading() === id ? "true" : undefined}
                        aria-describedby={shown() === id ? cardId : undefined}
                        data-index={index()}
                        data-shown={shown() === id ? "" : undefined}
                        data-minor={chapter()?.minor ? "" : undefined}
                        onFocus={(event) => {
                          setFocused(id);
                          if (event.currentTarget.matches(":focus-visible")) setShown(id);
                        }}
                        onClick={() => {
                          const target = chapter();
                          if (target) void open(target);
                        }}
                      />
                    );
                  }}
                </For>
              </div>
            </div>
            <Show when={preview()}>
              {(chapter) => (
                <div
                  ref={(element) => {
                    card = element;
                  }}
                  id={cardId}
                  class="k2b-chat-chapters__card"
                  role="tooltip"
                >
                  <p class="k2b-chat-chapters__title">{chapter().title}</p>
                  <Show when={chapter().text}>
                    <p class="k2b-chat-chapters__text">{chapter().text}</p>
                  </Show>
                  <Show when={chapter().details?.length}>
                    <p class="k2b-chat-chapters__details">
                      <For each={chapter().details}>
                        {(detail) => (
                          <span>
                            <i class={`ti ti-${detail.icon}`} aria-hidden="true" />
                            {detail.label}
                          </span>
                        )}
                      </For>
                    </p>
                  </Show>
                </div>
              )}
            </Show>
          </nav>
        </Show>
      </div>
    </Show>
  );
}
