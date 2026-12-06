import { coreClient } from "@k2b/cloud/clients/core";
import { type Administrators, type GroupDirectoryEntry, type GroupDirectoryPage, GroupDirectoryPageSchema } from "@k2b/cloud/contracts";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { query as dataQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, Failed, HeadSearch, type NavProps, Pane, Text, VirtualList, Workspace } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Hero } from "../people/people.port";
import GroupRecordPane, { type GroupApps, type OpenGroup } from "./GroupRecordPane";
import { NewGroupDialog, searchEntries } from "./group-deeds";
import { AdministratorFaces, GroupColumnHead, GroupPlaceholders, GroupRow, type GroupsContext } from "./groups.port";
import { groupsMessages } from "./messages";
import { GROUPS_PATH, groupsHref, groupsSearch } from "./query";

export type GroupsScreenProps = {
  /** The admin bar; null for someone who manages groups and administers nothing: the page stands alone then. */
  nav: NavProps | null;
  search: string;
  /** The first page; null when it could not be read. */
  first: GroupDirectoryPage | null;
  /** Who administers this Cloud; null when it could not be read, or for a manager. */
  administrators: Administrators | null;
  /** The apps that groups open, by id. */
  apps: GroupApps;
  /** The group open beside the list. */
  open: OpenGroup | null;
};

/** Where FreeIPA's groups are managed until the FreeIPA app takes them over. */
const FREEIPA_GROUPS = "/app/accounts/groups?scope=all&provider=ipa";

type Loaded = GroupDirectoryPage & { source: string };

/**
 * Gruppen: who administers this Cloud, then Core's groups and FreeIPA's with who is in them, who manages them and what
 * they open. Ported from the approved mockup cloud/core-personen-v2 v3. A manager sees the Core groups they manage.
 */
export default function GroupsScreen(props: GroupsScreenProps) {
  const locale = useLocale();
  const t = () => groupsMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const ctx = (): GroupsContext => ({ t: t(), locale: locale(), number, apps: props.apps });
  const admin = () => props.nav !== null;
  const [search, setSearch] = createSignal(props.search);
  const [asking, setAsking] = createSignal(false);
  const [retried, setRetried] = createSignal(false);
  const list = dataQuery.createInfinite<string, Loaded, string>({
    source: search,
    initial: { source: props.search, pages: props.first ? [{ ...props.first, source: props.search }] : [] },
    // a first page the server could not read waits for the person's retry
    enabled: () => retried() || props.first !== null || search() !== props.search,
    loadPage: async (wanted, { cursor, abortSignal }) => {
      const response = await coreClient.admin.core.groups.$get(
        { query: { ...(wanted ? { q: wanted } : {}), ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadFailed);
      return { ...GroupDirectoryPageSchema.parse(await response.json()), source: wanted };
    },
    getNextCursor: (page) => page.next,
  });
  /** The rows on screen are another search's until this one's first page came. */
  const current = () => list.pages()[0]?.source === search();
  const entries = createMemo((): GroupDirectoryEntry[] => {
    const seen = new Set<string>();
    return list
      .pages()
      .flatMap((page) => page.items)
      .filter((entry) => !seen.has(entry.id) && seen.add(entry.id));
  });
  const failed = () => (list.pages().length === 0 ? !list.loading() : !current() && list.error() !== null);
  const replacing = () => !failed() && !current() && list.pages().length > 0;
  const listed = () => entries().length > 0 || replacing();
  const totals = () => list.pages()[0]?.totals ?? { core: 0, freeipa: 0 };
  const total = () => totals().core + totals().freeipa;
  const lastOf = (index: number) => {
    const next = entries()[index + 1];
    return next ? admin() && entries()[index]?.source !== next.source : !list.hasMore();
  };
  const searchFor = (text: string) => {
    history.pushState(history.state, "", groupsHref(text.trim(), props.open?.id));
    setSearch(text.trim());
  };
  onMount(() => {
    const back = () => setSearch(groupsSearch(new URLSearchParams(location.search)));
    addEventListener("popstate", back);
    onCleanup(() => removeEventListener("popstate", back));
  });

  const hero = (phone = false) => (
    <Show when={admin()}>
      <Hero
        figure={props.administrators ? number(props.administrators.total) : null}
        word={props.administrators ? t().administrators({ count: props.administrators.total }) : t().unknown}
        meta={props.administrators ? t().mayEverything({ count: props.administrators.total }) : null}
        beside={
          <Show when={phone || props.open ? null : props.administrators}>
            {(found) => <AdministratorFaces administrators={found()} t={t()} href="/admin/people?admin=yes" />}
          </Show>
        }
        phone={phone}
        grouped={listed() && !failed()}
        action={
          phone ? undefined : props.open ? (
            <Button icon="plus" label={t().newGroup} onClick={() => setAsking(true)} />
          ) : (
            <Button variant="primary" icon="plus" onClick={() => setAsking(true)}>
              {t().newGroup}
            </Button>
          )
        }
      />
    </Show>
  );
  const empty = () =>
    search() ? (
      <Empty
        icon="search-off"
        text={t().noSearchMatch({ search: search() })}
        action={{ label: t().clearSearch, onClick: () => searchFor("") }}
      />
    ) : (
      <Empty icon="users-group" text={admin() ? t().noGroups : t().noneManaged} />
    );

  const pane = () => (
    <Pane
      label={t().groups}
      scrollKey="admin-groups"
      width={props.open ? { min: 340, default: 432 } : undefined}
      head={
        <>
          <Show when={admin()}>
            <Canvas label={t().groups}>{hero()}</Canvas>
          </Show>
          <Bar
            start={
              // where the list failed, the head names it instead of its count: never a head row of the search alone
              <Show when={!failed()} fallback={<Text muted>{t().groups}</Text>}>
                <Text muted>{(admin() ? t().groupCount : t().managedCount)({ count: total(), text: number(total()) })}</Text>
              </Show>
            }
            end={
              <HeadSearch
                name="q"
                label={t().searchGroups}
                placeholder={t().searchGroups}
                // the field stands open with its key, as the mockup draws it; beside an open record it is its symbol
                end={props.open ? undefined : "/"}
                value={search()}
                send={{
                  action: props.open ? groupsHref("", props.open.id) : GROUPS_PATH,
                  params: new URLSearchParams(),
                  onSearch: searchFor,
                }}
              />
            }
          />
          <Show when={listed() && !failed()}>
            <Canvas label={t().groups}>
              <GroupColumnHead t={t()} grouped={admin()} opens={admin()} />
            </Canvas>
          </Show>
        </>
      }
    >
      <Show when={admin()}>
        <Canvas label={t().groups}>{hero(true)}</Canvas>
      </Show>
      <Show
        when={!failed()}
        fallback={<Failed text={t().loadFailed} onRetry={() => (retried() ? void list.refresh() : setRetried(true))} />}
      >
        <Show when={listed()} fallback={empty()}>
          <Canvas label={t().groups}>
            <div class="pl pl-list" data-beside={props.open ? "" : undefined}>
              <Show when={!replacing()} fallback={<GroupPlaceholders rows={Math.min(entries().length, 40)} />}>
                <VirtualList
                  label={t().groups}
                  items={entries()}
                  rowKey={(entry) => entry.id}
                  restoreKey={`admin-groups:${list.pages()[0]?.source ?? search()}`}
                  marked
                  // two lines beside an open group
                  lines={props.open ? 2 : 1}
                  group={
                    admin()
                      ? (entry) =>
                          entry.source === "core"
                            ? { key: "core", label: "Core", count: number(totals().core) }
                            : {
                                key: "freeipa",
                                label: "FreeIPA",
                                count: number(totals().freeipa),
                                action: { label: t().manageInFreeIpa, href: FREEIPA_GROUPS },
                              }
                      : undefined
                  }
                  paging={list}
                  row={(entry, index) => (
                    <GroupRow
                      ctx={ctx()}
                      entry={entry()}
                      opens={admin()}
                      href={groupsHref(search(), entry().id)}
                      current={props.open?.id === entry().id}
                      last={lastOf(index())}
                    />
                  )}
                />
              </Show>
            </div>
          </Canvas>
        </Show>
      </Show>
    </Pane>
  );
  // without an open group the list is the page: a split would keep a place for "nothing chosen"
  const columns = () => (
    <Show when={props.open} fallback={pane()}>
      {(open) => (
        <Pane.Split>
          {pane()}
          <GroupRecordPane open={open()} admin={admin()} listSearch={search()} apps={props.apps} onChanged={() => void list.refresh()} />
        </Pane.Split>
      )}
    </Show>
  );
  return (
    <Show when={props.nav} fallback={<Workspace detail={400}>{columns()}</Workspace>}>
      {(nav) => (
        <AdminWorkspace
          nav={nav()}
          detail={400}
          // on the phone the new group floats; beside an open group the record is the page
          primary={props.open ? undefined : { label: t().newGroup, icon: "plus", onClick: () => setAsking(true) }}
        >
          {columns()}
          <Show when={asking()}>
            <NewGroupDialog
              t={t()}
              load={(kinds) => searchEntries(kinds, t(), locale())}
              close={(id) => {
                setAsking(false);
                if (id) location.assign(groupsHref(search(), id));
              }}
            />
          </Show>
        </AdminWorkspace>
      )}
    </Show>
  );
}
