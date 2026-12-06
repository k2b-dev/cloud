import { coreClient } from "@k2b/cloud/clients/core";
import {
  type GroupMemberEntry,
  type GroupMembersPage,
  GroupMembersPageSchema,
  type GroupRecord,
  GroupRecordSchema,
} from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { query as dataQuery, mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Failed, Icon, Input, Mark, Menu, Notice, Pane, RecordHead, useToast, VirtualList } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch } from "solid-js";
import { groupColor, Sign } from "../people/people.port";
import { Line, Lines, LineWords, None, Sec } from "../people/record.port";
import { AddEntriesDialog, addEntry, type DeedResult, deed, EditGroupDialog, type Entry, removeEntry, searchEntries } from "./group-deeds";
import { GroupSign } from "./groups.port";
import { type GroupsMessages, groupsMessages } from "./messages";
import { groupsHref } from "./query";

export type GroupApps = Record<string, { name: string; icon: string }>;

/** The group open beside the list: what it is, and the first page of who is in it. */
export type OpenGroup = {
  id: string;
  /** Null: there is no such group for this reader, or (`failed`) it could not be read. */
  record: GroupRecord | null;
  failed: boolean;
  members: GroupMembersPage | null;
  /** The members' search, and whether the narrow record shows its details instead of its members: both in the address. */
  search: string;
  details: boolean;
};

const MEMBERS_SEARCH_FROM = 11;

/** How someone stands in the group: directly, through groups it contains, or both. */
const standing = (entry: GroupMemberEntry, t: GroupsMessages, locale: string) => {
  const via = entry.via.map((name) => groupDisplayName(name, locale)).join(", ");
  if (!entry.direct) return via ? t.through({ groups: via }) : t.indirect;
  return via ? t.directAndThrough({ groups: via }) : t.direct;
};

/** An open group: its head, everyone in it, and what it contains, opens, who manages it and what contains it. */
export default function GroupRecordPane(props: {
  open: OpenGroup;
  admin: boolean;
  listSearch: string;
  apps: GroupApps;
  /** Something about the group changed: the list beside it reads its rows again. */
  onChanged?: () => void;
}) {
  const locale = useLocale();
  const t = () => groupsMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const toast = useToast();
  const back = () => groupsHref(props.listSearch);
  const [dialog, setDialog] = createSignal<Dialogs | null>(null);
  // the group as the server last said it; a deed reads it and its members again, so scroll and focus stay
  const [current, setCurrent] = createSignal(props.open.record);
  const [all, setAll] = createSignal(props.open.members?.totals?.all ?? null);
  const [revision, setRevision] = createSignal(0);
  const reread = async () => {
    setRevision((value) => value + 1);
    const response = await fetch(`/api/admin/core/groups/${props.open.id}`).catch(() => null);
    const record = response?.ok ? GroupRecordSchema.safeParse(await response.json().catch(() => null)) : null;
    if (record?.success) setCurrent(record.data);
    else toast(t().notRead, { status: "bad" });
    props.onChanged?.();
  };
  const changed = (count: number | boolean) => {
    setDialog(null);
    if (count) void reread();
  };
  return (
    <Show
      when={current()}
      fallback={
        <Pane detail label={t().groups} back={{ label: t().groups, href: back() }}>
          <Show when={props.open.failed} fallback={<Notice tone="warn">{t().groupMissing}</Notice>}>
            <Failed text={t().groupFailed} onRetry={() => location.reload()} />
          </Show>
        </Pane>
      }
    >
      {(record) => {
        const name = () => groupDisplayName(record().name, locale());
        const core = () => record().source === "core";
        const managers = () => record().managers;
        const remove = mutation.create({
          onBefore: async (_intent: void, { cancel }) => {
            if (
              !(await Dialog.confirm({
                title: t().deleteQuestion({ group: name() }),
                description: t().deleteText({ members: t().memberCount({ count: all() ?? 0, text: number(all() ?? 0) }) }),
                confirm: t().deleteForGood,
                cancel: t().cancel,
                danger: true,
              }))
            )
              return cancel();
          },
          mutation: async () => {
            const result = await deed("DELETE", `/${record().id}`, undefined, t().notDone);
            if (!result.ok) throw new Error(result.message);
          },
          onSuccess: () => location.assign(back()),
          onError: (error) => toast(error.message, { status: "bad" }),
        });
        return (
          <Pane
            detail
            headScrolls
            label={name()}
            back={{ label: t().groups, href: back() }}
            head={
              <RecordHead
                name={name()}
                wrap
                meta={record().description ?? undefined}
                mark={{ icon: "users-group", color: groupColor(record().name) }}
                facts={[
                  { label: t().members, value: all() === null ? "–" : number(all()!) },
                  ...(core()
                    ? [
                        {
                          label: t().inside,
                          value: record().inside.count
                            ? t().groupCount({ count: record().inside.count, text: number(record().inside.count) })
                            : t().noGroup,
                        },
                        managers().count === 0
                          ? { label: t().managers, value: t().nobody, status: "warn" as const }
                          : {
                              label: t().managers,
                              value:
                                managers().count === 1 ? managers().items[0]!.name : t().peopleCount({ text: number(managers().count) }),
                            },
                      ]
                    : []),
                  { label: t().source, value: core() ? "Core" : "FreeIPA" },
                ]}
                note={
                  !core()
                    ? { tone: "note", icon: "building-fortress", title: t().freeIpaTitle, text: t().freeIpaText }
                    : managers().count === 0
                      ? { tone: "warn", icon: "user-question", title: t().nobodyManages, text: t().nobodyManagesText }
                      : undefined
                }
                actions={
                  <>
                    <Show when={!core()}>
                      <Button icon="arrow-up-right" href={`/app/accounts/groups/${record().id}`}>
                        {t().openInFreeIpa}
                      </Button>
                    </Show>
                    <Show when={core()}>
                      <Button variant="primary" icon="plus" floats onClick={() => setDialog("members")}>
                        {t().member}
                      </Button>
                    </Show>
                    <Show when={core() && props.admin}>
                      <Button icon="pencil" onClick={() => setDialog("edit")}>
                        {t().edit}
                      </Button>
                    </Show>
                    <Menu
                      label={remove.loading() ? t().deletingGroup : t().moreActions}
                      icon={remove.loading() ? "hourglass" : "dots"}
                      items={[
                        {
                          label: t().copyId,
                          icon: "copy",
                          onClick: () =>
                            void navigator.clipboard.writeText(record().id).then(
                              () => toast(t().copied),
                              () => toast(t().notCopied, { status: "bad" }),
                            ),
                        },
                        ...(core() && props.admin
                          ? [
                              "separator" as const,
                              {
                                label: t().deleteGroup,
                                icon: "trash",
                                danger: true,
                                disabled: remove.status() === "pending" || remove.loading(),
                                onClick: () => void remove.mutate(),
                              },
                            ]
                          : []),
                      ]}
                    />
                    <Button variant="ghost" icon="x" label={t().close} href={back()} closes />
                  </>
                }
              />
            }
          >
            <Canvas label={name()} sticky>
              <GroupBody
                open={props.open}
                record={record()}
                admin={props.admin}
                listSearch={props.listSearch}
                apps={props.apps}
                open-dialog={setDialog}
                revision={revision()}
                changed={() => void reread()}
                total={setAll}
              />
            </Canvas>
            <GroupDialogs which={dialog()} record={record()} name={name()} admin={props.admin} close={changed} />
          </Pane>
        );
      }}
    </Show>
  );
}

type Dialogs = "members" | "inside" | "managers" | "parents" | "edit";

/** The dialogs of an open group; each closes with what it changed. */
const GroupDialogs = (props: {
  which: Dialogs | null;
  record: GroupRecord;
  name: string;
  admin: boolean;
  close: (changed: number | boolean) => void;
}) => {
  const locale = useLocale();
  const t = () => groupsMessages.resolve([locale()]).t;
  const load = (kinds: readonly Entry["type"][]) => searchEntries(kinds, t(), locale());
  const id = () => props.record.id;
  return (
    <Switch>
      <Match when={props.which === "edit"}>
        <EditGroupDialog
          t={t()}
          title={t().editTitle({ group: props.name })}
          description={props.record.description}
          id={id()}
          close={props.close}
        />
      </Match>
      <Match when={props.which === "members"}>
        <AddEntriesDialog
          t={t()}
          title={t().addMembers({ group: props.name })}
          lookup={t().entries}
          hint={t().groupGoesIn}
          load={load(["user", "group", "service_account"])}
          add={(entry) => addEntry(id(), "members", entry)}
          close={props.close}
        />
      </Match>
      <Match when={props.which === "inside"}>
        <AddEntriesDialog
          t={t()}
          title={t().addInside({ group: props.name })}
          lookup={t().groupsWord}
          hint={t().groupGoesIn}
          load={load(["group"])}
          add={(entry) => addEntry(id(), "members", entry)}
          close={props.close}
        />
      </Match>
      <Match when={props.which === "managers"}>
        <AddEntriesDialog
          t={t()}
          title={t().addManagers({ group: props.name })}
          lookup={t().entries}
          hint={t().managersHint}
          load={load(["user", "group", "service_account"])}
          add={(entry) => addEntry(id(), "managers", entry)}
          close={props.close}
        />
      </Match>
      <Match when={props.which === "parents"}>
        <AddEntriesDialog
          t={t()}
          title={t().addParents({ group: props.name })}
          lookup={t().groupsWord}
          hint={t().parentHint}
          load={load(["group"])}
          // this group goes in as a member of each group chosen
          add={(parent) => addEntry(parent.id, "members", { type: "group", id: id() })}
          close={props.close}
        />
      </Match>
    </Switch>
  );
};

/** Asks, then takes an entry out; the record reads the group again. */
const removal =
  (
    question: { title: string; description: string; confirm: string; cancel: string },
    run: () => Promise<DeedResult>,
    failed: (text: string) => void,
    done: () => void,
  ) =>
  async () => {
    if (!(await Dialog.confirm({ ...question, danger: true }))) return;
    const result = await run();
    if (result.ok) done();
    else failed(result.message);
  };

const GroupBody = (props: {
  open: OpenGroup;
  record: GroupRecord;
  admin: boolean;
  listSearch: string;
  apps: GroupApps;
  "open-dialog": (which: Dialogs) => void;
  /** Counts up after each deed: the members are read again. */
  revision: number;
  changed: () => void;
  /** Says how many are in the group, as the members' first page counts them. */
  total: (count: number) => void;
}) => {
  const locale = useLocale();
  const t = () => groupsMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const [details, setDetails] = createSignal(props.open.details);
  const [search, setSearch] = createSignal(props.open.search);
  const [retried, setRetried] = createSignal(false);
  type Loaded = GroupMembersPage & { source: string };
  const list = dataQuery.createInfinite<string, Loaded, string>({
    source: search,
    initial: { source: props.open.search, pages: props.open.members ? [{ ...props.open.members, source: props.open.search }] : [] },
    enabled: () => retried() || props.open.members !== null || search() !== props.open.search,
    loadPage: async (wanted, { cursor, abortSignal }) => {
      const response = await coreClient.admin.core.groups[":id"].members.$get(
        { param: { id: props.record.id }, query: { ...(wanted ? { q: wanted } : {}), ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().membersFailed);
      return { ...GroupMembersPageSchema.parse(await response.json()), source: wanted };
    },
    getNextCursor: (page) => page.next,
  });
  const entries = createMemo(() => {
    const seen = new Set<string>();
    return list
      .pages()
      .flatMap((page) => page.items)
      .filter((entry) => !seen.has(entry.id) && seen.add(entry.id));
  });
  const totals = () => list.pages()[0]?.totals ?? null;
  createEffect(
    on(
      () => props.revision,
      () => void list.refresh(),
      { defer: true },
    ),
  );
  createEffect(() => {
    const count = totals()?.all;
    if (count !== undefined) props.total(count);
  });
  const current = () => list.pages()[0]?.source === search();
  const failed = () => (list.pages().length === 0 ? !list.loading() : !current() && list.error() !== null);
  const core = () => props.record.source === "core";
  const address = (over: { member?: string; details?: boolean }) =>
    groupsHref(props.listSearch, props.record.id, { member: over.member ?? search(), details: over.details ?? details() });
  const searchFor = (text: string) => {
    history.replaceState(history.state, "", address({ member: text.trim() }));
    setSearch(text.trim());
  };
  const show = (next: boolean) => (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.replaceState(history.state, "", address({ details: next }));
    setDetails(next);
  };
  const kind = (entry: { kind: GroupMemberEntry["kind"] | "group" }) =>
    ({ person: t().person, guest: t().guest, agent: t().agent, group: t().group })[entry.kind];
  const person = (id: string) => (props.admin ? `/admin/people/${id}` : undefined);
  const counts = () => {
    const found = totals();
    if (!found) return undefined;
    if (search()) return t().ofAll({ found: number(found.found), all: number(found.all) });
    if (!core()) return t().fromFreeIpa;
    if (found.all === 0) return t().nobody;
    const through = found.all - found.direct;
    return through ? t().directCount({ direct: number(found.direct), through: number(through) }) : t().allDirect;
  };
  const more = (listed: { count: number; items: readonly unknown[] }) => (
    <Show when={listed.count > listed.items.length}>
      <None>{t().moreCount({ count: number(listed.count - listed.items.length) })}</None>
    </Show>
  );
  const groupHref = (id: string) => groupsHref(props.listSearch, id);
  const toast = useToast();
  const refused = (text: string) => toast(text, { status: "bad" });
  const name = () => groupDisplayName(props.record.name, locale());
  const kindOf = (entry: { kind: string }): Entry["type"] =>
    entry.kind === "group" ? "group" : entry.kind === "agent" ? "service_account" : "user";
  const removeButton = (label: string, run: () => void) => (
    <Button variant="ghost" icon="x" label={t().removeLabel({ name: label })} onClick={run} />
  );
  const addButton = (label: string, which: Dialogs) => (
    <Button variant="text" icon="plus" onClick={() => props["open-dialog"](which)}>
      {label}
    </Button>
  );
  return (
    <div class="pl pl-record" data-port="">
      <div class="pl-grp" data-port="" data-details={details() ? "" : undefined}>
        <nav class="pl-gtabs" aria-label={t().parts}>
          <a href={address({ details: false })} aria-current={details() ? undefined : "page"} onClick={show(false)}>
            {t().members} <Show when={totals()}>{(found) => <b>{number(found().all)}</b>}</Show>
          </a>
          <a href={address({ details: true })} aria-current={details() ? "page" : undefined} onClick={show(true)}>
            {t().details}
          </a>
        </nav>
        <div class="pl-gmem">
          <Sec
            class="members"
            title={t().members}
            count={totals() ? number(totals()!.all) : undefined}
            meta={counts()}
            deed={
              <Show when={(totals()?.all ?? 0) >= MEMBERS_SEARCH_FROM || search()}>
                <Input
                  type="search"
                  icon="search"
                  name="member"
                  label={t().searchMembers}
                  placeholder={t().searchMembers}
                  value={search()}
                  send={{ action: groupHref(props.record.id), params: [["q", props.listSearch]], onSearch: searchFor }}
                />
              </Show>
            }
          >
            <Show
              when={!failed()}
              fallback={<Failed text={t().membersFailed} onRetry={() => (retried() ? void list.refresh() : setRetried(true))} />}
            >
              <Show
                when={entries().length > 0}
                fallback={
                  <None>
                    <Show when={search()} fallback={t().nobodyYet}>
                      {t().noMemberMatch({ search: search() })}
                    </Show>
                  </None>
                }
              >
                <VirtualList
                  label={t().members}
                  items={entries()}
                  rowKey={(entry) => entry.id}
                  // the details have a place of their own: while they show, the members are out of the page and the
                  // column takes the details' height, so the members' place stays the one they had, for the way back
                  // to them, a reload and Back
                  restoreKey={`admin-group-members:${props.record.id}:${list.pages()[0]?.source ?? search()}${details() ? ":details" : ""}`}
                  marked
                  lines={1}
                  paging={list}
                  row={(entry, index) => (
                    <div class="pl-line" data-port="" data-last={index() === entries().length - 1 && !list.hasMore() ? "" : undefined}>
                      <LineWords
                        lead={<Sign entry={entry()} />}
                        name={entry().name}
                        href={person(entry().id)}
                        meta={[kind(entry()), core() ? standing(entry(), t(), locale()) : "FreeIPA", entry().manages ? t().manages : ""]
                          .filter(Boolean)
                          .join(" · ")}
                        deed={
                          core() && entry().direct
                            ? removeButton(
                                entry().name,
                                removal(
                                  {
                                    title: t().removeQuestion({ name: entry().name, group: name() }),
                                    description: t().removeText,
                                    confirm: t().remove,
                                    cancel: t().cancel,
                                  },
                                  () => removeEntry(props.record.id, "members", { type: kindOf(entry()), id: entry().id }),
                                  refused,
                                  props.changed,
                                ),
                              )
                            : undefined
                        }
                      />
                    </div>
                  )}
                />
              </Show>
            </Show>
          </Sec>
        </div>
        <aside class="pl-ctx" aria-label={t().details}>
          <Show when={core() && props.record.inside.count > 0}>
            <Sec title={t().contained} count={number(props.record.inside.count)} deed={addButton(t().group, "inside")}>
              <Lines>
                <For each={props.record.inside.items}>
                  {(child) => (
                    <Line
                      lead={<GroupSign name={child.name} />}
                      name={groupDisplayName(child.name, locale())}
                      href={props.admin ? groupHref(child.id) : undefined}
                      meta={t().memberCount({ count: child.members, text: number(child.members) })}
                      deed={removeButton(
                        groupDisplayName(child.name, locale()),
                        removal(
                          {
                            title: t().removeQuestion({ name: groupDisplayName(child.name, locale()), group: name() }),
                            description: t().removeText,
                            confirm: t().remove,
                            cancel: t().cancel,
                          },
                          () => removeEntry(props.record.id, "members", { type: "group", id: child.id }),
                          refused,
                          props.changed,
                        ),
                      )}
                    />
                  )}
                </For>
              </Lines>
              {more(props.record.inside)}
            </Sec>
          </Show>
          <Show when={props.record.opens}>
            {(opens) => (
              <Sec title={t().opens} count={t().appsCount({ count: opens().apps.length, text: number(opens().apps.length) })}>
                <Show when={opens().apps.length > 0}>
                  <p class="pl-apps" data-port="">
                    <For each={opens().apps}>
                      {(opened) => (
                        <span>
                          <Mark icon={props.apps[opened.id]?.icon ?? "apps"} color={groupColor(opened.id)} />
                          {props.apps[opened.id]?.name ?? opened.id}
                          <Show when={opened.manages}>
                            <span class="pl-q">{t().managesApp}</span>
                          </Show>
                        </span>
                      )}
                    </For>
                  </p>
                </Show>
                <Lines>
                  <Line
                    lead={<Icon name="share" />}
                    name={t().grantCount({ count: opens().grants, text: number(opens().grants) })}
                    meta={t().grantsText}
                  />
                </Lines>
              </Sec>
            )}
          </Show>
          <Show when={core()}>
            <Sec
              title={t().managerList}
              count={props.record.managers.count ? number(props.record.managers.count) : undefined}
              deed={props.admin ? addButton(t().managersOne, "managers") : undefined}
            >
              <Show when={props.record.managers.count > 0} fallback={<None>{t().onlyAdmins}</None>}>
                <Lines>
                  <For each={props.record.managers.items}>
                    {(manager) => {
                      const account = manager.kind === "group" ? null : { ...manager, kind: manager.kind };
                      return (
                        <Line
                          lead={account ? <Sign entry={account} /> : <GroupSign name={manager.name} />}
                          name={account ? manager.name : groupDisplayName(manager.name, locale())}
                          href={account ? person(manager.id) : props.admin ? groupHref(manager.id) : undefined}
                          meta={kind(manager)}
                          deed={
                            props.admin
                              ? removeButton(
                                  manager.name,
                                  removal(
                                    {
                                      title: t().removeManagerQuestion({ name: manager.name, group: name() }),
                                      description: t().removeManagerText,
                                      confirm: t().remove,
                                      cancel: t().cancel,
                                    },
                                    () => removeEntry(props.record.id, "managers", { type: kindOf(manager), id: manager.id }),
                                    refused,
                                    props.changed,
                                  ),
                                )
                              : undefined
                          }
                        />
                      );
                    }}
                  </For>
                </Lines>
                {more(props.record.managers)}
              </Show>
            </Sec>
          </Show>
          <Show when={core() && props.record.parents.count > 0}>
            <Sec
              title={t().partOf}
              count={number(props.record.parents.count)}
              deed={props.admin ? addButton(t().group, "parents") : undefined}
            >
              <Lines>
                <For each={props.record.parents.items}>
                  {(parent) => (
                    <Line
                      lead={<GroupSign name={parent.name} />}
                      name={groupDisplayName(parent.name, locale())}
                      href={props.admin ? groupHref(parent.id) : undefined}
                      meta={parent.grants === null ? undefined : t().inherits({ count: parent.grants, text: number(parent.grants) })}
                      deed={
                        props.admin
                          ? removeButton(
                              groupDisplayName(parent.name, locale()),
                              removal(
                                {
                                  title: t().leaveQuestion({ group: name(), parent: groupDisplayName(parent.name, locale()) }),
                                  description: t().removeText,
                                  confirm: t().remove,
                                  cancel: t().cancel,
                                },
                                () => removeEntry(parent.id, "members", { type: "group", id: props.record.id }),
                                refused,
                                props.changed,
                              ),
                            )
                          : undefined
                      }
                    />
                  )}
                </For>
              </Lines>
              {more(props.record.parents)}
            </Sec>
          </Show>
        </aside>
      </div>
    </div>
  );
};
