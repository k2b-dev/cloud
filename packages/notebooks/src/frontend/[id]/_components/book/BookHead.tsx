import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Avatar, Bar, Button, Menu, type Person, Tabs, Text } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { NotebookActivityActor } from "../../../../lib/activity-actions";
import { withPresentationMode } from "../../../../lib/presentation-url";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import NoteViewMenu from "../NoteViewMenu";
import { commentsHref } from "./book-comments";
import { BOOK_SNAPSHOT_EVENT, type BookMetadata, requestBookState } from "./book-state";
import { bookMessages } from "./messages";

export type BookHeadProps = {
  notebookId: string;
  /** The server's full-width cookie value, so the first frame matches. */
  fullWidth: boolean;
  /** The note the page opened with; later notes arrive as snapshots without a new page. */
  initial: BookMetadata;
  /** The server's time: the base of "vor 4 Min" for the first note, so server and browser say the same. */
  now: string;
};

const person = (actor: NotebookActivityActor): Person => ({
  name: actor.displayName,
  image:
    actor.kind === "user" && actor.id && actor.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(actor.id)}/avatar?rev=${encodeURIComponent(actor.avatarHash)}`
      : undefined,
});

/**
 * Book's head, one row: the note's views (Bearbeiten, Lesen, Buch) for writers, then who changed the note last (for
 * a reader with when, for a writer by the face), and at the end the view menu and the note's open comments. The notebook is named once: by the
 * sidebar's switcher, and on the phone by the shell's title row. The note's own title is the article's first heading,
 * the page's hero. The reader moves between notes without a new page, so the head follows each note's snapshot.
 */
export default function BookHead(props: BookHeadProps) {
  const locale = useLocale();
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
  // Write and Read keep the address's query (the navigation's filters) and only switch the mode.
  const workspaceHref = (mode: "write" | "readonly") =>
    withPresentationMode(shown().selectedNoteId ? shown().href : `/app/notebooks/${props.notebookId}`, mode);
  const openComments = () => (shown().selectedNoteId ? (shown().openComments ?? 0) : 0);
  const entry = () => comments().bookEntry({ count: openComments() });
  const editor = () => (shown().selectedNoteId ? (shown().authors?.lastEditedBy ?? null) : null);
  // "zuletzt Lena Hartwig · vor 4 Min", or only when it changed while nobody is known to have changed it: the first note
  // counts from the server's time, a later one from the browser's
  const lastChanged = () => {
    const last = editor();
    const updatedAt = shown().selectedNoteId ? shown().updatedAt : null;
    if (!updatedAt) return null;
    const base = shown() === props.initial ? props.now : new Date().toISOString();
    const when = dates.formatDateTimeRelative(updatedAt, { base, locale: locale() });
    return last ? book().lastChanged({ name: last.displayName, when }) : book().lastChangedAt({ when });
  };

  // Who changed the note last, with their face, and when (rule: people are visible); the words are cut first.
  // k2b-ui gap: Avatar.Stack in a narrow Bar paints its "+n" over the words after it (DP), so the head shows the one
  // face of the last change instead of the authors' stack. The face stands in a wrapper in both heads: the small round
  // beside a line of words (not the 32 px of a record's identity at a head's start), and no part the head's fold takes away.
  const changedBy = () => (
    <>
      <Show when={editor()}>
        {(one) => (
          <span data-nb-book-face="">
            <Avatar {...person(one())} decorative />
          </span>
        )}
      </Show>
      <Show when={lastChanged()}>{(line) => <Text type="meta">{line()}</Text>}</Show>
    </>
  );
  // A writer's head gives its row to the views: the last change is its face, named on hover and to assistive technology,
  // which stays where the row is short (the views give way into "Mehr" first). Where the head is wide (book.port.css,
  // from 80rem), its words stand beside it as the mockup shows them.
  const changedFace = () => (
    <>
      <Show when={editor()}>
        {(one) => (
          <span data-nb-book-face="">
            <Avatar {...person(one())} />
          </span>
        )}
      </Show>
      <Show when={lastChanged()}>
        {(line) => (
          <span data-nb-book-changed="">
            <Text type="meta">{line()}</Text>
          </span>
        )}
      </Show>
    </>
  );
  const commentsButton = () => (
    <Button icon="message-circle" label={entry()} title={entry()} href={commentsHref(shown().href)} keep>
      {String(openComments())}
    </Button>
  );
  return (
    <Bar
      start={
        // Readers stay in Book: only writers get the way into the workspace, as the note's head offers it.
        // k2b-ui gap: the notebook's name in the head while the sidebar is hidden (Workspace collapse state, lane Z2);
        // the switcher names it while the sidebar shows, the shell's title row on the phone.
        <>
          <Show when={shown().canWrite}>
            <Tabs
              label={t().view}
              items={[
                ...(shown().selectedNoteId && !shown().locked
                  ? [{ label: t().openAsEdit, icon: "pencil", href: workspaceHref("write") }]
                  : []),
                { label: t().openAsRead, icon: "eye", href: workspaceHref("readonly") },
                { label: book().book, icon: "book", current: true, href: withPresentationMode(shown().href, "book") },
              ]}
            />
          </Show>
          {/* a reader's head has room for who changed the note last, also on the phone; without a note it names the
              notebook, so the row's start is never empty */}
          <Show when={!shown().canWrite}>
            <Show when={shown().selectedNoteId} fallback={<Text>{shown().notebookName}</Text>}>
              {changedBy()}
            </Show>
          </Show>
        </>
      }
      end={
        <>
          {/* a writer's head leads with the views, so who changed the note last stands at the end as a face, also on the
              phone */}
          <Show when={shown().canWrite}>{changedFace()}</Show>
          <NoteViewMenu
            mode="read"
            fullWidth={props.fullWidth}
            initialRich
            host={() => document.querySelector(".notebook-book-document")}
          />
          {/* the note's open comments: their sign and number, named in words; Read opens at the first of them. On the
              phone a writer's row belongs to the views, so they stand in "…" (book.port.css shows the one or the other) */}
          <Show when={openComments() > 0}>
            <Show when={shown().canWrite} fallback={commentsButton()}>
              <span data-nb-book-comments="row">{commentsButton()}</span>
              <span data-nb-book-comments="menu">
                <Menu label={t().moreActions} items={[{ label: entry(), icon: "message-circle", href: commentsHref(shown().href) }]} />
              </span>
            </Show>
          </Show>
        </>
      }
    />
  );
}
