import { useLocale, watchAppHostWidth } from "@k2b/ui";
import { Menu, type MenuEntry, type MenuItem, menuKeys } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { type NoteLook, noteEmoji } from "../../../lib/note-appearance";
import { notebookWorkspaceMessages } from "../messages";
import { commentMessages } from "./comments/messages";
import { RICH_MODE_CHANGED_EVENT, TOGGLE_RICH_MODE_EVENT } from "./detail/events";
import { changeFullWidth, createFullWidth } from "./full-width";
import { noteLookMessages } from "./look/messages";
import { type LookPicker, NOTE_LOOK_OPEN_EVENT } from "./look/note-look";
import type { NoteComments } from "./NotePageControls";

/** "Drucken" for the "⋯" of the note and of Book, with the browser's own keys. The menu closes first, so it is not printed. */
export const printEntry = (label: string): MenuItem => ({
  label,
  icon: "printer",
  keys: menuKeys("mod+p"),
  onClick: () => void setTimeout(() => window.print()),
});

/**
 * The note's view options under one heading, "Ansicht": how the editor shows its text (Bearbeiten only), the personal
 * full-width preference and the version history. In the note's bar and in Book they are its "⋯" (cloud-dev/notebooks-lesen
 * v3); elsewhere a button with the words. The menu stands from the server's first frame, so nothing moves when the
 * browser takes over. Full width is a personal choice, so it can always be made; a host narrower than 64 rem says that
 * it takes effect in a wider window (the column fills the host anyway).
 */
export default function NoteViewMenu(props: {
  mode: "edit" | "read";
  /** The server's full-width cookie value, so the first frame matches. */
  fullWidth: boolean;
  initialRich: boolean;
  /** The bar's "⋯": a symbol alone, named "More actions". */
  compact?: boolean;
  /** The version history; absent for a reader, for whom the server does not open it. */
  versionsHref?: string;
  /**
   * The note's symbol and cover, for a writer in Bearbeiten: a phone has no pointer over the title, so there its "⋯"
   * offers to change them (look/NoteLook.tsx).
   */
  look?: () => NoteLook;
  /** The open comments, for the phone's "⋯": a wide window has them beside the text. */
  comments?: NoteComments;
  /** What else the note's "⋯" offers under the view options. */
  actions?: () => MenuItem[];
  /** An element inside the app host, whose width decides what full width says and whether the phone's entries show. */
  host: () => Element | null | undefined;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const lookText = () => noteLookMessages.resolve([locale()]).t;
  const fullWidth = createFullWidth(props.fullWidth);
  const [rich, setRich] = createSignal(props.initialRich);
  const [wide, setWide] = createSignal(false);
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const host = props.host();
    if (host instanceof HTMLElement) {
      onCleanup(watchAppHostWidth(host, 64, setWide));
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
  const options = (): MenuItem[] => [
    {
      label: t().fullWidth,
      icon: "arrows-horizontal",
      meta: wide() ? t().fullWidthHint : t().fullWidthNarrow,
      checked: fullWidth(),
      onClick: () => changeFullWidth(!fullWidth()),
    },
    ...(props.versionsHref ? [{ label: t().versionHistory, icon: "history", href: props.versionsHref }] : []),
  ];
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
    const actions = props.actions?.() ?? [];
    const main = actions.filter((item) => !item.danger);
    const phone = phoneEntries();
    const view = options();
    const long = actions.length + phone.length + view.length > 7;
    return [
      ...main,
      // In Bearbeiten the heading stands over the text's choice, the other options follow it; in Read over those.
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
            ...view,
          ]
        : long
          ? [{ title: t().view, items: view }]
          : view),
      ...(long && phone.length ? [{ title: t().note, items: phone }] : phone),
      ...actions.filter((item) => item.danger),
    ];
  };
  return (
    <Show when={!props.compact} fallback={<Menu label={t().moreActions} items={items()} />}>
      <Menu label={t().view} icon="adjustments-horizontal" items={items()}>
        {t().view}
      </Menu>
    </Show>
  );
}
