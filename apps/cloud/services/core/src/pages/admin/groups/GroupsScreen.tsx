import type { Administrators, GroupDirectoryPage } from "@k2b/cloud/contracts";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  Empty,
  Failed,
  HeadSearch,
  Illustration,
  type NavProps,
  Pane,
  Text,
  VirtualList,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { Hero } from "../people/people.port";
import { createGroupDirectory } from "./directory";
import GroupRecordPane, { type GroupApps, type OpenGroup } from "./GroupRecordPane";
import { NewGroupDialog, searchEntries } from "./group-deeds";
import { AdministratorFaces, GroupColumnHead, GroupPlaceholders, GroupRow, type GroupsContext } from "./groups.port";
import { groupsMessages } from "./messages";
import { GROUPS_PATH, groupsHref } from "./query";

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
  const [asking, setAsking] = createSignal(false);
  const { groups, members } = createGroupDirectory(props.search, props.first, props.open, t);
  const { search, shown, searchFor, list, current, failed, entries } = groups;
  // Rows give way to placeholders of their shape; an empty result stays until the next one is here.
  const listed = () => entries().length > 0;
  const totals = () => list.pages()[0]?.totals ?? { core: 0, freeipa: 0 };
  const total = () => totals().core + totals().freeipa;
  const lastOf = (index: number) => {
    const next = entries()[index + 1];
    return next ? admin() && entries()[index]?.source !== next.source : !list.hasMore();
  };

  const hero = () => (
    <Show when={admin()}>
      <Hero
        figure={props.administrators ? number(props.administrators.total) : null}
        word={props.administrators ? t().administrators({ count: props.administrators.total }) : t().unknown}
        meta={props.administrators ? t().mayEverything({ count: props.administrators.total }) : null}
        beside={
          <Show when={props.open ? null : props.administrators}>
            {(found) => <AdministratorFaces administrators={found()} t={t()} href="/admin/people?admin=yes" />}
          </Show>
        }
        grouped={listed() && !failed()}
      />
    </Show>
  );
  const empty = () =>
    shown() ? (
      <Empty
        illustration={<Illustration name="search" />}
        text={t().noSearchMatch({ search: shown() })}
        inlineAction={{ label: t().clearSearch, onClick: () => searchFor("") }}
      />
    ) : (
      <Empty illustration={<Illustration name="welcome" />} text={admin() ? t().noGroups : t().noneManaged} />
    );

  const pane = () => (
    <Pane
      label={t().groups}
      scrollKey="admin-groups"
      width={props.open ? { min: 340, default: 432 } : undefined}
      head={
        <Bar
          start={
            // where the list failed, the head names it instead of its count: never a head row of the search alone
            <Show when={!failed()} fallback={<Text muted>{t().groups}</Text>}>
              <Text muted>{(admin() ? t().groupCount : t().managedCount)({ count: total(), text: number(total()) })}</Text>
            </Show>
          }
          end={
            <>
              <HeadSearch
                name="q"
                label={t().searchGroups}
                placeholder={t().searchGroups}
                // the field stands open with its key, as the mockup draws it; beside an open record it is its symbol
                end={props.open ? undefined : "/"}
                value={search()}
                send={{
                  action: props.open ? groupsHref("", props.open.id) : GROUPS_PATH,
                  params: new URLSearchParams({
                    ...(members.search() ? { member: members.search() } : {}),
                    ...(members.details() ? { details: "" } : {}),
                  }),
                  onSearch: searchFor,
                }}
              />
              <Show when={admin()}>
                {props.open ? (
                  <Button icon="plus" label={t().newGroup} onClick={() => setAsking(true)} />
                ) : (
                  <Button variant="primary" icon="plus" floats onClick={() => setAsking(true)}>
                    {t().newGroup}
                  </Button>
                )}
              </Show>
            </>
          }
        />
      }
    >
      {/* the figures stand under the head and scroll away with the rows */}
      <Show when={admin()}>
        <Canvas label={t().groups}>{hero()}</Canvas>
      </Show>
      <Show
        when={!failed()}
        fallback={<Failed illustration={<Illustration name="error" />} text={t().loadFailed} onRetry={groups.retry} />}
      >
        <Show when={listed()} fallback={empty()}>
          <Canvas label={t().groups}>
            <div class="pl pl-list" data-beside={props.open ? "" : undefined}>
              <Show
                when={current()}
                fallback={
                  <>
                    <GroupColumnHead t={t()} grouped={admin()} opens={admin()} />
                    <GroupPlaceholders rows={Math.min(entries().length, 40)} />
                  </>
                }
              >
                <VirtualList
                  head={<GroupColumnHead t={t()} grouped={admin()} opens={admin()} />}
                  label={t().groups}
                  items={entries()}
                  rowKey={(entry) => entry.id}
                  restoreKey={`admin-groups:${shown()}`}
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
          <GroupRecordPane
            open={open()}
            members={members}
            admin={admin()}
            listSearch={search()}
            apps={props.apps}
            onChanged={() => void list.refresh()}
          />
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
                if (id) void swapPage(groupsHref(search(), id));
              }}
            />
          </Show>
        </AdminWorkspace>
      )}
    </Show>
  );
}
