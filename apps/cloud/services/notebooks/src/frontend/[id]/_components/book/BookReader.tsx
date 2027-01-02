import type { DateContext } from "@k2b/stdlib";
import { Illustration, NoticeCard, Placeholder, useLocale } from "@k2b/ui";
import { notebookWorkspaceMessages } from "../../messages";
import { headState, noteHeadHtml, withNoteHead } from "../head/note-head";
import BookBar from "./BookBar.island";
import BookCharts from "./BookCharts.island";
import BookController from "./BookController.island";
import BookMermaid from "./BookMermaid.island";
import BookPager from "./BookPager.island";
import type { BookInitial, BookPagerDetail } from "./book-state";
import { bookMessages } from "./messages";

export type BookReaderProps = {
  notebookId: string;
  /** The note as Book renders it, or none (no note chosen, or an empty notebook). */
  html: string | null;
  /** What the controller starts from; later notes arrive as snapshots without a new page. */
  initial: BookInitial;
  /** The server's time and the reader's time zone, for the line under the title. */
  now: string;
  dateConfig: DateContext;
  userId: string;
  /** The page's place in the reading order on arrival; the navigation sends it again as the reader moves. */
  pager: BookPagerDetail;
};

/**
 * Book's reading surface, rendered on the server inside the v2 workspace's `Canvas`: the scroller, the history
 * warning and the article stay markup; the controller, the Mermaid diagrams, the charts and the bar are islands beside
 * them. `BookController` finds them by their ids and swaps the article when the reader moves to another note, so these
 * ids and classes are its contract. The article's title is its first line, with what stands under
 * it (`noteHeadHtml`), where Bearbeiten has them (cloud-dev/notebooks-lesen v3).
 */
export default function BookReader(props: BookReaderProps) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const noteText = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const timeZone = () => props.dateConfig.timeZone ?? "UTC";
  const head = () =>
    props.initial.head &&
    noteHeadHtml(headState(props.initial.head), {
      now: props.now,
      timeZone: timeZone(),
      locale: locale(),
      notebookId: props.notebookId,
      presentationMode: "book",
    });
  return (
    // .nb-book: the reading surface as ported from cloud-dev/notebooks-v2-mockup v1 (book.port.css)
    <div class="notebook-document-surface notebook-book-document nb-book">
      <div class="notebook-book-main" data-scroll-preserve="notebook-book">
        {/* the live refresh says here when it fails, above the note */}
        <BookController
          notebookId={props.notebookId}
          initial={{ href: props.initial.href, selectedNoteId: props.initial.selectedNoteId }}
          timeZone={timeZone()}
        />
        <div
          id="notebook-book-history-warning"
          hidden={!props.initial.historyIncomplete}
          role="status"
          data-print-region={props.initial.historyIncomplete && props.html !== null ? "" : undefined}
        >
          <NoticeCard tone="warning" title={noteText().historyIncompleteTitle} detail={noteText().historyIncompleteDetail} />
        </div>
        {/* the page at reading measure: the article and the way on at its end (the mockup's column) */}
        <div class="nb-book-col">
          {props.html !== null ? (
            <article
              data-print-region=""
              id="notebook-book-content"
              aria-label={props.initial.title ?? undefined}
              tabIndex={-1}
              class="notebook-book-content"
              innerHTML={withNoteHead(props.html, head(), props.initial.head?.titled ?? false)}
            />
          ) : (
            <article id="notebook-book-content" class="notebook-book-content" tabIndex={-1}>
              {/* nothing chosen, or no page yet */}
              <Placeholder
                variant="panel"
                illustration={<Illustration name={props.initial.hasNotes ? "preview" : "welcome"} />}
                description={props.initial.hasNotes ? t().noPageOpen : t().emptyHint}
              />
            </article>
          )}
          <BookPager notebookId={props.notebookId} initial={props.pager} />
        </div>
        {/* each finds the server's article when it mounts */}
        <BookMermaid rootId="notebook-book-content" />
        <BookCharts rootId="notebook-book-content" />
      </div>
      <BookBar notebookId={props.notebookId} initial={props.initial} now={props.now} dateConfig={props.dateConfig} userId={props.userId} />
    </div>
  );
}
