import type { ViewTab } from "@k2b/ui";
import { onCleanup, onMount } from "solid-js";
import type { ConversationView } from "../../contracts";
import { MAIL_EVENTS_VIEW } from "../../mail-events-route";
import type { ConversationViewCounts } from "../../service/messages";
import type { SavedConversationView } from "../../service/saved-views";

/**
 * The mailbox's work views as head tabs: All first, as the mailbox opens without a view, then More. Recent activity
 * and Kept are All sorted by activity and All filtered to kept conversations: the filter menu offers them, and their
 * URLs (`?view=recently_active`, `?view=kept`) stay as they are (cloud-dev/mail-v3-study v3, V9).
 */
export const MAILBOX_TAB_VIEWS = ["needs_action", "mine", "waiting", "unassigned", "snoozed", "done"] as const;
type MailboxTabView = (typeof MAILBOX_TAB_VIEWS)[number];

/** The views All holds: a sort and a filter of it, offered by the filter menu, not tabs of their own. */
export const MAILBOX_ALL_VIEWS = ["recently_active", "kept"] as const satisfies readonly ConversationView[];
export const isMailboxAllView = (view: ConversationView | null): view is (typeof MAILBOX_ALL_VIEWS)[number] =>
  MAILBOX_ALL_VIEWS.some((candidate) => candidate === view);

/**
 * Which tab the mailbox route shows. A folder, Scheduled, Send problems and Events are places of their own and show
 * no tab, as folder, view, and saved view exclude each other in the service. A mailbox-wide search shows All, and so
 * do All's sort by activity and its filter to kept conversations.
 */
export const mailboxCurrentTab = (state: {
  scheduledMode: boolean;
  draftsMode: boolean;
  eventsMode: boolean;
  folderId: string | null;
  activeView: ConversationView | null;
  savedViewId: string | null;
}): string | null => {
  if (state.eventsMode || state.scheduledMode || state.draftsMode || state.folderId || state.activeView === "send_problems") return null;
  if (state.savedViewId) return `saved:${state.savedViewId}`;
  return state.activeView && !isMailboxAllView(state.activeView) ? state.activeView : "all";
};

/** The width every view count keeps: three digits in the page's own figures. */
const COUNT_RESERVE = "999";

export const mailboxViewTabs = (input: {
  mailboxId: string;
  /**
   * The counts, or what is known instead: "pending" keeps the numbers' place empty (no zero, nothing moves when they
   * come), "unavailable" shows "–".
   */
  viewCounts: ConversationViewCounts | "pending" | "unavailable";
  savedViews: readonly SavedConversationView[];
  /** A person who sees only assigned conversations has no Unassigned view. */
  assignedOnly: boolean;
  labels: { all: string } & Record<MailboxTabView, string>;
  formatCount: (count: number) => string;
}): ViewTab[] => [
  { id: "all", label: input.labels.all, href: `/app/mail/${input.mailboxId}` },
  ...MAILBOX_TAB_VIEWS.filter((view) => !(input.assignedOnly && view === "unassigned")).map((view) => ({
    id: view,
    label: input.labels[view],
    href: `/app/mail/${input.mailboxId}?view=${view}`,
    count: input.viewCounts === "pending" ? "" : input.viewCounts === "unavailable" ? "–" : input.formatCount(input.viewCounts[view]),
    // a count keeps the width of three digits, so a number that comes later moves no tab
    countReserve: COUNT_RESERVE,
  })),
  ...input.savedViews.map((view) => ({
    id: `saved:${view.id}`,
    label: view.name,
    icon: view.scope === "private" ? "ti ti-user" : "ti ti-users",
    href: `/app/mail/${input.mailboxId}?savedView=${view.id}`,
  })),
];

/**
 * Events is a log, not a work view: the mailbox's menu opens it. A person who sees only assigned conversations has no
 * Events, as the feed spans the mailbox.
 */
export const mailboxEventsEntry = (input: { mailboxId: string; assignedOnly: boolean; label: string; badge?: string }) =>
  input.assignedOnly
    ? null
    : {
        label: input.label,
        icon: "ti ti-history",
        href: `/app/mail/${input.mailboxId}?view=${MAIL_EVENTS_VIEW}`,
        ...(input.badge ? { badge: input.badge } : {}),
      };

/**
 * Tabs are document links, so a modified click, a new tab, and a page before hydration open the URL. A plain click on
 * a tab, in the strip or under More, opens the view in place instead.
 */
export function openViewTabsInPlace(items: () => readonly ViewTab[], open: (href: string) => void) {
  onMount(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      const href = anchor?.getAttribute("href");
      if (!href || !items().some((item) => item.href === href)) return;
      event.preventDefault();
      open(href);
    };
    document.addEventListener("click", onClick);
    onCleanup(() => document.removeEventListener("click", onClick));
  });
}
