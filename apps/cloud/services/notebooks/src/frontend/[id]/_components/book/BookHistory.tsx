import { createSignal, onCleanup, onMount } from "solid-js";
import NoteHistory, { type NoteHistoryProps } from "../history/NoteHistory";
import { BOOK_SNAPSHOT_EVENT, type BookMetadata, requestBookState } from "./book-state";

/** The history over Book's page; it follows the reader from note to note. */
export default function BookHistory(props: Omit<NoteHistoryProps, "mode">) {
  const [noteId, setNoteId] = createSignal(props.noteId);
  onMount(() => {
    const onBook = (event: Event) => setNoteId((event as CustomEvent<BookMetadata>).detail.selectedNoteId);
    window.addEventListener(BOOK_SNAPSHOT_EVENT, onBook);
    requestBookState();
    onCleanup(() => window.removeEventListener(BOOK_SNAPSHOT_EVENT, onBook));
  });
  return <NoteHistory {...props} mode="book" noteId={noteId()} />;
}
