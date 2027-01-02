import { useLocale, watchAppHostWidth } from "@k2b/ui";
import { Menu, type MenuEntry, type MenuItem, menuKeys } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import { type NoteLook, noteEmoji } from "../../../lib/note-appearance";
import { notebookWorkspaceMessages } from "../messages";
import { commentMessages } from "./comments/messages";
import { RICH_MODE_CHANGED_EVENT, TOGGLE_RICH_MODE_EVENT } from "./detail/events";
import { noteLookMessages } from "./look/messages";
import { type LookPicker, NOTE_LOOK_OPEN_EVENT } from "./look/note-look";
import type { NoteComments } from "./NotePageControls";
import type { NoteActions } from "./note-actions";

/** "Drucken" for the "⋯" of the note and of Book, with the browser's own keys. The menu closes first, so it is not printed. */
export const printEntry = (label: string): MenuItem => ({
  label,
  icon: "printer",
  keys: menuKeys("mod+p"),
  onClick: () => void setTimeout(() => window.print()),
});

/** The "⋯" at the end of the note's bar and of Book's. */
export function MoreMenu(props: { items: MenuEntry[] }) {
  const locale = useLocale();
  return <Menu label={notebookWorkspaceMessages.resolve([locale()]).t.moreActions} items={props.items} />;
}

/**
 * The "⋯" of the note's bar: what the person can do with the note (`note-actions.ts`), how the editor shows its text
 * (Bearbeiten only), what only a phone needs here, and deleting it last. The menu stands from the server's first frame,
 * so nothing moves when the browser takes over.
 */
export default function NoteViewMenu(props: {
  mode: "edit" | "read";
  initialRich: boolean;
  actions: NoteActions;
  /**
   * The note's symbol and cover, for a writer in Bearbeiten: a phone has no pointer over the title, so there its "⋯"
   * offers to change them (look/NoteLook.tsx).
   */
  look?: () => NoteLook;
  /** The open comments, for the phone's "⋯": a wide window has them beside the text. */
  comments?: NoteComments;
  /** An element inside the app host, whose width decides whether the phone's entries show. */
  host: () => Element | null | undefined;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const lookText = () => noteLookMessages.resolve([locale()]).t;
  const [rich, setRich] = createSignal(props.initialRich);
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const host = props.host();
    if (host instanceof HTMLElement) {
      // The bar leaves out the comments where the app is as narrow as a phone (note.port.css, k2b-app-area up to
      // 600 px), also beside another panel in a wide window. The menu opens only in the browser, so these entries never
      // differ from a server picture.
      onCleanup(watchAppHostWidth(host, 37.5, (wide) => setPhone(!wide)));
    }
    const onRich = (event: Event) => setRich((event as CustomEvent<{ isRich: boolean }>).detail.isRich);
    window.addEventListener(RICH_MODE_CHANGED_EVENT, onRich);
    onCleanup(() => window.removeEventListener(RICH_MODE_CHANGED_EVENT, onRich));
  });
  // the menu closes first; the picker then opens over the note
  const openLook = (picker: LookPicker) =>
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(NOTE_LOOK_OPEN_EVENT, { detail: { picker } })));
  const phoneEntries = (): MenuItem[] =>
    phone()
      ? [
          // each with what it is now, as the pickers over the title show it
          ...(props.look
            ? [
                {
                  label: lookText().symbol,
                  icon: "mood-smile",
                  meta: noteEmoji(props.look().icon) ?? undefined,
                  onClick: () => openLook("symbol"),
                },
                {
                  label: lookText().cover,
                  icon: "photo",
                  meta: props.look().cover ? (props.look().cover?.kind === "image" ? lookText().image : lookText().colour) : undefined,
                  onClick: () => openLook("cover"),
                },
              ]
            : []),
          ...(props.comments
            ? [
                {
                  label: commentMessages.resolve([locale()]).t.commentsButton({ count: props.comments.open }),
                  icon: "message-circle",
                  onClick: () => props.comments?.onOpen(),
                },
              ]
            : []),
        ]
      : [];
  const items = (): MenuEntry[] => {
    const here = phoneEntries();
    return [
      ...props.actions.menu(),
      ...(props.mode === "edit"
        ? [
            {
              title: t().view,
              choice: rich() ? "rich" : "source",
              onChoose: (value: string) => {
                if ((value === "rich") !== rich()) window.dispatchEvent(new CustomEvent(TOGGLE_RICH_MODE_EVENT));
              },
              items: [
                { label: t().formattedText, icon: "typography", value: "rich" },
                { label: t().markdownText, icon: "markdown", value: "source" },
              ],
            },
          ]
        : []),
      ...(here.length ? [{ title: t().note, items: here }] : []),
      ...props.actions.removal(),
    ];
  };
  return <MoreMenu items={items()} />;
}
