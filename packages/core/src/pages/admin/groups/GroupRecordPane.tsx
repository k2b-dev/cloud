import { coreClient } from "@k2b/cloud/clients/core";
import { type GroupMemberEntry, type GroupMembersPage, GroupMembersPageSchema, type GroupRecord } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { query as dataQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Failed, Icon, Input, Mark, Menu, Notice, Pane, RecordHead, useToast, VirtualList } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { groupColor, Sign } from "../people/people.port";
import { Line, Lines, LineWords, None, RecordNote, Sec } from "../people/record.port";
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
export default function GroupRecordPane(props: { open: OpenGroup; admin: boolean; listSearch: string; apps: GroupApps }) {
  const locale = useLocale();
  const t = () => groupsMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const toast = useToast();
  const back = () => groupsHref(props.listSearch);
  return (
    <Show
      when={props.open.record}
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
        const all = () => props.open.members?.totals?.all ?? null;
        const managers = () => record().managers;
        return (
          <Pane
            detail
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
                actions={
                  <>
                    <Show when={!core()}>
                      <Button icon="arrow-up-right" href={`/app/accounts/groups/${record().id}`}>
                        {t().openInFreeIpa}
                      </Button>
                    </Show>
                    <Menu
                      label={t().moreActions}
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
                      ]}
                    />
                    <Button variant="ghost" icon="x" label={t().close} href={back()} closes />
                  </>
                }
              />
            }
          >
            <Show when={!core()}>
              <Canvas label={t().freeIpaTitle}>
                <RecordNote tone="note" icon="building-fortress" title={t().freeIpaTitle} text={t().freeIpaText} />
              </Canvas>
            </Show>
            <Show when={core() && managers().count === 0}>
              <Canvas label={t().nobodyManages}>
                <RecordNote tone="warn" icon="user-question" title={t().nobodyManages} text={t().nobodyManagesText} />
              </Canvas>
            </Show>
            <Canvas label={name()} height="fill">
              <GroupBody open={props.open} record={record()} admin={props.admin} listSearch={props.listSearch} apps={props.apps} />
            </Canvas>
          </Pane>
        );
      }}
    </Show>
  );
}

const GroupBody = (props: { open: OpenGroup; record: GroupRecord; admin: boolean; listSearch: string; apps: GroupApps }) => {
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
                  restoreKey="admin-group-members"
                  marked
                  lines={1}
                  paging={list}
                >
                  {(entry, index) => (
                    <div class="pl-line" data-port="" data-last={index === entries().length - 1 && !list.hasMore() ? "" : undefined}>
                      <LineWords
                        lead={<Sign entry={entry} />}
                        name={entry.name}
                        href={person(entry.id)}
                        meta={[kind(entry), core() ? standing(entry, t(), locale()) : "FreeIPA", entry.manages ? t().manages : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                    </div>
                  )}
                </VirtualList>
              </Show>
            </Show>
          </Sec>
        </div>
        <aside class="pl-ctx" aria-label={t().details}>
          <Show when={core() && props.record.inside.count > 0}>
            <Sec title={t().contained} count={number(props.record.inside.count)}>
              <Lines>
                <For each={props.record.inside.items}>
                  {(child) => (
                    <Line
                      lead={<GroupSign name={child.name} />}
                      name={groupDisplayName(child.name, locale())}
                      href={props.admin ? groupHref(child.id) : undefined}
                      meta={t().memberCount({ count: child.members, text: number(child.members) })}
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
            <Sec title={t().managerList} count={props.record.managers.count ? number(props.record.managers.count) : undefined}>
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
            <Sec title={t().partOf} count={number(props.record.parents.count)}>
              <Lines>
                <For each={props.record.parents.items}>
                  {(parent) => (
                    <Line
                      lead={<GroupSign name={parent.name} />}
                      name={groupDisplayName(parent.name, locale())}
                      href={props.admin ? groupHref(parent.id) : undefined}
                      meta={parent.grants === null ? undefined : t().inherits({ count: parent.grants, text: number(parent.grants) })}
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
