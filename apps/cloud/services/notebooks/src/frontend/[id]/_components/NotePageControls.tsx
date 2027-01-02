import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { Link } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import type { MenuItem } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { NoteLook } from "../../../lib/note-appearance";
import { navigateToNotebookNote } from "../../lib/soft-navigation";
import { buildNoteUrl, buildVersionsUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";
import { bookMessages } from "./book/messages";
import {
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  NOTE_ACTION_EVENT,
  type NoteActionEventDetail,
  PRESENCE_EVENT,
  SYNC_STATE_REQUEST_EVENT,
} from "./detail/events";
import { PageFaces } from "./NotePageFaces";
import NoteViewMenu, { printEntry } from "./NoteViewMenu";
import { useCopyNoteLink } from "./note-link";

/** The note's open comments and how to open them; only the editor knows them. */
export type NoteComments = { open: number; onOpen: () => void };

export type NotePageProps = {
  notebookId: string;
  noteId: () => string;
  mode: "edit" | "read";
  canEdit: boolean;
  /** The right to write, also while the note is locked: the server opens the version history only with it. */
  canWrite: boolean;
  /** The reader's own id: the bar shows the other people here. */
  me: string;
  hasDetails: boolean;
  initialDetailsOpen: boolean;
  /** Whether they stand open now. */
  detailsOpen?: () => boolean;
  initialRich: boolean;
  /** The note's symbol and cover: in Bearbeiten the phone's "⋯" offers to change them (look/NoteLook.tsx). */
  look?: () => NoteLook;
  /** The person's favorite, changed in "⋯". */
  favorite?: () => boolean;
  toggleFavorite?: () => void;
  /** Deletes the open note after a question; absent where the person may not. */
  deleteNote?: () => (() => void) | undefined;
  /** The way to the contents where the page is too narrow to have them beside the text (head/ContentsButton.tsx). */
  contents?: () => JSX.Element;
  /** The note is a template: it is always written in, and has no Book page. */
  template?: boolean;
  /** In Bearbeiten the phone's "⋯" opens the comments, which a wide window has beside the text. */
  comments?: NoteComments;
};

const toggleDetails = () => window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));
/** The details own the note's text to copy and export (detail/NoteDetails.tsx); they answer during the tap. */
const askDetails = (action: NoteActionEventDetail["action"]) =>
  window.dispatchEvent(new CustomEvent<NoteActionEventDetail>(NOTE_ACTION_EVENT, { detail: { action } }));

/**
 * The page half of the note's bar (cloud-dev/notebooks-lesen v3, variant C): "Bearbeiten" as a toggle, pressed while
 * the note is written, then Book as a way of its own (its sign, named "Als Buch lesen"), the other people here, the
 * Details toggle and "⋯" with the view options and the note's actions. A note is read as Book, so releasing Bearbeiten
 * leads there. A reader without the right to write gets no toggle, and Book shows its word. In Bearbeiten it stands
 * right of the writing tools in the same bar; elsewhere it is the whole bar. The stylesheet decides which words show
 * (note.port.css).
 */
export function NotePagePill(props: NotePageProps) {
  const locale = useLocale();
  const copyNoteLink = useCopyNoteLink();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const book = () => bookMessages.resolve([locale()]).t;
  const writing = () => props.mode === "edit";
  const [open, setOpen] = createSignal(props.initialDetailsOpen);
  const [people, setPeople] = createSignal<NotebookPresenceParticipant[]>([]);
  onMount(() => {
    // A bar the editor draws after the details were toggled starts from their state now.
    setOpen(props.detailsOpen?.() ?? props.initialDetailsOpen);
    const onState = (event: Event) => setOpen((event as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    const onPresence = (event: Event) => setPeople((event as CustomEvent<NotebookPresenceParticipant[]>).detail ?? []);
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    window.addEventListener(PRESENCE_EVENT, onPresence);
    // The editor draws this half anew when it takes over and when its sync stops or runs again, and the people here and
    // the text's mode were told before: it asks for them once its "⋯" listens too, which mounts after this.
    let mounted = true;
    queueMicrotask(() => mounted && window.dispatchEvent(new CustomEvent(SYNC_STATE_REQUEST_EVENT)));
    onCleanup(() => {
      mounted = false;
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
      window.removeEventListener(PRESENCE_EVENT, onPresence);
    });
  });
  const others = () =>
    people()
      .filter((person) => person.userId !== props.me)
      .map((person) => ({ name: person.displayName, color: person.color, image: cloudAvatarSource(person.userId, person.avatarHash) }));
  // Another view goes through the editor's leave guard, as a link click does, so unsent text is never dropped.
  const bookHref = () => buildNoteUrl(props.notebookId, props.noteId(), "book");
  const toggleEdit = () => void navigateToNotebookNote(writing() ? bookHref() : buildNoteUrl(props.notebookId, props.noteId(), "write"));
  const actions = (): MenuItem[] => {
    const remove = props.deleteNote?.();
    return [
      ...(props.toggleFavorite
        ? [
            {
              label: props.favorite?.() ? t().removeFavorite : t().addFavorite,
              icon: props.favorite?.() ? "star-off" : "star",
              danger: undefined, // not red: the same entry marks it again
              onClick: () => props.toggleFavorite?.(),
            },
          ]
        : []),
      { label: t().copyNoteLink, icon: "link", onClick: () => copyNoteLink(props.notebookId, props.noteId()) },
      ...(props.hasDetails ? [{ label: t().copyAsText, icon: "copy", onClick: () => askDetails("copy") }] : []),
      // the note prints its own copy (editor/note-print-copy.ts)
      printEntry(t().print),
      ...(props.hasDetails
        ? [
            {
              label: t().exportNote,
              icon: "download",
              submenuBelow: true,
              items: [
                { label: t().downloadAsMarkdown, icon: "markdown", onClick: () => askDetails("markdown") },
                { label: t().exportAsPdf, icon: "file-type-pdf", onClick: () => askDetails("pdf") },
              ],
            },
          ]
        : []),
      ...(remove ? [{ label: t().delete, icon: "trash", danger: true, onClick: remove }] : []),
    ];
  };
  return (
    <div class="nb-pill-page">
      <Show when={props.canEdit && !props.template}>
        <button
          type="button"
          class="nb-edit"
          aria-pressed={writing() ? "true" : "false"}
          // the name stays while the word is left out in a narrow bar; the title says what a press does now
          aria-label={t().openAsEdit}
          title={writing() ? t().stopEditing : t().openAsEdit}
          onClick={toggleEdit}
        >
          <i class="ti ti-pencil" aria-hidden="true" />
          <span>{t().openAsEdit}</span>
        </button>
      </Show>
      <Show when={!props.template}>
        <Link
          class="nb-book-link"
          href={bookHref()}
          title={t().readAsBook}
          aria-label={props.canEdit ? t().readAsBook : undefined}
          onNavigate={() => navigateToNotebookNote(bookHref())}
        >
          <i class="ti ti-book" aria-hidden="true" />
          <Show when={!props.canEdit}>
            <span>{book().book}</span>
          </Show>
        </Link>
        <span class="nb-sep" aria-hidden="true" />
      </Show>
      <Show when={others().length > 0}>
        <span class="nb-faces">
          <PageFaces people={others()} />
        </span>
      </Show>
      <Show when={props.contents}>{(contents) => <span class="nb-bar-contents">{contents()()}</span>}</Show>
      <Show when={props.hasDetails}>
        <button type="button" class="nb-det" aria-pressed={open() ? "true" : "false"} title={t().detailPanel} onClick={toggleDetails}>
          <i class="ti ti-layout-sidebar-right" aria-hidden="true" />
          <span class="nb-det-word">{t().details}</span>
        </button>
      </Show>
      <NoteViewMenu
        mode={props.mode}
        initialRich={props.initialRich}
        compact
        versionsHref={props.canWrite ? buildVersionsUrl(props.notebookId, props.noteId()) : undefined}
        look={writing() && props.canEdit ? props.look : undefined}
        comments={props.comments}
        actions={actions}
        host={() => document.querySelector(".notebook-document-surface")}
      />
    </div>
  );
}

/** The editor's frequent tools in its bar's order (EditorToolbar `tools`); the wide ones leave where the bar is narrow. */
const ROOM_TOOLS: { icon: string; wideOnly?: boolean }[] = [
  { icon: "ti-bold" },
  { icon: "ti-italic" },
  { icon: "ti-code" },
  { icon: "ti-strikethrough", wideOnly: true },
  { icon: "ti-highlight", wideOnly: true },
  { icon: "ti-link" },
  { icon: "ti-list-check" },
  { icon: "ti-list", wideOnly: true },
  { icon: "ti-quote", wideOnly: true },
  { icon: "ti-plus" },
];

/**
 * The bar as the server draws it, and without the editor the only one: the page half, and in Bearbeiten the room the
 * editor's tools take once it has loaded (the editor then draws the whole bar), so the bar keeps its width and place.
 */
export default function NotePillRow(props: NotePageProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <div class="notebooks-editor-toolbar nb-pillrow">
      <div
        class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain"
        classList={{ "nb-with-tools": props.mode === "edit" }}
        data-mode={props.mode}
      >
        <Show when={props.mode === "edit"}>
          {/* The editor's writing tools as the server draws them, asleep: the same signs in the same places, so the bar
              shows its whole self at once, as the mockup does; the editor's live tools take their place once it loads. */}
          <span class="nb-pill-tools-room" aria-hidden="true">
            <span class="nb-room-style">
              {t().normalText}
              <i class="ti ti-chevron-down" />
            </span>
            <For each={ROOM_TOOLS}>
              {(tool) => (
                <span class="nb-room-tool" data-wide-only={tool.wideOnly ? "" : undefined}>
                  <i class={`ti ${tool.icon}`} />
                </span>
              )}
            </For>
          </span>
          <span class="nb-sep" aria-hidden="true" />
        </Show>
        <NotePagePill {...props} />
      </div>
    </div>
  );
}
