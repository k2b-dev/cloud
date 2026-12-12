// Its own entry: the shared islands barrel stays free of the Code page's schemas.

import { type CodePageData, codePageNeedsAttention } from "@k2b/cloud/ssr/code-page";
import CodeProject, { type CodeProjectMenu, type CodeProjectTab, codeProjectPane } from "@k2b/cloud/ssr/code-project";
import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { useLocale } from "@k2b/ui";
import { Canvas, type MenuEntry, Nav, type NavGroup, Pane, Workspace } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { MailContactDirectory } from "../contact-directory-settings";
import type { RetiredRules } from "../service/retired-rules";
import type { MailboxCodePageData } from "../service/workspace";
import { MailContactDirectoryProvider } from "./_components/mail-contact-directory-context";
import { buildVisibleMailFolderTree, flattenMailFolderTree } from "./_components/mail-folder-tree";
import { createMailboxManagement } from "./_components/mail-mailbox-management";
import { createMailboxPreferences } from "./_components/mail-mailbox-preferences";
import { mailSidebarMessages } from "./_components/mail-sidebar-messages";
import MailCodeHistoryV2 from "./_components/v2/MailCodeHistoryV2";
import { CodeBodyPort, RulesPort } from "./_components/v2/mail-code.port";
import { mailboxProjectAccess } from "./_components/v2/mail-code-access";
import { mailV2Messages } from "./_components/v2/mail-v2-messages";
import { mailV2NavFoot, mailV2NavItems } from "./_components/v2/mail-v2-nav";
import type { MailCodeHistoryData } from "./MailCodeHistory";
import MailCodeCatchUp, { type MailCodeCatchUpData, mailCodeCatchUpAvailable, mailCodeCatchUpHref } from "./MailCodeTools";
import { mailCodeV2Messages } from "./mail-code-v2-messages";
import { mailOverviewMessages } from "./mail-overview-messages";
import type { MailSidebarData } from "./mail-sidebar-data";

/** What the address opens: the shared Code view, processing existing mail (`?catchUp=1`), or the retired rules (`?history=1`). */
export type MailCodeTab = "code" | "catchUp" | "history";

/** Mail's own tabs in the shared Code view; their addresses stay `?history=1` and `?catchUp=1`. */
const HISTORY_TAB = "history";
const CATCH_UP_TAB = "catch-up";

/**
 * The automations of one mailbox on UI v2 (mockup cloud-dev/code-ueberall v4, Mail): Mail's sidebar with
 * "Automationen" open under the mailbox's folders, and the shared Code view (`@k2b/cloud/ssr/code-project`) with Mail's
 * own tab "Frühere Regeln" (the retired rules with their last run, then what they did per day) and "Bestehende Mails verarbeiten …" in its "…". Both keep their addresses: `?history=1`
 * opens the retired rules, `?catchUp=1` the step that processes existing mail as a tab while it is open; both are read
 * on the server, so reload and back return to them.
 */
export default function MailboxCodeV2(props: {
  mailbox: MailboxCodePageData;
  sidebar: MailSidebarData;
  code: CodePageData;
  currentUserEmail: string | null;
  contactDirectory: MailContactDirectory;
  tab: MailCodeTab;
  catchUp?: MailCodeCatchUpData;
  history?: MailCodeHistoryData;
  /** The retired rules (`readRetiredRules`): their count on the tab, the table above the history; null for none shown. */
  rules: RetiredRules | null;
}) {
  const locale = useLocale();
  const v = createMemo(() => mailCodeV2Messages.resolve([locale()]).t);
  const nav = createMemo(() => mailV2Messages.resolve([locale()]).t);
  const sidebarText = createMemo(() => mailSidebarMessages.resolve([locale()]).t);
  const overviewText = createMemo(() => mailOverviewMessages.resolve([locale()]).t);
  const preferences = createMailboxPreferences(props.sidebar);
  const open = () => props.mailbox.mailbox;
  const access = () => props.mailbox.access;
  const canWrite = () => access().permission !== "read";
  const assignedOnly = () => access().scope === "assigned";
  const codeHref = () => `/app/mail/${open().id}/code`;
  const title = () => v().title({ name: open().name });

  // ── Sidebar: the same places as the mailbox page, with this mailbox's automations open under its folders ─────────
  const rowMenu = (id: string, name: string): MenuEntry[] => {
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
  const management = createMailboxManagement({
    canCreate: true,
    get currentUserEmail() {
      return props.currentUserEmail;
    },
    get contactDirectory() {
      return props.contactDirectory;
    },
  });
  const navGroups = createMemo((): NavGroup[] => [
    {
      label: nav().mailboxes,
      action: {
        label: nav().manageMailboxes,
        items: [
          {
            label: sidebarText().newMailbox,
            icon: "mail-plus",
            disabled: management.creating(),
            onClick: () => void management.createMailbox(),
          },
          {
            label: overviewText().deletedMailboxes,
            icon: "trash",
            disabled: management.restoring(),
            onClick: () => void management.openDeletedMailboxes(),
          },
        ],
      },
      items: mailV2NavItems({
        locale: locale(),
        open: {
          id: open().id,
          name: open().name,
          folders: flattenMailFolderTree(buildVisibleMailFolderTree(props.mailbox.folders))
            .filter((entry) => !entry.hiddenByParent)
            .map((entry) => entry.folder),
          canWrite: canWrite(),
          scheduledCount: props.mailbox.scheduledCount,
          sendProblems: { label: sidebarText().sendProblems, count: props.mailbox.viewCounts.send_problems, active: false },
          current: { root: false, folderId: null, scheduled: false },
          // The same rule as the mailbox page's dot, from the data this page already has.
          code: { active: true, ...(codePageNeedsAttention(props.code.state) ? { attention: true } : {}) },
        },
        mailboxes: props.sidebar.mailboxes,
        preferences,
        labels: { scheduled: sidebarText().scheduled, more: sidebarText().more, automations: nav().automations },
        rowMenu,
      }),
    },
  ]);
  const navFoot = createMemo(() =>
    mailV2NavFoot({
      open: { id: open().id, name: open().name },
      mailboxes: props.sidebar.mailboxes,
      preferences,
      hiddenLabel: (count) => nav().hidden({ count }),
      rowMenu,
    }),
  );
  // the main action at the top of the sidebar (HEAD RULE): a new message of this mailbox
  const newMessage = () =>
    canWrite() && !assignedOnly()
      ? { label: sidebarText().compose, icon: "pencil", href: `/app/mail/compose?mailbox=${open().id}&autostart=1` }
      : undefined;

  // ── The shared Code view with Mail's own tab and menu entry ──────────────────────────────────────────────────────
  // Mail's addresses name its tab; any other `?tab=` value opens the platform's tabs.
  const code = createMemo(
    (): CodePageData => ({
      ...props.code,
      hostTab: props.tab === "history" ? HISTORY_TAB : props.tab === "catchUp" ? CATCH_UP_TAB : null,
    }),
  );
  // "Lief bis" as a short date in the Code's zone, with the year only when it is not this year's.
  const until = (iso: string | null) => {
    if (!iso) return v().neverRan;
    const zone = props.code.dates.timeZone ?? "UTC";
    const year = (at: string) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone: zone }).format(new Date(at));
    return new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      ...(year(iso) === year(props.code.dates.now) ? {} : { year: "numeric" }),
      timeZone: zone,
    }).format(new Date(iso));
  };
  const rulesTable = (rules: RetiredRules) => (
    <RulesPort
      label={v().tabHistory}
      lead={v().rulesLead}
      columns={{ rule: v().ruleColumn, until: v().untilColumn }}
      rows={rules.items.map((rule) => ({ name: rule.name, until: until(rule.lastRunAt) }))}
      more={rules.total > rules.items.length ? v().rulesMore({ count: rules.total - rules.items.length }) : undefined}
      none={v().rulesNone}
    />
  );
  const tabs = (): CodeProjectTab[] => [
    {
      id: HISTORY_TAB,
      label: v().tabHistory,
      ...(props.rules ? { count: props.rules.total } : {}),
      href: `${codeHref()}?history=1`,
      // read only while the tab is open: the server loads the day's history for `?history=1` alone
      get content() {
        return props.history ? (
          <CodeBodyPort>
            {props.rules ? rulesTable(props.rules) : null}
            <MailCodeHistoryV2 data={props.history} />
          </CodeBodyPort>
        ) : null;
      },
    },
    // Processing existing mail starts from "…"; its step is a tab while its address is open.
    ...(props.tab === "catchUp" && props.catchUp
      ? [
          {
            id: CATCH_UP_TAB,
            label: v().tabCatchUp,
            href: mailCodeCatchUpHref(codeHref()),
            get content() {
              return props.catchUp ? (
                <CodeBodyPort>
                  <MailCodeCatchUp data={props.catchUp} framed />
                </CodeBodyPort>
              ) : null;
            },
          },
        ]
      : []),
  ];
  // Under the name: the mailbox and the address it receives at (v4 "Postfach Kontakt · kontakt@…").
  const context = () => [v().place({ name: open().name }), props.mailbox.receivingAddress].filter(Boolean).join(" · ");
  // Offered to who may process existing mail here (an editor of a switched-on Code with the whole mailbox).
  const menu = (): CodeProjectMenu | undefined =>
    mailCodeCatchUpAvailable(props.code, props.mailbox)
      ? {
          title: v().place({ name: open().name }),
          items: [{ label: v().catchUpMenu, icon: "mail-forward", href: mailCodeCatchUpHref(codeHref()) }],
        }
      : undefined;

  // "Give access" for a right refused at a mailbox: that mailbox's access dialog with the Code account proposed.
  const codeAccess = mailboxProjectAccess({
    mailboxName: (id) => (id === open().id ? open().name : (props.sidebar.mailboxes.find((mailbox) => mailbox.id === id)?.name ?? id)),
    locale,
    words: () => ({ failed: v().accessFailed }),
  });

  const pane = () => codeProjectPane(code(), { label: open().name, href: `/app/mail/${open().id}` }, locale());

  return (
    <MailContactDirectoryProvider value={props.contactDirectory}>
      <V2WorkspaceNavigation label={open().name} groups={navGroups()} foot={navFoot()} />
      <Workspace
        sidebarLabel={nav().sidebarWidth}
        sidebar={<Nav title="Mail" icon="mail" primary={newMessage()} groups={navGroups()} foot={navFoot()} />}
      >
        {/* On the phone the sidebar is out of sight: the way back to the mailbox stands above the Code's own head; a run
            opened by its address is a screen of its own, whose way back leads to the runs with their filters. */}
        <Pane label={title()} back={pane().back} detail={pane().detail} ownHead scrollKey={`mail-code-${props.tab}`}>
          <Canvas label={title()} height="fill">
            <CodeProject data={code()} context={context()} tabs={tabs()} menu={menu()} access={codeAccess} />
          </Canvas>
        </Pane>
      </Workspace>
    </MailContactDirectoryProvider>
  );
}
