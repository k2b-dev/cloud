import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { bookPager } from "../../../../lib/book-pager";
import type { CalloutLook } from "../../../../lib/callout-looks";
import type { NoteHeadData } from "../../../../service/note-head";
import type { HistoryOnArrival } from "../history/NoteHistory";
import BookHistory from "./BookHistory.island";
import type { BookNavigatorProps } from "./BookNavigatorBody";
import BookReader from "./BookReader";
import BookSidebar from "./BookSidebar.island";
import type { BookInitial } from "./book-state";
import { bookMessages } from "./messages";

export type BookPageProps = BookNavigatorProps & {
  userId: string;
  html: string | null;
  noteTitle: string | null;
  canWrite: boolean;
  locked: boolean;
  historyIncomplete: boolean;
  cursor: string | null;
  openComments?: number;
  calloutLooks?: CalloutLook[];
  /** What stands under the note's title, with its panels. */
  head: NoteHeadData | null;
  /** The server's time and the reader's time zone, for the line under the title. */
  now: string;
  dateConfig: DateContext;
  /** The note's history, where the address opens it. */
  history: HistoryOnArrival | null;
};

/**
 * Book on v2, rendered on the server: the frame, its sidebar column and the note's article are markup that the reader
 * reads before any script runs, and a reload or an anchor lands on the article at once. Only the navigation, the bar
 * and the reading surface's live parts (moving between notes, diagrams, charts) are islands. The sidebar always
 * stands: a page tree has no symbols a rail could show. There is no head row (cloud-dev/notebooks-lesen v3): the
 * note's title is its first line, where Bearbeiten has it, and the bar stands over the page's bottom edge.
 */
export default function BookPage(props: BookPageProps) {
  const locale = useLocale();
  const book = () => bookMessages.resolve([locale()]).t;
  const initial: BookInitial = {
    href: props.currentHref,
    title: props.noteTitle,
    notebookName: props.notebookName,
    selectedNoteId: props.selectedNoteId,
    hasNotes: props.navigation.total > 0,
    canWrite: props.canWrite,
    locked: props.locked,
    historyIncomplete: props.historyIncomplete,
    cursor: props.cursor,
    openComments: props.openComments,
    calloutLooks: props.calloutLooks,
    head: props.head,
  };
  const navigator: BookNavigatorProps = {
    userId: props.userId,
    notebookId: props.notebookId,
    notebookName: props.notebookName,
    notebookIcon: props.notebookIcon,
    selectedNoteId: props.selectedNoteId,
    navigation: props.navigation,
    tags: props.tags,
    currentHref: props.currentHref,
    canWrite: props.canWrite,
    locked: props.locked,
  };
  return (
    <Workspace
      // k2b-ui gap: Nav tree (link + fold, lazy levels) – Book's v1 navigation body stands in the slot.
      sidebar={<BookSidebar {...navigator} />}
    >
      <Pane label={props.notebookName}>
        {/* the reading surface keeps its own scroller (reading position) in a Canvas of the pane's height */}
        <Canvas label={book().book} height="fill">
          <BookReader
            notebookId={props.notebookId}
            html={props.html}
            initial={initial}
            now={props.now}
            dateConfig={props.dateConfig}
            userId={props.userId}
            pager={{
              selectedNoteId: props.selectedNoteId,
              pager: bookPager(props.navigation.levels, props.selectedNoteId, props.navigation.previousLevels),
            }}
          />
        </Canvas>
      </Pane>
      <BookHistory
        notebookId={props.notebookId}
        noteId={props.selectedNoteId}
        dateConfig={props.dateConfig}
        now={props.now}
        history={props.history}
      />
    </Workspace>
  );
}
