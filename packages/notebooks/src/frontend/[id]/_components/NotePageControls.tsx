import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { Dropdown, type DropdownItem, useLocale } from "@k2b/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { NoteLook } from "../../../lib/note-appearance";
import { navigateToNotebookNote } from "../../lib/soft-navigation";
import { buildNoteUrl, buildVersionsUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";
import { bookMessages } from "./book/messages";
import { commentMessages } from "./comments/messages";
import { DETAIL_PANEL_STATE_EVENT, DETAIL_PANEL_TOGGLE_EVENT, PRESENCE_EVENT } from "./detail/events";
import { noteLookMessages } from "./look/messages";
import { NoteSymbolGlyph } from "./look/NoteLook";
import { type LookPicker, NOTE_LOOK_OPEN_EVENT } from "./look/note-look";
import { PageFaces } from "./NotePageFaces";
import NoteViewMenu, { useTextView } from "./NoteViewMenu";

export type NotePageProps = {
  notebookId: string;
  noteId: () => string;
  mode: "edit" | "read";
  canEdit: boolean;
  /** The reader's own id: the pill shows the other people here. */
  me: string;
  hasDetails: boolean;
  initialDetailsOpen: boolean;
  fullWidth: boolean;
  initialRich: boolean;
  toolsUnavailable?: boolean;
  /** The note's symbol and cover: in Write the phone's sheet offers to change them (look/NoteLook.tsx). */
  look?: () => NoteLook;
};

/** The note's open comments and how to open them; only the editor knows them. */
export type NoteComments = { open: number; onOpen: () => void };

type View = "write" | "readonly" | "book";

const useViews = (props: NotePageProps) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const book = () => bookMessages.resolve([locale()]).t;
  const unavailable = (view: View) => (view === "write" && props.toolsUnavailable ? t().editorLoadFailed : undefined);
  const shown = (view: View) => (view === "write" && props.mode === "edit") || (view === "readonly" && props.mode === "read");
  const views = () => [
    ...(props.canEdit ? [{ view: "write" as const, label: t().openAsEdit, icon: "pencil" }] : []),
    { view: "readonly" as const, label: t().openAsRead, icon: "eye" },
    { view: "book" as const, label: book().book, icon: "book" },
  ];
  // Another view goes through the editor's leave guard, as a link click does, so unsent text is never dropped. The
  // view already shown keeps the page, the editor and its unsent text as they are.
  const open = (view: View) => {
    if (!shown(view) && !unavailable(view)) void navigateToNotebookNote(buildNoteUrl(props.notebookId, props.noteId(), view));
  };
  return { t, views, shown, open, unavailable, href: (view: View) => buildNoteUrl(props.notebookId, props.noteId(), view) };
};

const toggleDetails = () => window.dispatchEvent(new CustomEvent(DETAIL_PANEL_TOGGLE_EVENT));

/**
 * The page half of the note's tool pill (ported from cloud-dev/notebooks-editor-pill v1): the three views as one
 * segmented switch, the other people here, the Details toggle (tinted while the details are open) and the note's menu.
 * In Write it stands right of the writing tools in the same pill; in Read it is the whole pill. The stylesheet decides
 * which words show (note.port.css): all of them over a wide note, only the current view's in the docked bar, none
 * beside the open details.
 */
export function NotePagePill(props: NotePageProps) {
  const views = useViews(props);
  const t = views.t;
  const [open, setOpen] = createSignal(props.initialDetailsOpen);
  const [people, setPeople] = createSignal<NotebookPresenceParticipant[]>([]);
  onMount(() => {
    // A pill the editor draws after the details were toggled starts from their state now.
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
  return (
    <div class="nb-pill-page">
      <nav class="nb-seg" aria-label={t().view}>
        <For each={views.views()}>
          {(entry) => (
            <a
              href={views.unavailable(entry.view) ? undefined : views.href(entry.view)}
              role={views.unavailable(entry.view) ? "link" : undefined}
              tabIndex={views.unavailable(entry.view) ? 0 : undefined}
              aria-disabled={views.unavailable(entry.view) ? "true" : undefined}
              aria-label={entry.label}
              aria-description={views.unavailable(entry.view)}
              aria-current={views.shown(entry.view) ? "page" : undefined}
              title={views.unavailable(entry.view) ?? entry.label}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                views.open(entry.view);
              }}
            >
              <i class={`ti ti-${entry.icon}`} aria-hidden="true" />
              <span class="nb-seg-word">{entry.label}</span>
            </a>
          )}
        </For>
      </nav>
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
        host={() => document.querySelector(".notebook-document-surface")}
      />
    </div>
  );
}

/**
 * The phone's way to the same things: one round button with the sliders sign, drawn by the server. It opens a sheet
 * with the views as one segmented row, in Write the writing tools ("Schreiben", which the editor hands in), the details,
 * the comments and the version history. While the note has focus, the writing tools stand above the keyboard instead
 * and the button hides (note.port.css).
 */
export function NotePageSheet(props: NotePageProps & { comments?: NoteComments; writing?: () => DropdownItem[] }) {
  const views = useViews(props);
  const t = views.t;
  const locale = useLocale();
  const textView = useTextView(props.initialRich);
  const look = () => noteLookMessages.resolve([locale()]).t;
  let button: HTMLButtonElement | undefined;
  // the sheet closes first; the picker then opens over the note, and the focus comes back to this button
  const openLook = (picker: LookPicker) =>
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(NOTE_LOOK_OPEN_EVENT, { detail: { picker } })));
  const items = (): DropdownItem[] => [
    {
      sectionLabel: t().view,
      // Let the reason for the disabled choice use a whole line, even on a narrow phone.
      layout: props.toolsUnavailable ? undefined : "row",
      items: views.views().map((entry) => ({
        choice: "radio" as const,
        label: entry.label,
        icon: `ti ti-${entry.icon}`,
        checked: views.shown(entry.view),
        disabled: !!views.unavailable(entry.view),
        description: views.unavailable(entry.view),
        action: () => views.open(entry.view),
      })),
    },
    ...(props.writing?.() ?? []),
    ...(props.mode === "edit" && props.writing
      ? [
          {
            layout: "row" as const,
            sectionLabel: textView().title,
            items: textView().items.map((item) => ({
              choice: "radio" as const,
              label: item.label,
              icon: `ti ti-${item.icon}`,
              checked: textView().choice === item.value,
              action: () => textView().onChoose(item.value),
            })),
          },
        ]
      : []),
    {
      items: [
        // the phone has no pointer over the title: the sheet offers the note's symbol and cover (cloud-dev/notebooks-editor-pill v4, 5g)
        ...(props.look && props.mode === "edit" && props.canEdit
          ? [
              {
                label: look().symbol,
                icon: "ti ti-mood-smile",
                trailing: props.look().icon ? <NoteSymbolGlyph icon={props.look().icon} /> : undefined,
                action: () => openLook("symbol"),
              },
              {
                label: look().cover,
                icon: "ti ti-photo",
                trailing: props.look().cover ? (props.look().cover?.kind === "image" ? look().image : look().colour) : undefined,
                action: () => openLook("cover"),
              },
            ]
          : []),
        ...(props.hasDetails ? [{ label: t().details, icon: "ti ti-layout-sidebar-right", action: toggleDetails }] : []),
        ...(props.comments
          ? [
              {
                label: commentMessages.resolve([locale()]).t.commentsButton({ count: 0 }),
                icon: "ti ti-message-circle",
                trailing: props.comments.open || undefined,
                action: () => props.comments?.onOpen(),
              },
            ]
          : []),
        { label: t().versionHistory, icon: "ti ti-history", href: buildVersionsUrl(props.notebookId, props.noteId()) },
      ],
    },
  ];
  return (
    <div class="nb-fab">
      <button ref={button} type="button" class="nb-fab-btn" aria-haspopup="menu" aria-label={t().noteTools}>
        <i class="ti ti-adjustments-horizontal" aria-hidden="true" />
      </button>
      <Dropdown.Root phone="sheet" position="top-right" attach={() => button} label={t().noteTools} items={items()} />
    </div>
  );
}

/** The editor's frequent tools in its pill's order (EditorToolbar `tools`); the wide ones leave beside the open details. */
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
 * The pill as the server draws it, and in Read the only one: the page half, and in Write the room the editor's tools
 * take once it has loaded (the editor then draws the whole pill), so the pill keeps its width and place.
 */
export default function NotePillRow(props: NotePageProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <div class="notebooks-editor-toolbar nb-pillrow">
      <div class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain k2-floatbar-dock" data-mode={props.mode}>
        <Show when={props.mode === "edit"}>
          {/* The editor's writing tools as the server draws them, asleep: the same signs in the same places, so the pill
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
      <NotePageSheet {...props} />
    </div>
  );
}
