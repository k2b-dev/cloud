import { useLocale } from "@k2b/ui";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { buildNoteUrl } from "../../../params";
import { BOOK_SNAPSHOT_EVENT, type BookMetadata } from "./book-state";
import { bookMessages } from "./messages";

export type BookPagerProps = {
  notebookId: string;
  /** What the page shows on arrival; later pages arrive as snapshots without a new page. */
  initial: BookMetadata;
  /** Above the article its chapter line; below it the way to the pages before and after it. */
  part: "chapter" | "pager";
};

/**
 * Book's place in the reading order, ported from cloud-dev/notebooks-v2-mockup v1 (screen 6): "Kapitel 2 von 7" above
 * the page, and "Zurück" / "Weiter" as two choice cards at its end. Both follow the reader in place; a link opens its
 * page in Book without a new page (BookController takes the click), and works as a plain link before any script.
 * Markup and classes are the port's (book.port.css, scope `.nb-book`).
 */
export default function BookPager(props: BookPagerProps) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const [shown, setShown] = createSignal(props.initial);
  onMount(() => {
    const onBook = (event: Event) => setShown((event as CustomEvent<BookMetadata>).detail);
    window.addEventListener(BOOK_SNAPSHOT_EVENT, onBook);
    onCleanup(() => window.removeEventListener(BOOK_SNAPSHOT_EVENT, onBook));
  });
  const pager = () => (shown().selectedNoteId ? (shown().pager ?? null) : null);
  const href = (id: string) => buildNoteUrl(props.notebookId, id, "book");
  return (
    <Show
      when={props.part === "chapter"}
      fallback={
        <Show when={pager() && (pager()!.previous || pager()!.next)}>
          <nav class="nb-book-pn" aria-label={t().pager}>
            <Show when={pager()!.previous} fallback={<span />}>
              {(previous) => (
                <a href={href(previous().id)} rel="prev">
                  <small>{t().previousPage}</small>
                  <b>{previous().title}</b>
                </a>
              )}
            </Show>
            <Show when={pager()!.next}>
              {(next) => (
                <a class="nb-book-pn-next" href={href(next().id)} rel="next">
                  <small>{t().nextPage}</small>
                  <b>{next().title}</b>
                </a>
              )}
            </Show>
          </nav>
        </Show>
      }
    >
      <Show when={pager() && pager()!.chapter > 0 && pager()!.chapters > 1}>
        <p class="nb-book-crumb">{t().chapterOf({ chapter: pager()!.chapter, chapters: pager()!.chapters })}</p>
      </Show>
    </Show>
  );
}
