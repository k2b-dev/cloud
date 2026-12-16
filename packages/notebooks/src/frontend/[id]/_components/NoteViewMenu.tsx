import { useLocale, watchAppHostWidth } from "@k2b/ui";
import { Menu, type MenuEntry } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { notebookWorkspaceMessages } from "../messages";
import { RICH_MODE_CHANGED_EVENT, TOGGLE_RICH_MODE_EVENT } from "./detail/events";
import { changeFullWidth, createFullWidth } from "./full-width";

/** One text-view choice for the desktop menu and the phone's writing sheet. */
export function useTextView(initialRich: boolean) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [rich, setRich] = createSignal(initialRich);
  onMount(() => {
    const onRich = (event: Event) => setRich((event as CustomEvent<{ isRich: boolean }>).detail.isRich);
    window.addEventListener(RICH_MODE_CHANGED_EVENT, onRich);
    onCleanup(() => window.removeEventListener(RICH_MODE_CHANGED_EVENT, onRich));
  });
  return () => ({
    title: t().textView,
    choice: rich() ? "rich" : "source",
    onChoose: (value: string) => {
      if ((value === "rich") !== rich()) window.dispatchEvent(new CustomEvent(TOGGLE_RICH_MODE_EVENT));
    },
    items: [
      { label: t().formattedText, icon: "typography", value: "rich" },
      { label: t().markdownText, icon: "markdown", value: "source" },
    ],
  });
}

/**
 * "Ansicht" in the head of a note: how the editor shows its text (Write only) and the personal full-width preference.
 * The menu stands from the server's first frame, so nothing moves when the browser takes over. Full width is a personal
 * choice, so it can always be made; a host narrower than 64 rem says that it takes effect in a wider window (the column
 * fills the host anyway). The views themselves are the head's tabs.
 */
export default function NoteViewMenu(props: {
  mode: "edit" | "read";
  /** The server's full-width cookie value, so the first frame matches. */
  fullWidth: boolean;
  initialRich: boolean;
  /** The note pill's "⋯": a symbol alone, named "More actions", with the version history after the view. */
  compact?: boolean;
  versionsHref?: string;
  /** The element inside the app host whose width decides whether full width is offered. */
  host: () => Element | null | undefined;
}) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const fullWidth = createFullWidth(props.fullWidth);
  const textView = useTextView(props.initialRich);
  const [wide, setWide] = createSignal(false);
  onMount(() => {
    const host = props.host();
    if (host instanceof HTMLElement) onCleanup(watchAppHostWidth(host, 64, setWide));
  });
  const items = (): MenuEntry[] => [
    ...(props.mode === "edit" ? [textView()] : []),
    {
      label: t().fullWidth,
      meta: wide() ? t().fullWidthHint : t().fullWidthNarrow,
      checked: fullWidth(),
      onClick: () => changeFullWidth(!fullWidth()),
    },
    ...(props.versionsHref ? ["separator" as const, { label: t().versionHistory, icon: "history", href: props.versionsHref }] : []),
  ];
  return (
    <Show when={!props.compact} fallback={<Menu label={t().moreActions} items={items()} />}>
      <Menu label={t().view} icon="adjustments-horizontal" items={items()}>
        {t().view}
      </Menu>
    </Show>
  );
}
