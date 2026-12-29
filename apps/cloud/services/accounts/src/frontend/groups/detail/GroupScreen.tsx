import type { GroupRelations } from "@k2b/cloud/contracts";
import { historyActivity } from "@k2b/cloud/history/v2";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Dialog,
  Digest,
  Empty,
  Failed,
  HeadSearch,
  Icon,
  Illustration,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import AccountsNav from "../../AccountsNav";
import { usePageSwap } from "../../lib/page-swap";
import { useListMessages } from "../../list-messages";
import { useAccountsMessages } from "../../messages";
import { groupMark, personalGroupMark } from "../group-mark";
import RelationsView, { RelationsTools } from "../relations/RelationsView";
import { relationsMessages } from "../relations/relations-messages";
import type { RecordRelationsState } from "../relations/relations-view";
import { AddEntriesDialog, DescriptionDialog } from "./GroupDialogs";
import { groupDeeds } from "./group-deeds";
import { entityOf, type GroupActivity, type GroupMember, type GroupPerson, type GroupTab, loadEntities } from "./group-screen";
import { useGroupDetailMessages } from "./messages";

export type { GroupActivity, GroupMember, GroupTab } from "./group-screen";

export type GroupView = {
  id: string;
  /** The name as people read it (`groupDisplayName`). */
  name: string;
  /** The name as stored, for the action notices. */
  storedName: string;
  provider: "ipa" | "local";
  gid: number | null;
  description: string | null;
  /** The user whose personal Linux group this is. */
  owner: { id: string; name: string } | null;
  parents: number;
  managedGroups: number;
  /** Direct members: people and service accounts, split by kind where the page knows it, and the groups it contains. */
  members: number;
  mix: { people: number; serviceAccounts: number };
  subGroups: number;
  /** How many manage it, and the first of them for their faces. */
  managers: { total: number; faces: GroupPerson[] };
};

export type GroupScreenProps = {
  group: GroupView;
  tab: GroupTab;
  tabs: { tab: GroupTab; href: string }[];
  rows: GroupMember[];
  total: number;
  search: string;
  indirect: boolean;
  serviceAccounts: boolean;
  /** Addresses the server built with the list context (`list_*`) of the page. */
  links: {
    /** This tab with its display choices and without a search; the search adds `search`. */
    search: string;
    clearSearch: string;
    indirect: string;
    serviceAccounts: string;
    previous: string | null;
    next: string | null;
    /** The group list this page was opened from. */
    list: string;
  };
  page: number;
  pages: number;
  /** Who stands in the tab directly; the add dialog leaves them out. */
  exclude: { users: string[]; groups: string[]; serviceAccounts: string[] };
  isAdmin: boolean;
  /** May change members and managers: manages the group, and the group can be changed. */
  canManage: boolean;
  /** The group can be changed here (a local group, or FreeIPA is on). */
  canMutate: boolean;
  linuxEnabled: boolean;
  pendingRequests: number;
  /** The relations view (administrators, tab `relations`): its state, the relations, and the list context it keeps. */
  relations?: { state: RecordRelationsState; data: GroupRelations | "none" | null; context: string };
  /** The last changes, for administrators; empty for everyone else or when there are none. */
  /** Only a failed read returns null. A viewer without audit access gets no history. */
  activity: GroupActivity[] | null;
};

const TAB_ICONS: Record<GroupTab, string> = {
  members: "users-group",
  managers: "user-cog",
  "member-of": "folders",
  relations: "hierarchy-3",
};

/**
 * A group's page on v2, a record: its name and kinds in the head with the one deed of the open tab, its members,
 * managers and the groups it belongs to as tabs, its facts beside them. Every change is written through the API and
 * then shown by the server again; what is open (tab, search, page, display) lives in the address.
 */
export default function GroupScreen(props: GroupScreenProps) {
  const t = useGroupDetailMessages();
  const a = useAccountsMessages();
  const list = useListMessages();
  const locale = useLocale();
  const relationsWords = createMemo(() => relationsMessages.resolve([locale()]).t);
  const toast = useToast();
  const { showChanges, openPage } = usePageSwap();
  const [dialog, setDialog] = createSignal<"add" | "describe" | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const deeds = groupDeeds(props.group, a);
  const canEdit = () => props.isAdmin && props.canMutate;
  const providerWord = (provider: "ipa" | "local") => (provider === "ipa" ? "FreeIPA" : a().local);
  const role = () => (props.tab === "managers" ? "managers" : "members");
  /** The tab's one deed, for those who may take it. */
  const addLabel = () =>
    props.tab === "relations"
      ? null
      : props.tab === "member-of"
        ? canEdit()
          ? a().addToGroup
          : null
        : props.canManage
          ? props.tab === "managers"
            ? a().addManager
            : a().addMember
          : null;
  const add = () => {
    const label = addLabel();
    return label ? { label, icon: props.tab === "member-of" ? "folder-plus" : "plus", onClick: () => setDialog("add") } : undefined;
  };
  const tabLabel = (tab: GroupTab) =>
    tab === "members" ? a().members : tab === "managers" ? a().managers : tab === "member-of" ? a().memberOf : relationsWords().relations;
  const emptyText = () =>
    props.search
      ? a().noMatchingMembers
      : props.tab === "members"
        ? a().noMembers
        : props.tab === "managers"
          ? a().noManagers
          : a().noParentGroups;
  const placeholder = () =>
    props.tab === "members" ? a().searchMembers : props.tab === "managers" ? t().searchManagers : a().searchGroups;
  const search = (text: string) => {
    const url = new URL(props.links.search, window.location.origin);
    if (text.trim()) url.searchParams.set("search", text.trim());
    void openPage(`${url.pathname}${url.search}`, { replace: true });
  };

  const kindWord = (member: GroupMember) =>
    member.kind === "user"
      ? member.profile === "guest"
        ? a().guestAccount
        : a().fullAccount
      : member.kind === "group"
        ? `${a().group} · ${providerWord(member.provider ?? "local")}`
        : props.tab === "managers"
          ? `${t().serviceAccount} · ${a().machineManagementAccess}`
          : t().serviceAccount;
  const second = (member: GroupMember) => [kindWord(member), member.line].filter(Boolean).join(" · ");
  /** Only direct entries can be removed here, by those who may change the tab. */
  const removable = (member: GroupMember) => member.direct && (props.tab === "member-of" ? canEdit() : props.canManage);
  const removeLabel = (member: GroupMember) =>
    props.tab === "member-of" ? a().removeFromLabel({ name: member.name }) : a().removeLabel({ name: member.name });

  /** A deed that ran: on success the page shows the change and says so; a refusal says why and changes nothing. */
  /** A deed the server refused: its reason stands on the page with a way to take it again, until the next deed. */
  const [failure, setFailure] = createSignal<{ title: string; message: string; again: { label: string; onClick: () => void } } | null>(
    null,
  );
  const refused = (title: string, message: string, label: string, again: () => unknown) =>
    setFailure({
      title,
      message,
      again: {
        label,
        onClick: () => {
          setFailure(null);
          void again();
        },
      },
    });
  const remove = async (member: GroupMember): Promise<void> => {
    if (busy()) return;
    setFailure(null);
    const agreed = await Dialog.confirm({
      title:
        props.tab === "member-of"
          ? a().removeFromGroupConfirm({ name: member.name })
          : props.tab === "managers"
            ? a().removeManagerConfirm({ name: member.name })
            : a().removeMemberConfirm({ name: member.name }),
      confirm: a().remove,
      danger: true,
      cancel: a().cancel,
    });
    const entity = entityOf(member.key);
    if (!agreed || !entity || busy()) return;
    setBusy(member.key);
    try {
      const result =
        props.tab === "member-of"
          ? await deeds.leave({ id: member.id, name: member.name }, a().removeFromGroupFailed)
          : await deeds.remove(role(), entity, a().removeFailed);
      if (!result.ok) return void refused(t().notRemoved, result.message, a().remove, () => remove(member));
      await showChanges();
      toast(t().removed, { status: "ok" });
    } finally {
      setBusy(null);
    }
  };
  const convert = async (): Promise<void> => {
    if (busy()) return;
    setFailure(null);
    const agreed = await Dialog.confirm({
      title: a().makePosix,
      description: a().posixConfirm({ name: props.group.name }),
      confirm: a().convert,
      cancel: a().cancel,
    });
    if (!agreed || busy()) return;
    setBusy("posix");
    try {
      const result = await deeds.posix(a().posixFailed);
      if (!result.ok) return void refused(t().notConverted, result.message, a().convert, convert);
      await showChanges();
      toast(t().posixDone, { status: "ok" });
    } finally {
      setBusy(null);
    }
  };
  const destroy = async (): Promise<void> => {
    if (busy()) return;
    setFailure(null);
    const agreed = await Dialog.confirm({
      title: a().deleteGroupQuestion({ name: props.group.name }),
      description: a().deleteGroupExplanation({ freeIpa: props.group.provider === "ipa" }),
      confirm: a().delete,
      danger: true,
      cancel: a().cancel,
    });
    if (!agreed || busy()) return;
    setBusy("delete");
    try {
      const result = await deeds.delete(a().deleteGroupFailed);
      if (!result.ok) return void refused(t().notDeleted, result.message, a().delete, destroy);
      await openPage(props.links.list);
      toast(t().groupDeleted, { status: "ok" });
    } finally {
      setBusy(null);
    }
  };
  const groupMenu = (): MenuEntry[] => [
    ...(props.group.gid === null
      ? [
          {
            label: a().makePosix,
            icon: "transform",
            // the reason stands at the group type in the facts
            disabled: props.group.provider === "local" && !props.linuxEnabled,
            onClick: () => void convert(),
          },
        ]
      : []),
    // a personal Linux group stays while it is its user's primary group; the notice on the page says so
    { label: a().delete, icon: "trash", danger: true, disabled: props.group.owner !== null, onClick: () => void destroy() },
  ];
  const showMenu = (): MenuEntry[] =>
    props.tab === "member-of" || props.tab === "relations"
      ? []
      : [
          {
            title: t().show,
            items: [
              ...(props.tab === "members"
                ? [{ label: t().indirectMembers, checked: props.indirect, onClick: () => void openPage(props.links.indirect) }]
                : []),
              {
                label: t().serviceAccountMemberships,
                checked: props.serviceAccounts,
                onClick: () => void openPage(props.links.serviceAccounts),
              },
            ],
          },
        ];
  const addDialog = () => {
    if (props.tab === "member-of")
      return {
        title: t().addToGroupsTitle,
        lookup: t().lookupGroups,
        placeholder: t().findGroup,
        load: loadEntities(
          {
            kinds: ["group"],
            provider: props.group.provider,
            exclude: { users: [], groups: [...props.exclude.groups, props.group.id], serviceAccounts: [] },
          },
          { serviceAccount: t().serviceAccount },
        ),
        add: (key: string) => deeds.join(entityOf(key)?.id ?? key, a().addGroupFailed),
      };
    // groups join groups only through administrators; service accounts join only local groups
    const groups = props.isAdmin;
    const serviceAccounts = props.group.provider === "local";
    return {
      title: props.tab === "managers" ? t().addManagersTitle : t().addMembersTitle,
      lookup: t().lookupPeople({ groups, serviceAccounts }),
      placeholder: t().findPeople({ groups, serviceAccounts }),
      load: loadEntities(
        {
          kinds: ["user", ...(groups ? (["group"] as const) : []), ...(serviceAccounts ? (["service_account"] as const) : [])],
          provider: props.group.provider,
          exclude: props.exclude,
        },
        { serviceAccount: t().serviceAccount },
      ),
      add: async (key: string) => {
        const entity = entityOf(key);
        if (!entity) return { ok: false as const, message: role() === "members" ? a().addMemberFailed : a().addManagerFailed };
        return deeds.add(role(), entity, role() === "members" ? a().addMemberFailed : a().addManagerFailed);
      },
    };
  };

  /** How many each tab holds, where the page knows it. */
  const tabCount = (tab: GroupTab) =>
    // the relations tab reads no figures; its tabs go without counts
    props.tab === "relations"
      ? undefined
      : tab === "members"
        ? props.group.members + props.group.subGroups
        : tab === "managers"
          ? props.group.managers.total
          : tab === "member-of"
            ? props.group.parents
            : undefined;
  /** The entries of the page in their kinds, each under its own head: people, groups, service accounts. */
  const sections = () => {
    const of = (kinds: GroupMember["kind"][]) => props.rows.filter((member) => kinds.includes(member.kind));
    return [
      { key: "people", title: t().people, rows: of(["user"]) },
      { key: "groups", title: props.tab === "members" ? t().subGroups : t().groups, rows: of(["group"]) },
      { key: "service-accounts", title: t().serviceAccountsTitle, rows: of(["service_account"]) },
    ].filter((section) => section.rows.length > 0);
  };
  const tabHref = (tab: GroupTab) => props.tabs.find((entry) => entry.tab === tab)?.href;
  const mark = () => (props.group.owner ? personalGroupMark : groupMark);
  /** The verb and whom the change concerned. The history supplies the actor. */
  const sentence = (entry: GroupActivity) => {
    const words = {
      create: t().activityCreate,
      update: t().activityUpdate,
      posix: t().activityPosix,
      "member.add": t().activityMemberAdd,
      "member.remove": t().activityMemberRemove,
      "manager.add": t().activityManagerAdd,
      "manager.remove": t().activityManagerRemove,
    }[entry.action];
    const [before, after = ""] = words.split("{subject}");
    return (
      <>
        {before}
        <Show when={words.includes("{subject}")}>
          <b>{entry.subject?.name ?? t().someone}</b>
          {after}
        </Show>
      </>
    );
  };
  /** The tab's address for a search: its path and its display choices, which the search's form sends along. */
  const searchAt = () => new URL(props.links.search, "http://cloud.invalid");

  /** The group's kind, where it is managed, its GID and its description: the one meta line under the name. */
  const metaLine = () =>
    [
      props.group.owner ? t().personal : props.group.gid !== null ? "POSIX" : a().standardGroup,
      providerWord(props.group.provider),
      canEdit() && props.group.gid === null && props.group.provider === "local" && !props.linuxEnabled ? a().localPosixUnavailable : null,
    ].filter((part): part is string => Boolean(part));
  /** When the group last changed, from its newest change (administrators read them). */
  const changed = () => props.activity?.[0]?.time;
  const tabsItems = () =>
    props.tabs.map((entry) => ({
      label: tabLabel(entry.tab),
      count: tabCount(entry.tab),
      icon: TAB_ICONS[entry.tab],
      href: entry.href,
      current: entry.tab === props.tab,
    }));

  return (
    <Workspace sidebar={<AccountsNav active="groups" pendingRequests={props.pendingRequests} isAdmin={props.isAdmin} />} primary={add()}>
      <Show when={dialog() === "add" && addDialog()}>
        {(spec) => (
          <AddEntriesDialog
            title={spec().title}
            lookup={spec().lookup}
            placeholder={spec().placeholder}
            load={spec().load}
            add={spec().add}
            role={props.tab === "managers" ? "managers" : props.tab === "member-of" ? "parents" : "members"}
            // a local group refuses whoever stands in it already with a conflict; a personal Linux group refuses
            // every add with one, so there it keeps the service's own words
            already={(result) => result.status === 409 && props.group.owner === null}
            close={(added) => {
              setDialog(null);
              if (added > 0) void showChanges().then(() => toast(t().added, { status: "ok" }));
            }}
          />
        )}
      </Show>
      <Show when={dialog() === "describe"}>
        <DescriptionDialog
          description={props.group.description}
          save={(description) => deeds.describe(description, a().updateGroupFailed)}
          close={(saved) => {
            setDialog(null);
            if (saved) void showChanges().then(() => toast(t().descriptionSaved, { status: "ok" }));
          }}
        />
      </Show>
      <Pane label={props.group.name} scrollKey={`accounts-group-${props.tab}`}>
        {/* PORT (29.11., MOCKUP-PORT STANDARD): the record is the approved mockup's markup and CSS ported nearly 1:1
            (accounts-v2-mockup v4, "grp"; styles in group-record.port.css). @k2b/ui gives the frame, the controls and
            their behaviour, and the tokens. */}
        <Canvas label={props.group.name}>
          <div class="gr-rec">
            <header class="gr-head">
              <div class="gr-top">
                <span class="gr-mark" style={{ "--gr-c": mark().color }}>
                  <Icon name={mark().icon} />
                </span>
                <div class="gr-name">
                  <h1 title={props.group.name}>{props.group.name}</h1>
                  <p class="gr-meta" title={props.group.description ?? undefined}>
                    {metaLine().join(" · ")}
                    <Show when={props.group.gid !== null}>
                      {" · "}
                      <span class="gr-mono">
                        {a().gid} {props.group.gid}
                      </span>
                    </Show>
                    <Show when={props.group.description}>{(description) => ` · ${description()}`}</Show>
                  </p>
                </div>
                <div class="gr-acts">
                  <Show when={props.tab !== "relations"}>
                    <span class="gr-search">
                      <HeadSearch
                        name="search"
                        label={placeholder()}
                        placeholder={placeholder()}
                        value={props.search}
                        send={{ action: searchAt().pathname, params: searchAt().searchParams, onSearch: search }}
                        onKeyDown={(event) => {
                          if (event.isComposing) return;
                          const input = event.currentTarget as HTMLInputElement;
                          if (event.key === "Escape" && input.value) {
                            input.value = "";
                            search("");
                          }
                        }}
                      />
                    </span>
                  </Show>
                  <Show when={canEdit()}>
                    <span class="gr-hide-p">
                      <Button icon="pencil" onClick={() => setDialog("describe")}>
                        {a().edit}
                      </Button>
                    </span>
                  </Show>
                  <Show when={add()}>
                    {(action) => (
                      <span class="gr-hide-p">
                        <Button variant="primary" floats icon={action().icon} onClick={action().onClick}>
                          {action().label}
                        </Button>
                      </span>
                    )}
                  </Show>
                  <Show when={canEdit()}>
                    <Menu label={a().groupActions} disabled={busy() !== null} items={groupMenu()} />
                  </Show>
                </div>
              </div>
              <dl class="gr-facts">
                <div>
                  <dt>{a().members}</dt>
                  <dd>
                    {props.group.members} <span class="gr-muted">{t().memberMix(props.group.mix)}</span>
                  </dd>
                </div>
                <div>
                  <dt>{t().managedBy}</dt>
                  <dd>
                    <Show when={props.group.managers.faces.length > 0} fallback={<span class="gr-muted">{t().noManagers}</span>}>
                      <a
                        href={props.tab === "managers" ? undefined : tabHref("managers")}
                        aria-label={t().managersCount(props.group.managers.total)}
                      >
                        <Avatar.Stack people={props.group.managers.faces} max={4} />
                      </a>
                    </Show>
                  </dd>
                </div>
                <div>
                  <dt>{t().subGroups}</dt>
                  <dd>
                    {props.group.subGroups} <span class="gr-muted">{t().subGroupsMeta}</span>
                  </dd>
                </div>
                <Show when={changed()}>
                  {(when) => (
                    <div>
                      <dt>{t().changed}</dt>
                      <dd>{when()}</dd>
                    </div>
                  )}
                </Show>
              </dl>
              <div class="gr-tabs">
                <Tabs label={a().groupDetailSections} items={tabsItems()} />
                <div class="gr-tabs-end">
                  <Show
                    when={props.tab === "relations" && props.relations}
                    fallback={
                      <Show when={showMenu().length > 0}>
                        <Menu variant="ghost" icon="adjustments-horizontal" items={showMenu()}>
                          {t().show}
                        </Menu>
                      </Show>
                    }
                  >
                    {(view) => <RelationsTools state={view().state} relations={view().data} context={view().context} />}
                  </Show>
                </div>
              </div>
            </header>
          </div>
        </Canvas>

        <Show when={!props.canMutate}>
          <Notice tone="warn" icon="alert-triangle">
            {a().ipaDisabledMutations}
          </Notice>
        </Show>
        <Show when={failure()}>
          {(shown) => (
            <Notice
              tone="bad"
              icon="alert-circle"
              title={shown().title}
              actions={[shown().again, { label: t().hide, onClick: () => setFailure(null) }]}
            >
              {shown().message}
            </Notice>
          )}
        </Show>
        <Show when={canEdit() && props.group.owner}>
          {(owner) => (
            <Notice
              tone="note"
              icon="user"
              title={t().personalTitle}
              actions={[{ label: t().openOwner, href: `/app/accounts/users/${encodeURIComponent(owner().id)}` }]}
            >
              {a().personalGroupDeleteBlocked({ name: owner().name })}
            </Notice>
          )}
        </Show>
        <Show when={props.tab === "managers" && props.serviceAccounts && props.group.provider === "local"}>
          <Notice tone="note" icon="robot">
            {a().machineManagementHint}
          </Notice>
        </Show>

        <Show
          when={props.tab === "relations" && props.relations}
          fallback={
            <Canvas label={tabLabel(props.tab)} height="fill">
              <div class="gr-rec">
                <div class="gr-body">
                  <section class="gr-main" aria-label={tabLabel(props.tab)}>
                    <Show
                      when={props.total > 0}
                      fallback={
                        <Empty
                          illustration={<Illustration name={props.search ? "search" : "welcome"} />}
                          text={emptyText()}
                          inlineAction={
                            props.search
                              ? {
                                  label: t().clearSearch,
                                  href: props.links.clearSearch,
                                  onNavigate: ({ href }) => openPage(href, { replace: true }),
                                }
                              : add()
                          }
                        />
                      }
                    >
                      {/* k2b-ui gap: virtualized list (lane MW). Until it lands the server pages the entries, 100 at a time. */}
                      <div class="gr-sec">
                        <For each={sections()}>
                          {(section) => (
                            <>
                              <h4 class="gr-ghead">
                                {section.title} <em>{section.rows.length}</em>
                              </h4>
                              <ul aria-label={section.title}>
                                <For each={section.rows}>
                                  {(member) => (
                                    <li class="gr-row">
                                      <Show
                                        when={member.kind === "group"}
                                        fallback={<Avatar name={member.name} image={member.image} decorative />}
                                      >
                                        <span class="gr-mk" style={{ "--gr-c": groupMark.color }}>
                                          <Icon name={groupMark.icon} />
                                        </span>
                                      </Show>
                                      <Show when={member.href} fallback={<span class="gr-nm">{member.name}</span>}>
                                        {(href) => (
                                          <a class="gr-nm" href={href()}>
                                            {member.name}
                                          </a>
                                        )}
                                      </Show>
                                      <span class="gr-rmeta">{second(member)}</span>
                                      <span class="gr-end">
                                        <Show when={!member.direct}>
                                          <span>{a().indirect}</span>
                                        </Show>
                                        <Show when={removable(member)}>
                                          <span class="gr-remove">
                                            <Button
                                              danger
                                              variant="ghost"
                                              icon="x"
                                              label={removeLabel(member)}
                                              busy={busy() === member.key}
                                              onClick={() => void remove(member)}
                                            />
                                          </span>
                                        </Show>
                                      </span>
                                    </li>
                                  )}
                                </For>
                              </ul>
                            </>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={props.pages > 1}>
                      <div class="gr-pager">
                        <Bar
                          start={<Text type="meta">{list().pageOf({ page: props.page, pages: props.pages })}</Text>}
                          end={
                            <>
                              <Button icon="chevron-left" href={props.links.previous ?? undefined} disabled={!props.links.previous}>
                                {list().previous}
                              </Button>
                              <Button href={props.links.next ?? undefined} disabled={!props.links.next} forward>
                                {list().next}
                              </Button>
                            </>
                          }
                        />
                      </div>
                    </Show>
                  </section>
                  <aside class="gr-side" aria-label={t().details}>
                    <section class="gr-sec">
                      <h3>
                        {t().details}
                        <Show when={canEdit()}>
                          <button type="button" class="gr-lnk" onClick={() => setDialog("describe")}>
                            {a().edit}
                          </button>
                        </Show>
                      </h3>
                      <dl class="gr-fl">
                        <dt>{a().description}</dt>
                        <dd>
                          <Show when={props.group.description} fallback={<span class="gr-muted">{a().noDescription}</span>}>
                            {props.group.description}
                          </Show>
                        </dd>
                        <Show when={props.group.owner}>
                          {(owner) => (
                            <>
                              <dt>{t().ownedBy}</dt>
                              <dd>
                                <Show when={props.isAdmin} fallback={owner().name}>
                                  <a href={`/app/accounts/users/${encodeURIComponent(owner().id)}`}>{owner().name}</a>
                                </Show>
                              </dd>
                            </>
                          )}
                        </Show>
                        <dt>{a().managedGroups}</dt>
                        <dd>{props.group.managedGroups}</dd>
                        <dt>{a().access}</dt>
                        <dd>{props.canManage ? a().canManageMembers : a().readOnly}</dd>
                        <dt>{a().mutations}</dt>
                        <dd>{props.canMutate ? a().available : a().unavailableWithoutIpa}</dd>
                      </dl>
                    </section>
                    <Show when={props.activity === null || props.activity.length > 0}>
                      <section class="gr-sec">
                        <h3>{t().activity}</h3>
                        <Show when={props.activity} fallback={<Failed text={t().activityFailed} onRetry={() => void showChanges()} />}>
                          {(entries) => (
                            <Digest
                              timeline
                              label={t().activity}
                              activity={entries().map((entry) => ({
                                id: entry.id,
                                ...(entry.via ? historyActivity(entry.via, locale()) : { person: entry.actor, actor: entry.actor.name }),
                                text: sentence(entry),
                                at: entry.at,
                                time: entry.time,
                              }))}
                            />
                          )}
                        </Show>
                      </section>
                    </Show>
                  </aside>
                </div>
              </div>
            </Canvas>
          }
        >
          {(view) => <RelationsView state={view().state} relations={view().data} context={view().context} />}
        </Show>
      </Pane>
    </Workspace>
  );
}
