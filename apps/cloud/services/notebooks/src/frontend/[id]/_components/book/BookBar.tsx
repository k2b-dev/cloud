import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import type { MenuItem } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { withPresentationMode } from "../../../../lib/presentation-url";
import { buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import { TOC_SCROLL_EVENT } from "../detail/events";
import { ContentsButton } from "../head/ContentsButton";
import { headHeadings } from "../head/note-head";
import { steadyHeadings } from "../head/steady-headings";
import NoteViewMenu, { printEntry } from "../NoteViewMenu";
import { useCopyNoteLink } from "../note-link";
import { BookHead } from "./BookHead";
import { commentsHref } from "./book-comments";
import { BOOK_SNAPSHOT_EVENT, type BookInitial, type BookMetadata, requestBookState } from "./book-state";
import { bookMessages } from "./messages";

export type BookBarProps = {
  notebookId: string;
  /** The note the page opened with; later notes arrive as snapshots without a new page. */
  initial: BookInitial;
  /** The server's time and the reader, for what stands under the title. */
  now: string;
  dateConfig: DateContext;
  userId: string;
};

/**
 * Book's bar over the bottom of the page (cloud-dev/notebooks-lesen v3, variant C): "Zur Notiz" back to where the note
 * is written, the note's open comments with their number, and "⋯" with the view options, the version history and the
 * note's link. Book is where a note is read, so a person who may not write it has no way back and no version history,
 * which the server opens only for writers: they are already where they read. Book has no head row; who changed the note
 * last stands under its title. The reader moves between notes without a new page, so the bar follows each note's
 * snapshot.
 */
export default function BookBar(props: BookBarProps) {
  const locale = useLocale();
  const copyNoteLink = useCopyNoteLink();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const book = () => bookMessages.resolve([locale()]).t;
  const comments = () => commentMessages.resolve([locale()]).t;
  const [shown, setShown] = createSignal(props.initial);
  onMount(() => {
    const onBook = (event: Event) => setShown((event as CustomEvent<BookMetadata>).detail);
    window.addEventListener(BOOK_SNAPSHOT_EVENT, onBook);
    requestBookState();
    onCleanup(() => window.removeEventListener(BOOK_SNAPSHOT_EVENT, onBook));
  });
  // The way back keeps the address's query (the navigation's filters) and only switches the mode. A locked note, and a
  // notebook without a note, open where nothing is written.
  const noteHref = () =>
    withPresentationMode(
      shown().selectedNoteId ? shown().href : `/app/notebooks/${props.notebookId}`,
      shown().selectedNoteId && !shown().locked ? "write" : "readonly",
    );
  const openComments = () => (shown().selectedNoteId ? (shown().openComments ?? 0) : 0);
  const entry = () => comments().bookEntry({ count: openComments() });
  const actions = (): MenuItem[] => {
    const noteId = shown().selectedNoteId;
    return [
      ...(noteId ? [{ label: t().copyNoteLink, icon: "link", onClick: () => copyNoteLink(props.notebookId, noteId) }] : []),
      printEntry(t().print),
    ];
  };
  const headings = steadyHeadings(
    () => shown().selectedNoteId,
    () => {
      const { head } = shown();
      return head ? headHeadings(head.tocItems, head.yesterday) : [];
    },
  );
  return (
    <>
      <Show when={shown().head}>
        {(head) => (
          <BookHead
            notebookId={props.notebookId}
            data={head()}
            now={props.now}
            dateConfig={props.dateConfig}
            currentUserId={props.userId}
            canWrite={shown().canWrite}
          />
        )}
      </Show>
      <div class="nb-pillrow">
        <div class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain" data-mode="book">
          <Show when={shown().canWrite}>
            <a class="nb-back" href={noteHref()}>
              <i class="ti ti-arrow-left" aria-hidden="true" />
              <span>{book().backToNote}</span>
            </a>
            <span class="nb-sep" aria-hidden="true" />
          </Show>
          {/* the note's open comments: their sign and number, named in words; the note opens at the first of them */}
          <Show when={openComments() > 0}>
            <a class="nb-comments" href={commentsHref(shown().href)} aria-label={entry()} title={entry()}>
              <i class="ti ti-message-circle" aria-hidden="true" />
              <span>{String(openComments())}</span>
            </a>
          </Show>
          <Show when={shown().head}>
            <span class="nb-bar-contents">
              <ContentsButton
                headings={headings}
                onOpen={(id) => window.dispatchEvent(new CustomEvent(TOC_SCROLL_EVENT, { detail: { id } }))}
              />
            </span>
          </Show>
          <NoteViewMenu
            mode="read"
            initialRich
            compact
            versionsHref={
              shown().canWrite && shown().selectedNoteId ? buildVersionsUrl(props.notebookId, shown().selectedNoteId!) : undefined
            }
            actions={actions}
            host={() => document.querySelector(".notebook-book-document")}
          />
        </div>
      </div>
    </>
  );
}
