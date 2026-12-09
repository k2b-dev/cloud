import type { ConversationView } from "../../contracts";
import { mailPlacementsBelongInListing, mailRowLeavesListing } from "../../folder-display-rules";
import type { ConversationViewCounts, MailFolderView } from "../../service/messages";
import type { MailAssignedGroups, MailboxListView, MailListItem, MailListMode } from "../../service/workspace";
import { mailListMessagePendingKey } from "./mail-list-optimistic";

export const MAIL_ROW_LEAVE_MS = 160;

/** A conversation key, or a message key in a message list. */
export const mailListRowKey = (item: MailListItem): string =>
  item.selectionKind === "message" ? mailListMessagePendingKey(item.id) : (item.conversationId ?? item.id);

type MailPagedList = Pick<MailboxListView, "activeView" | "listItems" | "scheduledMode" | "scheduledPage" | "draftsMode" | "draftsPage">;

/** The keys of the rows a list page pages through: Scheduled and Drafts page their own lists, every other view its rows. */
export const mailListPageKeys = (list: MailPagedList): string[] =>
  list.scheduledMode
    ? (list.scheduledPage?.items ?? []).map((item) => item.id)
    : list.draftsMode
      ? (list.draftsPage?.items ?? []).map((item) => item.id)
      : list.listItems.map(mailListRowKey);

/** A list page without the rows `shown` holds, in the list the page pages through. */
export const mailListPageWithout = <T extends MailPagedList>(list: T, shown: ReadonlySet<string>): T => {
  if (list.scheduledMode)
    return list.scheduledPage
      ? { ...list, scheduledPage: { ...list.scheduledPage, items: list.scheduledPage.items.filter((item) => !shown.has(item.id)) } }
      : list;
  if (list.draftsMode)
    return list.draftsPage
      ? { ...list, draftsPage: { ...list.draftsPage, items: list.draftsPage.items.filter((item) => !shown.has(item.id)) } }
      : list;
  return { ...list, listItems: list.listItems.filter((item) => !shown.has(mailListRowKey(item))) };
};

/**
 * Each row a list page pages through as its key and what places it: a draft's last change, a scheduled message's time,
 * a conversation's revision. The revision changes with the latest message, which sorts every conversation view except
 * Recent activity; that view sorts by the conversation's last change, which comments and message hydration move without
 * a new revision, so there the revision proves nothing.
 */
const mailListPagePlaces = (list: MailPagedList): string[] =>
  list.scheduledMode
    ? (list.scheduledPage?.items ?? []).map((item) => `${item.id} ${item.scheduledAt}`)
    : list.draftsMode
      ? (list.draftsPage?.items ?? []).map((item) => `${item.id} ${item.updatedAt}`)
      : list.listItems.map((item) => `${mailListRowKey(item)} ${item.revision}`);

/**
 * Whether fresh list pages reach the later pages a list holds (stdlib `keepPages`): they end where the held pages start
 * (`joined`), or the last row of the last fresh page stands, unchanged, in one of the held pages. A conversation that
 * went from page 1 lets the bridge end in a later held page; a row that changed and moved up to the bridge's end says
 * nothing about where the old pages end.
 */
export const mailListPagesReach = (fresh: readonly MailPagedList[], held: readonly MailPagedList[], joined: boolean): boolean => {
  if (joined) return true;
  // Recent activity: no place proves a row unmoved (see mailListPagePlaces), so only joined pages reach.
  if (fresh.at(-1)?.activeView === "recently_active") return false;
  const last = fresh.length ? mailListPagePlaces(fresh.at(-1)!).at(-1) : undefined;
  return last !== undefined && held.some((list) => mailListPagePlaces(list).includes(last));
};

export type MailListRemoval = {
  rowKey: string;
  conversationId: string;
  scope: string;
  item: MailListItem;
  /** Keys before this row, nearest last, for restoration after a changed snapshot. */
  before: readonly string[];
  sourceFolderIds: readonly string[];
  destinationFolderId: string | null;
  phase: "leaving" | "hidden" | "held";
};

export const mailRemovalCoversRow = (removal: MailListRemoval, snapshotRow: MailListItem): boolean =>
  !(snapshotRow.selectionKind === "conversation" && Date.parse(snapshotRow.latestMessageAt) > Date.parse(removal.item.latestMessageAt));

export const projectMailList = (params: {
  items: readonly MailListItem[];
  removals: readonly MailListRemoval[];
  scope: string;
}): { items: MailListItem[]; leavingKeys: ReadonlySet<string> } => {
  const snapshot = new Map(params.items.map((item) => [mailListRowKey(item), item]));
  const removals = params.removals.filter((removal) => {
    const row = snapshot.get(removal.rowKey);
    return removal.scope === params.scope && (!row || mailRemovalCoversRow(removal, row));
  });
  const hidden = new Set(removals.filter((removal) => removal.phase === "hidden").map((removal) => removal.rowKey));
  const leavingKeys = new Set(removals.filter((removal) => removal.phase === "leaving").map((removal) => removal.rowKey));
  const items = params.items.filter((item) => !hidden.has(mailListRowKey(item)));
  for (const removal of removals) {
    if (removal.phase !== "held" || items.some((item) => mailListRowKey(item) === removal.rowKey)) continue;
    const anchor = [...removal.before].reverse().find((key) => items.some((item) => mailListRowKey(item) === key));
    const index = anchor === undefined ? -1 : items.findIndex((item) => mailListRowKey(item) === anchor);
    items.splice(index + 1, 0, removal.item);
  }
  return { items, leavingKeys };
};

export const projectMailCounts = (params: {
  folders: MailFolderView[];
  viewCounts: ConversationViewCounts;
  activeView: ConversationView | null;
  listMode: MailListMode;
  now: number;
  currentUserId: string | null;
  items: readonly MailListItem[];
  shown: readonly MailListItem[];
  removals: readonly MailListRemoval[];
  scope: string;
  /** Assigned to me's group counts; a row that leaves the list leaves its group's count with it. */
  assignedGroups?: MailAssignedGroups | null;
}): { folders: MailFolderView[]; viewCounts: ConversationViewCounts; assignedGroups: MailAssignedGroups | null } => {
  const snapshot = new Map(params.items.map((item) => [mailListRowKey(item), item]));
  const shown = new Map(params.shown.map((item) => [mailListRowKey(item), item]));
  const deltas = new Map<string, number>();
  const change = (folderId: string, delta: number) => deltas.set(folderId, (deltas.get(folderId) ?? 0) + delta);
  const conversations = new Set<string>();
  const removedKeys = new Set<string>();
  const removedFolders = new Map<string, ReadonlySet<string>>();
  let viewDelta = 0;
  const groupDeltas = { needsAction: 0, waiting: 0 };
  const viewDeltas = new Map<ConversationView, number>();
  for (const removal of params.removals) {
    if (removal.scope !== params.scope || removedKeys.has(removal.rowKey)) continue;
    const item = snapshot.get(removal.rowKey);
    if (item && !mailRemovalCoversRow(removal, item)) continue;
    removedKeys.add(removal.rowKey);
    if (removal.phase !== "held") removedFolders.set(removal.rowKey, new Set(removal.sourceFolderIds));
    const delta = removal.phase === "held" ? (item ? 0 : 1) : item ? -1 : 0;
    if (delta === 0) continue;
    if (!conversations.has(removal.conversationId)) {
      conversations.add(removal.conversationId);
      viewDelta += delta;
      groupDeltas[removal.item.workStatus === "waiting" ? "waiting" : "needsAction"] += delta;
      if (params.listMode === "conversations") {
        const row = removal.item;
        const snoozed = row.snoozedUntil !== null && Date.parse(row.snoozedUntil) > params.now;
        const views = {
          needs_action: row.workStatus === "needs_action" && !snoozed,
          waiting: row.workStatus === "waiting" && !snoozed,
          mine:
            params.currentUserId !== null &&
            row.assigneeUserIds.includes(params.currentUserId) &&
            row.workStatus !== null &&
            row.workStatus !== "done" &&
            !snoozed,
          unassigned: row.assigneeUserIds.length === 0 && row.workStatus !== null && row.workStatus !== "done" && !snoozed,
          snoozed,
          done: row.workStatus === "done",
          recently_active: true,
        };
        for (const view of ["needs_action", "mine", "unassigned", "waiting", "done", "snoozed", "recently_active"] as const) {
          if (view === params.activeView || !views[view]) continue;
          const scope = { viewFolderId: null, activeView: view, hasSearch: false, hasSavedView: false, scheduledMode: false };
          if (mailPlacementsBelongInListing({ ...scope, activeFolderIds: row.activeFolderIds, folders: params.folders }) !== true) continue;
          if (
            !mailRowLeavesListing({
              ...scope,
              item: row,
              sourceFolderIds: removal.sourceFolderIds,
              destinationFolderId: removal.destinationFolderId,
              folders: params.folders,
            })
          )
            continue;
          viewDeltas.set(view, (viewDeltas.get(view) ?? 0) + delta);
        }
      }
    }
    const row = item ?? removal.item;
    for (const folderId of new Set(removal.sourceFolderIds)) {
      if (row.unreadFolderIds.includes(folderId)) change(folderId, delta);
    }
  }
  // One per row and folder: only the server knows the conversation's exact unread message count.
  // The next snapshot corrects these provisional badges rather than accumulating client deltas.
  for (const item of params.items) {
    const next = shown.get(mailListRowKey(item));
    if (!next || item.unread === next.unread) continue;
    // A read patch and a move can overlap; the moved-out placement is already absent from the badge.
    const removed = removedFolders.get(mailListRowKey(item));
    if (!next.unread)
      for (const id of new Set(item.unreadFolderIds)) {
        if (!removed?.has(id)) change(id, -1);
      }
    else for (const id of new Set(item.activeFolderIds)) if (!removed?.has(id) && !item.unreadFolderIds.includes(id)) change(id, 1);
  }
  const folders = [...deltas.values()].some((delta) => delta !== 0)
    ? params.folders.map((folder) => {
        const delta = deltas.get(folder.id) ?? 0;
        return delta === 0 ? folder : { ...folder, unread: Math.max(0, folder.unread + delta) };
      })
    : params.folders;
  if (params.activeView && params.listMode === "conversations" && viewDelta !== 0) viewDeltas.set(params.activeView, viewDelta);
  const viewCounts = [...viewDeltas.values()].some((delta) => delta !== 0) ? { ...params.viewCounts } : params.viewCounts;
  for (const [view, delta] of viewDeltas) if (delta !== 0) viewCounts[view] = Math.max(0, params.viewCounts[view] + delta);
  const groups = params.assignedGroups ?? null;
  const assignedGroups =
    groups && (groupDeltas.needsAction !== 0 || groupDeltas.waiting !== 0)
      ? {
          needsAction: Math.max(0, groups.needsAction + groupDeltas.needsAction),
          waiting: Math.max(0, groups.waiting + groupDeltas.waiting),
        }
      : groups;
  return { folders, viewCounts, assignedGroups };
};
