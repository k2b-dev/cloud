import { useLocale } from "@k2b/ui";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { withPresentationMode } from "../../../../lib/presentation-url";
import { buildVersionsUrl } from "../../../params";
import { commentMessages } from "../comments/messages";
import NoteViewMenu from "../NoteViewMenu";
import { commentsHref } from "./book-comments";
import { BOOK_SNAPSHOT_EVENT, type BookMetadata, requestBookState } from "./book-state";
import { bookMessages } from "./messages";

export type BookBarProps = {
  notebookId: string;
  /** The server's full-width cookie value, so the first frame matches. */
  fullWidth: boolean;
  /** The note the page opened with; later notes arrive as snapshots without a new page. */
  initial: BookMetadata;
};

/**
 * Book's bar over the bottom of the page (cloud-dev/notebooks-lesen v3, variant C): "Zur Notiz" back to the note in
 * Read, the note's open comments with their number, and "⋯" with the view options and the version history. Book has
 * no head row; who changed the note last stands under its title. The reader moves between notes without a new page,
 * so the bar follows each note's snapshot.
 */
export default function BookBar(props: BookBarProps) {
  const locale = useLocale();
  const book = () => bookMessages.resolve([locale()]).t;
  const comments = () => commentMessages.resolve([locale()]).t;
  const [shown, setShown] = createSignal(props.initial);
  onMount(() => {
    const onBook = (event: Event) => setShown((event as CustomEvent<BookMetadata>).detail);
    window.addEventListener(BOOK_SNAPSHOT_EVENT, onBook);
    requestBookState();
    onCleanup(() => window.removeEventListener(BOOK_SNAPSHOT_EVENT, onBook));
  });
  // Read keeps the address's query (the navigation's filters) and only switches the mode.
  const noteHref = () => withPresentationMode(shown().selectedNoteId ? shown().href : `/app/notebooks/${props.notebookId}`, "readonly");
  const openComments = () => (shown().selectedNoteId ? (shown().openComments ?? 0) : 0);
  const entry = () => comments().bookEntry({ count: openComments() });
  return (
    <div class="nb-pillrow">
      <div class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain" data-mode="book">
        <a class="nb-back" href={noteHref()}>
          <i class="ti ti-arrow-left" aria-hidden="true" />
          <span>{book().backToNote}</span>
        </a>
        <span class="nb-sep" aria-hidden="true" />
        {/* the note's open comments: their sign and number, named in words; Read opens at the first of them */}
        <Show when={openComments() > 0}>
          <a class="nb-comments" href={commentsHref(shown().href)} aria-label={entry()} title={entry()}>
            <i class="ti ti-message-circle" aria-hidden="true" />
            <span>{String(openComments())}</span>
          </a>
        </Show>
        <NoteViewMenu
          mode="read"
          fullWidth={props.fullWidth}
          initialRich
          compact
          versionsHref={shown().selectedNoteId ? buildVersionsUrl(props.notebookId, shown().selectedNoteId!) : undefined}
          host={() => document.querySelector(".notebook-book-document")}
        />
      </div>
    </div>
  );
}
