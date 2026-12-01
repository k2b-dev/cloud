// Its own entry: the shared islands barrel stays free of the Code page's schemas.

import CodePage, { type CodePageData, codePageNeedsAttention } from "@k2b/cloud/ssr/code-page";
import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { useLocale } from "@k2b/ui";
import { Canvas, type MenuEntry, Nav, type NavGroup, Pane, Workspace } from "@k2b/ui/v2";
import { createMemo, Match, Switch } from "solid-js";
import type { MailContactDirectory } from "../contact-directory-settings";
import type { MailboxCodePageData } from "../service/workspace";
import { MailContactDirectoryProvider } from "./_components/mail-contact-directory-context";
import { buildVisibleMailFolderTree, flattenMailFolderTree } from "./_components/mail-folder-tree";
import { createMailboxManagement } from "./_components/mail-mailbox-management";
import { createMailboxPreferences } from "./_components/mail-mailbox-preferences";
import { mailSidebarMessages } from "./_components/mail-sidebar-messages";
import MailCodeHistoryV2 from "./_components/v2/MailCodeHistoryV2";
import { CodeBodyPort, type CodeHeadFact, CodeHeadPort } from "./_components/v2/mail-code.port";
import { mailV2Messages } from "./_components/v2/mail-v2-messages";
import { mailV2NavFoot, mailV2NavItems } from "./_components/v2/mail-v2-nav";
import type { MailCodeHistoryData } from "./MailCodeHistory";
import MailCodeCatchUp, { type MailCodeCatchUpData, mailCodeCatchUpAvailable, mailCodeCatchUpHref } from "./MailCodeTools";
import { type MailCodeRunCount, type MailCodeTab, mailCodeHead } from "./mail-code-head";
import { mailCodeV2Messages } from "./mail-code-v2-messages";
import { mailOverviewMessages } from "./mail-overview-messages";
import type { MailSidebarData } from "./mail-sidebar-data";

/**
 * Code of one mailbox on UI v2 (pilot `mail.ui_v2_pilot`), ported from the approved mockup cloud-dev/m-mail-v2 v2, frame
 * "06-code": Mail's sidebar with "Code · <mailbox>" open at its foot; the Code's tinted head with its facts; the tabs
 * Code, Process existing mail (`?catchUp=1`) and Retired rules (`?history=1`). Each tab is an address read on the
 * server, so reload and back return to it.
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

  // ── Sidebar: the same places as the mailbox page, with this mailbox's Code open at the foot ──────────────────────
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
          current: { root: false, folderId: null, scheduled: false },
        },
        mailboxes: props.sidebar.mailboxes,
        preferences,
        labels: { scheduled: sidebarText().scheduled, more: sidebarText().more },
        rowMenu,
      }),
    },
  ]);
  const navFoot = createMemo(() =>
    mailV2NavFoot({
      open: { id: open().id, name: open().name },
      // The same rule as the mailbox page's dot, from the data this page already has.
      code: { active: true, ...(codePageNeedsAttention(props.code.state) ? { attention: true } : {}) },
      codeLabel: nav().codeOf({ name: open().name }),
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

  // ── Head: the Code's name, what it is, its facts, the tabs ─────────────────────────────────────────────────────
  const head = createMemo(() => mailCodeHead(props.code));
  const number = (value: number) => value.toLocaleString(locale());
  const runCount = (value: MailCodeRunCount) => `${number(value.count)}${value.atLeast ? "+" : ""}`;
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale(), {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: props.code.dates.timeZone ?? "UTC",
    }).format(new Date(iso));
  const meta = () => {
    const facts = head();
    const changed = facts.changed;
    return [
      v().purpose,
      ...(facts.automations !== null ? [v().active({ count: facts.automations })] : []),
      ...(changed
        ? [changed.name ? v().changedBy({ name: changed.name, day: day(changed.at) }) : v().changed({ day: day(changed.at) })]
        : []),
    ].join(" · ");
  };
  const facts = (): CodeHeadFact[] => {
    const facts = head();
    const state: Record<typeof facts.state, CodeHeadFact | null> = {
      active: { label: v().state, value: v().stateActive, tone: "neutral" },
      paused: { label: v().state, value: v().statePaused, tone: "warn" },
      draft: { label: v().state, value: v().stateDraft, tone: "neutral" },
      deleting: { label: v().state, value: v().stateDeleting, tone: "warn" },
      none: { label: v().state, value: v().stateNone },
      unknown: null,
    };
    const stateFact = state[facts.state];
    return [
      ...(facts.runsToday ? [{ label: v().runsToday, value: runCount(facts.runsToday) }] : []),
      ...(facts.failures
        ? [{ label: v().failures, value: runCount(facts.failures), ...(facts.failures.count > 0 ? { tone: "bad" as const } : {}) }]
        : []),
      ...(stateFact ? [stateFact] : []),
    ];
  };
  // Processing existing mail is offered to who may do it here, and stays while its address is open.
  const catchUpTab = () => props.tab === "catchUp" || mailCodeCatchUpAvailable(props.code, props.mailbox);
  const tabs = () => [
    { label: v().tabCode, href: codeHref(), current: props.tab === "code" },
    ...(catchUpTab() ? [{ label: v().tabCatchUp, href: mailCodeCatchUpHref(codeHref()), current: props.tab === "catchUp" }] : []),
    { label: v().tabHistory, href: `${codeHref()}?history=1`, current: props.tab === "history" },
  ];

  return (
    <MailContactDirectoryProvider value={props.contactDirectory}>
      <V2WorkspaceNavigation label={open().name} groups={navGroups()} foot={navFoot()} />
      <Workspace
        sidebarLabel={nav().sidebarWidth}
        sidebar={<Nav title="Mail" icon="mail" primary={newMessage()} groups={navGroups()} foot={navFoot()} />}
      >
        <Pane label={title()} scrollKey={`mail-code-${props.tab}`}>
          <Canvas label={title()}>
            <CodeHeadPort title={title()} meta={meta()} factsLabel={v().facts} facts={facts()} tabsLabel={v().tabs} tabs={tabs()} />
          </Canvas>
          <Canvas label={tabs().find((tab) => tab.current)?.label ?? title()}>
            <CodeBodyPort>
              <Switch>
                <Match when={props.tab === "catchUp" && props.catchUp}>{(data) => <MailCodeCatchUp data={data()} framed />}</Match>
                <Match when={props.tab === "history" && props.history}>{(data) => <MailCodeHistoryV2 data={data()} />}</Match>
                <Match when={props.tab === "code"}>
                  {/* k2b-ui gap: the shared Code view on v2 waits for #4897 (`@k2b/cloud/ssr/code-project`); until it lands
                      the tab shows the shared v1 Code page, which keeps its own head and parts. */}
                  <CodePage data={props.code} />
                </Match>
              </Switch>
            </CodeBodyPort>
          </Canvas>
        </Pane>
      </Workspace>
    </MailContactDirectoryProvider>
  );
}
