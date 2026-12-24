import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { type LinkNavigateEvent, swapPage } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { announce, useLocale } from "@k2b/ui";
import type { RowsHandle } from "@k2b/ui/v2";
import {
  type Action,
  Bar,
  Canvas,
  Chip,
  Inline,
  Input,
  Menu,
  type MenuEntry,
  type MenuItem,
  Notice,
  type OnNavigate,
  Pane,
  phoneQuery,
  StatusRow,
  type Tab,
  Tabs,
  usePhone,
  Workspace,
} from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { MailSearchState } from "../../../contracts";
import type { MailListItem } from "../../../service/workspace";
import { mailOverviewMessages } from "../../mail-overview-messages";
import type { MailSidebarData } from "../../mail-sidebar-data";
import type { MailboxController, MailWorkspaceDom } from "../../mail-workspace";
import { mailBulkActionLabel, mailLaterPresets } from "../MailBulkActionBar";
import { createMailSearchFilterMenu } from "../MailWorkspaceHead";
import { getMailAction, type MailActionId, spamActionForConversation } from "../mail-actions";
import { useMailCloudId } from "../mail-cloud-id";
import { mailCodeEntry } from "../mail-code-entry";
import { useMailContactDirectory } from "../mail-contact-directory-context";
import { mailConversationListMessages } from "../mail-conversation-list-messages";
import { mailConversationRowMenuItems } from "../mail-conversation-menu";
import { MAX_MAIL_CONVERSATION_SELECTION } from "../mail-conversation-selection";
import { mailboxHealthPresentation } from "../mail-health-presentation";
import { mailListRowKey } from "../mail-list-projection";
import { createMailboxManagement } from "../mail-mailbox-management";
import type { MailboxPreferences } from "../mail-mailbox-preferences";
import { mailMailboxViewMessages } from "../mail-mailbox-view-messages";
import { buildMailSearchClearHref, buildMailSearchHref, mailRouteUrl } from "../mail-navigation";
import { SearchHead } from "./MailboxPort";
import { type MailDraftReaderData, MailDraftReaderV2 } from "./MailDraftReaderV2";
import MailDraftsListV2 from "./MailDraftsListV2";
import MailEventsListV2, { createMailEventsLead, MailEventsFiltersV2 } from "./MailEventsListV2";
import MailListV2, { type MailListEmpty } from "./MailListV2";
import { MailNavMailbox } from "./MailNavMailbox";
import MailReaderV2 from "./MailReaderV2";
import type { MailV2Session } from "./MailReplyV2";
import MailScheduledListV2 from "./MailScheduledListV2";
import { copyMailAsText, loadConversationMessages } from "./mail-copy-text-action";
import { mailV2MenuEntries, mailV2RareAsSubmenus, mailV2SectionEntries } from "./mail-v2-menu";
import { mailV2Messages } from "./mail-v2-messages";
import { createMailboxActions, mailV2NavFoot, mailV2NavGroups } from "./mail-v2-nav";

/** The head shows these views as tabs; the others wait under "More". */
const HEAD_TABS = new Set(["all", "needs_action", "waiting", "done"]);

/** The shared controller can return to a loaded conversation even outside the list's current window. */
export const createMailV2Dom = () => {
  let list: RowsHandle | undefined;
  const bindList = (handle: RowsHandle) => {
    list = handle;
    onCleanup(() => {
      if (list === handle) list = undefined;
    });
  };
  return {
    bindList,
    dom: {
      reveal: (key) => list?.reveal(key),
      focusedRow: (rows) => {
        const key = document.activeElement?.closest<HTMLElement>("[data-scroll-preserve^=mail-list-] [data-virtual-key]")?.dataset
          .virtualKey;
        return key ? rows.find((item) => mailListRowKey(item) === key) : undefined;
      },
      // The reader's head has no focusable title; its first action takes the focus.
      readerHeading: () =>
        document.querySelector<HTMLElement>(
          '[data-k2-workspace] [data-k2-part="Pane"][data-detail] > [data-slot="head"] :is(a[href], button:not([disabled]))',
        ),
      // the selection's box while a selection is under way; else the list's first row (the list has no head row then)
      listHeading: () =>
        document.querySelector<HTMLElement>('[data-k2-workspace] [data-k2-part="StatusRow"] input') ??
        document.querySelector<HTMLElement>('[data-k2-workspace] [data-k2-part="Row"] a[href]'),
      selectionTrigger: () =>
        document.querySelector<HTMLElement>('[data-k2-workspace] [data-k2-part="StatusRow"] input') ??
        document.querySelector<HTMLElement>('[data-k2-workspace] [data-k2-part="Row"] a[href]'),
      listScroller: () => document.querySelector<HTMLElement>("[data-k2-workspace] [data-scroll-preserve^='mail-list-']"),
      sideBySide: () => !window.matchMedia(phoneQuery).matches,
    } satisfies MailWorkspaceDom,
  };
};

export type MailV2Shell = {
  mailboxes: MailSidebarData["mailboxes"];
  preferences: MailboxPreferences;
  bindList: (handle: RowsHandle) => void;
  /** Opens a mailbox in place (the shown one again at its start); a failed switch leaves the current list in place. */
  openMailbox: OnNavigate;
};

/**
 * Mail's mailbox on @k2b/ui v2: the same controller as v1, drawn only from v2 primitives. No class, no style,
 * no CSS of its own; the message text keeps its sandboxed frame inside a `Canvas`.
 */
export default function MailWorkspaceV2(props: {
  controller: Accessor<MailboxController>;
  shell: MailV2Shell;
  dateConfig: DateContext;
  session: MailV2Session;
  /** The draft the address reads in the reader place (`draftView`), beside the Drafts list. */
  draft?: MailDraftReaderData;
}) {
  const locale = useLocale();
  const text = createMemo(() => mailV2Messages.resolve([locale()]).t);
  const c = () => props.controller();
  const formatCount = (count: number) => count.toLocaleString(locale());
  const requestUrl = () => mailRouteUrl(c().requestPath());
  const search = () => c().searchControls;
  const listText = createMemo(() => mailConversationListMessages.resolve([locale()]).t);
  // A mailbox that cannot synchronize says so over its list; only its administrators can do something about it.
  const healthNotice = createMemo(() => {
    const health = mailboxHealthPresentation(c().data.mailbox, locale());
    if (!health) return null;
    const { title, message, action, actionLabel } = health;
    const tab = action === "delivery" ? "delivery" : "status";
    return {
      title,
      message,
      tone: health.tone === "warning" ? ("warn" as const) : ("neutral" as const),
      actions:
        actionLabel && c().canAdmin() && !c().assignedOnly()
          ? ([{ label: actionLabel, onClick: () => void c().openSettings(tab) }] as const)
          : undefined,
    };
  });
  /** A list of mail, as conversations or as single messages (not Drafts, the Outbox or Events). */
  const mailList = () => !c().data.draftsMode && !c().data.scheduledMode && !c().data.eventsMode;

  // ── Links open in place ────────────────────────────────────────────────────────────────────────────────────────
  // Rows, tabs and sidebar entries are real links (a new tab, a page before hydration); a plain click opens them in
  // place through the same controller paths as v1's rows, tabs and sidebar.
  const navigateWorkspace: OnNavigate = (nav) => c().navigateWorkspace(nav);
  // A row's "…" and right-click menu: v1's row menu (`mailConversationRowMenuItems`) with the same controller deeds.
  const cloudId = useMailCloudId();
  // "Als Text kopieren": the whole conversation, oldest first, from the reader's own read-only detail.
  const copyConversation = (item: MailListItem) => {
    const conversationId = item.conversationId;
    if (!conversationId) return [];
    return [
      {
        label: text().copyAsText,
        icon: "ti ti-clipboard-text",
        action: () =>
          copyMailAsText({
            messages: () => loadConversationMessages(c().data.mailbox.id, conversationId),
            text: text(),
            dateConfig: props.dateConfig,
          }),
      },
    ];
  };
  // its parts keep their headings ("Schreiben", "Markieren" …), in one column, and the rare ones open beside it, as in
  // the reader's "…"
  const conversationMenu = (item: MailListItem): MenuEntry[] => {
    const words = c().conversationText();
    const entries = mailV2SectionEntries(
      mailConversationRowMenuItems({
        t: words,
        item,
        canWrite: c().canWrite(),
        currentUserId: props.session.currentUserId,
        spamAction: spamActionForConversation({
          viewFolderId: c().data.folderId,
          activeFolderIds: item.activeFolderIds,
          folders: c().data.folders,
        }),
        actions: {
          itemAction: (target, actionId) => {
            const resolved = c().actionTargetForItem(target, actionId);
            if (resolved) void c().runAction(actionId, { targets: [resolved] });
          },
          manageTags: c().manageConversationTags,
          merge: c().assignedOnly()
            ? undefined
            : (target) => {
                if (target.conversationId)
                  void c().mergeConversation({ conversationId: target.conversationId, revision: target.revision, subject: target.subject });
              },
          respond: (target, intent, options) => void c().respondToItem(target, intent, options),
          assignToMe: c().canAssign() && c().sharedMailbox() && props.session.currentUserId ? c().assignItemToMe : undefined,
          assigneeNames: c().assigneeNames,
          setCompletion: c().setItemCompletion,
        },
        other: [...copyConversation(item), ...cloudId.actions({ conversationId: item.conversationId })],
      }),
      {},
    );
    // Choosing a row starts a selection (cloud-dev/mail-v3-study v3, V2: the list has no box of its own above it). Its box
    // shows under the pointer and the keyboard's focus; on a touch screen, which has neither, this is the way in.
    const select: MenuEntry[] =
      c().canWrite() && item.conversationId && !selecting()
        ? [{ label: text().selectConversation, icon: "square-check", onClick: () => c().toggleConversationSelection(item, false) }]
        : [];
    return [...select, ...mailV2RareAsSubmenus(entries, [words.conversationSection, words.link, words.other])];
  };
  const openRow = (nav: LinkNavigateEvent, item: MailListItem) =>
    c().navigateConversation(nav.href, item, nav.event.detail === 0 ? "keyboard" : "pointer", nav);
  const overviewText = createMemo(() => mailOverviewMessages.resolve([locale()]).t);
  const phone = usePhone();
  // The filter menu at the search field, v1's (F9): what narrows the list, all in the URL.
  const filter = createMailSearchFilterMenu({
    chooseFieldsBeforeTyping: true,
    get draftsMode() {
      return c().data.draftsMode;
    },
    get requestUrl() {
      return c().requestPath();
    },
    get search() {
      return c().data.search;
    },
    get folderId() {
      return c().data.folderId;
    },
    get folders() {
      return c().data.folders;
    },
    get localTags() {
      return c().data.localTags;
    },
    get quickSearch() {
      return c().searchControls;
    },
    onEditSearch: (state, source) => {
      c().searchControls.cancelPending();
      c().searchControls.edit(state, source);
    },
    onOpenHref: (href) => {
      c().searchControls.cancelPending();
      void c().openWorkspaceHref(href, true);
    },
  });
  const chips = createMemo(filter.chips);
  const searchKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !isComposingKey(event)) search().submitSearch(event);
  };

  // ── Sidebar ────────────────────────────────────────────────────────────────────────────────────────────────────
  // The group's "…": a new mailbox and the deleted ones, v1's deeds of the mailbox list.
  const contactDirectory = useMailContactDirectory();
  const canCreate = () => Boolean(props.session.currentUserId);
  const management = createMailboxManagement({
    get canCreate() {
      return canCreate();
    },
    get currentUserEmail() {
      return props.session.currentUserEmail;
    },
    contactDirectory,
  });
  const rowMenu = createMailboxActions({
    preferences: props.shell.preferences,
    mailboxes: props.shell.mailboxes,
    openId: () => c().data.mailbox.id,
    assignedOnly: () => c().assignedOnly(),
    eventsBadge: () => c().eventsEntry()?.badge,
    // Conversations or single messages: the choice belongs to a list of mail, and it is the way back from either.
    display: () =>
      mailList()
        ? {
            label: text().display,
            icon: "list",
            items: [
              {
                title: listText().chooseListView,
                choice: c().data.listMode,
                onChoose: (value) => c().updateListMode(value === "messages" ? "messages" : "conversations"),
                items: [
                  { value: "conversations", label: listText().conversationView },
                  { value: "messages", label: listText().messageView },
                ],
              },
            ],
          }
        : undefined,
    openMailbox: props.shell.openMailbox,
    settings: (id) => {
      if (id === c().data.mailbox.id) void c().openSettings("details");
      else void management.openSettings(id);
    },
  });
  const mailboxMenu = () => rowMenu(c().data.mailbox.id, c().data.mailbox.name);
  const navGroups = createMemo(() => {
    const data = c().data;
    return mailV2NavGroups({
      heading: {
        label: text().mailboxes,
        action: {
          label: text().manageMailboxes,
          items: [
            ...(canCreate()
              ? [
                  {
                    label: c().sidebarText().newMailbox,
                    icon: "mail-plus",
                    disabled: management.creating(),
                    onClick: () => void management.createMailbox(),
                  },
                ]
              : []),
            {
              label: overviewText().deletedMailboxes,
              icon: "trash",
              danger: false, // shows what is deleted
              disabled: management.restoring(),
              onClick: () => void management.openDeletedMailboxes(),
            },
          ],
        },
      },
      locale: locale(),
      open: {
        id: data.mailbox.id,
        name: data.mailbox.name,
        folders: c().listCounts().folders,
        canWrite: c().canWrite(),
        scheduledCount: data.scheduledCount,
        sendProblems: {
          label: c().sidebarText().sendProblems,
          count: data.viewCounts.send_problems,
          active: data.activeView === "send_problems",
        },
        current: {
          // a search runs through the whole mailbox, which stays marked while it shows its hits (V6)
          folderId: data.folderId,
          scheduled: data.scheduledMode,
        },
        // The open mailbox's Code (administrators always, others once Core said they may see it).
        code: mailCodeEntry({
          mailboxAdmin: c().canAdmin() && !c().assignedOnly(),
          attention: data.codeAttention ?? null,
          active: false,
        }),
      },
      mailboxes: props.shell.mailboxes,
      preferences: props.shell.preferences,
      labels: { scheduled: c().sidebarText().scheduled, more: c().sidebarText().more, automations: text().automations },
      openView: navigateWorkspace,
      openMailbox: props.shell.openMailbox,
      rowMenu,
    });
  });
  // The hidden mailboxes.
  const navFoot = createMemo(() =>
    mailV2NavFoot({
      open: { id: c().data.mailbox.id, name: c().data.mailbox.name },
      mailboxes: props.shell.mailboxes,
      preferences: props.shell.preferences,
      hiddenLabel: (count) => text().hidden({ count }),
      openMailbox: props.shell.openMailbox,
      rowMenu,
    }),
  );

  // ── Head ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const tabs = createMemo((): Tab[] => {
    const data = c().data;
    const unread = data.search.expression?.type === "unread" && !data.query && !data.savedViewId;
    const current = unread ? "unread" : c().currentTab();
    const all = c().viewTabs();
    const shown = all.filter((tab) => HEAD_TABS.has(tab.id));
    const other = all.filter((tab) => !HEAD_TABS.has(tab.id));
    const openFurther = other.find((tab) => tab.id === current);
    // The open view joins the strip. Tabs folds it into the menu itself if it runs out of room.
    const further = other.filter((tab) => tab !== openFurther);
    const filter: MailSearchState = { expression: { type: "unread" }, sort: "newest" };
    // A folder's count is a count of messages. Only count conversations when we have the whole mailbox list.
    const complete =
      !data.folderId &&
      !data.activeView &&
      !data.savedViewId &&
      !data.query &&
      !data.search.expression &&
      !data.nextListCursor &&
      !data.listError;
    return [
      ...shown.map((tab) => ({
        label: tab.id === "needs_action" ? text().openView : tab.id === "waiting" ? text().waitingView : tab.label,
        count: tab.count,
        href: tab.href,
        onNavigate: navigateWorkspace,
        current: tab.id === current,
      })),
      {
        label: c().sidebarText().unread,
        href: buildMailSearchHref(requestUrl(), { search: JSON.stringify(filter) }),
        onNavigate: navigateWorkspace,
        current: unread,
        count: complete
          ? c()
              .listView()
              .items.filter((item) => item.unread).length
          : undefined,
      },
      ...(openFurther
        ? [{ label: openFurther.label, count: openFurther.count, href: openFurther.href, onNavigate: navigateWorkspace, current: true }]
        : []),
      // "Weitere +N": the views that wait behind it, each opening in place like a tab.
      ...(further.length > 0
        ? [
            {
              label: text().moreViews,
              count: `+${further.length}`,
              menu: further.map((tab) => ({
                label: tab.label,
                meta: tab.count === undefined ? undefined : String(tab.count),
                href: tab.href,
                onNavigate: navigateWorkspace,
              })),
            },
          ]
        : []),
    ];
  });
  const eventsLead = createMailEventsLead({
    get filter() {
      return c().eventsFilter();
    },
    get page() {
      return c().data.eventsPage;
    },
    get currentUserId() {
      return props.session.currentUserId;
    },
  });
  /** Drafts and the Outbox: entries of their own, not conversations. */
  const composeHref = () => `/app/mail/compose?mailbox=${c().data.mailbox.id}&autostart=1`;
  // a new message starts in place, with the progress said for screen readers; the compose page is the way without script
  const startComposeHere = () => {
    if (!c().composeStarting()) announce(c().t().preparingMessage);
    void c().startCompose({ fallback: () => void swapPage(composeHref()), progressToast: false });
  };
  // the main action at the top of the sidebar (HEAD RULE): a plain click starts it in place, any other opens the page
  const newMessage = () =>
    c().canWrite() && !c().assignedOnly()
      ? { label: c().sidebarText().compose, icon: "pencil", href: composeHref(), onNavigate: () => startComposeHere() }
      : undefined;
  const listPrimary = () => !c().data.selectedConversationId && !props.draft && newMessage();
  // Hydrate the server's sentence first. On a phone the floating button then owns the compose action.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));

  // ── List ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const items = () => c().listView().items;
  // What the empty list is: a search or filter without a match, a view, all mail (no folder: the mailbox's start), the
  // inbox, or another folder.
  const emptyList = (): MailListEmpty => {
    const data = c().data;
    if (data.query || data.search.expression) return { kind: "search", query: data.query };
    if (data.activeView || data.savedViewId) return { kind: "view" };
    const role = data.folderId
      ? (c()
          .listCounts()
          .folders.find((entry) => entry.id === data.folderId)?.role ?? null)
      : "all";
    if (role !== "all" && role !== "inbox") return { kind: "folder", role };
    const compose = mounted() && phone() && listPrimary() ? undefined : newMessage();
    const counts = c().data.doneTodayCounts;
    return {
      kind: role,
      compose,
      done: { today: counts.doneToday, automated: counts.doneByAutomation },
    };
  };
  const conversations = () => c().data.listMode === "conversations" && mailList();
  /** A search or a filter of the list: its head row says its hits instead of the figure (V6). */
  const searching = () => Boolean(c().data.query || c().data.search.expression);
  /** The hits' head row stands over hits only: without one the empty place says so and clears the search. */
  const hits = () => mailList() && searching() && items().length > 0;
  /** How many messages the Outbox holds; at none its row above the list goes, the empty place says it. */
  const waiting = () => c().data.scheduledPage?.total ?? c().data.scheduledCount;
  /** The words searched for, which the rows mark where they stand (V6): free words, not a field's "from:" and the like. */
  const searchTerms = createMemo(() =>
    [
      ...new Set(
        c()
          .data.query.split(/\s+/)
          .map((word) => word.replace(/^["„“”']+|["„“”']+$/g, "")),
      ),
    ].filter((word) => word.length >= 2 && !word.includes(":")),
  );
  const selectionCount = () => c().selectedConversationIds().size;
  const selecting = () => c().canWrite() && c().selectionMode() && selectionCount() > 0;
  // Read in the component's scope: a row reads it in its key handler, outside any owner, where a conditional prop would
  // make a memo on every read that is never disposed
  const listSelection = createMemo(() =>
    c().canWrite()
      ? {
          active: selecting(),
          selected: (item: MailListItem) => Boolean(item.conversationId && c().selectedConversationIds().has(item.conversationId)),
          toggle: (item: MailListItem, range: boolean) => c().toggleConversationSelection(item, range),
        }
      : undefined,
  );
  // The selection's bar offers v1's: Done, Archive, Delete, Unread, Later, Assign, Move, Tags, then Spam, Flag and Read,
  // which the status row folds into its "…" where they do not fit. Nothing runs while one of them is on its way.
  const bulkText = createMemo(() => mailMailboxViewMessages.resolve([locale()]).t);
  const busy = () => c().changingView() || c().laterPending() || c().completion.loading();
  const bulkAction = (actionId: MailActionId): Action => ({
    label: mailBulkActionLabel(bulkText(), actionId),
    icon: getMailAction(actionId).icon.replace(/^ti\s+ti-/, ""),
    danger: getMailAction(actionId).destructive,
    disabled: busy(),
    onClick: () => void c().runAction(actionId),
  });
  const later = (label: string, icon: string, until: (presets: ReturnType<typeof mailLaterPresets>) => string): Action => ({
    label: `${bulkText().bulkLater}: ${label}`,
    icon,
    disabled: busy(),
    onClick: () => void c().snoozeSelection(until(mailLaterPresets(new Date()))),
  });
  const selectionActions = (): Action[] => [
    { label: text().done_, icon: "check", disabled: busy(), onClick: () => void c().completeSelection() },
    bulkAction("archive"),
    bulkAction("trash"),
    bulkAction("mark_unread"),
    later(bulkText().laterTomorrow, "sun", (presets) => presets.tomorrow),
    later(bulkText().laterMonday, "calendar-week", (presets) => presets.monday),
    ...(c().canAssign()
      ? [{ label: bulkText().assign, icon: "user-plus", disabled: busy(), onClick: () => void c().assignSelection() }]
      : []),
    bulkAction("move"),
    ...(c().assignedOnly()
      ? []
      : [{ label: bulkText().addTags, icon: "tags", disabled: busy(), onClick: () => void c().addTagsToSelection() }]),
    bulkAction(c().selectedInJunk() ? "not_spam" : "junk"),
    bulkAction(c().selectedFlagged() ? "unflag" : "flag"),
    bulkAction("mark_read"),
  ];

  const selectionMenu = (folded: readonly MenuItem[]): MenuEntry[] => {
    const trash = bulkAction("trash").label;
    const items = folded.filter((item) => item.label !== trash);
    const danger = folded.filter((item) => item.label === trash).map((item) => ({ ...item, danger: true }));
    if (folded.length <= 7) return [...items, ...danger];
    const markLabels = new Set([
      bulkAction("mark_read").label,
      bulkAction("mark_unread").label,
      bulkAction("flag").label,
      bulkAction("unflag").label,
    ]);
    const organizeLabels = new Set([bulkAction("move").label, bulkAction("junk").label, bulkAction("not_spam").label, bulkText().addTags]);
    const marks = items.filter((item) => markLabels.has(item.label));
    const organize = items.filter((item) => organizeLabels.has(item.label));
    const first = items.filter((item) => !markLabels.has(item.label) && !organizeLabels.has(item.label));
    return [
      ...first,
      { title: c().conversationText().organize, items: organize },
      { title: c().conversationText().mark, items: marks },
      ...danger,
    ];
  };
  const showTabs = () => conversations() && !c().data.folders.some((folder) => folder.id === c().data.folderId && folder.role === "sent");
  // With tabs the same search stays in the head through every width. Other folders keep their full-width search.
  const [tabular, setTabular] = createSignal<boolean>();
  const showTabular = (wide: boolean) => {
    setTabular(wide);
    // Closing the reader reveals its row before the width observer moves search
    // above the list. Keep that focused row above the new bottom of the pane.
    if (wide) {
      const row = document.activeElement?.closest<HTMLElement>("[data-scroll-preserve^=mail-list-] [data-virtual-key]");
      if (row)
        queueMicrotask(() => {
          if (row.contains(document.activeElement)) row.scrollIntoView({ block: "nearest" });
        });
    }
  };
  const filterButton = (wideOnly = false) => (
    <Menu wideOnly={wideOnly} icon="adjustments-horizontal" label={filter.label()} items={mailV2MenuEntries(filter.items())} />
  );
  const searchField = () => (
    <Input
      type="search"
      icon="search"
      label={text().search}
      placeholder={text().search}
      ref={(input) => {
        if (input instanceof HTMLInputElement)
          queueMicrotask(() => {
            if (input.isConnected) search().inputRef(input);
          });
      }}
      value={search().searchValue()}
      onInput={(value) => search().stageSearch(value)}
      onKeyDown={searchKey}
      end={filterButton(true)}
    />
  );
  return (
    <>
      <V2WorkspaceNavigation label={c().data.mailbox.name} groups={navGroups().phone} foot={navFoot()} />
      <Workspace
        sidebarLabel={text().sidebarWidth}
        // The reader opens beside the list: the workspace keeps room for it, open or not, so opening a mail never
        // moves the sidebar between column and drawer, and its place says so while none is open (#4123).
        detail
        // With no mail open, the list takes the reader's place and reads like a table, one line per mail
        // (cloud-dev/mail-v3-study v3, V3); a mail opens beside it again.
        detailEmpty={{ widen: true }}
        // the floating New on the phone belongs to the list: an open conversation has its own foot (the mockup)
        primary={listPrimary() ? { label: text().newShort, icon: "pencil", href: composeHref() } : undefined}
        sidebar={<MailNavMailbox navigation={navGroups()} actions={[c().mailboxMenu.refresh]} primary={newMessage()} foot={navFoot()} />}
        head={
          <>
            <Show when={!tabular() || showTabs()}>
              <Bar
                start={
                  <Show when={showTabs()}>
                    <Tabs label={text().views} items={tabs()} />
                  </Show>
                }
                end={
                  <>
                    {searchField()}
                    <Canvas label={c().data.mailbox.name}>
                      <div class="mail-head-actions">
                        <span class="mail-phone-filter">{filterButton()}</span>
                        <Menu items={mailboxMenu()} />
                      </div>
                    </Canvas>
                  </>
                }
              />
            </Show>
            <Show when={tabular() !== false && !showTabs()}>
              <Canvas label={text().search}>
                <div class="mail-rp list-search with-menu">
                  {searchField()}
                  <Menu items={mailboxMenu()} />
                </div>
              </Canvas>
            </Show>
          </>
        }
      >
        <Pane.Split>
          <Pane
            label={text().listWidth}
            onTabularChange={showTabular}
            width={{ min: 320, default: 432, wide: "table" }}
            scrollKey={`mail-list-${c().data.mailbox.id}`}
            head={
              chips().length || search().validationError() || hits() ? (
                <>
                  <Show when={chips().length > 0}>
                    <Bar
                      start={
                        <Inline wrap>
                          <For each={chips()}>
                            {(chip) => <Chip remove={{ name: chip.label, onClick: chip.remove }}>{chip.label}</Chip>}
                          </For>
                        </Inline>
                      }
                    />
                  </Show>
                  <Show when={search().validationError()}>
                    <Notice tone="warn">{listText().searchTooLong}</Notice>
                  </Show>
                  <Show when={hits()}>
                    <Canvas label={text().resetSearch}>
                      <SearchHead
                        hits={text().searchHits({ count: formatCount(items().length), more: Boolean(c().data.nextListCursor) })}
                        scope={text().searchScope({ query: c().data.query, place: c().data.mailbox.name })}
                        reset={{
                          label: text().resetSearch,
                          href: buildMailSearchClearHref(requestUrl()),
                          onNavigate: c().navigateWorkspace,
                        }}
                      />
                    </Canvas>
                  </Show>
                </>
              ) : undefined
            }
            // Conversations have a status row only while a selection is under way: its box chooses all, its deeds act
            // on the chosen ones (V2). Drafts, the Outbox and Events keep theirs, which names them.
            status={
              <Show when={(!mailList() && !c().data.draftsMode && !(c().data.scheduledMode && waiting() === 0)) || selecting()}>
                <StatusRow
                  select={
                    c().canWrite() &&
                    !c().data.draftsMode &&
                    !c().data.scheduledMode &&
                    !c().data.eventsMode &&
                    items().some((item) => item.conversationId)
                      ? {
                          label: c().t().selectAllConversations,
                          checked: selectionCount() === 0 ? false : c().allConversationsSelected() ? true : "mixed",
                          onChange: () => c().toggleAllConversations(),
                        }
                      : undefined
                  }
                  loading={c().data.eventsMode ? c().eventsLoading() : undefined}
                  filters={
                    c().data.eventsMode ? (
                      <MailEventsFiltersV2
                        requestPath={c().requestPath()}
                        filter={c().eventsFilter()}
                        page={c().data.eventsPage}
                        currentUserId={props.session.currentUserId}
                        onOpenHref={(href) => void c().openWorkspaceHref(href, true)}
                      />
                    ) : undefined
                  }
                  lead={
                    // Drafts name their place and count once (mockup 05: "Entwürfe · 2"); the Outbox says what waits; Events
                    // name themselves and the filter that is set
                    c().data.eventsMode
                      ? eventsLead(c().data.listTitle)
                      : c().data.draftsMode
                        ? `${c().data.listTitle} · ${formatCount(c().data.draftsPage?.total ?? 0)}`
                        : c().data.scheduledMode
                          ? c().conversationText().waitingForDelivery({ count: waiting() })
                          : // conversations show this row only while a selection is under way, whose count stands here
                            c().data.listTitle
                  }
                  selection={
                    selecting()
                      ? {
                          count:
                            selectionCount() >= MAX_MAIL_CONVERSATION_SELECTION
                              ? text().limitReached({ count: formatCount(selectionCount()) })
                              : text().selected({ count: formatCount(selectionCount()) }),
                          actions: selectionActions(),
                          menu: selectionMenu,
                          clear: { label: text().clearSelection, onClick: () => c().exitHeadSelection() },
                        }
                      : undefined
                  }
                />
              </Show>
            }
          >
            <Show when={healthNotice()}>
              {(notice) => (
                <Notice tone={notice().tone} title={notice().title} actions={notice().actions}>
                  {notice().message}
                </Notice>
              )}
            </Show>
            <Show when={c().liveUnavailable()}>
              <Notice tone="warn" actions={[{ label: text().retry, onClick: () => location.reload() }]}>
                {listText().updatesPaused}
              </Notice>
            </Show>
            <Switch
              fallback={
                <MailListV2
                  items={items()}
                  requestPath={c().requestPath()}
                  selectedConversationId={c().data.selectedConversationId}
                  selectedMessageId={c().data.selectedMessageId}
                  dateConfig={props.dateConfig}
                  error={c().data.listError}
                  empty={emptyList()}
                  paging={c().workspaceQuery}
                  bindList={props.shell.bindList}
                  assigneeNames={c().assigneeNames}
                  text={text()}
                  label={c().t().conversationList}
                  menu={conversationMenu}
                  readToggle={(item) => {
                    if (!c().canWrite()) return;
                    const action = item.unread ? "mark_read" : "mark_unread";
                    const target = c().actionTargetForItem(item, action);
                    if (!target) return;
                    return {
                      disabled: c().structureMutationLoading(),
                      onClick: () => void c().runAction(action, { targets: [target] }),
                    };
                  }}
                  onOpen={openRow}
                  onClearSearch={(nav) => c().navigateWorkspace(nav, true)}
                  // The box beside the sender and Space on the link select the conversation.
                  selection={listSelection()}
                  hits={searchTerms()}
                  onRetry={() => void c().refreshList()}
                />
              }
            >
              <Match when={c().data.draftsMode}>
                <MailDraftsListV2
                  mailboxId={c().data.mailbox.id}
                  openDraftId={props.draft?.draftId ?? null}
                  canWrite={c().canWrite()}
                  requestPath={c().requestPath()}
                  query={c().data.query}
                  page={c().data.draftsPage ?? { items: [], nextCursor: null, total: 0 }}
                  error={c().data.draftsError}
                  dateConfig={props.dateConfig}
                  label={c().conversationText().draftListLabel({ title: c().data.listTitle })}
                  text={text()}
                  onOpenWindow={navigateWorkspace}
                  onRefresh={c().requireWorkspaceReconcile}
                  onRetry={() => void c().refreshList()}
                  onLoadMore={() => void c().loadMoreConversations(c().requestPath())}
                />
              </Match>
              <Match when={c().data.eventsMode}>
                <MailEventsListV2
                  requestPath={c().requestPath()}
                  feed={c().eventsFeed}
                  page={c().data.eventsPage}
                  filter={c().eventsFilter()}
                  error={c().data.eventsError}
                  loading={c().eventsLoading()}
                  selectedConversationId={c().data.selectedConversationId}
                  currentUserId={props.session.currentUserId}
                  dateConfig={props.dateConfig}
                  now={props.session.now}
                  localTags={c().data.localTags}
                  text={text()}
                  onOpenHref={(href) => void c().openWorkspaceHref(href, true)}
                  onOpenConversation={(nav, conversationId, subject) => c().openEventConversation(nav.href, conversationId, subject, nav)}
                  onRetry={() => void c().reconcileWorkspace()}
                />
              </Match>
              <Match when={c().data.scheduledMode}>
                <MailScheduledListV2
                  mailboxId={c().data.mailbox.id}
                  canWrite={c().canWrite()}
                  page={c().data.scheduledPage ?? { items: [], nextCursor: null, total: c().data.scheduledCount }}
                  error={c().data.scheduledError}
                  dateConfig={props.dateConfig}
                  label={c().conversationText().scheduled}
                  text={text()}
                  onRefresh={c().requireWorkspaceReconcile}
                  onRetry={() => void c().refreshList()}
                  onLoadMore={() => void c().loadMoreConversations(c().requestPath())}
                />
              </Match>
            </Switch>
          </Pane>
          <Show
            when={c().readerOpen()}
            fallback={<Show when={props.draft}>{(draft) => <MailDraftReaderV2 draft={draft()} mailboxId={c().data.mailbox.id} />}</Show>}
          >
            <MailReaderV2 controller={c()} dateConfig={props.dateConfig} text={text()} session={props.session} />
          </Show>
        </Pane.Split>
      </Workspace>
    </>
  );
}
