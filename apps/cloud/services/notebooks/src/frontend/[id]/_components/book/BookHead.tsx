import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { NoteHeadData } from "../../../../service/note-head";
import { TOC_SCROLL_EVENT } from "../detail/events";
import { HeadPanels } from "../head/HeadPanels";
import { HeadStrokes } from "../head/HeadStrokes";
import { SHOW_FILE_EVENT, type ShowFileEventDetail } from "../head/head-events";
import { createNoteHead } from "../head/head-store";
import { patchHeadInPage } from "../head/patch-head";
import { markFile } from "../head/show-file";
import { BOOK_CONTENT_EVENT } from "./book-state";

/** A heading this close to the top of the page is the one the reader is at, also right after a press on it. */
const HEADING_REACHED = 60;

type Props = {
  notebookId: string;
  data: NoteHeadData;
  now: string;
  dateConfig: DateContext;
  currentUserId: string;
  canWrite: boolean;
};

const surface = () => document.querySelector<HTMLElement>(".notebook-book-document") ?? undefined;
const scroller = () => document.querySelector<HTMLElement>(".notebook-book-main") ?? undefined;
const article = () => document.getElementById("notebook-book-content");

/** What Book's page has under its title, alive: the panels, the contents and the lines at the right edge. */
export function BookHead(props: Props) {
  const locale = useLocale();
  const head = createNoteHead({
    notebookId: props.notebookId,
    data: () => props.data,
    locale,
    timeZone: props.dateConfig.timeZone ?? "UTC",
    now: props.now,
    me: props.currentUserId,
    live: false,
    writes: () => false,
    presentationMode: "book",
  });
  const [current, setCurrent] = createSignal<string | null>(null);
  /** The controller draws the article; each time it did, the line and the contents are brought to what they say here. */
  const [drawn, setDrawn] = createSignal(0);
  createEffect(() => {
    drawn();
    const html = head.html();
    const element = article()?.querySelector(".nb-head");
    const page = scroller();
    if (element && page) patchHeadInPage(element, html, page);
  });

  const place = (id: string) => {
    const anchor = head.headings().find((heading) => heading.id === id)?.anchor;
    return anchor === undefined ? null : { anchor, element: document.getElementById(anchor) };
  };
  onMount(() => {
    let frame: number | undefined;
    const look = () => {
      frame = undefined;
      const page = scroller();
      if (!page) return;
      const headings = head.headings();
      if (page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 2) {
        // The last sections may be too short to reach the top: the reader is in the one the address names, else in the last.
        const named = headings.find(({ anchor }) => anchor !== undefined && `#${encodeURIComponent(anchor)}` === window.location.hash);
        const top = named && place(named.id)?.element?.getBoundingClientRect().top;
        setCurrent((top !== undefined && top >= page.getBoundingClientRect().top ? named : headings.at(-1))?.id ?? null);
        return;
      }
      const reached = page.getBoundingClientRect().top + HEADING_REACHED;
      let at: string | null = null;
      for (const { id } of headings) {
        const top = place(id)?.element?.getBoundingClientRect().top;
        if (top === undefined) continue;
        if (top > reached) break;
        at = id;
      }
      setCurrent(at);
    };
    const soon = () => {
      frame ??= requestAnimationFrame(look);
    };
    const onDrawn = () => {
      setDrawn((count) => count + 1);
      soon();
    };
    const onHeading = (event: Event) => {
      const target = place((event as CustomEvent<{ id: string }>).detail.id);
      if (!target?.element) return;
      // As the link in the contents does: the address keeps the place, and Back returns.
      window.location.hash = encodeURIComponent(target.anchor);
      target.element.scrollIntoView();
    };
    const onFile = (event: Event) => {
      const { id } = (event as CustomEvent<ShowFileEventDetail>).detail;
      const page = article();
      page
        ?.querySelector(`[src*="/attachments/${CSS.escape(id)}/"], [href*="/attachments/${CSS.escape(id)}/"]`)
        ?.scrollIntoView({ block: "center" });
      if (page) markFile(page, id);
    };
    soon();
    const page = scroller();
    page?.addEventListener("scroll", soon, { passive: true });
    window.addEventListener(BOOK_CONTENT_EVENT, onDrawn);
    window.addEventListener(TOC_SCROLL_EVENT, onHeading);
    window.addEventListener(SHOW_FILE_EVENT, onFile);
    onCleanup(() => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      page?.removeEventListener("scroll", soon);
      window.removeEventListener(BOOK_CONTENT_EVENT, onDrawn);
      window.removeEventListener(TOC_SCROLL_EVENT, onHeading);
      window.removeEventListener(SHOW_FILE_EVENT, onFile);
    });
  });

  return (
    <>
      <HeadPanels
        head={head}
        surface={surface}
        currentUserId={props.currentUserId}
        dateConfig={props.dateConfig}
        canWrite={props.canWrite}
        presentationMode="book"
      />
      <HeadStrokes head={head} surface={surface} scroller={scroller} current={current()} onOpen={head.openHeading} />
    </>
  );
}
