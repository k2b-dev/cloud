import { Link } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { NoteLook } from "../../../lib/note-appearance";
import { navigateToNotebookNote } from "../../lib/soft-navigation";
import { buildNoteUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";
import { bookMessages } from "./book/messages";
import { SYNC_STATE_REQUEST_EVENT } from "./detail/events";
import type { LineStyle } from "./editor/line-style";
import { textStyleName, textStyleNames } from "./editor/text-style-names";
import { type NotePeople, PeopleButton } from "./NotePeople";
import NoteViewMenu from "./NoteViewMenu";
import type { NoteActions } from "./note-actions";

/** The note's open comments and how to open them; only the editor knows them. */
export type NoteComments = { open: number; onOpen: () => void };

export type NotePageProps = {
  notebookId: string;
  noteId: () => string;
  mode: "edit" | "read";
  canEdit: boolean;
  /** Why the note is not written here: it is locked, or the person may only read it. */
  state?: "locked" | "read-only";
  /** The other people here (NotePeople.tsx). */
  people: NotePeople;
  dateConfig: DateContext;
  /** What a person can do with the note, for "⋯" (note-actions.ts). */
  actions: NoteActions;
  initialRich: boolean;
  /** The note's symbol and cover: in Bearbeiten the phone's "⋯" offers to change them (look/NoteLook.tsx). */
  look?: () => NoteLook;
  /** The way to the contents where the page is too narrow to have them beside the text (head/ContentsButton.tsx). */
  contents?: () => JSX.Element;
  /** The note is a template: it is always written in, and has no Book page. */
  template?: boolean;
  /** In Bearbeiten the phone's "⋯" opens the comments, which a wide window has beside the text. */
  comments?: NoteComments;
};

/**
 * The page half of the note's bar (cloud-dev/notebooks-lesen v3, variant C): "Bearbeiten" as a toggle, pressed while
 * the note is written, then Book as a way of its own (its sign, named "Als Buch lesen"), the other people here and "⋯"
 * with the note's actions and the view options. A note is read as Book, so releasing Bearbeiten
 * leads there. Who cannot write the note reads why in the toggle's place, and Book shows its word. In Bearbeiten it stands
 * right of the writing tools in the same bar; elsewhere it is the whole bar. The stylesheet decides which words show
 * (note.port.css).
 */
export function NotePagePill(props: NotePageProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const book = () => bookMessages.resolve([locale()]).t;
  const writing = () => props.mode === "edit";
  onMount(() => {
    // The editor draws this half anew when it takes over and when its sync stops or runs again, and the text's mode was
    // told before: it asks for that once its "⋯" listens too, which mounts after this.
    let mounted = true;
    queueMicrotask(() => mounted && window.dispatchEvent(new CustomEvent(SYNC_STATE_REQUEST_EVENT)));
    onCleanup(() => (mounted = false));
  });
  // Another view goes through the editor's leave guard, as a link click does, so unsent text is never dropped.
  const bookHref = () => buildNoteUrl(props.notebookId, props.noteId(), "book");
  const toggleEdit = () => void navigateToNotebookNote(writing() ? bookHref() : buildNoteUrl(props.notebookId, props.noteId(), "write"));
  return (
    <div class="nb-pill-page">
      <Show when={props.state}>
        {(state) => (
          <span class="nb-state">
            <i class={`ti ${state() === "locked" ? "ti-lock" : "ti-eye"}`} aria-hidden="true" />
            {state() === "locked" ? t().locked : t().readOnlyShort}
          </span>
        )}
      </Show>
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
      <PeopleButton people={props.people} knowsPlaces={writing()} dateConfig={props.dateConfig} />
      <Show when={props.contents}>{(contents) => <span class="nb-bar-contents">{contents()()}</span>}</Show>
      <NoteViewMenu
        mode={props.mode}
        initialRich={props.initialRich}
        actions={props.actions}
        look={writing() && props.canEdit ? props.look : undefined}
        comments={props.comments}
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
export default function NotePillRow(props: NotePageProps & { style?: LineStyle; dictation?: boolean }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const firstStyle = () => (props.style ? textStyleName(t(), props.style) : t().normalText);
  return (
    <div class="notebooks-editor-toolbar nb-pillrow">
      <div
        class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain"
        classList={{ "nb-with-tools": props.mode === "edit", "nb-with-dictation": props.mode === "edit" && props.dictation }}
        data-mode={props.mode}
      >
        <Show when={props.mode === "edit"}>
          {/* The editor's writing tools as the server draws them, asleep: the same signs in the same places, so the bar
              shows its whole self at once, as the mockup does; the editor's live tools take their place once it loads. */}
          <span class="nb-pill-tools-room" aria-hidden="true">
            <span class="nb-style">
              <span class="nb-room-style">
                {/* the other words hold the width, as in the live button */}
                <span class="nb-room-words">
                  <span>{firstStyle()}</span>
                  <For each={textStyleNames(t())}>{(name) => <span>{name}</span>}</For>
                </span>
                <i class="ti ti-chevron-down" />
              </span>
            </span>
            <For each={ROOM_TOOLS}>
              {(tool) => (
                <span class="nb-room-tool" data-wide-only={tool.wideOnly ? "" : undefined}>
                  <i class={`ti ${tool.icon}`} />
                </span>
              )}
            </For>
            <Show when={props.dictation}>
              <span class="nb-room-tool">
                <i class="ti ti-microphone" />
              </span>
            </Show>
          </span>
          <span class="nb-sep" aria-hidden="true" />
        </Show>
        <NotePagePill {...props} />
      </div>
    </div>
  );
}
