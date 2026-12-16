import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { announce, type DropdownItem, useLocale } from "@k2b/ui";
import {
  type Action,
  Bar,
  Canvas,
  Input,
  Menu,
  type MenuEntry,
  Nav,
  type NavGroup,
  type NavItem,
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
import { type Accessor, createComputed, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import type { MailListItem } from "../../../service/workspace";
import { mailOverviewMessages } from "../../mail-overview-messages";
import type { MailSidebarMailbox } from "../../mail-sidebar-types";
import type { MailboxController, MailWorkspaceDom } from "../../mail-workspace";
import { mailBulkActionLabel, mailLaterPresets } from "../MailBulkActionBar";
import { createMailSearchFilterMenu } from "../MailWorkspaceHead";
import { getMailAction, type MailActionId, spamActionForConversation } from "../mail-actions";
import { useMailCloudId } from "../mail-cloud-id";
import { mailCodeEntry } from "../mail-code-entry";
import { useMailContactDirectory } from "../mail-contact-directory-context";
import { mailConversationRowMenuItems } from "../mail-conversation-menu";
import { MAX_MAIL_CONVERSATION_SELECTION } from "../mail-conversation-selection";
import { buildVisibleMailFolderTree, flattenMailFolderTree } from "../mail-folder-tree";
import { mailListRowKey } from "../mail-list-projection";
import { createMailboxManagement } from "../mail-mailbox-management";
import type { MailboxPreferences } from "../mail-mailbox-preferences";
import { mailMailboxViewMessages } from "../mail-mailbox-view-messages";
import { buildMailSearchClearHref, buildMailSelectionHref, mailRouteUrl } from "../mail-navigation";
import { ListHero, SearchHead } from "./MailboxPort";
import { type MailDraftReaderData, MailDraftReaderV2 } from "./MailDraftReaderV2";
import MailDraftsListV2 from "./MailDraftsListV2";
import MailEventsListV2, { createMailEventsLead, MailEventsFiltersV2 } from "./MailEventsListV2";
import MailListV2, { type MailListEmpty } from "./MailListV2";
import MailReaderV2 from "./MailReaderV2";
import type { MailV2Session } from "./MailReplyV2";
import MailScheduledListV2 from "./MailScheduledListV2";
import { copyMailAsText, loadConversationMessages } from "./mail-copy-text-action";
import { mailV2MenuEntries, mailV2RareAsSubmenus, mailV2SectionEntries } from "./mail-v2-menu";
import { mailV2Messages } from "./mail-v2-messages";
import { mailV2NavFoot, mailV2NavItems } from "./mail-v2-nav";

/** The head shows these views as tabs; the others wait under "More". */
const HEAD_TABS = new Set(["all", "needs_action", "mine", "waiting"]);

/**
 * Where the v2 rows stand in the DOM, for the controller's focus and keys. A row opens its conversation through its
 * own link, so that link's href names it; the list registers the href of each row key while it renders. The link
 * takes the focus; the whole row holds it.
 */
export const createMailV2Dom = (): { dom: MailWorkspaceDom; rows: Map<string, string> } => {
  const rows = new Map<string, string>();
  const link = (href: string | undefined) =>
    href ? document.querySelector<HTMLElement>(`[data-k2-workspace] [data-k2-part="Row"] a[href="${CSS.escape(href)}"]`) : null;
  return {
    rows,
    dom: {
      row: (rowKey) => link(rows.get(rowKey)),
      entry: (item) => link(rows.get(mailListRowKey(item)))?.closest<HTMLElement>('[data-k2-part="Row"]') ?? null,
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
    },
  };
};

export type MailV2Shell = {
  mailboxes: MailSidebarMailbox[];
  preferences: MailboxPreferences;
  rows: Map<string, string>;
  /** Opens a mailbox in place (the shown one again at its start); a failed switch loads its page. */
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
  const [search, setSearch] = createSignal(c().data.query);
  /** The address of the search the field sent last with Enter, while it is on its way. */
  let sent: { route: string } | null = null;
  const routeKey = (href: string) => {
    const url = mailRouteUrl(href);
    return `${url.pathname}${url.search}`;
  };
  // The field shows the page's search: each route the page takes (another mailbox, folder or view, Back and Forward)
  // brings its own text, also one with the same search, and words typed but not sent go. Only the field's own search is
  // no newer intent than the words typed while it was on its way: they stay, and the caret too.
  createComputed(
    on(
      () => [c().requestPath(), c().data.query] as const,
      ([route, query]) => {
        const own = sent !== null && routeKey(route) === sent.route;
        sent = null;
        if (!own) setSearch(query);
      },
      { defer: true },
    ),
  );

  // ── Links open in place ────────────────────────────────────────────────────────────────────────────────────────
  // Rows, tabs and sidebar entries are real links (a new tab, a page before hydration); a plain click opens them in
  // place through the same controller paths as v1's rows, tabs and sidebar.
  const openView: OnNavigate = (nav) => c().navigateWorkspace(nav);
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
    c().navigateConversation(nav.href, item, nav.event.detail === 0 ? "keyboard" : "pointer");
  // The head's "…": the open mailbox's rare deeds, v1's mailbox menu (settings, health, details, …), led by pinning and
  // hiding it, as v1's open sidebar row offers them.
  const overviewText = createMemo(() => mailOverviewMessages.resolve([locale()]).t);
  const phone = usePhone();
  const mailboxMenu = () => {
    const id = c().data.mailbox.id;
    const name = c().data.mailbox.name;
    const preferences = props.shell.preferences;
    const pinned = preferences.isPinned(id);
    const own: DropdownItem[] = [
      {
        items: preferences.isHidden(id)
          ? [{ label: overviewText().showMailbox({ name }), icon: "ti ti-eye", action: () => preferences.change(id, "hidden", false) }]
          : [
              {
                label: pinned ? overviewText().unpinMailbox({ name }) : overviewText().pinMailbox({ name }),
                icon: pinned ? "ti ti-flag-off" : "ti ti-flag",
                action: () => preferences.change(id, "pinned", !pinned),
              },
              { label: overviewText().hideMailbox({ name }), icon: "ti ti-eye-off", action: () => preferences.change(id, "hidden", true) },
            ],
      },
    ];
    // Events is the mailbox's log, no work view: it opens from here, in place (cloud-dev/mail-v3-study v3, V9)
    const events = c().eventsEntry();
    const log: MenuEntry[] = events
      ? [
          {
            label: events.label,
            icon: "history",
            href: events.href,
            onNavigate: openView,
            ...(events.badge ? { meta: events.badge } : {}),
          },
          "separator",
        ]
      : [];
    // On the phone the head's search folds into the shell's bar, and with it the filter at its end: the "…" carries
    // the filter there, so Kept and the sort by activity stay in reach (V9).
    const filtering: MenuEntry[] = phone()
      ? [{ label: filter.label(), icon: "adjustments-horizontal", items: mailV2MenuEntries(filter.items()) }, "separator"]
      : [];
    const display: MenuEntry[] = mailList()
      ? [
          {
            label: text().display,
            icon: "list",
            items: [
              {
                title: c().listText().chooseListView,
                choice: c().data.listMode,
                onChoose: (value) => c().updateListMode(value === "messages" ? "messages" : "conversations"),
                items: [
                  { value: "conversations", label: c().listText().conversationView },
                  { value: "messages", label: c().listText().messageView },
                ],
              },
            ],
          },
        ]
      : [];
    return [...filtering, ...display, ...log, ...mailV2MenuEntries([...own, ...c().mailboxMenu.sections()])];
  };
  // The filter menu at the search field, v1's (F9): what narrows the list, all in the URL.
  const filter = createMailSearchFilterMenu({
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
      void c().openWorkspaceHref(href);
    },
  });
  // Enter in the head's search field searches the mailbox, as v1's search field does.
  const searchKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isComposingKey(event)) return;
    event.preventDefault();
    const query = search().trim();
    const href = c().searchControls.quickSearchHref(query);
    if (!href) return;
    const request = { route: routeKey(href) };
    sent = request;
    void c()
      .openWorkspaceHref(href)
      // failed, or the page already showed it: nothing of the field's is on its way anymore
      .finally(() => {
        if (sent === request) sent = null;
      });
  };

  // ── Sidebar ────────────────────────────────────────────────────────────────────────────────────────────────────
  // Each mailbox's own deeds at its row's "…", as v1's sidebar rows offer them: pin or release it, hide or show it.
  const rowMenu = (id: string, name: string): MenuEntry[] => {
    const preferences = props.shell.preferences;
    if (preferences.isHidden(id))
      return [{ label: overviewText().showMailbox({ name }), icon: "eye", onClick: () => preferences.change(id, "hidden", false) }];
    const pinned = preferences.isPinned(id);
    return [
      {
        label: pinned ? overviewText().unpinMailbox({ name }) : overviewText().pinMailbox({ name }),
        icon: pinned ? "flag-off" : "flag",
        onClick: () => preferences.change(id, "pinned", !pinned),
      },
      { label: overviewText().hideMailbox({ name }), icon: "eye-off", onClick: () => preferences.change(id, "hidden", true) },
    ];
  };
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
  const navItems = createMemo((): NavItem[] => {
    const data = c().data;
    return mailV2NavItems({
      locale: locale(),
      open: {
        id: data.mailbox.id,
        name: data.mailbox.name,
        folders: flattenMailFolderTree(buildVisibleMailFolderTree(c().listCounts().folders))
          .filter((entry) => !entry.hiddenByParent)
          .map((entry) => entry.folder),
        canWrite: c().canWrite(),
        scheduledCount: data.scheduledCount,
        sendProblems: {
          label: c().sidebarText().sendProblems,
          count: data.viewCounts.send_problems,
          active: data.activeView === "send_problems",
        },
        current: {
          // a search runs through the whole mailbox, which stays marked while it shows its hits (V6)
          root: !data.folderId && !data.scheduledMode && !data.activeView,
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
      openView,
      openMailbox: props.shell.openMailbox,
      rowMenu,
    });
  });
  // The sidebar's entries, also in the shell's phone menu ("Mail ⌄"), where the sidebar gives way.
  const navGroups = createMemo((): NavGroup[] => [
    {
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
            disabled: management.restoring(),
            onClick: () => void management.openDeletedMailboxes(),
          },
        ],
      },
      items: navItems(),
    },
  ]);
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
    const current = c().currentTab();
    const all = c().viewTabs();
    const shown = all.filter((tab) => HEAD_TABS.has(tab.id));
    const further = all.filter((tab) => !HEAD_TABS.has(tab.id));
    const openFurther = further.find((tab) => tab.id === current);
    return [
      ...shown.map((tab) => ({ label: tab.label, count: tab.count, href: tab.href, onNavigate: openView, current: tab.id === current })),
      ...(openFurther
        ? [{ label: openFurther.label, count: openFurther.count, href: openFurther.href, onNavigate: openView, current: true }]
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
                onClick: () => void c().openWorkspaceHref(tab.href),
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
    void c().startCompose({ fallback: () => window.location.assign(composeHref()), progressToast: false });
  };
  // the main action at the top of the sidebar (HEAD RULE): a plain click starts it in place, any other opens the page
  const newMessage = () =>
    c().canWrite() && !c().assignedOnly()
      ? { label: c().sidebarText().compose, icon: "pencil", href: composeHref(), onNavigate: () => startComposeHere() }
      : undefined;

  // ── List ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const items = () => c().listView().items;
  // Where each row's link points, for the controller's focus (createMailV2Dom); kept current before the rows render.
  createComputed(() => {
    props.shell.rows.clear();
    for (const item of items()) props.shell.rows.set(mailListRowKey(item), buildMailSelectionHref(requestUrl(), item));
  });
  // What the empty list is: a search or filter without a match, a view, all mail (no folder: the mailbox's start), the
  // inbox, or another folder.
  const emptyList = (): MailListEmpty => {
    const data = c().data;
    // a list of conversations says its hits and clears the search in its head row (V6); the empty place adds no second way
    if (data.query || data.search.expression) return { kind: "search", query: data.query, reset: !mailList() };
    if (data.activeView || data.savedViewId) return { kind: "view" };
    const role = data.folderId
      ? (c()
          .listCounts()
          .folders.find((entry) => entry.id === data.folderId)?.role ?? null)
      : "all";
    if (role !== "all" && role !== "inbox") return { kind: "folder", role };
    // the main action the sidebar and the floating button start; on the phone the floating one stands for it
    const compose = newMessage();
    const counts = c().data.doneTodayCounts;
    return {
      kind: role,
      compose: compose && { ...compose, floats: true },
      done: { today: counts.doneToday, automated: counts.doneByAutomation },
    };
  };
  const mailList = () => !c().data.draftsMode && !c().data.scheduledMode && !c().data.eventsMode;
  // The empty inbox (or all mail) says it once, in its own place (V7): no figure above it.
  const emptyStart = () => {
    if (items().length > 0 || c().data.listError) return false;
    const empty = emptyList();
    return empty.kind === "inbox" || empty.kind === "all";
  };
  /** A search or a filter of the list: its head row says its hits instead of the figure (V6). */
  const searching = () => Boolean(c().data.query || c().data.search.expression);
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
  const busy = () => c().routeLoading() || c().laterPending() || c().completion.loading();
  const bulkAction = (actionId: MailActionId): Action => ({
    label: mailBulkActionLabel(bulkText(), actionId),
    icon: getMailAction(actionId).icon.replace(/^ti\s+ti-/, ""),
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

  return (
    <>
      <V2WorkspaceNavigation label={c().data.mailbox.name} groups={navGroups()} foot={navFoot()} />
      <Workspace
        sidebarLabel={text().sidebarWidth}
        // The reader opens beside the list: the workspace keeps room for it, open or not, so opening a mail never
        // moves the sidebar between column and drawer, and its place says so while none is open (#4123).
        detail
        // With no mail open, the list takes the reader's place and reads like a table, one line per mail
        // (cloud-dev/mail-v3-study v3, V3); a mail opens beside it again.
        detailEmpty={{ widen: true }}
        // the floating New on the phone belongs to the list: an open conversation has its own foot (the mockup)
        primary={
          c().canWrite() && !c().assignedOnly() && !c().data.selectedConversationId && !props.draft
            ? { label: text().newShort, icon: "pencil", href: composeHref() }
            : undefined
        }
        sidebar={<Nav title="Mail" icon="mail" primary={newMessage()} groups={navGroups()} foot={navFoot()} />}
        head={
          <Bar
            // the same head in every folder (mockup 05: Drafts too): the views and the search lead on from here; the list's
            // own head names the place, so the head never repeats it (head only with real value)
            start={<Tabs label={text().views} items={tabs()} />}
            end={
              <>
                <Input
                  type="search"
                  icon="search"
                  label={text().search}
                  placeholder={text().search}
                  value={search()}
                  onInput={setSearch}
                  onKeyDown={searchKey}
                  end={<Menu icon="adjustments-horizontal" label={filter.label()} items={mailV2MenuEntries(filter.items())} />}
                />
                <Menu items={mailboxMenu()} />
              </>
            }
          />
        }
      >
        <Pane.Split>
          <Pane
            label={text().listWidth}
            // The list keeps its width, open mail or not: the reader's empty place holds the rest.
            width={{ min: 320, default: 432 }}
            scrollKey={`mail-list-${c().data.mailbox.id}`}
            // The mockup's figure above a list of conversations: who needs the person today, who waits, and quietly at
            // its end how many were done today. It is the list's one head row (cloud-dev/mail-v3-study v3, V2).
            head={
              c().searchControls.validationError() ? (
                <Notice tone="bad">{c().listText().searchTooLong}</Notice>
              ) : c().data.listError ? undefined : mailList() && searching() ? (
                <Canvas label={text().resetSearch}>
                  <SearchHead
                    hits={text().searchHits({ count: formatCount(items().length), more: Boolean(c().data.nextListCursor) })}
                    scope={text().searchScope({ query: c().data.query, place: c().data.mailbox.name })}
                    reset={{
                      label: text().resetSearch,
                      href: buildMailSearchClearHref(requestUrl()),
                      onOpen: () => void c().openWorkspaceHref(buildMailSearchClearHref(requestUrl())),
                    }}
                  />
                </Canvas>
              ) : mailList() && !c().data.folderId && !c().data.activeView && !c().data.savedViewId && !emptyStart() ? (
                <Canvas label={text().needYouToday}>
                  <ListHero
                    figure={c().data.viewCountsPending ? "–" : formatCount(c().data.viewCounts.needs_action)}
                    title={text().needYouToday}
                    line={
                      !c().data.viewCountsPending && c().data.viewCounts.waiting > 0
                        ? text().waitingCount({ count: c().data.viewCounts.waiting })
                        : undefined
                    }
                    aside={
                      c().data.doneTodayCounts.doneToday > 0
                        ? {
                            before: text().doneTodayBefore,
                            value: formatCount(c().data.doneTodayCounts.doneToday),
                            after: text().doneTodayAfter,
                          }
                        : undefined
                    }
                  />
                </Canvas>
              ) : undefined
            }
            // Conversations have a status row only while a selection is under way: its box chooses all, its deeds act
            // on the chosen ones (V2). Drafts, the Outbox and Events keep theirs, which names them.
            status={
              <Show when={!mailList() || selecting()}>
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
                        onOpenHref={(href) => void c().openWorkspaceHref(href)}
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
                          ? c()
                              .conversationText()
                              .waitingForDelivery({ count: c().data.scheduledPage?.total ?? c().data.scheduledCount })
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
                          clear: { label: text().clearSelection, onClick: () => c().exitHeadSelection() },
                        }
                      : undefined
                  }
                />
              </Show>
            }
          >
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
                  nextCursor={c().data.nextListCursor}
                  assigneeNames={c().assigneeNames}
                  text={text()}
                  label={c().t().conversationList}
                  menu={conversationMenu}
                  onOpen={openRow}
                  // every row can be chosen (its box under the pointer, Space on the row); while a selection is under way
                  // the boxes stand on every row
                  selection={listSelection()}
                  hits={searchTerms()}
                  onRetry={() => void c().refreshList()}
                  onLoadMore={() => void c().loadMoreConversations(c().requestPath())}
                />
              }
            >
              <Match when={c().data.draftsMode}>
                <MailDraftsListV2
                  mailboxId={c().data.mailbox.id}
                  openDraftId={props.draft?.draftId ?? null}
                  canWrite={c().canWrite()}
                  requestPath={c().requestPath()}
                  page={c().data.draftsPage ?? { items: [], nextCursor: null, total: 0 }}
                  error={c().data.draftsError}
                  dateConfig={props.dateConfig}
                  label={c().conversationText().draftListLabel({ title: c().data.listTitle })}
                  text={text()}
                  onOpenWindow={openView}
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
                  onOpenHref={(href) => void c().openWorkspaceHref(href)}
                  onOpenConversation={(href, conversationId, subject) => void c().openEventConversation(href, conversationId, subject)}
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
