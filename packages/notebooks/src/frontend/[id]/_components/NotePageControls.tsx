import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { useLocale } from "@k2b/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { NoteLook } from "../../../lib/note-appearance";
import { navigateToNotebookNote } from "../../lib/soft-navigation";
import { buildNoteUrl, buildVersionsUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";
import { bookMessages } from "./book/messages";
import { DETAIL_PANEL_STATE_EVENT, DETAIL_PANEL_TOGGLE_EVENT, PRESENCE_EVENT } from "./detail/events";
import { PageFaces } from "./NotePageFaces";
import NoteViewMenu from "./NoteViewMenu";

export type NotePageProps = {
  notebookId: string;
  noteId: () => string;
  mode: "edit" | "read";
  canEdit: boolean;
  /** The reader's own id: the bar shows the other people here. */
  me: string;
  hasDetails: boolean;
  initialDetailsOpen: boolean;
  fullWidth: boolean;
  initialRich: boolean;
  /** The note's symbol and cover: in Bearbeiten the phone's "⋯" offers to change them (look/NoteLook.tsx). */
  look?: () => NoteLook;
};

const toggleDetails = () => window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));

/**
 * The page half of the note's bar (cloud-dev/notebooks-lesen v3, variant C): "Bearbeiten" as a toggle, pressed while
 * the note is written, then Book as a way of its own (its sign, named "Als Buch lesen"), the other people here, the
 * Details toggle and "⋯" with the note's view options. Read is Bearbeiten released, so it has no button. A reader
 * without the right to write gets no toggle, and Book shows its word. In Bearbeiten it stands right of the writing
 * tools in the same bar; in Read it is the whole bar. The stylesheet decides which words show (note.port.css).
 */
export function NotePagePill(props: NotePageProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const book = () => bookMessages.resolve([locale()]).t;
  const writing = () => props.mode === "edit";
  const [open, setOpen] = createSignal(props.initialDetailsOpen);
  const [people, setPeople] = createSignal<NotebookPresenceParticipant[]>([]);
  onMount(() => {
    // A bar the editor draws after the details were toggled starts from their state now.
    setOpen(!!document.querySelector(".notebook-document-surface[data-detail-open]"));
    const onState = (event: Event) => setOpen((event as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    const onPresence = (event: Event) => setPeople((event as CustomEvent<NotebookPresenceParticipant[]>).detail ?? []);
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    window.addEventListener(PRESENCE_EVENT, onPresence);
    onCleanup(() => {
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
      window.removeEventListener(PRESENCE_EVENT, onPresence);
    });
  });
  const others = () =>
    people()
      .filter((person) => person.userId !== props.me)
      .map((person) => ({ name: person.displayName, color: person.color, image: cloudAvatarSource(person.userId, person.avatarHash) }));
  // The other view goes through the editor's leave guard, as a link click does, so unsent text is never dropped.
  const toggleEdit = () => void navigateToNotebookNote(buildNoteUrl(props.notebookId, props.noteId(), writing() ? "readonly" : "write"));
  const bookHref = () => buildNoteUrl(props.notebookId, props.noteId(), "book");
  return (
    <div class="nb-pill-page">
      <Show when={props.canEdit}>
        <button
          type="button"
          class="nb-edit"
          aria-pressed={writing() ? "true" : "false"}
          title={writing() ? t().stopEditing : t().openAsEdit}
          onClick={toggleEdit}
        >
          <i class="ti ti-pencil" aria-hidden="true" />
          <span>{t().openAsEdit}</span>
        </button>
      </Show>
      <a
        class="nb-book-link"
        href={bookHref()}
        title={t().readAsBook}
        aria-label={props.canEdit ? t().readAsBook : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          void navigateToNotebookNote(bookHref());
        }}
      >
        <i class="ti ti-book" aria-hidden="true" />
        <Show when={!props.canEdit}>
          <span>{book().book}</span>
        </Show>
      </a>
      <span class="nb-sep" aria-hidden="true" />
      <Show when={others().length > 0}>
        <span class="nb-faces">
          <PageFaces people={others()} />
        </span>
      </Show>
      <Show when={props.hasDetails}>
        <button type="button" class="nb-det" aria-pressed={open() ? "true" : "false"} title={t().detailPanel} onClick={toggleDetails}>
          <i class="ti ti-layout-sidebar-right" aria-hidden="true" />
          <span class="nb-det-word">{t().details}</span>
        </button>
      </Show>
      <NoteViewMenu
        mode={props.mode}
        fullWidth={props.fullWidth}
        initialRich={props.initialRich}
        compact
        versionsHref={buildVersionsUrl(props.notebookId, props.noteId())}
        look={props.mode === "edit" && props.canEdit ? props.look : undefined}
        host={() => document.querySelector(".notebook-document-surface")}
      />
    </div>
  );
}

/** The editor's frequent tools in its bar's order (EditorToolbar `tools`); the wide ones leave beside the open details. */
const ROOM_TOOLS: { icon: string; wideOnly?: boolean }[] = [
  { icon: "ti-bold" },
  { icon: "ti-italic" },
  { icon: "ti-link" },
  { icon: "ti-list", wideOnly: true },
  { icon: "ti-checkbox" },
  { icon: "ti-table" },
  { icon: "ti-paperclip", wideOnly: true },
  { icon: "ti-message-circle", wideOnly: true },
  { icon: "ti-dots-vertical" },
];

/**
 * The bar as the server draws it, and in Read the only one: the page half, and in Bearbeiten the room the editor's
 * tools take once it has loaded (the editor then draws the whole bar), so the bar keeps its width and place.
 */
export default function NotePillRow(props: NotePageProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <div class="notebooks-editor-toolbar nb-pillrow">
      <div class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain" data-mode={props.mode}>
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
