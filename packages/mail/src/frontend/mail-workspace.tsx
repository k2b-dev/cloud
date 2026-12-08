import { liveConnection } from "@k2b/cloud/browser/live";
import { publishPageContext } from "@k2b/cloud/browser/panel";
import { importOnDemand, reloadOnce } from "@k2b/cloud/browser/reload";
import type { CloudTheme } from "@k2b/cloud/shared";
import { layout } from "@k2b/cloud/ssr/layout-runtime";
import {
  captureScroll,
  documentNavigate,
  type EnhancedNavigateOptions,
  type LinkNavigateEvent,
  listenPopState,
  navigate,
  restoreScroll,
  type ScrollSnapshot,
} from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { AppWorkspace, announce, openSpotlightSearch, prompts, type ToastHandle, toast, useLocale } from "@k2b/ui";
import type { VirtualPaging } from "@k2b/ui/v2";
import { type Accessor, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { apiClient } from "../api/client";
import type { MailContactDirectory } from "../contact-directory";
import type { MailDraft, MailDraftSeed } from "../contracts";
import { isAggregatedListing, mailListingExcludesTrashAndJunk, mailRowLeavesListing } from "../folder-display-rules";
import { mailFolderNames } from "../folder-names";
import { mailFolderPaths } from "../folder-tree";
import { parseMailLiveEvent } from "../live-event";
import { isMailEventsRoute, readMailEventsFilter } from "../mail-events-route";
import { guaranteedMailSearchFolderIds } from "../search-folder-scope";
import type { ConversationCollaboration, MailActivityEvent } from "../service/collaboration";
import type { ConversationLocalTags } from "../service/local-tags";
import type { ConversationPresenceSnapshot } from "../service/presence";
import type { MailboxListView, MailboxPageData, MailConversationDetailData, MailListItem } from "../service/workspace";
import { readApiError } from "./_components/api-response";
import MailBulkActionBar from "./_components/MailBulkActionBar";
import { createMailboxMenu, MailboxMenuButton } from "./_components/MailboxMenu";
import MailComposeWindows from "./_components/MailComposeWindows";
import MailConversationList from "./_components/MailConversationList";
import MailConversationReader from "./_components/MailConversationReader";
import MailDraftsView from "./_components/MailDraftsView";
import { createMailEventsFeed, MailEventsFeed } from "./_components/MailEventsFeed";
import { MAIL_LIST_MIN, MAIL_READER_MIN, MailListHandle, MailListShareStyle, mailListPercent } from "./_components/MailListHandle";
import MailScheduledView from "./_components/MailScheduledView";
import { observeMailUserPreferences, readMailUserPreferences, writeMailUserPreferences } from "./_components/MailSettingsStore";
import { MailboxViewTabs, MailSearchFilter } from "./_components/MailWorkspaceHead";
import { MailSearchInput } from "./_components/MailWorkspaceSearch";
import { createMailActionOutcomes, type MailActionCommand, type MailActionFailureReport } from "./_components/mail-action-outcomes";
import { createMailActionQueue } from "./_components/mail-action-queue";
import {
  buildMailActionInput,
  MAIL_ACTION_MISSING_DESTINATION,
  type MailActionId,
  mailActionTargetForItem,
  mailMoveSourceFolderIds,
  mailRoleDestinationFolderId,
  spamActionForConversation,
} from "./_components/mail-actions";
import { chooseMailAssignee, type MailAssigneeChoice } from "./_components/mail-assign-picker";
import { MAIL_BULK_NO_PROVIDER_PLACEMENT, MAIL_BULK_QUEUE_FAILED, type MailBulkTarget } from "./_components/mail-bulk-actions";
import { type MailBulkAssignmentHost, runMailBulkAssignment } from "./_components/mail-bulk-assignment";
import { mailCodeEntry } from "./_components/mail-code-entry";
import type { MailComposeIntentProps } from "./_components/mail-compose-intent-state";
import { MAIL_COMPOSE_PARAMETERS } from "./_components/mail-compose-route";
import { mailComposeDraftSeedInput } from "./_components/mail-compose-seed";
import { openDraftWindow } from "./_components/mail-compose-windows";
import { preloadMailComposer, preloadMailComposerWhenIdle } from "./_components/mail-composer-preload";
import { mailConversationListMessages } from "./_components/mail-conversation-list-messages";
import { type MailRespondIntent, type MailRespondRequest, openMailReplyWindow } from "./_components/mail-conversation-menu";
import {
  emptyMailConversationSelection,
  findMailFocusAfterRemoval,
  pruneMailConversationSelection,
  selectAllMailConversations,
  toggleMailConversationSelection,
} from "./_components/mail-conversation-selection";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import { mergeMailCursorPage } from "./_components/mail-cursor-page";
import { preserveUnavailableMailDetail } from "./_components/mail-detail-availability";
import { reconcileConversationSummary } from "./_components/mail-details-reconciliation";
import { type MailDropHost, runMailDrop } from "./_components/mail-drop-actions";
import {
  type MailDropAction,
  type MailDropLevel,
  mailDropView,
  readMailDropRecentFolders,
  rememberMailDropFolder,
} from "./_components/mail-drop-targets";
import { mailEventsMessages } from "./_components/mail-events-messages";
import { createRetryToasts } from "./_components/mail-feedback";
import { buildVisibleMailFolderTree, flattenMailFolderTree, onlyInFolderFolders } from "./_components/mail-folder-tree";
import { mailboxNeedsConnection } from "./_components/mail-health-presentation";
import {
  type MailListOptimisticField,
  type MailListOptimisticPatch,
  mailListMessagePendingKey,
  mailListPendingKeys,
  type PendingMailListState,
  reconcileMailListOptimisticState,
} from "./_components/mail-list-optimistic";
import {
  MAIL_ROW_LEAVE_MS,
  type MailListRemoval,
  mailListRowKey,
  projectMailCounts,
  projectMailList,
} from "./_components/mail-list-projection";
import { createMailboxPreferences } from "./_components/mail-mailbox-preferences";
import { mailMailboxViewMessages } from "./_components/mail-mailbox-view-messages";
import {
  buildMailListHref,
  buildMailSearchClearHref,
  buildMailSelectionHref,
  buildMailShowDoneHref,
  isMailWorkspaceUrl,
  MAIL_SEARCH_FROM_PARAMETER,
  mailRouteUrl,
  resolveMailWorkspaceUrl,
} from "./_components/mail-navigation";
import { createMailPresenceSession } from "./_components/mail-presence-session";
import { mailRowAssignees } from "./_components/mail-row-assignees";
import { emptyMailSelection, mailRowOlderThanDetail, pickMailSelection } from "./_components/mail-selection-detail";
import { readMailSenderPreference, selectComposeSenderIdentity, writeMailSenderPreference } from "./_components/mail-sender-preference";
import { mailSidebarMessages } from "./_components/mail-sidebar-messages";
import type { MailUserPreferences } from "./_components/mail-user-preferences";
import { mailboxCurrentTab, mailboxViewTabs } from "./_components/mail-view-tabs";
import {
  decideMailAutoReadIntent,
  type MailWorkspaceActionOptions,
  type MailWorkspaceActionRunnerHost,
  mailOptimisticFields,
  runMailWorkspaceAction,
} from "./_components/mail-workspace-action-runner";
import { composeMailListSnapshot, pickMailWorkspaceFrame } from "./_components/mail-workspace-frame";
import {
  type MailReplyPosition,
  type MailWorkspacePreferences,
  updateMailWorkspacePreferences,
} from "./_components/mail-workspace-preferences";
import {
  captureMailWorkspaceRefreshError,
  type MailWorkspaceRefreshResult,
  reportMailWorkspaceRefresh,
  requireMailWorkspaceRefresh,
} from "./_components/mail-workspace-refresh";
import { createMailboxSearch } from "./_components/mailbox-search";
import type { MailDraftReaderData } from "./_components/v2/MailDraftReaderV2";
import { automationLogHref } from "./automation-log-href";
import type { MailSidebarMailbox, MailSidebarOpenMailbox } from "./mail-sidebar-types";
import { mailWorkspaceMessages } from "./mail-workspace-messages";
import { assertCursorProgress } from "./pagination";

/** A Detail column beside an open conversation leaves the list and the reader their minimums and the handle between. */
const MAIL_MAIN_WITH_READER = MAIL_LIST_MIN + 12 + MAIL_READER_MIN;

const rank = (permission: string): number => (permission === "admin" ? 3 : permission === "write" ? 2 : permission === "read" ? 1 : 0);
const mailListScope = (href: string): string => {
  const url = mailRouteUrl(href);
  url.searchParams.delete("conversation");
  url.searchParams.delete("message");
  url.searchParams.delete("cursor");
  // The open draft belongs to the reader, like the open conversation.
  url.searchParams.delete("draft");
  return `${url.pathname}${url.search}`;
};

/** Scheduled and Drafts page through their own lists; every other view pages through conversations. */
const pageNextCursor = (snapshot: MailboxListView): string | null | undefined =>
  snapshot.scheduledMode
    ? snapshot.scheduledPage?.nextCursor
    : snapshot.draftsMode
      ? snapshot.draftsPage?.nextCursor
      : snapshot.nextListCursor;

/** How often the browser asks for counts a snapshot left pending, and the first pause between two tries (it doubles). */
const PENDING_COUNT_ATTEMPTS = 3;
const PENDING_COUNT_PAUSE_MS = 1_000;

export type MailWorkspaceProps = {
  data: MailboxPageData;
  /** Route as `pathname + search`; resolved against the browser origin, never an upstream URL. */
  requestPath: string;
  /** Canonical Cloud origin from `app.url`, for copied resource references. */
  cloudUrl: string;
  currentUserId: string;
  currentUserEmail: string | null;
  contactDirectory: MailContactDirectory;
  dateConfig: DateContext;
  /** Serialized server time, shared with the Events feed's first browser render. */
  now?: string;
  initialPreferences: MailWorkspacePreferences;
  initialUserPreferences: MailUserPreferences;
  /** `null` under Automatic: only the browser knows the device scheme, and it is read on mount. */
  initialTheme: CloudTheme | null;
  calendarIntegrationAvailable: boolean;
  /** Live dictation is set up and allowed for this person; a draft's editor then offers Dictate. */
  liveDictation?: boolean;
  /** The page shows the mails received per day (the v2 reader): a mailbox switch loads them for the new mailbox. */
  loadsReceivedPerDay?: boolean;
  /** The mailboxes the sidebar lists, with this person's pins and hidden mailboxes. */
  sidebar: {
    mailboxes: MailSidebarMailbox[];
    pinnedMailboxIds: string[];
    hiddenMailboxIds: string[];
    /** The one-time notice that Focus is gone; the page leaves it out once the person closed it. */
    focusNoticeOpen?: boolean;
  };
  /** UI v2: New message's dialog over the mailbox, which `?compose=1` asks for, with what it starts from. */
  compose?: MailComposeIntentProps;
  /** UI v2: the draft the address's `draftView` reads in the reader place, read on the server. */
  openDraft?: MailDraftReaderData;
};

export type MailboxSession = Pick<MailWorkspaceProps, "data" | "requestPath" | "initialPreferences" | "initialUserPreferences">;
export type MailboxSessionControls = {
  open: Accessor<MailSidebarOpenMailbox>;
  onOpenPlaceRowHiddenChange: (hidden: boolean) => void;
  preferences: Accessor<MailWorkspacePreferences>;
  handle: {
    listMode(): MailboxPageData["listMode"];
    supersede(): void;
    navigateHere(nav: LinkNavigateEvent): Promise<void>;
  };
};

export type MailboxControllerProps = MailWorkspaceProps & {
  switching: Accessor<boolean>;
  onReady: (controls: MailboxSessionControls) => void;
  onNavigationStart: () => void;
  onOpenMailboxHistory: (url: URL, completeScrollRestore: () => void) => void;
  /** Where the presentation's parts stand in the DOM; v1's markup when not given. */
  dom?: MailWorkspaceDom;
};

/**
 * The parts of the presentation the controller reaches for focus and keys. v1 and the v2 draw different
 * markup around the same controller, so each brings its own.
 */
export type MailWorkspaceDom = {
  /** The focusable row of a list entry, by its row key, in a list that is not windowed. */
  row?(rowKey: string): HTMLElement | null;
  /** Whether the focus is in the list entry of an item: its row or its own controls. */
  holdsFocus(item: MailListItem): boolean;
  readerHeading(): HTMLElement | null;
  listHeading(): HTMLElement | null;
  selectionTrigger(): HTMLElement | null;
  /** The list's scrolling region; another mailbox starts at its top. */
  listScroller(): HTMLElement | null;
  /** The list and the reader stand side by side; a phone shows one of them at a time. */
  sideBySide(): boolean;
  /**
   * A windowed list (v2's `VirtualList`) draws only the rows in view and keeps its own place per list, through reload,
   * Back and a search that closes. It brings a loaded row into view and focuses it by its key, drawn or not; the
   * controller then focuses rows only through it and leaves the list's scroll to it.
   */
  windowed?: { reveal(rowKey: string): boolean };
};

const v1WorkspaceDom: MailWorkspaceDom = {
  row: (rowKey) =>
    document.querySelector<HTMLElement>(
      rowKey.startsWith("message:")
        ? `[data-message-id="${CSS.escape(rowKey.slice("message:".length))}"] .mail-list-row`
        : `[data-conversation-id="${CSS.escape(rowKey)}"] .mail-list-row`,
    ),
  holdsFocus: (item) =>
    document
      .querySelector<HTMLElement>(
        item.selectionKind === "message"
          ? `[data-message-id="${CSS.escape(item.id)}"]`
          : `[data-conversation-id="${CSS.escape(item.conversationId ?? "")}"]`,
      )
      ?.contains(document.activeElement) ?? false,
  readerHeading: () => document.querySelector<HTMLElement>("[data-mail-reader-heading]"),
  listHeading: () => document.querySelector<HTMLElement>("[data-mail-list-heading]"),
  selectionTrigger: () => document.querySelector<HTMLElement>(".mail-workspace [data-mail-selection-trigger]"),
  listScroller: () => document.querySelector<HTMLElement>(".mail-workspace [data-scroll-preserve^='mail-list-']"),
  sideBySide: () => Boolean(document.querySelector(".mail-workspace .mail-list-handle")?.getClientRects().length),
};

export type MailboxController = ReturnType<typeof createMailboxController>;

export function createMailboxController(props: MailboxControllerProps) {
  const dom = props.dom ?? v1WorkspaceDom;
  const locale = useLocale();
  const t = createMemo(() => mailWorkspaceMessages.resolve([locale()]).t);
  const folderName = createMemo(() => mailFolderNames(locale()));
  const conversationText = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const remainingText = createMemo(() => mailMailboxViewMessages.resolve([locale()]).t);
  // A store keeps shell, list, and detail consumers granular even though the
  // server snapshot remains one canonical contract.
  const [data, setData] = createStore(props.data);
  const [requestPath, setRequestPath] = createSignal(props.requestPath);

  // A draft open inside the reader, from the URL on the server too, so the first render already knows full screen.
  // `?draft=` without a conversation names a draft window instead (see below).
  const [draftOpen, setDraftOpen] = createSignal(
    Boolean(props.data.selectedConversationId && new URL(props.requestPath, "http://mail.invalid").searchParams.get("draft")),
  );
  // F7: full screen is this browser's last choice and never turns on by itself.
  const [draftFullscreen, setDraftFullscreen] = createSignal(props.initialPreferences.draftFullscreen);
  // This browser's place for the reply box, from the cookie on the server too, so the first frame shows it there.
  const [replyPosition, setReplyPosition] = createSignal(props.initialPreferences.replyPosition);
  const [theme, setTheme] = createSignal<CloudTheme | null>(props.initialTheme);
  const [presence, setPresence] = createSignal<ConversationPresenceSnapshot>({
    participants: [],
  });
  /** Whether the people here are known: loading until the first heartbeat answers, unavailable after one failed. */
  const [presenceState, setPresenceState] = createSignal<"loading" | "live" | "unavailable">("loading");
  let retryPresence = () => {};
  const [settingsOpening, setSettingsOpening] = createSignal(false);
  const [detailsOpening, setDetailsOpening] = createSignal(false);
  const [managementOpening, setManagementOpening] = createSignal<"health" | "links" | "remote-content" | "subscriptions" | null>(null);
  const [liveUnavailable, setLiveUnavailable] = createSignal(false);
  /** The live subscription has applied every update the server sent, so the counts and folders shown are current. */
  let liveCaughtUp = false;
  const activeSearch = () => data.search;
  const [conversationSelection, setConversationSelection] = createSignal(emptyMailConversationSelection());
  const [selectionMode, setSelectionMode] = createSignal(false);
  const [conversationOpenIntent, setConversationOpenIntent] = createSignal(0);
  const mailboxId = props.data.mailbox.id;
  // Counts that were still cold when the snapshot's wait ran out: the server goes on counting into its cache. The browser
  // asks for them a few times, each with a short wait on the server and a growing pause in between; if they still do
  // not come, the tabs show "–" and a toast offers to try again. Until then the tabs keep the place of their numbers.
  const [countsUnavailable, setCountsUnavailable] = createSignal(false);
  const [countsRound, setCountsRound] = createSignal(0);
  createEffect(() => {
    if (!data.viewCountsPending) return;
    countsRound();
    // the round belongs to this route: a navigation while the counts are pending starts a round for the new one
    const href = requestPath();
    const request = new AbortController();
    onCleanup(() => request.abort());
    setCountsUnavailable(false);
    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        request.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    void (async () => {
      for (let attempt = 0; attempt < PENDING_COUNT_ATTEMPTS; attempt++) {
        if (attempt > 0) await pause(PENDING_COUNT_PAUSE_MS * 2 ** (attempt - 1));
        if (request.signal.aborted) return;
        try {
          const response = await apiClient.mailboxes[":mailboxId"]["workspace-counts"].$get(
            { param: { mailboxId }, query: { href } },
            { init: { signal: request.signal } },
          );
          if (request.signal.aborted) return;
          if (response.status !== 200) continue;
          const counts = await response.json();
          if (request.signal.aborted || !("viewCounts" in counts)) continue;
          if (untrack(requestPath) !== href) return;
          batch(() => {
            setData("viewCounts", counts.viewCounts);
            // the server answers the groups and the done footer only for a route that shows them, by the snapshot's rule
            if (counts.assignedGroups && data.listMode === "conversations" && !data.assignedGroups)
              setData("assignedGroups", counts.assignedGroups);
            if (counts.doneLeftOut !== null && data.hiddenDone?.count === null)
              setData("hiddenDone", { count: counts.doneLeftOut, more: false });
            setData("viewCountsPending", undefined);
          });
          return;
        } catch {
          if (request.signal.aborted) return;
        }
      }
      if (request.signal.aborted) return;
      setCountsUnavailable(true);
      toast.error(t().countsUnavailable, {
        title: t().countsUnavailableTitle,
        action: { label: t().tryAgain, onClick: () => setCountsRound((round) => round + 1) },
      });
    })();
  });
  const userPreferences = createMemo(() => observeMailUserPreferences(mailboxId, props.initialUserPreferences));
  // The views that mix folders name the first folder set to "Only in the folder" until this person dismisses it.
  // The dismissals live in the preferences cookie, so the server renders the same hint and nothing moves on load.
  const folderOnlyHint = createMemo(() => {
    const aggregated =
      !data.scheduledMode &&
      !data.draftsMode &&
      !data.query &&
      activeSearch().expression === null &&
      !data.savedViewId &&
      isAggregatedListing(data.folderId, data.activeView);
    if (!aggregated) return null;
    const dismissed = new Set(userPreferences().dismissedFolderHints);
    const folder = onlyInFolderFolders(data.folders).find((candidate) => !dismissed.has(candidate.id));
    return folder ? { folder, dismiss: () => dismissFolderOnlyHint(folder.id) } : null;
  });
  const dismissFolderOnlyHint = (folderId: string) => {
    // Only folders that still keep their mail inside stay listed, so the cookie stays as short as the folder list.
    const current = new Set(onlyInFolderFolders(data.folders).map((folder) => folder.id));
    writeMailUserPreferences(mailboxId, {
      dismissedFolderHints: [...userPreferences().dismissedFolderHints.filter((id) => current.has(id) && id !== folderId), folderId],
    });
  };
  let preferenceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingPreferences: Partial<MailWorkspacePreferences> = {};
  const actionQueue = createMailActionQueue();
  onMount(() => {
    const flushActions = () => actionQueue.flush();
    window.addEventListener("pagehide", flushActions);
    onCleanup(() => window.removeEventListener("pagehide", flushActions));
  });
  const [actionsUnsent, setActionsUnsent] = createSignal(false);
  onCleanup(actionQueue.onChange(() => setActionsUnsent(actionQueue.size() > 0)));
  let structureMutationLoading = () => false;
  const structurePending = () => structureMutationLoading() || actionsUnsent();
  const [removals, setRemovals] = createSignal<readonly MailListRemoval[]>([]);
  const removalOwners = new WeakMap<MailListRemoval, symbol>();
  const releasesOnNextSnapshot = new Set<() => void>();
  const leaveTimers = new Set<ReturnType<typeof setTimeout>>();
  const undoNotices = new Set<ToastHandle>();
  const [snapshotItems, setSnapshotItems] = createSignal<readonly MailListItem[]>(structuredClone(props.data.listItems));
  // Keep the starting list position only until the search returns or another view is chosen.
  let searchStart: { scope: string; scroll: ScrollSnapshot; pages: number } | null = null;
  // A windowed list keeps its place per visit of a list (`visit`): a search that closes returns to the visit it
  // started from.
  let searchVisit: { scope: string; entry: string } | null = null;
  const captureSearchStart = (href: string) => {
    const target = mailRouteUrl(href);
    const startingScope = mailListScope(buildMailSearchClearHref(target));
    if (
      !target.searchParams.has(MAIL_SEARCH_FROM_PARAMETER) ||
      mailRouteUrl(requestPath()).searchParams.has(MAIL_SEARCH_FROM_PARAMETER) ||
      mailListScope(requestPath()) !== startingScope
    )
      return;
    if (dom.windowed) searchVisit = { scope: startingScope, entry: visit().entry };
    else
      searchStart = {
        scope: startingScope,
        scroll: captureScroll(`[data-scroll-preserve="mail-list-${mailboxId}"]`),
        pages: workspaceQuery.pages().length,
      };
  };
  /** The visit a closing search started from, for a navigation to `href`; any other view ends the search's start. */
  const searchEntry = (href: string) => {
    if (mailRouteUrl(href).searchParams.has(MAIL_SEARCH_FROM_PARAMETER)) return;
    const entry = mailListScope(href) === searchVisit?.scope ? searchVisit.entry : undefined;
    searchVisit = null;
    return entry;
  };
  const searchScrollSnapshot = (href: string) => {
    if (mailRouteUrl(href).searchParams.has(MAIL_SEARCH_FROM_PARAMETER)) return;
    const snapshot = mailListScope(href) === searchStart?.scope ? searchStart : undefined;
    searchStart = null;
    return snapshot;
  };
  const restoreSearchScroll = async (snapshot: ReturnType<typeof searchScrollSnapshot>, source: string) => {
    if (!snapshot || workspaceQuery.pages().length >= snapshot.pages) return;
    // Reload the list's former height after navigation restores the first page's scroll.
    while (
      !disposed &&
      routeSource() === source &&
      workspaceQuery.pages().length < snapshot.pages &&
      workspaceQuery.hasMore() &&
      !workspaceQuery.error()
    ) {
      const loaded = workspaceQuery.pages().length;
      // Join a page load the list started itself; it reports its own failure.
      if (workspaceQuery.loadingMore()) await workspaceQuery.loadMore();
      else if (!(await loadMoreConversations(decodeRouteSource(source).href))) break;
      if (workspaceQuery.pages().length <= loaded) break;
    }
    if (!disposed && routeSource() === source) restoreScroll(snapshot.scroll);
  };
  const listView = createMemo(() => projectMailList({ items: data.listItems, removals: removals(), scope: mailListScope(requestPath()) }));
  const selectableRows = () => listView().items.filter((item) => !listView().leavingKeys.has(mailListRowKey(item)));
  const listCounts = createMemo(() =>
    projectMailCounts({
      folders: data.folders,
      viewCounts: data.viewCounts,
      activeView: data.activeView,
      listMode: data.listMode,
      now: Date.now(),
      currentUserId: props.currentUserId,
      items: snapshotItems(),
      shown: data.listItems,
      removals: removals(),
      scope: mailListScope(requestPath()),
      assignedGroups: data.assignedGroups,
    }),
  );
  /** The folders whose messages the shown list leaves out, by the listing rule the server applies. */
  const excludedListingFolderIds = createMemo(
    () =>
      new Set(
        mailListingExcludesTrashAndJunk({
          viewFolderId: data.folderId,
          activeView: data.activeView,
          hasSearch: data.search.expression !== null,
          hasSavedView: !!data.savedViewId,
          scheduledMode: data.scheduledMode,
        })
          ? data.folders.filter((folder) => folder.role === "trash" || folder.role === "junk").map((folder) => folder.id)
          : [],
      ),
  );
  let disposed = false;
  const focusFrames = new Set<number>();
  let pendingListState = new Map<string, PendingMailListState>();
  const pendingActionOwners = new Map<string, Partial<Record<MailListOptimisticField, symbol>>>();
  const selectedConversationId = createMemo(() => data.selectedConversationId);
  const selectedConversationIds = createMemo(() => conversationSelection().ids);
  const canWrite = createMemo(() => rank(data.permission) >= 2);
  const canAdmin = createMemo(() => rank(data.permission) >= 3);
  /** The person sees only the conversations assigned to them; assigning, merging and mailbox tools need the whole mailbox. */
  const assignedOnly = createMemo(() => data.access.scope === "assigned");
  const canAssign = createMemo(() => canWrite() && !assignedOnly());
  let routeLoading = () => false;
  const workspaceRefreshBlocked = () => settingsOpening() || managementOpening() !== null;

  onMount(() => {
    // This document may come from history; record only the opened mailbox.
    updateMailWorkspacePreferences({ lastMailboxId: mailboxId });
    const root = document.documentElement;
    // Read the class directly: a runtime import from the shared barrel also bundles Markdown, KaTeX and Liquid.
    const syncTheme = () => setTheme(root.classList.contains("dark") ? "dark" : "light");
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    onCleanup(() => observer.disconnect());
  });

  const applyPendingListState = <T extends MailboxListView>(
    snapshot: T,
    options?: Parameters<typeof reconcileMailListOptimisticState>[3],
  ): T => {
    const reconciled = reconcileMailListOptimisticState(snapshot.listItems, pendingListState, Date.now(), options);
    pendingListState = reconciled.pending;
    return { ...snapshot, listItems: reconciled.items };
  };

  /** `key` is a conversation ID, or `mailListMessagePendingKey` for one message row of a message list. */
  const rememberPendingListState = (key: string, patch: MailListOptimisticPatch) => {
    pendingListState.set(key, {
      ...pendingListState.get(key),
      ...patch,
      expiresAt: Date.now() + 30_000,
    });
  };

  const clearPendingListState = (key: string, fields: MailListOptimisticField[]) => {
    const current = pendingListState.get(key);
    if (!current) return;
    const next = { ...current };
    for (const field of fields) delete next[field];
    if (Object.keys(next).length === 1) pendingListState.delete(key);
    else pendingListState.set(key, next);
  };

  const fetchWorkspaceRoute = async (
    href: string,
    signal: AbortSignal,
    listMode: MailboxPageData["listMode"] = data.listMode,
  ): Promise<MailboxPageData | null> => {
    const target = resolveMailWorkspaceUrl(href, mailboxId, window.location.origin);
    if (!target) return null;
    // The drag's people come with the first load; a reload of this mailbox keeps them instead of loading them again.
    const kept = unwrap(data).dropAssignees;
    const response = await apiClient.mailboxes[":mailboxId"]["workspace-route"].$get(
      {
        param: { mailboxId },
        query: { href: `${target.pathname}${target.search}`, listMode, dropAssignees: kept ? "keep" : "load" },
      },
      { init: { signal } },
    );
    if (!response.ok) return null;
    const snapshot = await response.json();
    // A route inside this mailbox never counts the mails per day again: the ones the page loaded stay.
    const received = unwrap(data).receivedPerDay;
    return { ...snapshot, ...(kept ? { dropAssignees: kept } : {}), ...(received ? { receivedPerDay: received } : {}) };
  };

  /** Every request path resolves against this mailbox and the browser origin; the list never carries a selection. */
  const fetchWorkspaceList = async (
    href: string,
    signal: AbortSignal,
    listMode: MailboxPageData["listMode"],
  ): Promise<MailboxListView | null> => {
    const target = resolveMailWorkspaceUrl(href, mailboxId, window.location.origin);
    if (!target) return null;
    target.searchParams.delete("conversation");
    target.searchParams.delete("message");
    const response = await apiClient.mailboxes[":mailboxId"]["workspace-list"].$get(
      {
        param: { mailboxId },
        query: { href: `${target.pathname}${target.search}`, listMode },
      },
      { init: { signal } },
    );
    if (!response.ok) return null;
    return await response.json();
  };

  /**
   * Page 1 is the whole workspace snapshot: folders, counts and the open conversation. Every later page is only its
   * list page, so scrolling on and a live refresh of many pages do not rebuild the mailbox once per page.
   */
  /** `generation` is the selection generation when page 1 was requested; a later selection commit makes its selection old. */
  /** Page 1 (the whole snapshot) or a later page; `kept` marks a later page a live change kept instead of loading again. */
  type WorkspaceRouteResult =
    | { source: string; snapshot: MailboxPageData; generation: number }
    | { source: string; list: MailboxListView; kept?: true };
  const pageList = (page: WorkspaceRouteResult): MailboxListView => ("snapshot" in page ? page.snapshot : page.list);
  type WorkspaceTransition = {
    source: string;
    resolve: (result: "applied" | "failed" | "stale") => void;
  };
  const encodeRouteSource = (href: string, listMode: MailboxPageData["listMode"]) => JSON.stringify({ href, listMode });
  const decodeRouteSource = (source: string): { href: string; listMode: MailboxPageData["listMode"] } => JSON.parse(source);
  /**
   * Sources with the same list scope and list mode show the same list and differ only in the open conversation, so
   * the list query keeps its loaded pages between them. A message selection keeps a source of its own: the snapshot
   * loads a message's detail.
   */
  const routeListKey = (source: string): string => {
    const { href, listMode } = decodeRouteSource(source);
    const url = mailRouteUrl(href);
    if (url.searchParams.has("message")) return source;
    // A starting cursor is part of the list; the mailing list parameter only opens the subscription dialog, and the
    // open draft belongs to the reader. A draft that opens or closes keeps the list, so a later reload of page 1 commits
    // the route with the draft instead of closing it.
    url.searchParams.delete("conversation");
    url.searchParams.delete("mailingList");
    url.searchParams.delete("draft");
    // New message's dialog and a Command link (its parameters as `clearCommand` of @k2b/cloud/contracts names them;
    // that module carries Zod, which stays out of this island) only start something over the list
    for (const name of [...MAIL_COMPOSE_PARAMETERS, "command", "commandInput", "commandReturn"]) url.searchParams.delete(name);
    return JSON.stringify({ list: `${url.pathname}${url.search}`, listMode });
  };
  const sameRouteList = (left: string, right: string) => left === right || routeListKey(left) === routeListKey(right);
  /** The list a source shows, whatever conversation or message is open in it. */
  const shownList = (source: string) => {
    const { href, listMode } = decodeRouteSource(source);
    const url = mailRouteUrl(href);
    url.searchParams.delete("message");
    return routeListKey(encodeRouteSource(`${url.pathname}${url.search}`, listMode));
  };
  // A windowed list keeps its place per visit of a list in the history, as a pane's `scrollKey` did: another list or
  // mailbox, opened anew, starts at its top, while a reload, Back and Forward come back to the place. Opening and
  // closing a conversation or a message stays in the list's visit, so its place stays too.
  const LIST_ENTRY = "mailListEntry";
  const listEntryOf = (state: unknown) =>
    typeof state === "object" && state !== null && LIST_ENTRY in state && typeof state[LIST_ENTRY] === "string"
      ? state[LIST_ENTRY]
      : undefined;
  /** Visits made in this page and not yet shown: their list starts at its top. */
  const newVisits = new Set<string>();
  const newListEntry = () => {
    const entry = [...crypto.getRandomValues(new Uint32Array(2))].map((part) => part.toString(36)).join("");
    newVisits.add(entry);
    return entry;
  };
  /** The shown history entry's visit; an entry without one (the first page, another owner's push) gets one now. */
  const shownListEntry = () => {
    const state: unknown = window.history.state;
    const known = listEntryOf(state);
    if (known) return known;
    const entry = newListEntry();
    window.history.replaceState({ ...(typeof state === "object" && state !== null ? state : {}), [LIST_ENTRY]: entry }, "");
    return entry;
  };
  /** A visit of a list: the list (`shownList`) and the history entry's visit id. */
  type ListVisit = { list: string; entry: string };
  const listOf = (href: string) => shownList(encodeRouteSource(href, data.listMode));
  /**
   * The visit the shown history entry names. The list's place pairs with it only once that list's rows are shown
   * (`listRestoreKey`): until then the rows on screen keep the visit they came with.
   */
  const [visit, setVisit] = createSignal<ListVisit>({
    list: shownList(encodeRouteSource(props.requestPath, props.data.listMode)),
    entry: typeof window === "undefined" ? "" : shownListEntry(),
  });
  /**
   * The history state of a push to `href`: the shown visit while the list stays (a conversation opens or closes, the
   * list is chosen again), the visit a closing search started from, else a new one.
   */
  const pushListEntry = (href: string) => {
    const list = listOf(href);
    const entry = list === visit().list ? visit().entry : (searchEntry(href) ?? newListEntry());
    setVisit({ list, entry });
    return { [LIST_ENTRY]: entry };
  };
  /** The history state of a replace with `href`: the shown visit, or the one a closing search started from. */
  const replaceListEntry = (href: string) => {
    const entry = searchEntry(href) ?? visit().entry;
    setVisit({ list: listOf(href), entry });
    const state: unknown = window.history.state;
    return { ...(typeof state === "object" && state !== null ? state : {}), [LIST_ENTRY]: entry };
  };
  /** A push that did not happen leaves the list in the shown entry's visit. */
  const keepShownListEntry = () => setVisit({ list: shownList(routeSource()), entry: shownListEntry() });
  const initialRouteSource = encodeRouteSource(props.requestPath, props.data.listMode);
  const [routeSource, setRouteSource] = createSignal(initialRouteSource);
  const routeKey = createMemo(() => routeListKey(routeSource()));
  let committedRouteSource = initialRouteSource;
  /**
   * Another list without a selection loads only its list view, which also brings the mailbox, access and saved views,
   * and keeps the folders, counts, identities and tags shown (`MailWorkspaceFrame`): live updates refresh them exactly as
   * while the person stays in one list. The whole snapshot loads while live
   * updates are not caught up, when the page started without a live cursor (changes before the subscription would not
   * reach it), for a change of the list mode, and for a target that opens a conversation or message.
   */
  const keepsMailboxFrame = (target: { href: string; listMode: MailboxPageData["listMode"] }): boolean => {
    if (!liveCaughtUp || liveUnavailable() || props.data.initialLiveCursor === null) return false;
    const committed = decodeRouteSource(committedRouteSource);
    const url = mailRouteUrl(target.href);
    return (
      target.listMode === committed.listMode &&
      !url.searchParams.has("conversation") &&
      !url.searchParams.has("message") &&
      mailListScope(target.href) !== mailListScope(committed.href)
    );
  };
  let workspaceTransition: WorkspaceTransition | null = null;
  /**
   * Counts selection changes and navigations: a reload or a page 1 requested for an earlier generation reports itself as
   * stale and keeps the selection shown now.
   */
  let routeGeneration = 0;
  let conversationDetailRequest: AbortController | null = null;
  /** The conversation whose detail is loading, and whether a live change touched it meanwhile. */
  let openingConversation: { id: string; changed: boolean } | null = null;
  /** A conversation opening in the shown list shows the same pending state as a view that loads. */
  const [conversationOpening, setConversationOpening] = createSignal(false);
  /** Page 1 reloads because an open row was older than its detail; auto mark-read waits until every such reload ends. */
  const [rowRefreshes, setRowRefreshes] = createSignal(0);
  const cancelConversationDetail = () => {
    conversationDetailRequest?.abort();
    finishConversationDetail();
  };
  const finishConversationDetail = () => {
    conversationDetailRequest = null;
    openingConversation = null;
    setConversationOpening(false);
  };
  const touches = (conversationIds: readonly (string | null)[] | null, conversationId: string) =>
    conversationIds === null || conversationIds.some((id) => id === null || id === conversationId);

  type ConversationActivityResult = { conversationId: string; items: MailActivityEvent[] };
  const activityQuery = query.create<string | null, ConversationActivityResult>({
    source: selectedConversationId,
    initial: props.data.selectedConversationId
      ? {
          source: props.data.selectedConversationId,
          data: { conversationId: props.data.selectedConversationId, items: props.data.activity },
        }
      : undefined,
    enabled: () => selectedConversationId() !== null,
    load: async (conversationId, { abortSignal }) => {
      if (!conversationId) throw new Error(t().selectConversationActivity);
      const response = await apiClient.mailboxes[":mailboxId"].activity.$get(
        {
          param: { mailboxId },
          query: { conversationId, limit: "30" },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().refreshActivityFailed));
      const page = await response.json();
      return { conversationId, items: page.items };
    },
  });
  const conversationActivity = () => {
    const current = activityQuery.data();
    return current?.conversationId === data.selectedConversationId && !activityQuery.error() ? current.items : data.activity;
  };

  const workspaceQuery = query.createInfinite<string, WorkspaceRouteResult, string>({
    source: routeSource,
    // Later reloads and page loads still use the newest source, so page 1 carries the open conversation.
    isSameSource: sameRouteList,
    initial: { source: initialRouteSource, pages: [{ source: initialRouteSource, snapshot: props.data, generation: 0 }] },
    loadPage: async (source, { cursor, abortSignal, cause }) => {
      const target = decodeRouteSource(source);
      const url = new URL(target.href, window.location.origin);
      if (cursor === undefined) {
        const generation = routeGeneration;
        // A reload that also covers an invalidation, such as a live event, loads the whole snapshot.
        if (cause.type === "source" && cause.invalidations.length === 0 && keepsMailboxFrame(target)) {
          const list = await fetchWorkspaceList(url.toString(), abortSignal, target.listMode);
          if (!list) throw new Error(t().loadViewFailed);
          const shown = unwrap(data);
          // The frame shown when the list arrives: a live refresh queued meanwhile reloads the snapshot after it. Folders
          // and counts depend on the access scope, so a scope that changed meanwhile loads the whole snapshot.
          if (list.access.scope === shown.access.scope)
            return { source, snapshot: composeMailListSnapshot(pickMailWorkspaceFrame(shown), list), generation };
        }
        const snapshot = await fetchWorkspaceRoute(url.toString(), abortSignal, target.listMode);
        if (!snapshot) throw new Error(t().loadViewFailed);
        return { source, snapshot, generation };
      }
      url.searchParams.set("cursor", cursor);
      const list = await fetchWorkspaceList(url.toString(), abortSignal, target.listMode);
      if (!list) throw new Error(t().loadViewFailed);
      assertCursorProgress(cursor, pageNextCursor(list), "mailbox");
      return { source, list };
    },
    getNextCursor: (page) => pageNextCursor(pageList(page)),
    // A live event or a refresh loads page 1 again (and the page after it, where page 1 now ends elsewhere), not every
    // page the list scrolled through; a conversation now on those pages leaves the later ones. A bridge that does not
    // reach the first later page leaves a gap between them: those pages go, and the list loads on from the bridge.
    keepPages: (fresh, held) => {
      const shown = new Set(fresh.flatMap((page) => pageList(page).listItems.map(mailListRowKey)));
      const next = held.find((page) => pageList(page).listItems.length > 0);
      if (fresh.length > 1 && next && !pageList(next).listItems.some((item) => shown.has(mailListRowKey(item)))) return null;
      return held.map((page) =>
        "list" in page
          ? {
              ...page,
              kept: true as const,
              list: { ...page.list, listItems: page.list.listItems.filter((item) => !shown.has(mailListRowKey(item))) },
            }
          : page,
      );
    },
  });
  routeLoading = () =>
    props.switching() || workspaceQuery.loading() || workspaceQuery.refreshing() || workspaceQuery.loadingMore() || conversationOpening();

  const preserveCurrentDetail = (next: MailboxPageData): MailboxPageData =>
    next.selectedConversationId && next.selectedConversationId === data.selectedConversationId
      ? {
          ...next,
          ...preserveUnavailableMailDetail(data, next),
        }
      : next;

  const replaceWorkspaceRoute = (
    href: string,
    listMode: MailboxPageData["listMode"] = data.listMode,
  ): Promise<"applied" | "failed" | "stale"> => {
    const target = resolveMailWorkspaceUrl(href, mailboxId, window.location.origin);
    if (!target) return Promise.resolve("failed");
    const source = encodeRouteSource(`${target.pathname}${target.search}`, listMode);
    const pending = workspaceTransition;
    if (pending) pending.resolve("stale");
    workspaceTransition = null;
    if (source === routeSource()) {
      const generation = routeGeneration;
      return workspaceQuery.invalidate().then(
        () => (generation === routeGeneration ? "applied" : "stale"),
        () => (generation === routeGeneration ? "failed" : "stale"),
      );
    }
    cancelConversationDetail();
    const generation = ++routeGeneration;
    const previous = routeSource();
    if (!pending && sameRouteList(source, previous)) {
      // Another selection in the same list: the list keeps its pages, and reloading them asks for the new selection.
      setRouteSource(source);
      return workspaceQuery.invalidate().then(
        () => (generation === routeGeneration ? "applied" : "stale"),
        () => {
          if (generation !== routeGeneration) return "stale";
          setRouteSource(committedRouteSource);
          return "failed";
        },
      );
    }
    return new Promise((resolve) => {
      workspaceTransition = { source, resolve };
      setRouteSource(source);
      // The query keeps its pages for a source of the same list, so the transition asks for its own load.
      if (sameRouteList(source, previous)) void workspaceQuery.invalidate().catch(() => undefined);
    });
  };

  // Applies a loaded page set when the pages or the shown list change; another selection of the same list does not
  // reapply the pages, because page 1 may still carry the selection it was loaded with.
  createEffect(
    on([workspaceQuery.pages, routeKey], ([pages, key]) => {
      const first = pages[0];
      if (!first || !("snapshot" in first) || routeListKey(first.source) !== key) return;
      const source = routeSource();
      const target = decodeRouteSource(source);
      // Page 1 was loaded for another conversation of this list: its list, folders and counts are current, its
      // selection is not. Keep the open one, unless the shown list itself is still on its way.
      const otherSelection = first.source !== source || first.generation !== routeGeneration;
      if (otherSelection && routeListKey(committedRouteSource) !== key) return;
      const scopeChanged = mailListScope(requestPath()) !== mailListScope(target.href);
      // The person's changes to rows of kept pages stay until those rows come on a fresh page: a kept page never confirms
      // them (stdlib keepPages).
      const keep = new Set(pages.flatMap((page) => ("kept" in page && page.kept ? page.list.listItems.flatMap(mailListPendingKeys) : [])));
      let next = applyPendingListState(
        // The kept detail also brought the mailbox's tags, which are newer than this page 1's.
        otherSelection
          ? { ...first.snapshot, ...pickMailSelection(unwrap(data)), localTags: unwrap(data).localTags }
          : preserveCurrentDetail(first.snapshot),
        { keep },
      );
      for (const page of pages.slice(1)) {
        const reconciled = applyPendingListState(pageList(page), { keep, held: "kept" in page && page.kept === true });
        if (next.scheduledMode && next.scheduledPage && reconciled.scheduledPage) {
          const items = new Map(next.scheduledPage.items.map((item) => [item.id, item]));
          for (const item of reconciled.scheduledPage.items) items.set(item.id, item);
          next = {
            ...next,
            scheduledPage: { ...reconciled.scheduledPage, items: [...items.values()] },
            scheduledError: reconciled.scheduledError,
          };
          continue;
        }
        if (next.draftsMode && next.draftsPage && reconciled.draftsPage) {
          const items = new Map(next.draftsPage.items.map((item) => [item.id, item]));
          for (const item of reconciled.draftsPage.items) items.set(item.id, item);
          next = {
            ...next,
            draftsPage: { ...reconciled.draftsPage, items: [...items.values()] },
            draftsError: reconciled.draftsError,
          };
          continue;
        }
        const merged = mergeMailCursorPage({
          currentItems: next.listItems,
          currentNextCursor: next.nextListCursor,
          pageItems: reconciled.listItems,
          pageNextCursor: reconciled.nextListCursor,
        });
        if (!merged.ok) continue;
        next = {
          ...next,
          listItems: merged.items,
          nextListCursor: merged.nextCursor,
          listError: reconciled.listError,
          // The last page names the done conversations the whole list leaves out.
          hiddenDone: reconciled.hiddenDone,
        };
      }
      batch(() => {
        // Only the page 1 of the requested selection commits its route; an older one keeps the route shown.
        if (!otherSelection) {
          committedRouteSource = source;
          setRequestPath(target.href);
        }
        const rawItems = new Map(pages.flatMap((page) => pageList(page).listItems.map((item) => [mailListRowKey(item), item] as const)));
        setSnapshotItems([...rawItems.values()]);
        setData(reconcile(next));
        const releases = [...releasesOnNextSnapshot];
        releasesOnNextSnapshot.clear();
        for (const release of releases) release();
        setConversationSelection((current) =>
          scopeChanged
            ? emptyMailConversationSelection()
            : pruneMailConversationSelection(
                current,
                new Set(untrack(selectableRows).flatMap((item) => (item.conversationId ? [item.conversationId] : []))),
              ),
        );
        if (scopeChanged) setSelectionMode(false);
      });
      // A transition ends only with the page 1 requested for it; an older one with the same href must not end it.
      if (!otherSelection && workspaceTransition?.source === first.source) {
        workspaceTransition.resolve("applied");
        workspaceTransition = null;
      }
    }),
  );

  createEffect(() => {
    const error = workspaceQuery.error();
    if (!error || routeLoading() || workspaceTransition?.source !== routeSource()) return;
    const transition = workspaceTransition;
    workspaceTransition = null;
    if (routeSource() !== committedRouteSource) setRouteSource(committedRouteSource);
    transition.resolve("failed");
  });

  // A later head or link navigation wins over pending search text.
  const listText = createMemo(() => mailConversationListMessages.resolve([locale()]).t);
  // Events is marked new until the person has opened it once. The first visit only stores that, so the mark stays where
  // it is until the next page load and the tabs never move under the pointer.
  const eventsDiscovered = Boolean(props.initialPreferences.eventsDiscovered);
  let eventsVisitStored = eventsDiscovered;
  const searchControls = createMailboxSearch({
    mailboxId,
    get requestUrl() {
      return requestPath();
    },
    get query() {
      return data.query;
    },
    get search() {
      return data.search;
    },
    get savedViews() {
      return data.savedViews;
    },
    get activeSavedViewId() {
      return data.savedViewId;
    },
    get folders() {
      return data.folders;
    },
    get localTags() {
      return data.localTags;
    },
    get canWrite() {
      return canWrite();
    },
    get enabled() {
      return !data.scheduledMode && !data.draftsMode && !data.eventsMode && !selectionMode();
    },
    onOpenHref: (href, replace) => openWorkspaceHref(href, replace),
    onNavigationStart: props.onNavigationStart,
  });
  const navigationStart = (href: string) => {
    // An explicit link to the current view is still newer than a mailbox switch; background reads bypass this helper.
    if (resolveMailWorkspaceUrl(href, mailboxId, window.location.origin)) props.onNavigationStart();
  };
  const navigateWorkspace = async (nav: LinkNavigateEvent) => {
    navigationStart(nav.href);
    searchControls?.cancelPending();
    // A later navigation wins over a conversation still opening, also when it reloads the shown view.
    cancelConversationDetail();
    captureSearchStart(nav.href);
    const entry = pushListEntry(nav.href);
    const result = await replaceWorkspaceRoute(nav.href);
    if (result === "applied") {
      const snapshot = searchScrollSnapshot(nav.href);
      const source = routeSource();
      nav.push(undefined, { scroll: "preserve", scrollSnapshot: snapshot?.scroll, state: entry });
      void restoreSearchScroll(snapshot, source);
    } else {
      keepShownListEntry();
      if (result === "failed") toast.error(t().openViewFailed);
    }
  };

  /** Returns to the list at `href`; the row that was open takes the focus. The list stays beside the reader, so it is where the person left it. */
  const closeConversationAt = async (href: string, push: (options: EnhancedNavigateOptions) => void) => {
    navigationStart(href);
    const previousRow =
      data.listMode === "messages" && data.selectedMessageId ? `message:${data.selectedMessageId}` : data.selectedConversationId;
    const entry = pushListEntry(href);
    const result = inCurrentList(href) ? closeConversationInList(href) : await replaceWorkspaceRoute(href);
    if (result === "applied") {
      push({ scroll: "preserve", state: entry });
      if (previousRow) focusConversation(previousRow, "row", true);
    } else {
      keepShownListEntry();
      if (result === "failed") toast.error(t().closeConversationFailed);
    }
  };
  const closeConversation = (nav: LinkNavigateEvent) => closeConversationAt(nav.href, (options) => nav.push(undefined, options));

  const transitionWorkspaceHref = async (href: string, replace = false): Promise<MailWorkspaceRefreshResult> => {
    navigationStart(href);
    cancelConversationDetail();
    captureSearchStart(href);
    const entry = replace ? replaceListEntry(href) : pushListEntry(href);
    const result = await replaceWorkspaceRoute(href);
    if (result === "applied") {
      if (data.selectedConversationId) setConversationOpenIntent((intent) => intent + 1);
      const snapshot = searchScrollSnapshot(href);
      const source = routeSource();
      navigate(href, { replace, scroll: "preserve", scrollSnapshot: snapshot?.scroll, state: entry });
      void restoreSearchScroll(snapshot, source);
    } else keepShownListEntry();
    return result;
  };

  const openWorkspaceHref = async (href: string, replace = false) => {
    const result = await transitionWorkspaceHref(href, replace);
    if (result === "failed") toast.error(t().openViewFailed);
  };

  const loadMoreConversations = async (href: string): Promise<boolean> => {
    if (routeLoading()) return false;
    if (!resolveMailWorkspaceUrl(href, mailboxId, window.location.origin)) return false;
    await workspaceQuery.loadMore();
    const error = workspaceQuery.error();
    if (error) toast.error(error.message);
    return !error;
  };
  /**
   * The shown list's name for a windowed list's place: its mailbox, the list its pages came from (not the one being
   * asked for, so a list keeps its place while the next one loads) and the visit of it in the history (`visit`).
   */
  let shownVisit = untrack(visit);
  const listRestoreKey = createMemo(() => {
    const list = shownList(workspaceQuery.pages()[0]?.source ?? routeSource());
    const wanted = visit();
    // the visit takes over once its list's rows are shown, so the rows on screen never take a place that is not theirs
    if (wanted.list === list) shownVisit = wanted;
    return `mail-list:${mailboxId}:${list}:${shownVisit.entry}`;
  });
  // Only a page that failed to load is the list's error: a failed refresh or view keeps its own message.
  const [pageError, setPageError] = createSignal<Error | null>(null);
  let skippedPage = false;
  const loadListPage = async () => {
    // another view or an opening conversation comes first; the page loads once it is done
    if (routeLoading()) {
      skippedPage = true;
      return;
    }
    skippedPage = false;
    setPageError(null);
    const source = routeSource();
    await workspaceQuery.loadMore();
    if (routeSource() === source) setPageError(workspaceQuery.error());
  };
  createEffect(
    on(
      routeLoading,
      (loading) => {
        if (!loading && skippedPage) void loadListPage();
      },
      { defer: true },
    ),
  );
  // another list starts without the last one's failed page, and without a page it skipped; a new visit of a list starts
  // at its top (one from the history comes back to its place)
  createEffect(
    on(
      listRestoreKey,
      () => {
        skippedPage = false;
        setPageError(null);
        if (!dom.windowed || !newVisits.delete(shownVisit.entry)) return;
        // in the next frame, before it paints: the list puts its offset back after its rows change (a microtask), and
        // a new name without a place keeps that offset
        const frame = requestAnimationFrame(() => {
          focusFrames.delete(frame);
          const scroller = dom.listScroller();
          if (scroller) scroller.scrollTop = 0;
        });
        focusFrames.add(frame);
      },
      { defer: true },
    ),
  );
  /** A windowed list loads the next page near its end, and shows a failed page at its end with its retry. */
  const listPaging: VirtualPaging = {
    hasMore: workspaceQuery.hasMore,
    loadingMore: workspaceQuery.loadingMore,
    error: pageError,
    loadMore: loadListPage,
  };

  const persistPreferences = (patch: Partial<MailWorkspacePreferences>) => {
    pendingPreferences = { ...pendingPreferences, ...patch };
    if (preferenceTimer) clearTimeout(preferenceTimer);
    preferenceTimer = setTimeout(() => {
      updateMailWorkspacePreferences(pendingPreferences);
      pendingPreferences = {};
    }, 120);
  };

  createEffect(() => {
    if (!data.eventsMode || eventsVisitStored) return;
    eventsVisitStored = true;
    persistPreferences({ eventsDiscovered: true });
  });

  const updateListMode = (listMode: MailboxPageData["listMode"]) => {
    if (listMode === data.listMode) return;
    props.onNavigationStart();
    const previousListMode = data.listMode;
    updateMailWorkspacePreferences({ listMode });
    setConversationSelection(emptyMailConversationSelection());
    setSelectionMode(false);
    void (async () => {
      const href = buildMailListHref(mailRouteUrl(requestPath()));
      const result = await replaceWorkspaceRoute(href, listMode);
      if (result === "applied") {
        navigate(href, { replace: true, scroll: "preserve" });
        return;
      }
      updateMailWorkspacePreferences({ listMode: previousListMode });
      if (result === "failed") toast.error(t().changeListViewFailed);
    })();
  };

  createEffect(() => {
    const conversationId = selectedConversationId();
    if (!conversationId) {
      setPresence({ participants: [] });
      setPresenceState("loading");
      return;
    }
    setPresenceState("loading");
    const peerId = crypto.randomUUID();
    const session = createMailPresenceSession({
      heartbeat: async (signal) => {
        const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].presence.$put(
          {
            param: { mailboxId, conversationId },
            json: {
              peerId,
              mode: "viewing",
            },
          },
          { init: { signal } },
        );
        return response.ok ? response.json() : null;
      },
      leave: async () => {
        await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].presence.$delete(
          {
            param: { mailboxId, conversationId },
            json: { peerId },
          },
          { init: { keepalive: true } },
        );
      },
      onSnapshot: (snapshot) => {
        setPresence(snapshot);
        setPresenceState("live");
      },
      onFailure: () => setPresenceState("unavailable"),
    });
    retryPresence = () => void session.heartbeat();
    const heartbeat = () => {
      if (document.visibilityState === "visible") void session.heartbeat();
    };
    heartbeat();
    const timer = window.setInterval(heartbeat, 10_000);
    const onVisibility = heartbeat;
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      session.dispose();
      retryPresence = () => {};
      setPresence({ participants: [] });
    });
  });

  // A live refresh waits while a settings or management dialog is open; what the dialog changed refreshes the view
  // when it closes.
  const refreshWaiters: Array<() => void> = [];
  createEffect(() => {
    if (!workspaceRefreshBlocked()) for (const resume of refreshWaiters.splice(0)) resume();
  });
  const whenRefreshAllowed = (): Promise<void> =>
    workspaceRefreshBlocked() ? new Promise((resume) => refreshWaiters.push(resume)) : Promise.resolve();

  /**
   * Refreshes the view, and the open conversation's activity when a change may touch it; `null` stands for any
   * change. Only the view decides whether the refresh worked: the activity shows its own error, and the server's
   * activity stays in place.
   */
  const refreshLiveData = async (conversationIds: readonly (string | null)[] | null): Promise<void> => {
    // A detail that is loading may have been read before this change; it reloads once it is shown.
    if (openingConversation && touches(conversationIds, openingConversation.id)) openingConversation.changed = true;
    await whenRefreshAllowed();
    const selected = selectedConversationId();
    const activity = selected !== null && touches(conversationIds, selected);
    if (activity) void activityQuery.invalidate().catch(() => undefined);
    await workspaceQuery.invalidate();
  };

  const openSettings = async (initialTab?: string) => {
    if (disposed || settingsOpening()) return;
    setSettingsOpening(true);
    try {
      // Settings, management and details dialogs load their code on first open, behind the pending state.
      const settings = await importOnDemand(() => import("./_components/MailboxSettingsDialog"));
      if (!settings || disposed) return;
      const result = await settings.openMailboxSettingsDialog({
        mailboxId: data.mailbox.id,
        currentUserEmail: props.currentUserEmail,
        contactDirectory: props.contactDirectory,
        initialTab,
      });
      if (disposed) return;
      if (result.deleted) return documentNavigate("/app/mail");
      if (!result.workspaceChanged) return;
      const refreshResult = await replaceWorkspaceRoute(requestPath());
      if (refreshResult === "failed") toast.error(t().settingsRefreshFailed);
    } finally {
      if (!disposed) setSettingsOpening(false);
    }
  };

  /** Loads the details and the dialog code first, so the dialog opens complete instead of growing as they arrive. */
  const openDetails = async () => {
    if (disposed || detailsOpening()) return;
    setDetailsOpening(true);
    let details: Awaited<ReturnType<typeof loadDetails>>;
    let dialog: typeof import("./_components/MailboxDetailsDialog") | undefined;
    try {
      [details, dialog] = await Promise.all([loadDetails(), importOnDemand(() => import("./_components/MailboxDetailsDialog"))]);
    } catch (error) {
      retryToast(error instanceof Error ? error.message : String(error), {
        title: t().mailboxDetailsFailed,
        retryLabel: t().tryAgain,
        retry: openDetails,
      });
      return;
    } finally {
      if (!disposed) setDetailsOpening(false);
    }
    if (!dialog || disposed) return;
    const result = await dialog.openMailboxDetailsDialog({
      mailbox: data.mailbox,
      identities: data.identities,
      folderCount: data.folders.length,
      details,
      dateConfig: props.dateConfig,
    });
    if (result === "manage-access" && !disposed) await openSettings("access");
  };
  const loadDetails = async () => {
    const response = await apiClient.mailboxes[":mailboxId"].details.$get({ param: { mailboxId: data.mailbox.id } });
    if (!response.ok) throw new Error(await readApiError(response, t().mailboxDetailsFailed));
    return response.json();
  };

  const [composeStarting, setComposeStarting] = createSignal(false);
  /** A minimized draft window lies over the bottom of the list; the list then scrolls its last row above it. */
  const [windowsDocked, setWindowsDocked] = createSignal(false);
  let composeRequest: AbortController | null = null;
  // A seed whose materialization has no answer yet: the next Compose retries it, so a lost answer creates no second draft.
  let pendingComposeSeed: MailDraftSeed | null = null;
  let composeProgress: ToastHandle | null = null;
  const endComposeStart = () => {
    composeRequest = null;
    composeProgress?.dismiss();
    composeProgress = null;
    setComposeStarting(false);
  };
  /**
   * Compose from this mailbox: a new message opens as a floating window over the mailbox. The draft is created before
   * anyone types (seed and materialize, as Reply does), with the compose page's sender rule. Without a selectable
   * sender, `fallback` opens the compose page, which explains why. A trigger without its own pending spot (the phone
   * menu, the command) asks for the progress toast.
   */
  const startCompose = async (options: { fallback: () => void; progressToast: boolean }) => {
    if (disposed || composeStarting()) return;
    const mailboxId = data.mailbox.id;
    const identity = selectComposeSenderIdentity(data.identities, readMailSenderPreference(localStorage, mailboxId), true);
    if (!identity) return options.fallback();
    setComposeStarting(true);
    preloadMailComposer();
    const request = new AbortController();
    composeRequest = request;
    if (options.progressToast)
      composeProgress = toast(t().preparingMessage, { progress: "indeterminate", duration: 0, iconClass: "ti ti-pencil" });
    // The window returns the focus to what started it, such as New message.
    const trigger =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    let draft: MailDraft;
    try {
      let seed = pendingComposeSeed?.mailboxId === mailboxId ? pendingComposeSeed : null;
      if (!seed) {
        const response = await apiClient.mailboxes[":mailboxId"]["draft-seeds"].$post(
          { param: { mailboxId }, json: mailComposeDraftSeedInput(identity.id) },
          { init: { signal: request.signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().draftCreateFailed));
        const created: MailDraftSeed = await response.json();
        seed = created;
        pendingComposeSeed = created;
      }
      const materialized = await apiClient.mailboxes[":mailboxId"]["draft-seeds"].materialize.$post(
        { param: { mailboxId }, json: { idempotencyKey: seed.id, origin: seed.origin, draft: seed.content } },
        { init: { signal: request.signal } },
      );
      if (!materialized.ok) throw new Error(await readApiError(materialized, t().draftCreateFailed));
      draft = await materialized.json();
      pendingComposeSeed = null;
    } catch (error) {
      if (disposed || request.signal.aborted) return;
      endComposeStart();
      void prompts.error(error instanceof Error ? error.message : t().draftCreateFailed, { title: t().startMessageFailed });
      return;
    }
    // Another mailbox took the workspace meanwhile: the empty draft goes again instead of opening there.
    const stale = () => disposed || data.mailbox.id !== mailboxId;
    if (stale()) {
      endComposeStart();
      if (!disposed && draft.creationOutcome === "created")
        void apiClient.mailboxes[":mailboxId"].drafts[":draftId"].discard
          .$post({ param: { mailboxId, draftId: draft.id }, json: { expectedRevision: draft.revision } })
          .catch(() => undefined);
      return;
    }
    writeMailSenderPreference(localStorage, mailboxId, identity.id);
    endComposeStart();
    // A window over the mailbox: the list and an open conversation stay where they are.
    openDraftWindow(draft.id, { mailboxId, initialDraft: draft, fresh: draft.creationOutcome === "created", returnFocus: trigger });
  };
  onMount(() => {
    // A page restored from the back-forward cache shows Compose ready again.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) endComposeStart();
    };
    window.addEventListener("pageshow", restored);
    onCleanup(() => window.removeEventListener("pageshow", restored));
    // The composer is outside the first script; it loads once the mailbox stands and is idle, so New message and Reply
    // open with it without competing with the boot.
    if (canWrite()) onCleanup(preloadMailComposerWhenIdle());
  });
  onCleanup(() => {
    composeRequest?.abort();
    composeProgress?.dismiss();
  });

  const openHealth = async () => {
    if (disposed || managementOpening()) return;
    setManagementOpening("health");
    try {
      const health = await importOnDemand(() => import("./_components/MailboxHealthDialog"));
      if (!health || disposed) return;
      const result = await health.openMailboxHealthDialog({ mailboxId: data.mailbox.id, dateConfig: props.dateConfig });
      if (disposed) return;
      if (!result.workspaceChanged) return;
      const refreshResult = await replaceWorkspaceRoute(requestPath());
      if (refreshResult === "failed") toast.error(t().healthRefreshFailed);
    } finally {
      if (!disposed) setManagementOpening(null);
    }
  };

  const openSharedLinks = async () => {
    if (disposed || managementOpening()) return;
    setManagementOpening("links");
    try {
      const links = await importOnDemand(() => import("./_components/MailAttachmentLinksDialog"));
      if (!links || disposed) return;
      await links.openMailAttachmentLinksDialog({ mailboxId: data.mailbox.id, dateConfig: props.dateConfig });
    } finally {
      if (!disposed) setManagementOpening(null);
    }
  };

  const openRemoteContent = async () => {
    if (disposed || managementOpening()) return;
    setManagementOpening("remote-content");
    try {
      const rules = await importOnDemand(() => import("./_components/MailRemoteContentRulesDialog"));
      if (!rules || disposed) return;
      await rules.openMailRemoteContentRulesDialog(data.mailbox.id);
    } finally {
      if (!disposed) setManagementOpening(null);
    }
  };

  const openSubscriptions = async (initialListKey: string | null = null) => {
    if (disposed || managementOpening()) return;
    setManagementOpening("subscriptions");
    try {
      const subscriptions = await importOnDemand(() => import("./_components/MailSubscriptionDialog"));
      if (!subscriptions || disposed) return;
      await subscriptions.openMailSubscriptionDialog({
        mailboxId: data.mailbox.id,
        canWrite: canWrite(),
        initialListKey,
        liveCursor: data.initialLiveCursor,
      });
    } finally {
      if (!disposed) setManagementOpening(null);
      if (!initialListKey || disposed) return;
      const current = new URL(window.location.href);
      const currentListKey = current.searchParams.get("mailingList")?.trim().toLowerCase().slice(0, 4096) || null;
      if (currentListKey !== initialListKey) return;
      dropRouteParameters(["mailingList"]);
    }
  };
  /** A dialog the URL opened is closed: its parameters leave the URL, and later reloads of this list do not bring them back. */
  const dropRouteParameters = (names: readonly string[]) => {
    const current = new URL(window.location.href);
    for (const name of names) current.searchParams.delete(name);
    window.history.replaceState(window.history.state, "", `${current.pathname}${current.search}${current.hash}`);
    const path = `${current.pathname}${current.search}`;
    const source = encodeRouteSource(path, data.listMode);
    if (!workspaceTransition && sameRouteList(source, committedRouteSource)) {
      committedRouteSource = source;
      setRouteSource(source);
    }
    setRequestPath(path);
  };
  /** New message's dialog (UI v2) is closed: the mailbox stays as it is, without the dialog's parameters. */
  const closeCompose = () => dropRouteParameters(MAIL_COMPOSE_PARAMETERS);

  let openedMailingListKey: string | null = null;
  createEffect(() => {
    const key = mailRouteUrl(requestPath()).searchParams.get("mailingList")?.trim().toLowerCase().slice(0, 4096) || null;
    if (!key) {
      openedMailingListKey = null;
      return;
    }
    if (key === openedMailingListKey || managementOpening()) return;
    openedMailingListKey = key;
    void openSubscriptions(key);
  });

  onMount(() => {
    setRequestPath(`${window.location.pathname}${window.location.search}`);
    const subscription = liveConnection("/api/mail/live").subscribe(
      "mailbox",
      { mailbox: mailboxId },
      {
        cursor: props.data.initialLiveCursor,
        parse: (data) => parseMailLiveEvent(data),
        apply: (events) => refreshLiveData(events.map((event) => event.data.conversationId)),
        resync: () => refreshLiveData(null),
        caughtUp: (caughtUp) => {
          liveCaughtUp = caughtUp;
        },
        revoked: () => void documentNavigate("/app/mail", { replace: true }),
        // A reload lets the route policy send an ended session to sign-in. A failure that survives it must not
        // reload in a loop.
        unavailable: () => {
          if (!reloadOnce(`mail:live:${mailboxId}`)) setLiveUnavailable(true);
        },
      },
    );
    const stopPopState = listenPopState(({ url, deferScrollRestore }) => {
      // The shared history owner keeps the destination snapshot until this navigation commits its list DOM.
      const completeScrollRestore = deferScrollRestore();
      if (!isMailWorkspaceUrl(url, mailboxId, window.location.origin)) {
        props.onOpenMailboxHistory(url, completeScrollRestore);
        return;
      }
      const href = `${url.pathname}${url.search}`;
      // Every traversal is a newer intent, even when returning to the still-shown mailbox during a pending switch.
      // The phone navigation sheet completes its transient Back before invoking the selected link.
      props.onNavigationStart();
      // the list comes back to the place of the entry's visit
      setVisit({ list: listOf(href), entry: shownListEntry() });
      void (async () => {
        if (inCurrentList(href)) {
          // Back and Forward between selections of the shown list open and close them like the list and the reader do.
          const conversationId = url.searchParams.get("conversation");
          const row = data.listItems.find((item) => item.selectionKind === "conversation" && item.conversationId === conversationId);
          const result = conversationId
            ? await openConversationInList(href, conversationId, row?.sourceFolderId ?? data.folderId, row?.subject ?? "")
            : closeConversationInList(href);
          if (!disposed && result === "applied") completeScrollRestore();
          if (!disposed && result === "failed") {
            navigate(requestPath(), { replace: true, scroll: "preserve", viewTransition: false });
            toast.error(t().restoreViewFailed);
          }
          return;
        }
        captureSearchStart(href);
        const result = await replaceWorkspaceRoute(href);
        if (!disposed && result === "applied") {
          const snapshot = searchScrollSnapshot(href);
          const source = routeSource();
          if (snapshot) restoreScroll(snapshot.scroll);
          await restoreSearchScroll(snapshot, source);
          completeScrollRestore();
        }
        if (!disposed && result === "failed") {
          navigate(requestPath(), { replace: true, scroll: "preserve", viewTransition: false });
          toast.error(t().restoreViewFailed);
        }
      })();
    });
    onCleanup(() => {
      subscription.close();
      stopPopState();
    });
  });

  onCleanup(() => {
    disposed = true;
    ++routeGeneration;
    if (preferenceTimer) clearTimeout(preferenceTimer);
    if (Object.keys(pendingPreferences).length > 0) updateMailWorkspacePreferences(pendingPreferences);
    actionQueue.flush();
    conversationDetailRequest?.abort();
    workspaceTransition?.resolve("stale");
    workspaceTransition = null;
    for (const frame of focusFrames) cancelAnimationFrame(frame);
    focusFrames.clear();
    for (const timer of leaveTimers) clearTimeout(timer);
    for (const notice of undoNotices) notice.dismiss();
    setRemovals([]);
    releasesOnNextSnapshot.clear();
    actionUiController.abort();
  });

  const hasSelection = createMemo(() => Boolean(data.selectedConversationId || data.selectedMessageId));
  // F8: the list's share in this mailbox, from the server so the first frame has it.
  const [listShare, setListShare] = createSignal<number | null>(data.workspacePreference.listShare);
  /** The share while the handle moves, in percent; the saved share takes over when the move ends. */
  const [dragPercent, setDragPercent] = createSignal<number | null>(null);
  createEffect(
    on(
      () => data.workspacePreference,
      (preference) => {
        if (dragPercent() === null) setListShare(preference.listShare);
      },
      { defer: true },
    ),
  );
  const listPercent = () => dragPercent() ?? mailListPercent(listShare());
  /**
   * Saves the share for this person and mailbox; `null` returns to the default. Key presses in a row save once, the
   * last share wins, and a pending save still leaves when the mailbox closes. A failed save keeps it until reload.
   */
  let pendingShare: { share: number | null } | null = null;
  let shareTimer: ReturnType<typeof setTimeout> | undefined;
  const sendListShare = async () => {
    clearTimeout(shareTimer);
    const pending = pendingShare;
    pendingShare = null;
    if (!pending) return;
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["workspace-preference"].$patch({
        param: { mailboxId },
        json: { listShare: pending.share },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().listWidthSaveFailed));
    } catch {
      if (!disposed) toast.error(t().listWidthSaveFailed);
    }
  };
  const saveListShare = (share: number | null) => {
    setDragPercent(null);
    setListShare(share);
    pendingShare = { share };
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => void sendListShare(), 250);
  };
  onCleanup(() => void sendListShare());
  /** Full screen moves the list and the details aside while a draft is open in the reader. */
  const draftFullscreenActive = () => draftOpen() && draftFullscreen() && hasSelection();
  /**
   * `?draft=` without a conversation names a draft window: an old compose link, a draft from Drafts, a shared link. The
   * window opens over the mailbox and the URL drops the draft again; the tab remembers its open windows by itself.
   */
  const openDraftWindowFromRoute = (path: string) => {
    const url = new URL(path, "http://mail.invalid");
    const draftId = url.searchParams.get("draft");
    if (!draftId || url.searchParams.has("conversation") || url.searchParams.has("message")) return;
    openDraftWindow(draftId, { mailboxId: data.mailbox.id });
    setDraftParam(null);
  };
  onMount(() => openDraftWindowFromRoute(requestPath()));
  createEffect(on(requestPath, openDraftWindowFromRoute, { defer: true }));
  const toggleDraftFullscreen = () => {
    const next = !draftFullscreen();
    setDraftFullscreen(next);
    updateMailWorkspacePreferences({ draftFullscreen: next });
  };
  const changeReplyPosition = (next: MailReplyPosition) => {
    setReplyPosition(next);
    updateMailWorkspacePreferences({ replyPosition: next });
  };
  /**
   * The open draft belongs in the URL, so reload, Back, and a shared link open it again. It replaces the entry: a
   * draft is a state of the conversation, not a place of its own.
   */
  const setDraftParam = (draftId: string | null, options: { history?: boolean } = {}) => {
    setDraftOpen(draftId !== null);
    // Another conversation took the reader: its route is already on its way and carries no draft. The entry of the
    // conversation that held the draft keeps its `?draft=`, so Back opens the draft again.
    if (options.history === false) return;
    const current = new URL(window.location.href);
    if ((current.searchParams.get("draft") ?? null) === draftId) return;
    if (draftId) current.searchParams.set("draft", draftId);
    else current.searchParams.delete("draft");
    window.history.replaceState(window.history.state, "", `${current.pathname}${current.search}${current.hash}`);
    const path = `${current.pathname}${current.search}`;
    const source = encodeRouteSource(path, data.listMode);
    if (!workspaceTransition && sameRouteList(source, committedRouteSource)) {
      committedRouteSource = source;
      setRouteSource(source);
    }
    setRequestPath(path);
  };
  /** A conversation stands beside the list; without one the list takes the full width. A new message is a window. */
  const readerOpen = () => hasSelection();
  /** Full screen of a draft moves the list aside; otherwise it always stands beside the reader. */
  const listOpen = () => !draftFullscreenActive();
  // Who is responsible only matters where more than one person can be assigned.
  const sharedMailbox = () =>
    data.assignableUsers.length > 1 || (data.dropAssignees?.people.length ?? 0) > 1 || (data.dropAssignees?.more ?? false);
  const assigneeNames = (userIds: readonly string[]) =>
    userIds.map((userId) => data.assignableUsers.find((user) => user.id === userId)?.displayName ?? listText().unknownPerson);
  const rowAssignees = (userIds: readonly string[]) => mailRowAssignees(userIds, data.assignableUsers, listText().unknownPerson);
  const selectedListItem = createMemo(() =>
    selectableRows().find((item) =>
      item.selectionKind === "message" ? item.id === data.selectedMessageId : item.conversationId === data.selectedConversationId,
    ),
  );
  const selectedUnread = createMemo(
    () => selectedListItem()?.unread ?? data.detailMessages.some((message) => !message.flags.includes("\\Seen")),
  );
  const selectedFlagged = createMemo(
    () => selectedListItem()?.flagged ?? data.detailMessages.some((message) => message.flags.includes("\\Flagged")),
  );
  const selectedInJunk = createMemo(
    () =>
      spamActionForConversation({
        viewFolderId: data.folderId,
        activeFolderIds:
          selectedListItem()?.activeFolderIds ?? data.detailMessages.flatMap((message) => (message.folderId ? [message.folderId] : [])),
        folders: data.folders,
      }) === "not_spam",
  );
  const selectedConversationRevision = createMemo(() => selectedListItem()?.revision ?? data.collaborationState?.revision ?? null);

  createEffect(() => {
    if (canWrite() || (!selectionMode() && conversationSelection().ids.size === 0)) return;
    setConversationSelection(emptyMailConversationSelection());
    setSelectionMode(false);
  });

  /** Shows a read or flag change on the rows an action target stands for, until the list confirms it. */
  const setTargetListState = (target: MailBulkTarget, patch: Pick<MailListOptimisticPatch, "unread" | "flagged">) => {
    const messageIds = target.messageIds ? new Set(target.messageIds) : null;
    for (const key of target.messageIds?.map(mailListMessagePendingKey) ?? [target.conversationId]) rememberPendingListState(key, patch);
    setData("listItems", (items) =>
      items.map((item) =>
        item.conversationId === target.conversationId && (!messageIds || (item.selectionKind === "message" && messageIds.has(item.id)))
          ? { ...item, ...patch }
          : item,
      ),
    );
  };

  const setConversationListState = (conversationId: string, patch: MailListOptimisticPatch) => {
    setData("listItems", (items) => items.map((item) => (item.conversationId === conversationId ? { ...item, ...patch } : item)));
  };

  const applyCollaborationState = (next: ConversationCollaboration) => {
    const patch: MailListOptimisticPatch = {
      assigneeUserIds: next.assignees.map((assignee) => assignee.id),
      workStatus: next.workStatus,
      snoozedUntil: next.snoozedUntil,
      revision: next.revision,
    };
    rememberPendingListState(next.conversationId, patch);
    setConversationListState(next.conversationId, patch);
    if (data.selectedConversationId === next.conversationId) {
      setData("collaborationState", next);
      setData("conversationLocalTags", (current) =>
        current?.conversationId === next.conversationId ? { ...current, conversationRevision: next.revision } : current,
      );
    }
  };

  const applyConversationTags = (next: ConversationLocalTags) => {
    const patch: MailListOptimisticPatch = {
      localTags: next.tags,
      revision: next.conversationRevision,
    };
    rememberPendingListState(next.conversationId, patch);
    setConversationListState(next.conversationId, patch);
    if (data.selectedConversationId === next.conversationId) {
      setData("conversationLocalTags", next);
      setData("collaborationState", (current) =>
        current?.conversationId === next.conversationId ? { ...current, revision: next.conversationRevision } : current,
      );
    }
  };

  /** `reveal` scrolls the row into view; a list that returns to its remembered place keeps it. */
  const focusConversation = (rowKey: string | null, target: "reader" | "row", reveal = true) => {
    if (disposed) return;
    // a windowed list has no element for a row outside its window: it brings the row in and focuses it
    if (target === "row" && rowKey && dom.windowed) {
      dom.windowed.reveal(rowKey);
      return;
    }
    const element = target === "reader" ? dom.readerHeading() : rowKey ? (dom.row?.(rowKey) ?? null) : dom.listHeading();
    element?.focus({ preventScroll: true });
    if (target === "row" && reveal) element?.scrollIntoView({ block: "nearest" });
  };

  /**
   * Whether `href` keeps the list that is shown and changes only the open conversation: conversation list mode, no
   * Scheduled or Drafts list, no message selection on either side, and no other view on its way.
   */
  const inCurrentList = (href: string): boolean => {
    if (workspaceTransition || data.listMode !== "conversations" || data.scheduledMode || data.draftsMode) return false;
    const target = resolveMailWorkspaceUrl(href, mailboxId, window.location.origin);
    if (!target || target.searchParams.has("message") || mailRouteUrl(requestPath()).searchParams.has("message")) return false;
    const source = encodeRouteSource(`${target.pathname}${target.search}`, data.listMode);
    return sameRouteList(source, committedRouteSource) && sameRouteList(source, routeSource());
  };

  /** Shows `href`'s selection without touching the list: its pages, rows, folders and counts stay as they are. */
  const commitSelectionInList = (href: string, selection: Partial<MailboxPageData>) => {
    const target = resolveMailWorkspaceUrl(href, mailboxId, window.location.origin);
    if (!target) return;
    const path = `${target.pathname}${target.search}`;
    const source = encodeRouteSource(path, data.listMode);
    routeGeneration++;
    batch(() => {
      setData(selection);
      committedRouteSource = source;
      setRouteSource(source);
      setRequestPath(path);
    });
  };

  /**
   * Opens a conversation of the shown list by loading only its detail. `folderId` attributes each message to a
   * folder the way the snapshot does: the row's own folder, else the list's. The latest request wins; a list change
   * cancels it. "missing" means the conversation is gone or no longer visible.
   */
  const loadConversationInList = async (
    href: string,
    conversationId: string,
    folderId: string | null,
    subject: string,
  ): Promise<"applied" | "failed" | "stale" | "missing"> => {
    cancelConversationDetail();
    const request = new AbortController();
    conversationDetailRequest = request;
    const opening = { id: conversationId, changed: false };
    openingConversation = opening;
    setConversationOpening(true);
    let detail: MailConversationDetailData;
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["workspace-detail"][":conversationId"].$get(
        { param: { mailboxId, conversationId }, query: folderId ? { folder: folderId } : {} },
        { init: { signal: request.signal } },
      );
      if (conversationDetailRequest !== request || disposed) return "stale";
      if (!response.ok) {
        finishConversationDetail();
        return response.status === 404 ? "missing" : "failed";
      }
      detail = await response.json();
    } catch {
      if (conversationDetailRequest !== request || disposed) return "stale";
      finishConversationDetail();
      return "failed";
    }
    if (conversationDetailRequest !== request || disposed) return "stale";
    finishConversationDetail();
    if (!inCurrentList(href)) return "stale";
    const { conversationId: _, localTags, selectedSubject, ...incoming } = detail;
    const selection = data.selectedConversationId === conversationId ? preserveUnavailableMailDetail(data, incoming) : incoming;
    const row = data.listItems.find((item) => item.selectionKind === "conversation" && item.conversationId === conversationId);
    // The row is the view's own state of the conversation and decides read, flag and the actions' revision. When the
    // detail shows it is older, page 1 reloads it as a whole, and auto mark-read waits for that row.
    // A folder list states read and flag for its own folder only; other lists leave out their excluded folders.
    const folderList = data.search.expression === null && !data.savedViewId ? data.folderId : null;
    const listedFolderIds = (folderId: string | null) =>
      folderList ? folderId === folderList : folderId === null || !excludedListingFolderIds().has(folderId);
    // A search, also a saved view's, states unread for the folders it is limited to, as the server does.
    const searchExpression = data.search.expression ?? data.savedViews.find((view) => view.id === data.savedViewId)?.filter.expression;
    const searchFolderIds = searchExpression ? guaranteedMailSearchFolderIds(searchExpression) : null;
    const rowOlder = mailRowOlderThanDetail(row, selection, listedFolderIds, searchFolderIds ? new Set(searchFolderIds) : null);
    commitSelectionInList(href, {
      ...selection,
      selectedConversationId: conversationId,
      selectedMessageId: null,
      localTags,
      // The snapshot's rule: the latest message's subject, else the list row's.
      selectedSubject: selectedSubject || subject,
    });
    // Page 1 now asks for this conversation, so reloading it brings the change the detail may have missed.
    if (opening.changed || rowOlder) {
      setRowRefreshes((count) => count + 1);
      void workspaceQuery
        .invalidate()
        .catch((error: unknown) => {
          // A navigation that replaced the list cancels this reload; that is not a failure.
          if (error instanceof Error && error.name === "AbortError") return;
          // A short title and the explanation as the message, the same notice its Retry shows when it fails again.
          reportRefreshFailure(new Error(t().refreshMailboxFailed), t().mailboxNotRefreshed);
        })
        .finally(() => setRowRefreshes((count) => count - 1));
    }
    return "applied";
  };

  const openConversationInList = async (
    href: string,
    conversationId: string,
    folderId: string | null,
    subject: string,
  ): Promise<"applied" | "failed" | "stale"> => {
    const result = await loadConversationInList(href, conversationId, folderId, subject);
    // A fresh load of this URL shows the list without the conversation; reloading the view does the same.
    return result === "missing" ? await replaceWorkspaceRoute(href) : result;
  };

  const closeConversationInList = (href: string): "applied" => {
    cancelConversationDetail();
    commitSelectionInList(href, emptyMailSelection());
    return "applied";
  };

  const applyConversationRoute = async (
    href: string,
    item: MailListItem,
    activation: "keyboard" | "pointer",
  ): Promise<"applied" | "failed" | "stale"> => {
    if (!item.conversationId) return "failed";
    const result = inCurrentList(href)
      ? await openConversationInList(href, item.conversationId, item.sourceFolderId ?? data.folderId, item.subject)
      : await replaceWorkspaceRoute(href);
    if (result === "applied" && activation === "keyboard") focusConversation(item.conversationId, "reader");
    return result;
  };

  const navigateConversation = async (href: string, item: MailListItem, activation: "keyboard" | "pointer") => {
    navigationStart(href);
    const entry = pushListEntry(href);
    const result = item.conversationId ? await applyConversationRoute(href, item, activation) : await replaceWorkspaceRoute(href);
    if (result === "applied") {
      setConversationOpenIntent((intent) => intent + 1);
      navigate(href, { scroll: "preserve", viewTransition: false, state: entry });
    } else {
      keepShownListEntry();
      if (result === "failed") toast.error(t().openConversationFailed);
    }
  };

  const requireWorkspaceReconcile = () => requireMailWorkspaceRefresh(() => replaceWorkspaceRoute(requestPath()), t().refreshMailboxFailed);

  const reconcileWorkspaceForActions = async (): Promise<boolean> => {
    let fresh = false;
    const refreshError = await captureMailWorkspaceRefreshError(() =>
      requireMailWorkspaceRefresh(async () => {
        const result = await replaceWorkspaceRoute(requestPath());
        fresh = result === "applied";
        return result;
      }, t().refreshMailboxFailed),
    );
    if (refreshError) toast.error(refreshError.message);
    return fresh;
  };
  const reconcileWorkspace = async (): Promise<void> => {
    await reconcileWorkspaceForActions();
  };
  /** The list's pull to refresh marks a failure in place, so it also receives the rejection; the toast stays. */
  const refreshList = () =>
    reportMailWorkspaceRefresh(requireWorkspaceReconcile, (message) => toast.error(message, { title: t().refreshMailboxFailedTitle }));

  /**
   * The change was saved, only this view is stale: say so, and let Try again reload what the workspace shows now. It
   * repeats neither the change nor its navigation, so a late click cannot pull the user away from where they are.
   */
  const retryToast = createRetryToasts();
  const reportRefreshFailure = (error: Error, title: string): void => {
    if (disposed) return;
    retryToast(error.message, {
      title,
      retryLabel: t().tryAgain,
      retry: async () => {
        // A navigation in flight loads the workspace anew; reloading the route it leaves would cancel it.
        if (workspaceTransition) return;
        const next = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
        if (next) reportRefreshFailure(next, title);
      },
    });
  };

  const applySavedConversationSummary = async (conversationId: string, summary: NonNullable<MailboxPageData["conversationSummary"]>) => {
    if (disposed) return;
    rememberPendingListState(conversationId, { revision: summary.conversationRevision });
    setData("listItems", (items) =>
      items.map((item) =>
        item.conversationId === conversationId ? { ...item, revision: Math.max(item.revision, summary.conversationRevision) } : item,
      ),
    );
    if (data.selectedConversationId === conversationId) {
      setData("conversationSummary", (current) => reconcileConversationSummary(current, summary));
      setData("collaborationState", (current) =>
        current?.conversationId === conversationId
          ? { ...current, revision: Math.max(current.revision, summary.conversationRevision) }
          : current,
      );
      setData("conversationLocalTags", (current) =>
        current?.conversationId === conversationId
          ? { ...current, conversationRevision: Math.max(current.conversationRevision, summary.conversationRevision) }
          : current,
      );
    }
    await requireWorkspaceReconcile();
  };

  const orderedConversationIds = () => selectableRows().flatMap((item) => (item.conversationId ? [item.conversationId] : []));

  const toggleConversationSelection = (item: MailListItem, range: boolean) => {
    if (!canWrite() || !item.conversationId) return;
    setSelectionMode(true);
    setConversationSelection((selection) =>
      toggleMailConversationSelection({
        selection,
        conversationId: item.conversationId!,
        orderedConversationIds: orderedConversationIds(),
        range,
      }),
    );
    // The checkboxes always show: clearing the last one ends the selection and brings the tabs back.
    if (conversationSelection().ids.size === 0) setSelectionMode(false);
  };

  /** The tab row's checkbox: selects the shown conversations up to the limit, or clears a selection. */
  const toggleAllConversations = () => {
    if (!canWrite()) return;
    if (conversationSelection().ids.size > 0) {
      clearConversationSelection(false);
      return;
    }
    const selection = selectAllMailConversations(orderedConversationIds());
    if (selection.ids.size === 0) return;
    setSelectionMode(true);
    setConversationSelection(selection);
  };

  const clearConversationSelection = (restoreRowFocus = true) => {
    const anchor = conversationSelection().anchorId;
    setConversationSelection(emptyMailConversationSelection());
    setSelectionMode(false);
    if (restoreRowFocus && anchor) focusConversation(anchor, "row");
  };

  const exitHeadSelection = () => {
    clearConversationSelection(false);
    searchControls.releaseHeight();
    queueMicrotask(() => {
      if (!disposed) dom.selectionTrigger()?.focus({ preventScroll: true });
    });
  };

  onMount(() => {
    // Escape closes the open conversation, as × does; the list then takes the full width. An open menu, dialog, hint,
    // or field takes it first.
    const leaveReader = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || selectionMode() || !hasSelection()) return;
      if (
        (event.target instanceof Element &&
          event.target.closest(
            '[role="dialog"],[role="menu"],[role="listbox"],input,textarea,select,[contenteditable]:not([contenteditable="false"])',
          )) ||
        document.querySelector("dialog[open], [aria-modal='true']")
      )
        return;
      try {
        // A shown popup takes Escape first.
        if (document.querySelector(":popover-open")) return;
      } catch {
        // Older engines have no popover selector; the other guards still apply.
      }
      // Phones go back with the reader's own back step.
      if (!dom.sideBySide()) return;
      event.preventDefault();
      const href = buildMailListHref(mailRouteUrl(requestPath()));
      void closeConversationAt(href, (options) => navigate(href, options));
    };
    document.addEventListener("keydown", leaveReader);
    onCleanup(() => {
      document.removeEventListener("keydown", leaveReader);
    });
  });
  onMount(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !selectionMode() || event.isComposing) return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          '[role="dialog"],[role="menu"],[role="listbox"],input:not([type="checkbox"]),textarea,[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      event.preventDefault();
      exitHeadSelection();
    };
    document.addEventListener("keydown", keydown);
    onCleanup(() => document.removeEventListener("keydown", keydown));
  });
  createEffect(() => {
    if (!selectionMode() && !searchControls.opened()) searchControls.releaseHeight();
  });
  const actionTargetForItem = (item: MailListItem, actionId: MailActionId): MailBulkTarget | null =>
    mailActionTargetForItem({ item, actionId, viewFolderId: data.folderId, folders: data.folders, noSubject: t().noSubject });

  const actionTargets = (actionId: MailActionId): MailBulkTarget[] => {
    const selectedIds = selectedConversationIds();
    if (selectedIds.size > 0)
      return selectableRows().flatMap((item) => {
        if (!item.conversationId || !selectedIds.has(item.conversationId)) return [];
        const target = actionTargetForItem(item, actionId);
        return target ? [target] : [];
      });
    if (!data.selectedConversationId) return [];
    // The open row, which in a message list is one message of its conversation.
    const item = selectedListItem();
    const target = item ? actionTargetForItem(item, actionId) : null;
    if (target) return [target];
    // The open conversation or message is not in the loaded list: act on what the reader shows.
    const messageId = data.listMode === "messages" ? data.selectedMessageId : null;
    const detailMessages = messageId ? data.detailMessages.filter((message) => message.id === messageId) : data.detailMessages;
    const detailFolderIds = ["mark_read", "mark_unread", "flag", "unflag"].includes(actionId)
      ? [
          ...new Set(
            detailMessages
              .filter((message) => actionId !== "mark_read" || !message.flags.includes("\\Seen"))
              .map((message) => message.folderId),
          ),
        ]
      : mailMoveSourceFolderIds({
          actionId,
          viewFolderId: data.folderId,
          activeFolderIds: detailMessages.flatMap((message) => (message.folderId ? [message.folderId] : [])),
          folders: data.folders,
        });
    return [
      {
        conversationId: data.selectedConversationId,
        label: data.selectedSubject || t().noSubject,
        sourceFolderIds: detailFolderIds.filter((folderId): folderId is string => Boolean(folderId)),
        ...(messageId ? { messageIds: [messageId] } : {}),
      },
    ];
  };

  const chooseDestinationFolder = async () => {
    // The picker shows localized standard folder names; a search also finds the server's names.
    const paths = mailFolderPaths(data.folders, folderName());
    const serverPaths = mailFolderPaths(data.folders);
    const folders = data.folders
      .filter((folder) => folder.selectable && folder.discoveryState === "active")
      .map((folder) => ({ ...folder, path: paths.get(folder.id) ?? folder.name, serverPath: serverPaths.get(folder.id) ?? folder.name }));
    const selected = await openSpotlightSearch<{ folderId: string }>({
      title: t().moveToFolder,
      icon: "ti ti-folder-symlink",
      placeholder: t().searchFolders,
      noResultsText: t().noFolder,
      resolve: ({ query }) => {
        const needle = query.trim().toLocaleLowerCase();
        return folders
          .filter(
            (folder) =>
              !needle || folder.path.toLocaleLowerCase().includes(needle) || folder.serverPath.toLocaleLowerCase().includes(needle),
          )
          .map((folder) => ({
            label: folder.path,
            desc: folder.serverPath !== folder.path ? folder.serverPath : folder.role === "folder" ? t().providerFolder : folder.role,
            icon: "ti ti-folder",
            value: { folderId: folder.id },
          }));
      },
    });
    return selected?.value?.folderId ?? null;
  };

  type ConversationTarget = { conversationId: string; revision: number; subject: string; participantSummary: string };
  const chooseConversationTarget = async (excludedConversationId: string): Promise<ConversationTarget | null> => {
    const loadedTargets = () =>
      selectableRows()
        .filter((item) => item.conversationId && item.conversationId !== excludedConversationId)
        .map((item) => ({
          conversationId: item.conversationId!,
          revision: item.revision,
          subject: item.subject,
          participantSummary: item.participantSummary,
        }));
    const selected = await openSpotlightSearch<ConversationTarget>({
      title: t().chooseConversation,
      icon: "ti ti-messages",
      placeholder: t().searchConversation,
      minQueryLength: 0,
      emptyText: t().chooseRecentConversation,
      noResultsText: t().noOtherConversation,
      resolve: async ({ query, abortSignal }) => {
        const trimmed = query.trim();
        const targets = trimmed
          ? await (async () => {
              const response = await apiClient.mailboxes[":mailboxId"].search.$post(
                {
                  param: { mailboxId },
                  json: {
                    expression: { type: "text", field: "any", query: trimmed, match: "words" },
                    sort: "newest",
                    limit: 40,
                  },
                },
                { init: { signal: abortSignal } },
              );
              if (!response.ok) throw new Error(await readApiError(response, t().searchConversationsFailed));
              const page = await response.json();
              const seen = new Set<string>();
              return page.items.flatMap((item) => {
                const conversationId = item.conversationId;
                if (!conversationId || conversationId === excludedConversationId || seen.has(conversationId)) return [];
                seen.add(conversationId);
                return [{ conversationId, revision: item.revision, subject: item.subject, participantSummary: item.participantSummary }];
              });
            })()
          : loadedTargets().slice(0, 40);
        return targets.map((target) => ({
          value: target,
          label: target.subject || t().noSubject,
          desc: target.participantSummary || t().unknownSender,
          icon: "ti ti-message",
        }));
      },
    });
    return selected?.value ?? null;
  };

  const conversationHref = (conversationId: string): string => {
    const current = new URL(buildMailListHref(mailRouteUrl(requestPath())), window.location.origin);
    current.searchParams.set("conversation", conversationId);
    return `${current.pathname}${current.search}`;
  };

  const mergeConversationMutation = mutation.create<
    { refreshError: Error | null } | undefined,
    { conversationId: string; revision: number; subject: string }
  >({
    mutation: async (source, { abortSignal }) => {
      const generation = routeGeneration;
      const { conversationId: sourceConversationId, revision: sourceRevision } = source;
      const target = await chooseConversationTarget(sourceConversationId);
      if (!target || abortSignal.aborted || disposed) return;
      const confirmed = await prompts.confirm(
        t().mergeQuestion({ source: source.subject || t().thisConversation, target: target.subject || t().selectedConversation }),
        {
          title: t().mergeTitle,
          icon: "ti ti-git-merge",
          confirmText: t().merge,
        },
      );
      if (!confirmed || abortSignal.aborted || disposed) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].merge.$post(
        {
          param: { mailboxId, conversationId: target.conversationId },
          json: {
            sourceConversationId,
            expectedTargetRevision: target.revision,
            expectedSourceRevision: sourceRevision,
            reason: "Merged from the Mail workspace",
            confirm: true,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().mergeFailed));
      if (abortSignal.aborted || disposed) return;
      // The write succeeded, but its follow-up selection must not override a newer navigation.
      if (generation !== routeGeneration) return { refreshError: null };
      const refreshError = await captureMailWorkspaceRefreshError(() =>
        requireMailWorkspaceRefresh(() => transitionWorkspaceHref(conversationHref(target.conversationId), true), t().mergedOpenFailed),
      );
      if (abortSignal.aborted || disposed) return;
      return { refreshError };
    },
    onSuccess: (result) => {
      if (!result) return;
      toast.success(t().merged);
      if (result.refreshError) reportRefreshFailure(result.refreshError, t().mergedRefreshFailed);
    },
    onError: (error) =>
      prompts.error(error.message, {
        title: t().conversationUnchanged,
      }),
  });
  const mergeConversation = async (source: { conversationId: string; revision: number; subject: string }) => {
    if (!canWrite() || structurePending() || disposed) return;
    await mergeConversationMutation.mutate(source);
  };

  const mergeSelectedConversation = () => {
    const conversationId = data.selectedConversationId;
    const revision = selectedConversationRevision();
    if (!conversationId || !revision) return;
    return mergeConversation({ conversationId, revision, subject: data.selectedSubject });
  };

  const reassignMessageMutation = mutation.create<
    { refreshError: Error | null } | undefined,
    { messageId: string; sourceConversationId: string; sourceRevision: number }
  >({
    mutation: async ({ messageId, sourceConversationId, sourceRevision }, { abortSignal }) => {
      if ((selectedListItem()?.messageCount ?? data.detailMessages.length) <= 1) {
        await prompts.error(t().onlyMessage, {
          title: t().messageCannotMove,
        });
        return;
      }
      const target = await chooseConversationTarget(sourceConversationId);
      if (!target || abortSignal.aborted || disposed) return;
      const confirmed = await prompts.confirm(t().moveMessageQuestion({ target: target.subject || t().selectedConversation }), {
        title: t().moveMessageTitle,
        icon: "ti ti-message-forward",
        confirmText: t().moveMessage,
      });
      if (!confirmed || abortSignal.aborted || disposed) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].messages[":messageId"].reassign.$post(
        {
          param: { mailboxId, conversationId: sourceConversationId, messageId },
          json: {
            targetConversationId: target.conversationId,
            expectedSourceRevision: sourceRevision,
            expectedTargetRevision: target.revision,
            reason: "Moved from the Mail workspace",
            confirm: true,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().moveMessageFailed));
      if (abortSignal.aborted || disposed) return;
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      if (abortSignal.aborted || disposed) return;
      return { refreshError };
    },
    onSuccess: (result) => {
      if (!result) return;
      toast.success(t().messageMoved);
      if (result.refreshError) reportRefreshFailure(result.refreshError, t().messageMovedRefreshFailed);
    },
    onError: (error) => prompts.error(error.message, { title: t().messageNotMoved }),
  });
  const reassignMessage = async (messageId: string) => {
    const sourceConversationId = data.selectedConversationId;
    const sourceRevision = selectedConversationRevision();
    if (!canWrite() || structurePending() || !sourceConversationId || !sourceRevision) return;
    await reassignMessageMutation.mutate({ messageId, sourceConversationId, sourceRevision });
  };

  const splitMessageMutation = mutation.create<
    { refreshError: Error | null } | undefined,
    { messageId: string; conversationId: string; revision: number }
  >({
    mutation: async ({ messageId, conversationId, revision }, { abortSignal }) => {
      const generation = routeGeneration;
      const confirmed = await prompts.confirm(t().splitQuestion, {
        title: t().splitTitle,
        icon: "ti ti-arrows-split-2",
        confirmText: t().createConversation,
      });
      if (!confirmed || abortSignal.aborted || disposed) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].split.$post(
        {
          param: { mailboxId, conversationId },
          json: {
            messageIds: [messageId],
            expectedRevision: revision,
            reason: "Split from the Mail workspace",
            confirm: true,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().splitFailed));
      const result = await response.json();
      if (abortSignal.aborted || disposed) return;
      if (generation !== routeGeneration) return { refreshError: null };
      const refreshError = await captureMailWorkspaceRefreshError(() =>
        requireMailWorkspaceRefresh(() => transitionWorkspaceHref(conversationHref(result.created.id), true), t().splitOpenFailed),
      );
      if (abortSignal.aborted || disposed) return;
      return { refreshError };
    },
    onSuccess: (result) => {
      if (!result) return;
      toast.success(t().splitCreated);
      if (result.refreshError) reportRefreshFailure(result.refreshError, t().splitRefreshFailed);
    },
    onError: (error) => prompts.error(error.message, { title: t().conversationUnchanged }),
  });
  const splitMessage = async (messageId: string) => {
    const conversationId = data.selectedConversationId;
    const revision = selectedConversationRevision();
    if (
      !canWrite() ||
      structurePending() ||
      !conversationId ||
      !revision ||
      (selectedListItem()?.messageCount ?? data.detailMessages.length) <= 1
    )
      return;
    await splitMessageMutation.mutate({ messageId, conversationId, revision });
  };

  // Keeping is conversation state in Cloud, not a provider change: save it, then reload the canonical view.
  const keepMutation = mutation.create<
    { refreshError: Error | null } | undefined,
    { conversationId: string; keep: boolean },
    { keep: boolean }
  >({
    onBefore: ({ keep }) => ({ keep }),
    mutation: async ({ conversationId, keep }, { abortSignal }) => {
      let reason: string | undefined;
      if (!keep) {
        // Only a Cloud administrator gets here; the reason goes into the log with the change.
        const confirmed = await prompts.form({
          title: conversationText().stopKeepingTitle,
          icon: "ti ti-lock-open",
          confirmText: conversationText().stopKeeping,
          variant: "danger",
          fields: {
            consequence: { type: "info", content: () => <p class="k2b-prompt-copy">{conversationText().stopKeepingConsequence}</p> },
            reason: {
              type: "text",
              multiline: true,
              label: conversationText().stopKeepingReason,
              description: conversationText().stopKeepingReasonDescription,
              maxLength: 500,
            },
          },
        });
        if (!confirmed || abortSignal.aborted || disposed) return;
        reason = confirmed.reason?.trim() || undefined;
      }
      const route = apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].keep;
      const request = { param: { mailboxId, conversationId } };
      const response = keep
        ? await route.$put(request, { init: { signal: abortSignal } })
        : await route.$delete({ ...request, json: reason ? { reason } : {} }, { init: { signal: abortSignal } });
      if (!response.ok) {
        throw new Error(await readApiError(response, keep ? conversationText().keepFailed : conversationText().stopKeepingFailed));
      }
      if (abortSignal.aborted || disposed) return;
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      return { refreshError };
    },
    onSuccess: (result, context) => {
      if (!result) return;
      toast.success(context?.keep === false ? conversationText().stopKeepingDone : conversationText().keepSaved);
      if (result.refreshError) reportRefreshFailure(result.refreshError, t().mailboxNotRefreshed);
    },
    onError: (error, context) =>
      prompts.error(error.message, {
        title: context?.keep === false ? conversationText().stopKeepingFailed : conversationText().keepFailed,
      }),
  });
  const setConversationKept = async (keep: boolean) => {
    const conversationId = data.selectedConversationId;
    if (!conversationId || disposed || structurePending() || (keep ? !canWrite() : !data.keep?.canLift)) return;
    await keepMutation.mutate({ conversationId, keep });
  };

  // A queued action runs later. Follow its commands so a change the mail server did not make still
  // reaches the user who was told it was queued.
  const actionOutcomes = createMailActionOutcomes();
  // The longest wait between two outcome requests, and the longest one request may take, so a stalled
  // response cannot keep following past its lifetime.
  const outcomePollMaxMs = 30_000;
  let outcomePollTimer: ReturnType<typeof setTimeout> | null = null;
  let outcomePollAttempt = 0;
  const failureReason = (code: string): string => {
    switch (code) {
      case "REMOTE_MESSAGE_MISSING":
      case "REMOTE_MESSAGE_STALE":
      case "UIDVALIDITY_CHANGED":
        return t().failureMessageGone;
      case "REMOTE_STATE_CHANGED":
        return t().failureMessageChanged;
      case "PROVIDER_RIGHTS_CHANGED":
      case "ACCESS_REVOKED":
        return t().failureNotAllowed;
      case "DESTINATION_UNAVAILABLE":
      case "FOLDER_UNAVAILABLE":
        return t().failureFolderUnavailable;
      case "CONVERSATION_KEPT":
      case "FOLDER_HAS_KEPT_CONVERSATIONS":
        return t().failureKept;
      case "KEPT_COPY_ONLY":
        return t().failureKeptCopyOnly;
      case "cancelled":
        return t().failureCancelled;
      case "needs_attention":
        return t().failureUnclear;
      default:
        return t().failureNotApplied;
    }
  };
  const showActionFailures = (report: MailActionFailureReport) => {
    const [first] = report.failures;
    if (!first || disposed) return;
    // An unclear outcome must be checked, not repeated. The others repeat only in the folders where
    // they failed, whatever view is open by now.
    const retryTargets = report.failures.flatMap(({ code, ...target }) =>
      code === "needs_attention" || target.sourceFolderIds.length === 0 ? [] : [target],
    );
    const more = report.failures.length - 1;
    toast.error(`${first.label}: ${failureReason(first.code)}${more > 0 ? ` (${t().moreNotApplied({ count: more })})` : ""}`, {
      title:
        report.conversationCount === 1
          ? t().changeNotApplied
          : t().changesNotApplied({ failed: report.failures.length, total: report.conversationCount }),
      action:
        retryTargets.length > 0
          ? {
              label: t().tryAgain,
              onClick: () =>
                void runAction(report.actionId, { targets: retryTargets, destinationFolderId: report.destinationFolderId ?? undefined }),
            }
          : null,
    });
  };
  const pollActionOutcomes = async () => {
    outcomePollTimer = null;
    const commandIds = actionOutcomes.pendingCommandIds();
    let outcomes: MailActionCommand[] | null = null;
    if (commandIds.length > 0) {
      try {
        const response = await apiClient.mailboxes[":mailboxId"].commands.outcomes.$post(
          { param: { mailboxId }, json: { commandIds } },
          { init: { signal: AbortSignal.timeout(outcomePollMaxMs) } },
        );
        if (response.ok) outcomes = await response.json();
      } catch {
        // The next poll asks again.
      }
    }
    // Applied after a failed request too, so following still ends after its lifetime.
    for (const report of actionOutcomes.apply(outcomes ? commandIds : [], outcomes ?? [])) showActionFailures(report);
    if (!disposed && actionOutcomes.hasPending()) scheduleActionOutcomePoll();
  };
  // Commands usually finish within seconds; one that waits for the mailbox is asked about less often.
  const scheduleActionOutcomePoll = (restart = false) => {
    if (restart) outcomePollAttempt = 0;
    if (outcomePollTimer && !restart) return;
    if (outcomePollTimer) clearTimeout(outcomePollTimer);
    outcomePollTimer = setTimeout(() => void pollActionOutcomes(), Math.min(1_000 * 2 ** outcomePollAttempt, outcomePollMaxMs));
    outcomePollAttempt += 1;
  };
  onCleanup(() => {
    if (outcomePollTimer) clearTimeout(outcomePollTimer);
  });

  const actionUiController = new AbortController();
  // A reload that a newer one replaces resolves before its snapshot arrives, and a row released on it would show again.
  // Actions that settle together share one reload, and those that settle during it share the next.
  let actionReconcile: Promise<boolean> | null = null;
  let nextActionReconcile: Promise<boolean> | null = null;
  let actionReconcileStarted = false;
  const reconcileAfterAction = (): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (!actionReconcile) {
      actionReconcile = Promise.resolve()
        .then(() => {
          actionReconcileStarted = true;
          return reconcileWorkspaceForActions();
        })
        .finally(() => {
          actionReconcile = null;
          actionReconcileStarted = false;
        });
      return actionReconcile;
    }
    if (!actionReconcileStarted) return actionReconcile;
    nextActionReconcile ??= actionReconcile.then(() => {
      nextActionReconcile = null;
      return reconcileAfterAction();
    });
    return nextActionReconcile;
  };
  const createActionHost = (invocationActionId: MailActionId): MailWorkspaceActionRunnerHost => {
    const owner = Symbol("mail-action");
    const savedRemovals = new Map<string, MailListRemoval>();
    const owns = (removal: MailListRemoval, target: MailBulkTarget) =>
      removalOwners.get(removal) === owner &&
      removal.conversationId === target.conversationId &&
      (!target.messageIds || target.messageIds.includes(removal.item.id));
    const release = (target: MailBulkTarget) => {
      if (disposed) return;
      setRemovals((current) => current.filter((removal) => !owns(removal, target)));
      for (const key of target.messageIds?.map(mailListMessagePendingKey) ?? [target.conversationId]) {
        const owners = pendingActionOwners.get(key);
        if (!owners) continue;
        for (const field of mailOptimisticFields(invocationActionId)) if (owners[field] === owner) delete owners[field];
        if (Object.keys(owners).length === 0) pendingActionOwners.delete(key);
      }
    };
    return {
      queue: actionQueue,
      releaseOnNextSnapshot: (target, wanted) => {
        if (disposed) return;
        releasesOnNextSnapshot.add(() => {
          if (wanted()) release(target);
        });
      },
      resolveTargets: actionTargets,
      chooseDestinationFolder,
      roleDestinationFolderId: (nextActionId) => mailRoleDestinationFolderId(nextActionId, data.folders),
      applyOptimistic: (nextActionId, targets, destinationFolderId) => {
        if (disposed) return;
        let projectedFocus: string | null | undefined;
        batch(() => {
          for (const target of targets) {
            for (const key of target.messageIds?.map(mailListMessagePendingKey) ?? [target.conversationId]) {
              const owners = pendingActionOwners.get(key) ?? {};
              for (const field of mailOptimisticFields(nextActionId)) owners[field] = owner;
              if (Object.keys(owners).length > 0) pendingActionOwners.set(key, owners);
            }
          }
          if (nextActionId === "mark_read" || nextActionId === "mark_unread") {
            for (const target of targets) setTargetListState(target, { unread: nextActionId === "mark_unread" });
            return;
          }
          if (nextActionId === "flag" || nextActionId === "unflag") {
            for (const target of targets) setTargetListState(target, { flagged: nextActionId === "flag" });
            return;
          }
          const rows = selectableRows();
          const scope = mailListScope(requestPath());
          const added = rows.flatMap((item, index): MailListRemoval[] => {
            const target = targets.find(
              (target) => target.conversationId === item.conversationId && (!target.messageIds || target.messageIds.includes(item.id)),
            );
            if (
              !target ||
              !mailRowLeavesListing({
                item,
                sourceFolderIds: target.sourceFolderIds,
                destinationFolderId,
                folders: data.folders,
                viewFolderId: data.folderId,
                activeView: data.activeView,
                hasSearch: !!data.query || data.search.expression !== null,
                hasSavedView: !!data.savedViewId,
                scheduledMode: data.scheduledMode,
              })
            )
              return [];
            const removal: MailListRemoval = {
              rowKey: mailListRowKey(item),
              conversationId: target.conversationId,
              scope,
              item: structuredClone(unwrap(item)),
              before: rows.slice(0, index).map(mailListRowKey),
              sourceFolderIds: target.sourceFolderIds,
              destinationFolderId,
              phase: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "hidden" : "leaving",
            };
            removalOwners.set(removal, owner);
            return [removal];
          });
          for (const removal of added) savedRemovals.set(`${removal.scope}:${removal.rowKey}`, removal);
          const keys = new Set(added.map((removal) => removal.rowKey));
          const focused = rows.find((item) => dom.holdsFocus(item));
          const open = rows.find((item) =>
            item.selectionKind === "message" ? item.id === data.selectedMessageId : item.conversationId === data.selectedConversationId,
          );
          const focusKey =
            focused && keys.has(mailListRowKey(focused))
              ? mailListRowKey(focused)
              : open && keys.has(mailListRowKey(open))
                ? mailListRowKey(open)
                : null;
          const nextFocus = focusKey
            ? findMailFocusAfterRemoval({ orderedRowKeys: rows.map(mailListRowKey), activeRowKey: focusKey, removedRowKeys: keys })
            : null;
          if (focusKey) projectedFocus = nextFocus;
          setRemovals((current) => [...current, ...added]);
          setConversationSelection((current) =>
            pruneMailConversationSelection(
              current,
              new Set(
                rows
                  .filter((item) => !keys.has(mailListRowKey(item)))
                  .flatMap((item) => (item.conversationId ? [item.conversationId] : [])),
              ),
            ),
          );
          if (conversationSelection().ids.size === 0) setSelectionMode(false);
          if (open && keys.has(mailListRowKey(open))) {
            setData({ selectedConversationId: null, selectedMessageId: null });
            void transitionWorkspaceHref(buildMailListHref(mailRouteUrl(requestPath())), true);
          }
          if (added.some((removal) => removal.phase === "leaving")) {
            const timer = setTimeout(() => {
              leaveTimers.delete(timer);
              if (disposed) return;
              setRemovals((current) =>
                current.map((removal) => {
                  if (removalOwners.get(removal) !== owner || removal.phase !== "leaving") return removal;
                  const next = { ...removal, phase: "hidden" as const };
                  removalOwners.set(next, owner);
                  return next;
                }),
              );
            }, MAIL_ROW_LEAVE_MS);
            leaveTimers.add(timer);
          }
        });
        if (projectedFocus !== undefined) focusConversation(projectedFocus, "row");
      },
      restore: (target) => {
        if (disposed) return;
        batch(() => {
          const fields = mailOptimisticFields(invocationActionId);
          const restoredFields = new Map<string, MailListOptimisticField[]>();
          for (const key of target.messageIds?.map(mailListMessagePendingKey) ?? [target.conversationId]) {
            const owners = pendingActionOwners.get(key);
            const ownedFields = fields.filter((field) => owners?.[field] === owner);
            restoredFields.set(key, ownedFields);
            clearPendingListState(key, ownedFields);
            for (const field of ownedFields) if (owners) delete owners[field];
            if (owners && Object.keys(owners).length === 0) pendingActionOwners.delete(key);
          }
          release(target);
          const original = new Map(snapshotItems().map((item) => [mailListRowKey(item), item]));
          setData("listItems", (items) =>
            items.map((item) => {
              if (item.conversationId !== target.conversationId || (target.messageIds && !target.messageIds.includes(item.id))) return item;
              const row = original.get(mailListRowKey(item));
              const ownedFields =
                restoredFields.get(item.selectionKind === "message" && target.messageIds ? mailListRowKey(item) : target.conversationId) ??
                [];
              return !row
                ? item
                : {
                    ...item,
                    ...(ownedFields.includes("unread") ? { unread: row.unread } : {}),
                    ...(ownedFields.includes("flagged") ? { flagged: row.flagged } : {}),
                  };
            }),
          );
        });
      },
      hold: (target) => {
        if (disposed) return;
        setRemovals((current) => [
          ...current.filter((removal) => !owns(removal, target)),
          ...[...savedRemovals.values()]
            .filter(
              (removal) =>
                removal.conversationId === target.conversationId && (!target.messageIds || target.messageIds.includes(removal.item.id)),
            )
            .map((removal) => {
              const next = { ...removal, phase: "held" as const };
              removalOwners.set(next, owner);
              return next;
            }),
        ]);
      },
      release,
      offerUndo: ({ actionId, targets, destinationFolderId, undo }) => {
        if (disposed) return;
        const messageRows = targets.every((target) => target.messageIds);
        const count = messageRows ? targets.reduce((count, target) => count + (target.messageIds?.length ?? 0), 0) : targets.length;
        const destination = data.folders.find((folder) => folder.id === destinationFolderId);
        const folder = destination ? folderName()(destination) : "";
        const notice = toast.success(t().actionMoved({ actionId, count, messages: messageRows, folder }), {
          action: {
            label: t().undo,
            variant: "ghost",
            onClick: () => {
              notice.dismiss();
              undoNotices.delete(notice);
              void undo();
            },
          },
        });
        undoNotices.add(notice);
        // The toast rail shows at most three notices; an older one is already gone and needs no dismissal on cleanup.
        for (const older of undoNotices) {
          if (undoNotices.size <= 3) break;
          undoNotices.delete(older);
        }
      },
      announce: (actionId, targets) => {
        if (disposed) return;
        const count = targets.reduce((count, target) => count + (target.messageIds?.length ?? 1), 0);
        announce(
          actionId === "undo"
            ? t().undone
            : t().actionAnnouncement({ actionId, count, messages: targets.every((target) => target.messageIds) }),
        );
      },
      submit: async ({ actionId: nextActionId, target, sourceFolderId, destinationFolderId, correlationId, idempotencyKey }) => {
        const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].actions.$post(
          {
            param: { mailboxId, conversationId: target.conversationId },
            json: buildMailActionInput({
              actionId: nextActionId,
              sourceFolderId,
              messageIds: target.messageIds,
              destinationFolderId,
              correlationId,
              idempotencyKey,
            }),
          },
          { init: { keepalive: true } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().actionFailed));
        return (await response.json()).commands;
      },
      submitUndo: async ({ target, commandIds }) => {
        const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].actions.undo.$post(
          {
            param: { mailboxId, conversationId: target.conversationId },
            json: { commandIds },
          },
          { init: { keepalive: true } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().undoFailed));
        return (await response.json()).commands;
      },
      followOutcomes: ({ target, commands, ...params }) => {
        if (disposed) return () => {};
        const key = Symbol("followed-action");
        const report = actionOutcomes.follow({ ...params, key, conversations: [{ ...target, commands }] });
        if (report) showActionFailures(report);
        if (actionOutcomes.hasPending()) scheduleActionOutcomePoll(true);
        return () => actionOutcomes.stop(key, target.conversationId);
      },
      reconcile: reconcileAfterAction,
      showMissingTarget: async () => {
        if (!disposed) await prompts.error(t().chooseFolderFirstBody, { title: t().chooseFolderFirst });
      },
      showNothingToMove: () => {
        if (!disposed) toast(t().nothingToMoveBody, { title: t().nothingToMove });
      },
      showFailures: (failures, { targetCount, retry }) => {
        const failureMessage = (message: string) =>
          message === MAIL_BULK_NO_PROVIDER_PLACEMENT
            ? t().noProviderPlacement
            : message === MAIL_BULK_QUEUE_FAILED
              ? t().actionCouldNotBeQueued
              : message === MAIL_ACTION_MISSING_DESTINATION
                ? t().chooseDestinationBeforeMoving
                : message;
        retryToast(
          failures
            .slice(0, 5)
            .map(
              (failure) =>
                `${failure.label}: ${failureMessage(failure.message)}${failure.submittedPlacements > 0 ? ` (${t().somePlacementsQueued})` : ""}`,
            )
            .join("\n"),
          {
            title: t().conversationsFailed({ failed: failures.length, total: targetCount }),
            retryLabel: t().tryAgain,
            retry: () => (!disposed && canWrite() && !structureMutationLoading() ? retry() : undefined),
          },
        );
      },
      showUndoFailed: (targets, destinationFolderId) => {
        if (disposed) return;
        const destination = data.folders.find((folder) => folder.id === destinationFolderId);
        const folder = destination ? folderName()(destination) : null;
        const first = targets[0];
        if (!first) return;
        toast.error(
          `${t().undoNotMoved({ label: first.label, folder })}${targets.length > 1 ? ` (${t().moreNotApplied({ count: targets.length - 1 })})` : ""}`,
          { title: t().undoFailed },
        );
      },
      showError: (error) => {
        if (!disposed) toast.error(error instanceof Error ? error.message : t().updateConversationsFailed);
      },
    };
  };
  const runAction = (actionId: MailActionId, options: MailWorkspaceActionOptions = {}) => {
    if (!canWrite() || structureMutationLoading() || disposed) return Promise.resolve();
    return runMailWorkspaceAction(actionId, options, createActionHost(actionId), actionUiController.signal);
  };

  const addTagsMutation = mutation.create<void, string[]>({
    mutation: async (conversationIds, { abortSignal }) => {
      const dialog = await importOnDemand(() => import("./_components/MailBulkTagDialog"));
      const tagIds = dialog && (await dialog.chooseBulkTags(data.localTags));
      if (!tagIds?.length || abortSignal.aborted || disposed) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations["local-tags"].$post(
        {
          param: { mailboxId },
          json: { conversationIds, tagIds },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().addTagsFailed));
      const result = await response.json();
      if (abortSignal.aborted || disposed) return;
      const addedTags = data.localTags.filter((tag) => tagIds.includes(tag.id));
      for (const conversationId of conversationIds) {
        const item = data.listItems.find((candidate) => candidate.conversationId === conversationId);
        if (!item) continue;
        const nextTags = [...item.localTags];
        const existingIds = new Set(nextTags.map((tag) => tag.id));
        for (const tag of addedTags) {
          if (!existingIds.has(tag.id)) nextTags.push(tag);
        }
        const patch: MailListOptimisticPatch = { localTags: nextTags };
        rememberPendingListState(conversationId, patch);
        setConversationListState(conversationId, patch);
      }
      setConversationSelection(emptyMailConversationSelection());
      setSelectionMode(false);
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      if (abortSignal.aborted || disposed) return;
      toast.success(
        result.updatedConversationIds.length === 0
          ? t().tagsAlreadyPresent
          : t().tagsAdded({ count: result.updatedConversationIds.length }),
      );
      if (refreshError) reportRefreshFailure(refreshError, t().tagsRefreshFailed);
    },
    onError: (error) => toast.error(error.message),
  });
  const addTagsToSelection = async () => {
    const conversationIds = [...selectedConversationIds()];
    if (!canWrite() || structurePending() || conversationIds.length === 0) return;
    await addTagsMutation.mutate(conversationIds);
  };

  const manageConversationTagsMutation = mutation.create<void, MailListItem>({
    mutation: async (item, { abortSignal }) => {
      if (!item.conversationId) return;
      const dialog = await importOnDemand(() => import("./_components/MailBulkTagDialog"));
      const tagIds = dialog && (await dialog.chooseConversationTags(data.localTags, item.localTags));
      if (tagIds === undefined || tagIds === null || abortSignal.aborted || disposed) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"]["local-tags"].$put(
        {
          param: { mailboxId, conversationId: item.conversationId },
          json: { expectedRevision: item.revision, tagIds },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().updateTagsFailed));
      const next = await response.json();
      if (abortSignal.aborted || disposed) return;
      // The row and the details show the new tags; focus is back on the row, which does not say so.
      applyConversationTags(next);
      announce(t().tagsUpdated);
    },
    onError: (error) => {
      void reconcileWorkspace()
        .catch(() => undefined)
        .then(() => {
          if (!disposed) return prompts.error(error.message, { title: t().conversationChanged });
        });
    },
  });
  const manageConversationTags = async (item: MailListItem) => {
    if (!canWrite() || structurePending() || !item.conversationId) return;
    await manageConversationTagsMutation.mutate(item);
  };

  const assignmentHost = (chooseAssignee: () => Promise<MailAssigneeChoice | null>, active: () => boolean): MailBulkAssignmentHost => ({
    chooseAssignee,
    assign: async (ids, assigneeUserIds, mode) => {
      const response = await apiClient.mailboxes[":mailboxId"].conversations.assign.$post({
        param: { mailboxId },
        json: { conversationIds: ids, assigneeUserIds, mode },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().assignFailed));
      return response.json();
    },
    assigneesOf: (conversationId) => data.listItems.find((item) => item.conversationId === conversationId)?.assigneeUserIds ?? null,
    clearSelection: () => {
      setConversationSelection(emptyMailConversationSelection());
      setSelectionMode(false);
    },
    refresh: () => captureMailWorkspaceRefreshError(requireWorkspaceReconcile),
    success: (message, undo) =>
      toast.success(message, undo ? { duration: 8_000, action: { label: undo.label, variant: "ghost", onClick: undo.run } } : undefined),
    error: (message, title) => void toast.error(message, title ? { title } : undefined),
    refreshFailed: (error, title) => reportRefreshFailure(error, title),
    active,
  });
  const assignSelectionMutation = mutation.create<void, string[]>({
    mutation: (conversationIds, { abortSignal }) =>
      runMailBulkAssignment(
        conversationIds,
        assignmentHost(
          () => chooseMailAssignee({ mailboxId, currentUserId: props.currentUserId }),
          () => !abortSignal.aborted && !disposed,
        ),
        t(),
      ),
    onError: (error) => toast.error(error.message),
  });
  const assignOpenConversation = async () => {
    const conversationId = data.selectedConversationId;
    if (!canWrite() || structurePending() || !conversationId) return;
    await assignSelectionMutation.mutate([conversationId]);
  };
  const assignToMe = mutation.create<void, string>({
    mutation: async (conversationId) => {
      if (!props.currentUserId) return;
      const response = await apiClient.mailboxes[":mailboxId"].conversations.assign.$post({
        param: { mailboxId },
        // You join the people responsible; whoever is assigned already stays.
        json: { conversationIds: [conversationId], assigneeUserIds: [props.currentUserId], mode: "add" },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().assignFailed));
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      if (refreshError) reportRefreshFailure(refreshError, t().assignFailed);
    },
    onError: (error) => toast.error(error.message),
  });
  const assignOpenConversationToMe = () => {
    const conversationId = data.selectedConversationId;
    if (!canWrite() || structurePending() || assignToMe.loading() || !conversationId) return;
    void assignToMe.mutate(conversationId);
  };
  const assignItemToMe = (item: MailListItem) => {
    if (!canWrite() || structurePending() || assignToMe.loading() || !item.conversationId) return;
    void assignToMe.mutate(item.conversationId);
  };
  // Where more than one person can be responsible, the conversation's menus offer to take it.
  const assignment = createMemo(() => {
    const userId = props.currentUserId;
    const conversationId = data.selectedConversationId;
    if (!userId || !conversationId || !canAssign() || !sharedMailbox()) return null;
    const state = data.collaborationState;
    const assignees =
      state?.conversationId === conversationId
        ? state.assignees.map((assignee) => assignee.id)
        : (selectedListItem()?.assigneeUserIds ?? []);
    return { assigned: assignees.includes(userId), others: assigneeNames(assignees.filter((id) => id !== userId)) };
  });
  // A drag's targets and drops (S7). The targets come from the first load, so a drag makes no request before its drop.
  /** A dragged row carries every selected row when it is one of them, else itself. */
  const dropItemsFor = (item: MailListItem): MailListItem[] => {
    const selected = selectedConversationIds();
    if (!item.conversationId || !selected.has(item.conversationId)) return [item];
    return selectableRows().filter((row) => row.conversationId && selected.has(row.conversationId));
  };
  const dropView = (level: MailDropLevel, items: readonly MailListItem[]) =>
    mailDropView(level, {
      locale: locale(),
      currentUserId: props.currentUserId ?? null,
      items,
      assignees: canAssign() ? data.dropAssignees : null,
      teamMailbox: sharedMailbox(),
      folders: data.folders,
      folderName: folderName(),
      tags: data.localTags,
      recentFolderIds: readMailDropRecentFolders(mailboxId),
    });
  const dropHost: MailDropHost = {
    assign: (conversationIds, choice) =>
      runMailBulkAssignment(
        conversationIds,
        assignmentHost(
          choice ? async () => choice : () => chooseMailAssignee({ mailboxId, currentUserId: props.currentUserId }),
          () => !disposed,
        ),
        t(),
      ),
    move: (items, folderId) =>
      runAction("move", {
        targets: items.flatMap((item) => {
          const row = selectableRows().find((candidate) => candidate.conversationId === item.conversationId);
          const target = row ? actionTargetForItem(row, "move") : null;
          return target ? [target] : [];
        }),
        destinationFolderId: folderId,
      }),
    complete: (conversationIds, completion) => submitCompletion(conversationIds, completion),
    addTag: async (conversationIds, tagId) => {
      const response = await apiClient.mailboxes[":mailboxId"].conversations["local-tags"].$post({
        param: { mailboxId },
        json: { conversationIds, tagIds: [tagId] },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().addTagsFailed));
      const result = await response.json();
      const added = data.localTags.find((tag) => tag.id === tagId);
      for (const conversationId of result.updatedConversationIds) {
        const row = data.listItems.find((candidate) => candidate.conversationId === conversationId);
        if (!row || !added) continue;
        const patch: MailListOptimisticPatch = { localTags: [...row.localTags, added] };
        rememberPendingListState(conversationId, patch);
        setConversationListState(conversationId, patch);
      }
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      if (refreshError) reportRefreshFailure(refreshError, t().tagsRefreshFailed);
      return result.updatedConversationIds;
    },
    setTags: async (conversationId, tagIds, expectedRevision) => {
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"]["local-tags"].$put({
        param: { mailboxId, conversationId },
        json: { expectedRevision, tagIds },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().updateTagsFailed));
      applyConversationTags(await response.json());
    },
    rememberFolder: (folderId) => rememberMailDropFolder(mailboxId, folderId),
    success: ({ title, message }, undo) =>
      toast.success(message, {
        title,
        ...(undo ? { duration: 8_000, action: { label: undo.label, variant: "ghost" as const, onClick: undo.run } } : {}),
      }),
    failed: ({ title, message, retryLabel }, retry) => retryToast(message, { title, retryLabel, retry }),
    error: ({ title, message }) => void toast.error(message, { title }),
    active: () => !disposed,
  };
  /** Runs a drop on a target; nothing happens without write access or while the list's structure is still changing. */
  const runDrop = (action: MailDropAction, items: readonly MailListItem[]) => {
    if (!canWrite() || structurePending() || disposed) return Promise.resolve();
    return runMailDrop({
      action,
      items,
      currentUserId: props.currentUserId ?? null,
      locale: locale(),
      host: dropHost,
      text: { undo: t().undo, assignFailed: t().assignFailed },
    });
  };
  const selectedWorkStatus = () => {
    const state = data.collaborationState;
    return state?.conversationId === data.selectedConversationId ? state.workStatus : (selectedListItem()?.workStatus ?? null);
  };
  /** Marks one conversation done or reopens it, through the same path as the details panel's button. */
  /** Marks conversations done or reopens them; resolves with the ones whose status changed, throws when any did not. */
  const submitCompletion = async (conversationIds: string[], completion: "done" | "open"): Promise<string[]> => {
    const before = new Map(data.listItems.map((item) => [item.conversationId, item.workStatus]));
    const response = await apiClient.mailboxes[":mailboxId"].conversations.completion.$post({
      param: { mailboxId },
      json: { conversationIds, completion },
    });
    if (!response.ok) throw new Error(await readApiError(response, conversationText().completionFailed));
    // A selection may hold a conversation that left the mailbox meanwhile: the others still change.
    let failed = 0;
    const changed: string[] = [];
    for (const result of (await response.json()).results) {
      if (result.status !== "ok") {
        failed += 1;
        continue;
      }
      if (before.get(result.conversationId) !== result.workStatus) changed.push(result.conversationId);
      const patch = { workStatus: result.workStatus, snoozedUntil: null, revision: result.revision };
      rememberPendingListState(result.conversationId, patch);
      setConversationListState(result.conversationId, patch);
      setData("collaborationState", (current) => (current?.conversationId === result.conversationId ? { ...current, ...patch } : current));
    }
    const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
    if (refreshError) reportRefreshFailure(refreshError, conversationText().completionFailed);
    if (failed > 0) throw new Error(conversationText().completionFailed);
    return changed;
  };
  const completion = mutation.create<void, { conversationIds: string[]; completion: "done" | "open" }>({
    mutation: async ({ conversationIds, completion }) => void (await submitCompletion(conversationIds, completion)),
    onError: (error) => toast.error(error.message),
  });
  const setItemCompletion = (item: MailListItem, next: "done" | "open") => {
    if (!canWrite() || completion.loading() || !item.conversationId) return;
    void completion.mutate({ conversationIds: [item.conversationId], completion: next });
  };
  const setOpenConversationCompletion = (next: "done" | "open") => {
    const conversationId = data.selectedConversationId;
    if (!canWrite() || completion.loading() || !conversationId) return;
    void completion.mutate({ conversationIds: [conversationId], completion: next });
  };
  /**
   * A row's Reply opens its conversation first; the reader then answers the latest message. A window of its own opens
   * during the click, as browsers allow only then, and closes again when the conversation does not open.
   */
  const [respondRequest, setRespondRequest] = createSignal<MailRespondRequest | null>(null);
  // The latest Reply wins: an earlier one still opening its conversation gives up its window.
  let respondGeneration = 0;
  let respondOpening = false;
  const respondToItem = async (item: MailListItem, intent: MailRespondIntent, options: { window: boolean }) => {
    const conversationId = item.conversationId;
    if (!conversationId || !canWrite()) return;
    const generation = ++respondGeneration;
    const target = options.window ? openMailReplyWindow() : null;
    if (options.window && !target) return void prompts.error(conversationText().allowReplyWindow);
    respondRequest()?.window?.close();
    setRespondRequest(null);
    // Another Reply still opening its conversation would select it afterwards; this one opens its own again.
    if (data.selectedConversationId !== conversationId || respondOpening) {
      respondOpening = true;
      try {
        await navigateConversation(buildMailSelectionHref(mailRouteUrl(requestPath()), item), item, "pointer");
      } finally {
        if (generation === respondGeneration) respondOpening = false;
      }
    }
    if (disposed || generation !== respondGeneration || data.selectedConversationId !== conversationId) return void target?.close();
    setRespondRequest({ conversationId, intent, window: target });
  };
  /** Done for every selected conversation in one request, through the same route as a single one. */
  const completeSelection = async () => {
    const conversationIds = [...selectedConversationIds()];
    if (!canWrite() || structurePending() || completion.loading() || conversationIds.length === 0) return;
    if ((await completion.mutate({ conversationIds, completion: "done" })) === "success") {
      setConversationSelection(emptyMailConversationSelection());
      setSelectionMode(false);
    }
  };
  /**
   * Later for every selected conversation: the same per-conversation change the reader makes, one after another with
   * each row's revision, at most the selection limit. A conversation that changed meanwhile is left out and counted.
   */
  const [laterPending, setLaterPending] = createSignal(false);
  const snoozeSelection = async (until: string) => {
    const items = selectableRows().filter((item) => item.conversationId && selectedConversationIds().has(item.conversationId));
    if (!canWrite() || structurePending() || laterPending() || items.length === 0) return;
    setLaterPending(true);
    let failed = 0;
    try {
      for (const item of items) {
        if (disposed) return;
        const conversationId = item.conversationId!;
        try {
          const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].collaboration.$patch({
            param: { mailboxId, conversationId },
            json: { expectedRevision: item.revision, snoozedUntil: until },
          });
          if (!response.ok) throw new Error(await readApiError(response, remainingText().bulkLaterFailed({ failed: 1, total: 1 })));
          const result = await response.json();
          const patch = { snoozedUntil: result.snoozedUntil ?? until, revision: result.revision };
          rememberPendingListState(conversationId, patch);
          setConversationListState(conversationId, patch);
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) toast.error(remainingText().bulkLaterFailed({ failed, total: items.length }));
      setConversationSelection(emptyMailConversationSelection());
      setSelectionMode(false);
      const refreshError = await captureMailWorkspaceRefreshError(requireWorkspaceReconcile);
      if (refreshError) reportRefreshFailure(refreshError, remainingText().bulkLater);
    } finally {
      setLaterPending(false);
    }
  };
  const assignSelection = async () => {
    const conversationIds = [...selectedConversationIds()];
    if (!canWrite() || structurePending() || conversationIds.length === 0) return;
    await assignSelectionMutation.mutate(conversationIds);
  };

  structureMutationLoading = () =>
    assignSelectionMutation.loading() ||
    mergeConversationMutation.loading() ||
    reassignMessageMutation.loading() ||
    splitMessageMutation.loading() ||
    keepMutation.loading() ||
    addTagsMutation.loading() ||
    manageConversationTagsMutation.loading();
  onCleanup(() => {
    mergeConversationMutation.abort();
    reassignMessageMutation.abort();
    splitMessageMutation.abort();
    addTagsMutation.abort();
    manageConversationTagsMutation.abort();
    assignSelectionMutation.abort();
  });

  let consumedOpenIntent = -1;
  createEffect(() => {
    const intent = conversationOpenIntent();
    const pending = structureMutationLoading() || rowRefreshes() > 0;
    const item = selectedListItem();
    const conversationId = item?.conversationId ?? data.selectedConversationId;
    const target = conversationId ? (item ? actionTargetForItem(item, "mark_read") : actionTargets("mark_read")[0]) : undefined;
    const decision = decideMailAutoReadIntent({
      intent,
      consumedIntent: consumedOpenIntent,
      busy: pending,
      unread: selectedUnread(),
      canSubmit: Boolean(target?.sourceFolderIds.length),
    });
    if (decision === "ignore" || decision === "wait") return;
    consumedOpenIntent = intent;
    if (decision === "consume" || !target) return;
    void runAction("mark_read", { silent: true, targets: [target] });
  });

  const sidebarText = createMemo(() => mailSidebarMessages.resolve([locale()]).t);
  const eventsText = createMemo(() => mailEventsMessages.resolve([locale()]).t);
  const mailboxMenu = createMailboxMenu(() => ({
    mailboxId: data.mailbox.id,
    syncEnabled: data.mailbox.syncEnabled,
    needsConnection: mailboxNeedsConnection(data.mailbox.health),
    canWrite: canWrite(),
    canAdmin: canAdmin(),
    assignedOnly: assignedOnly(),
    managementOpening: managementOpening(),
    settingsOpening: settingsOpening(),
    detailsOpening: detailsOpening(),
    onOpenDetails: () => void openDetails(),
    onOpenHealth: () => void openHealth(),
    onOpenSharedLinks: () => void openSharedLinks(),
    onOpenRemoteContent: () => void openRemoteContent(),
    onOpenSubscriptions: () => void openSubscriptions(),
    onOpenSettings: () => void openSettings(),
  }));
  // Folder, view, and saved view exclude each other: a folder shows no tabs, only its chips.
  const currentTab = createMemo(() =>
    mailboxCurrentTab({
      scheduledMode: data.scheduledMode,
      draftsMode: data.draftsMode,
      eventsMode: data.eventsMode,
      folderId: data.folderId,
      activeView: data.query ? null : data.activeView,
      savedViewId: data.savedViewId,
    }),
  );
  // The sidebar reports when the person collapsed what holds the open place's row; the heading then names it again.
  const [openPlaceRowHidden, setOpenPlaceRowHidden] = createSignal(false);
  const listNamedBy = createMemo(() => {
    if (currentTab() !== null) return "tabs";
    if (openPlaceRowHidden()) return null;
    if (
      data.scheduledMode ||
      data.draftsMode ||
      data.activeView === "send_problems" ||
      flattenMailFolderTree(buildVisibleMailFolderTree(data.folders)).some(({ folder }) => folder.id === data.folderId)
    )
      return "sidebar";
    return null;
  });
  const viewTabs = createMemo(() =>
    mailboxViewTabs({
      mailboxId: data.mailbox.id,
      viewCounts: data.viewCountsPending ? (countsUnavailable() ? "unavailable" : "pending") : listCounts().viewCounts,
      savedViews: data.savedViews,
      assignedOnly: assignedOnly(),
      labels: {
        all: sidebarText().allConversations,
        events: eventsText().events,
        needs_action: sidebarText().needsAction,
        mine: sidebarText().assignedToMe,
        waiting: sidebarText().waitingForReply,
        unassigned: sidebarText().unassigned,
        snoozed: sidebarText().snoozed,
        done: sidebarText().done,
        recently_active: sidebarText().recentActivity,
        kept: sidebarText().kept,
      },
      eventsBadge: eventsDiscovered ? undefined : eventsText().eventsNew,
      formatCount: (count) => count.toLocaleString(locale()),
    }),
  );
  const eventsFeed = createMailEventsFeed({
    mailboxId,
    page: () => data.eventsPage,
    failedMessage: () => eventsText().loadMoreFailed,
  });
  const eventsFilter = createMemo(() => data.eventsPage?.filter ?? readMailEventsFilter(mailRouteUrl(requestPath())));
  /**
   * Another filter of the feed is on its way: the shown pages belong to another list than the route. Opening a
   * conversation beside the feed and a live refresh stay in the same list, so they keep the feed in place.
   */
  const eventsLoading = () => {
    const shown = workspaceQuery.pages()[0];
    return (
      data.eventsMode &&
      !!shown &&
      routeListKey(shown.source) !== routeKey() &&
      isMailEventsRoute(mailRouteUrl(decodeRouteSource(routeSource()).href))
    );
  };
  /** A click on an event opens its conversation beside the feed; the feed keeps its pages. */
  const openEventConversation = async (href: string, conversationId: string, subject: string) => {
    navigationStart(href);
    const entry = pushListEntry(href);
    const result = inCurrentList(href)
      ? await openConversationInList(href, conversationId, null, subject)
      : await replaceWorkspaceRoute(href);
    if (result === "applied") {
      setConversationOpenIntent((intent) => intent + 1);
      navigate(href, { scroll: "preserve", viewTransition: false, state: entry });
    } else {
      keepShownListEntry();
      if (result === "failed") toast.error(t().openConversationFailed);
    }
  };
  /** A search narrows the list: the head offers Reset back to where the search started. */
  const searchFiltered = () => Boolean(data.query.trim() || activeSearch().expression);

  props.onReady({
    open: () => ({
      mailboxId: data.mailbox.id,
      mailboxName: data.mailbox.name,
      canWrite: canWrite(),
      assignedOnly: assignedOnly(),
      mailbox: { health: data.mailbox.health, healthReason: data.mailbox.healthReason, receivingAddress: data.receivingAddress },
      folders: listCounts().folders,
      scheduledMode: data.scheduledMode,
      scheduledCount: data.scheduledCount,
      activeFolderId: data.folderId,
      activeView: data.query ? null : data.activeView,
      viewCounts: listCounts().viewCounts,
      menu: mailboxMenu,
      onCompose: (options) => void startCompose(options),
      onMoveConversation: (input) => {
        // The dragged row, not the first row of its conversation: in a message list, rows of one
        // conversation can sit in different folders.
        const item = selectableRows().find((candidate) => candidate.id === input.itemId);
        const target = item ? actionTargetForItem(item, "move") : null;
        return runAction("move", { targets: target ? [target] : [], destinationFolderId: input.destinationFolderId });
      },
      onNavigate: navigateWorkspace,
      // Administrators always reach the mailbox's Code; others once Core said they may see it.
      code: mailCodeEntry({
        mailboxAdmin: canAdmin() && !assignedOnly(),
        // Each loaded mailbox brings its own answer, also after switching mailboxes in place.
        attention: data.codeAttention ?? null,
        active: false,
      }),
    }),
    onOpenPlaceRowHiddenChange: setOpenPlaceRowHidden,
    preferences: () => ({
      ...props.initialPreferences,
      draftFullscreen: draftFullscreen(),
      replyPosition: replyPosition(),
      listMode: data.listMode,
    }),
    handle: {
      listMode: () => data.listMode,
      navigateHere: navigateWorkspace,
      supersede: () => {
        searchControls?.cancelPending();
        ++routeGeneration;
        cancelConversationDetail();
        workspaceTransition?.resolve("stale");
        workspaceTransition = null;
        if (routeSource() !== committedRouteSource) setRouteSource(committedRouteSource);
      },
    },
  });
  createEffect(() => {
    onCleanup(publishPageContext({ scope: { type: "mail.mailbox", id: mailboxId } }));
  });

  return {
    readerOpen,
    listPercent,
    setDragPercent,
    saveListShare,
    toggleAllConversations,
    completeSelection,
    snoozeSelection,
    laterPending,
    listCounts,
    sharedMailbox,
    dropItemsFor,
    dropView,
    runDrop,
    assigneeNames,
    rowAssignees,
    assignToMe,
    assignOpenConversation,
    assignOpenConversationToMe,
    assignItemToMe,
    assignment,
    selectedWorkStatus,
    completion,
    setItemCompletion,
    setOpenConversationCompletion,
    respondRequest,
    setRespondRequest,
    respondToItem,
    actionTargetForItem,
    addTagsToSelection,
    applyCollaborationState,
    applyConversationTags,
    applySavedConversationSummary,
    assignSelection,
    assignedOnly,
    canAdmin,
    canAssign,
    canWrite,
    clearConversationSelection,
    closeConversation,
    closeConversationAt,
    composeStarting,
    windowsDocked,
    setWindowsDocked,
    conversationActivity,
    conversationText,
    currentTab,
    data,
    draftFullscreen,
    draftFullscreenActive,
    toggleDraftFullscreen,
    replyPosition,
    changeReplyPosition,
    setDraftParam,
    exitHeadSelection,
    folderOnlyHint,
    hasSelection,
    listNamedBy,
    listOpen,
    listText,
    listView,
    liveUnavailable,
    loadMoreConversations,
    listRestoreKey,
    listPaging,
    mailboxMenu,
    manageConversationTags,
    mergeConversation,
    mergeSelectedConversation,
    navigateConversation,
    navigateWorkspace,
    openEventConversation,
    eventsFeed,
    eventsFilter,
    eventsLoading,
    openHealth,
    openSettings,
    openWorkspaceHref,
    persistPreferences,
    presence,
    presenceState,
    retryPresence: () => retryPresence(),
    reassignMessage,
    reconcileWorkspace,
    refreshList,
    requestPath,
    requireWorkspaceReconcile,
    routeLoading,
    runAction,
    searchControls,
    searchFiltered,
    selectedConversationIds,
    selectedFlagged,
    selectedInJunk,
    selectedListItem,
    selectedUnread,
    selectionMode,
    setConversationKept,

    sidebarText,
    splitMessage,
    startCompose,
    closeCompose,
    structureMutationLoading,
    structurePending,
    t,
    theme,
    toggleConversationSelection,

    updateListMode,
    userPreferences,
    viewTabs,
    workspaceQuery,
  };
}

export type MailboxWorkspaceProps = Omit<MailboxControllerProps, keyof MailboxSession> & { session: MailboxSession };

/**
 * One mailbox owns its store, queries, search, actions, effects and live subscription. Changing the committed session
 * disposes that owner before creating the next one, while the presentation stays mounted and reads the new controller.
 */
export function useMailboxController(props: MailboxWorkspaceProps): Accessor<MailboxController> {
  let initialized = false;
  return createMemo(
    on(
      () => props.session,
      (session) => {
        if (initialized) {
          const list = (props.dom ?? v1WorkspaceDom).listScroller();
          if (list) list.scrollTop = 0;
        }
        initialized = true;
        return createMailboxController({ ...props, ...session });
      },
    ),
  );
}

/** Drafts open as windows over the workspace; `area` names the surface they keep inside. */
export function MailboxComposeWindows(props: MailboxWorkspaceProps & { controller: Accessor<MailboxController>; area: string }) {
  return (
    <Show when={props.controller()} keyed>
      {(mailbox) => (
        <Show when={mailbox.canWrite()}>
          <MailComposeWindows
            mailboxId={mailbox.data.mailbox.id}
            area={() => document.querySelector<HTMLElement>(props.area) ?? undefined}
            currentUserId={props.currentUserId}
            currentUserEmail={props.currentUserEmail}
            identities={mailbox.data.identities}
            dateConfig={props.dateConfig}
            canAdmin={mailbox.canAdmin()}
            canCreateMessage={!mailbox.assignedOnly()}
            mailboxRecipientSuggestions={!mailbox.assignedOnly()}
            calendarIntegrationAvailable={props.calendarIntegrationAvailable}
            liveDictation={props.liveDictation ?? false}
            returnHref={mailbox.requestPath()}
            onDraftsChanged={() => void mailbox.requireWorkspaceReconcile().catch(() => undefined)}
            onDockedChange={mailbox.setWindowsDocked}
            replyPosition={mailbox.replyPosition}
          />
        </Show>
      )}
    </Show>
  );
}

export function MailboxWorkspace(props: MailboxWorkspaceProps) {
  const controller = useMailboxController(props);

  /** The Events tab's feed, in the list's place: over the full main area, or beside the open conversation. */
  const eventsFeed = () => (
    <MailEventsFeed
      mailboxId={controller().data.mailbox.id}
      requestPath={controller().requestPath()}
      feed={controller().eventsFeed}
      page={controller().data.eventsPage}
      filter={controller().eventsFilter()}
      error={controller().data.eventsError}
      loading={controller().eventsLoading()}
      selectedConversationId={controller().data.selectedConversationId}
      currentUserId={props.currentUserId}
      dateConfig={props.dateConfig}
      localTags={controller().data.localTags}
      now={props.now}
      onOpenHref={(href) => void controller().openWorkspaceHref(href)}
      onOpenConversation={(href, conversationId, subject) => void controller().openEventConversation(href, conversationId, subject)}
      onRetry={() => void controller().reconcileWorkspace()}
    />
  );

  /** The conversation list: its own width decides between one line and three per conversation (F2). */
  const conversationList = () => (
    <MailConversationList
      mailbox={controller().data.mailbox}
      mailboxId={controller().data.mailbox.id}
      requestUrl={controller().requestPath()}
      query={controller().data.query}
      search={controller().data.search}
      title={controller().data.listTitle}
      namedBy={controller().listNamedBy()}
      items={controller().listView().items}
      leavingKeys={controller().listView().leavingKeys}
      error={controller().data.listError}
      selectedConversationId={controller().data.selectedConversationId}
      selectedMessageId={controller().data.selectedMessageId}
      selectedConversationIds={controller().selectedConversationIds()}
      selectionMode={controller().selectionMode()}
      nextCursor={controller().data.nextListCursor}
      dateConfig={props.dateConfig}
      canWrite={controller().canWrite()}
      canAdmin={controller().canAdmin()}
      viewFolderId={controller().data.folderId}
      folders={controller().data.folders}
      localTags={controller().data.localTags}
      savedViews={controller().data.savedViews}
      activeSavedViewId={controller().data.savedViewId}
      folderOnlyHint={controller().folderOnlyHint()}
      listMode={controller().data.listMode}
      loading={controller().routeLoading()}
      liveDegraded={controller().liveUnavailable()}
      onOpenHealth={() => void controller().openHealth()}
      onOpenDeliverySettings={() => void controller().openSettings("delivery")}
      onNavigate={controller().navigateWorkspace}
      onNavigateItem={controller().navigateConversation}
      onToggleSelection={controller().toggleConversationSelection}
      onClearSelection={controller().clearConversationSelection}
      onAddTags={controller().assignedOnly() ? undefined : controller().addTagsToSelection}
      onAssign={controller().canAssign() ? controller().assignSelection : undefined}
      onBulkAction={controller().runAction}
      onItemAction={(item, actionId) => {
        const target = controller().actionTargetForItem(item, actionId);
        if (target) void controller().runAction(actionId, { targets: [target] });
      }}
      onManageTags={controller().manageConversationTags}
      onRespondItem={(item, intent, options) => void controller().respondToItem(item, intent, options)}
      onAssignItemToMe={
        controller().canAssign() && controller().sharedMailbox() && props.currentUserId ? controller().assignItemToMe : undefined
      }
      onSetItemCompletion={controller().setItemCompletion}
      currentUserId={props.currentUserId ?? null}
      assigneeNames={controller().assigneeNames}
      onMergeItem={
        controller().assignedOnly()
          ? undefined
          : (item) => {
              if (item.conversationId)
                void controller().mergeConversation({
                  conversationId: item.conversationId,
                  revision: item.revision,
                  subject: item.subject,
                });
            }
      }
      onOpenHref={controller().openWorkspaceHref}
      onNavigationStart={props.onNavigationStart}
      onLoadMore={controller().loadMoreConversations}
      onRefresh={controller().refreshList}
      assignees={controller().sharedMailbox() ? controller().rowAssignees : undefined}
      assignedGroups={controller().listCounts().assignedGroups}
      hiddenDone={(() => {
        const data = controller().data;
        // Assigned to me ends with the done conversations that were assigned to you.
        if (data.assignedGroups)
          return {
            count: null,
            more: false,
            href: buildMailShowDoneHref({
              requestUrl: mailRouteUrl(controller().requestPath()),
              mailboxId: data.mailbox.id,
              search: data.search,
              folderId: null,
              savedViewExpression: { type: "assigned_to_me" },
            }),
          };
        if (!data.hiddenDone) return null;
        return {
          ...data.hiddenDone,
          href: buildMailShowDoneHref({
            requestUrl: mailRouteUrl(controller().requestPath()),
            mailboxId: data.mailbox.id,
            search: data.search,
            folderId: data.folderId,
            savedViewExpression: data.savedViews.find((view) => view.id === data.savedViewId)?.filter.expression ?? null,
          }),
        };
      })()}
      doneToday={
        // done today is known at once; its share of open work waits while the counts are pending
        controller().data.listMode === "conversations"
          ? {
              done: controller().data.doneTodayCounts.doneToday,
              automated: controller().data.doneTodayCounts.doneByAutomation,
              open: controller().data.viewCountsPending ? null : controller().data.viewCounts.needs_action,
              logHref: automationLogHref(controller().data.mailbox.id),
            }
          : null
      }
    />
  );

  /** Bulk actions take the tab row's place with the first selection, at the same height (F3). */
  const listBar = () => (
    <div class="mail-list-bar" data-mail-list-bar>
      <Show
        when={!(controller().canWrite() && controller().selectionMode())}
        fallback={
          <div data-mail-head-selection class="mail-head-selection">
            <MailBulkActionBar
              selectedCount={controller().selectedConversationIds().size}
              selectedInJunk={
                controller().selectedConversationIds().size > 0 &&
                controller()
                  .listView()
                  .items.filter((item) => item.conversationId && controller().selectedConversationIds().has(item.conversationId))
                  .every(
                    (item) =>
                      spamActionForConversation({
                        viewFolderId: controller().data.folderId,
                        activeFolderIds: item.activeFolderIds,
                        folders: controller().data.folders,
                      }) === "not_spam",
                  )
              }
              selectedFlagged={
                controller().selectedConversationIds().size > 0 &&
                controller()
                  .listView()
                  .items.filter((item) => item.conversationId && controller().selectedConversationIds().has(item.conversationId))
                  .every((item) => item.flagged)
              }
              busy={controller().routeLoading() || controller().laterPending() || controller().completion.loading()}
              onClear={controller().exitHeadSelection}
              onAddTags={controller().assignedOnly() ? undefined : controller().addTagsToSelection}
              onAssign={controller().canAssign() ? controller().assignSelection : undefined}
              onDone={controller().completeSelection}
              onLater={controller().snoozeSelection}
              onAction={controller().runAction}
            />
          </div>
        }
      >
        <span class="mail-list-bar-check">
          <Show
            when={
              controller().canWrite() &&
              controller().data.listMode === "conversations" &&
              !controller().data.draftsMode &&
              !controller().data.scheduledMode &&
              !controller().data.eventsMode &&
              controller()
                .listView()
                .items.some((item) => item.conversationId)
            }
          >
            <input
              type="checkbox"
              class="h-4 w-4"
              checked={false}
              aria-label={controller().t().selectAllConversations}
              title={controller().t().selectAllConversations}
              data-mail-selection-trigger
              onChange={(event) => {
                event.currentTarget.checked = false;
                controller().searchControls.cancelPending();
                controller().toggleAllConversations();
              }}
            />
          </Show>
        </span>
        <Show
          when={!controller().data.draftsMode && !controller().data.scheduledMode}
          fallback={
            <span class="mail-queue-count text-xs text-muted" data-mail-queue-count>
              {controller().data.draftsMode
                ? controller()
                    .conversationText()
                    .draftCount({ count: controller().data.draftsPage?.total ?? 0 })
                : controller()
                    .conversationText()
                    .waitingForDelivery({ count: controller().data.scheduledPage?.total ?? controller().data.scheduledCount })}
            </span>
          }
        >
          <Show
            when={controller().currentTab() !== null}
            fallback={
              <span
                data-mail-head-title
                class={
                  controller().listNamedBy() === "sidebar"
                    ? "mail-list-heading truncate text-sm font-semibold"
                    : "truncate text-sm font-semibold"
                }
              >
                {controller().data.listTitle}
              </span>
            }
          >
            <MailboxViewTabs
              items={controller().viewTabs()}
              current={controller().currentTab()!}
              onOpenHref={(href) => {
                controller().searchControls?.cancelPending();
                void controller().openWorkspaceHref(href);
              }}
            />
          </Show>
        </Show>
      </Show>
    </div>
  );

  const searching = () => !controller().data.scheduledMode && !controller().data.draftsMode && !controller().data.eventsMode;

  return (
    <>
      <AppWorkspace.Head
        views={
          searching() ? (
            <MailSearchInput search={controller().searchControls} mailboxName={controller().data.mailbox.name}>
              <MailSearchFilter
                requestUrl={controller().requestPath()}
                search={controller().data.search}
                folderId={controller().data.folderId}
                folders={controller().data.folders}
                localTags={controller().data.localTags}
                quickSearch={controller().searchControls}
                onEditSearch={(state, source) => {
                  controller().searchControls?.cancelPending();
                  controller().searchControls?.edit(state, source);
                }}
                onOpenHref={(href) => {
                  controller().searchControls?.cancelPending();
                  void controller().openWorkspaceHref(href);
                }}
              />
            </MailSearchInput>
          ) : undefined
        }
        actions={
          <>
            <Show when={searching() && controller().liveUnavailable()}>
              <span class="mail-head-live text-xs text-muted" title={controller().listText().updatesPaused}>
                <i class="ti ti-cloud-off" aria-hidden="true" />
                <span>{controller().listText().updatesPaused}</span>
              </span>
            </Show>
            <MailboxMenuButton
              menu={controller().mailboxMenu}
              label={controller().sidebarText().mailboxMenu({ name: controller().data.mailbox.name })}
              trailing={
                controller().data.draftsMode || controller().data.scheduledMode || controller().data.eventsMode
                  ? []
                  : [
                      {
                        sectionLabel: controller().listText().chooseListView,
                        items: [
                          {
                            id: "list-conversations",
                            label: controller().listText().conversationView,
                            icon: controller().data.listMode === "conversations" ? "ti ti-check" : "ti ti-messages",
                            action: () => controller().updateListMode("conversations"),
                          },
                          {
                            id: "list-messages",
                            label: controller().listText().messageView,
                            icon: controller().data.listMode === "messages" ? "ti ti-check" : "ti ti-mail",
                            action: () => controller().updateListMode("messages"),
                          },
                        ],
                      },
                    ]
              }
            />
          </>
        }
        primary={
          controller().canWrite() && !controller().assignedOnly()
            ? {
                label: controller().sidebarText().compose,
                icon: controller().composeStarting() ? "ti ti-loader-2 animate-spin" : "ti ti-pencil",
                // Modified and middle clicks, a new tab, and a page before hydration open the compose page.
                href: `/app/mail/compose?mailbox=${controller().data.mailbox.id}&autostart=1`,
                onClick: (event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                    return;
                  event.preventDefault();
                  const href = `/app/mail/compose?mailbox=${controller().data.mailbox.id}&autostart=1`;
                  // The spinner replaces the icon; screen readers hear the same progress.
                  if (!controller().composeStarting()) announce(controller().t().preparingMessage);
                  void controller().startCompose({ fallback: () => documentNavigate(href), progressToast: false });
                },
              }
            : undefined
        }
      />
      <AppWorkspace.Content>
        <AppWorkspace.Main
          class={controller().windowsDocked() ? "mail-main p-0 mail-windows-docked" : "mail-main p-0"}
          aria-busy={controller().routeLoading()}
          // Phones show the list or the reader, one after the other; the head belongs to the list.
          mobilePane={controller().readerOpen() && searching() ? "reader" : "list"}
          scroll={false}
          minWidth={
            controller().data.scheduledMode || controller().data.draftsMode || !controller().readerOpen() || !controller().listOpen()
              ? undefined
              : MAIL_MAIN_WITH_READER
          }
        >
          <MailListShareStyle percent={controller().listPercent()} />
          <div
            class="mail-split"
            data-reader={controller().readerOpen() && !controller().data.scheduledMode && !controller().data.draftsMode ? "open" : "closed"}
            data-list={controller().listOpen() ? "open" : "hidden"}
          >
            {listBar()}
            <Show
              when={controller().data.scheduledMode || controller().data.draftsMode}
              fallback={
                <div class="mail-split-panes">
                  <section id="mail-conversation-list" class="mail-split-list" aria-label={controller().t().conversationList}>
                    {controller().data.eventsMode ? eventsFeed() : conversationList()}
                  </section>
                  <Show when={controller().readerOpen()}>
                    <div class="mail-split-reader">
                      <Show when={controller().listOpen()}>
                        <MailListHandle
                          percent={controller().listPercent()}
                          onResize={(percent) => controller().setDragPercent(percent)}
                          onResizeEnd={(percent) => controller().saveListShare(Math.round(percent * 10) / 1000)}
                          onReset={() => controller().saveListShare(null)}
                        />
                      </Show>
                      <MailConversationReader
                        currentUserId={props.currentUserId}
                        mailboxId={controller().data.mailbox.id}
                        requestUrl={controller().requestPath()}
                        canWrite={controller().canWrite()}
                        canAdmin={controller().canAdmin()}
                        mailboxWide={!controller().assignedOnly()}
                        identities={controller().data.identities}
                        onOpenDeliverySettings={() => void controller().openSettings("delivery")}
                        selectionKey={controller().data.selectedMessageId ?? controller().data.selectedConversationId}
                        selectedConversationId={controller().data.selectedConversationId}
                        selectedMessageId={controller().data.selectedMessageId}
                        unread={controller().selectedUnread()}
                        flagged={controller().selectedFlagged()}
                        inJunk={controller().selectedInJunk()}
                        keep={controller().data.keep}
                        reference={controller().data.selectedReference}
                        subject={controller().data.selectedSubject}
                        messages={controller().hasSelection() ? controller().data.detailMessages : []}
                        activity={controller().conversationActivity()}
                        conversationSummary={controller().data.conversationSummary}
                        conversationDrafts={controller().data.conversationDrafts}
                        onAssignConversation={controller().assignOpenConversation}
                        onAssignConversationToMe={controller().assignOpenConversationToMe}
                        automationPending={controller().assignToMe.loading()}
                        assignment={controller().assignment()}
                        workStatus={controller().selectedWorkStatus()}
                        completionPending={controller().completion.loading()}
                        onSetCompletion={controller().setOpenConversationCompletion}
                        respondRequest={controller().respondRequest()}
                        onRespondRequestHandled={() => controller().setRespondRequest(null)}
                        totalMessageCount={
                          controller().hasSelection()
                            ? (controller().selectedListItem()?.messageCount ?? controller().data.detailMessages.length)
                            : 0
                        }
                        error={controller().hasSelection() ? controller().data.detailError : null}
                        dateConfig={props.dateConfig}
                        readingFormat={controller().userPreferences().readingFormat}
                        theme={controller().theme()}
                        calendarIntegrationAvailable={props.calendarIntegrationAvailable}
                        collaboration={controller().hasSelection() ? controller().data.collaborationState : null}
                        reminder={controller().data.reminder}
                        assignableUsers={controller().data.assignableUsers}
                        onCollaborationChange={controller().applyCollaborationState}
                        tags={controller().data.conversationLocalTags?.tags ?? controller().selectedListItem()?.localTags ?? []}
                        comments={controller().hasSelection() ? controller().data.comments : []}
                        commentsCursor={controller().data.commentsCursor}
                        detailErrors={controller().data.detailErrors}
                        presence={controller().presence().participants}
                        actionPending={controller().structureMutationLoading()}
                        structurePending={controller().structurePending()}
                        onAction={controller().runAction}
                        onOpenHref={controller().openWorkspaceHref}
                        onManageTags={() => {
                          const item = controller().selectedListItem();
                          if (item) return controller().manageConversationTags(item);
                        }}
                        onMergeConversation={controller().mergeSelectedConversation}
                        onReassignMessage={controller().reassignMessage}
                        onSplitMessage={controller().splitMessage}
                        onKeep={() => controller().setConversationKept(true)}
                        onStopKeeping={() => controller().setConversationKept(false)}
                        onSummarySaved={controller().applySavedConversationSummary}
                        onReconcile={controller().reconcileWorkspace}
                        onReconcileAfterWrite={controller().requireWorkspaceReconcile}
                        onClose={controller().closeConversation}
                        currentUserEmail={props.currentUserEmail}
                        liveDictation={props.liveDictation}
                        draftFullscreen={controller().draftFullscreen()}
                        onToggleDraftFullscreen={controller().toggleDraftFullscreen}
                        replyPosition={controller().replyPosition()}
                        onReplyPositionChange={controller().changeReplyPosition}
                        onDraftChange={controller().setDraftParam}
                      />
                    </div>
                  </Show>
                </div>
              }
            >
              <Show
                when={controller().data.draftsMode}
                fallback={
                  <Show when={controller()} keyed>
                    {(mailbox) => (
                      <MailScheduledView
                        mailboxId={mailbox.data.mailbox.id}
                        page={
                          mailbox.data.scheduledPage ?? {
                            items: [],
                            nextCursor: null,
                            total: mailbox.data.scheduledCount,
                          }
                        }
                        error={mailbox.data.scheduledError}
                        dateConfig={props.dateConfig}
                        canWrite={mailbox.canWrite()}
                        loading={mailbox.routeLoading()}
                        onNavigate={async () => {
                          await mailbox.workspaceQuery.loadMore();
                          if (mailbox.workspaceQuery.error()) toast.error(mailbox.workspaceQuery.error()!.message);
                        }}
                        onRefresh={mailbox.requireWorkspaceReconcile}
                      />
                    )}
                  </Show>
                }
              >
                <Show when={controller()} keyed>
                  {(mailbox) => (
                    <MailDraftsView
                      mailboxId={mailbox.data.mailbox.id}
                      canWrite={mailbox.canWrite()}
                      title={mailbox.data.listTitle}
                      returnHref={mailbox.requestPath()}
                      page={mailbox.data.draftsPage ?? { items: [], nextCursor: null, total: 0 }}
                      error={mailbox.data.draftsError}
                      dateConfig={props.dateConfig}
                      loading={mailbox.routeLoading()}
                      onNavigate={async () => {
                        await mailbox.workspaceQuery.loadMore();
                        if (mailbox.workspaceQuery.error()) toast.error(mailbox.workspaceQuery.error()!.message);
                      }}
                      onRefresh={mailbox.requireWorkspaceReconcile}
                    />
                  )}
                </Show>
              </Show>
            </Show>
          </div>
        </AppWorkspace.Main>
      </AppWorkspace.Content>
      <MailboxComposeWindows {...props} controller={controller} area=".mail-workspace" />
    </>
  );
}

/**
 * The mailboxes of one page: the committed session, the controls of its controller, and the switch to another
 * mailbox in place. Mail's v1 island and the v2's island share it; only their drawing differs.
 */
export function createMailboxSessions(props: MailWorkspaceProps) {
  const locale = useLocale();
  const mailboxPreferences = createMailboxPreferences(props.sidebar);
  const [session, setSession] = createSignal<MailboxSession>({
    data: props.data,
    requestPath: props.requestPath,
    initialPreferences: props.initialPreferences,
    initialUserPreferences: props.initialUserPreferences,
  });
  const [controls, setControls] = createSignal<MailboxSessionControls>();
  const [switching, setSwitching] = createSignal(false);
  let switchRequest: AbortController | undefined;
  let switchGeneration = 0;
  const cancelSwitch = () => {
    ++switchGeneration;
    switchRequest?.abort();
    switchRequest = undefined;
    setSwitching(false);
  };
  onCleanup(cancelSwitch);

  const switchMailbox = async (url: URL, nav?: LinkNavigateEvent, completeScrollRestore?: () => void) => {
    const shown = controls();
    if (nav && shown && isMailWorkspaceUrl(url, session().data.mailbox.id, window.location.origin)) {
      // Clicking the shown mailbox is a newer intent even when its default URL is already current.
      cancelSwitch();
      await shown.handle.navigateHere(nav);
      return;
    }
    const target = props.sidebar.mailboxes.find((mailbox) => isMailWorkspaceUrl(url, mailbox.id, window.location.origin));
    const fallback = () => (nav ? nav.fallback() : documentNavigate(url.href, { replace: true }));
    if (!target || target.id === session().data.mailbox.id || !shown) {
      cancelSwitch();
      fallback();
      return;
    }
    cancelSwitch();
    const generation = switchGeneration;
    const request = new AbortController();
    switchRequest = request;
    shown.handle.supersede();
    setSwitching(true);
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["workspace-route"].$get(
        {
          param: { mailboxId: target.id },
          query: {
            href: `${url.pathname}${url.search}`,
            listMode: shown.handle.listMode(),
            // the v2 reader shows the new mailbox's year of mail when the switch opens no mail
            receivedPerDay:
              props.loadsReceivedPerDay && !url.searchParams.has("conversation") && !url.searchParams.has("message") ? "load" : "keep",
          },
        },
        { init: { signal: request.signal } },
      );
      if (!response.ok) throw new Error(`Mailbox workspace: ${response.status}`);
      const data = await response.json();
      if (request.signal.aborted || generation !== switchGeneration) return;
      const initialPreferences = shown.preferences();
      nav?.push(undefined, { scroll: "preserve" });
      setSession({
        data,
        requestPath: `${url.pathname}${url.search}`,
        initialUserPreferences: readMailUserPreferences(target.id),
        initialPreferences,
      });
      const { t } = mailMailboxViewMessages.resolve([locale()]);
      layout.update({
        breadcrumbs: [
          { title: t.breadcrumbStart, href: "/" },
          { title: t.breadcrumbMail, href: "/app/mail" },
          { title: data.mailbox.name },
        ],
      });
      announce(data.mailbox.name);
      completeScrollRestore?.();
    } catch {
      if (!request.signal.aborted && generation === switchGeneration) fallback();
    } finally {
      if (generation === switchGeneration) {
        switchRequest = undefined;
        setSwitching(false);
      }
    }
  };

  return {
    mailboxPreferences,
    session,
    controls,
    setControls,
    switching,
    cancelSwitch,
    switchMailbox,
  };
}
