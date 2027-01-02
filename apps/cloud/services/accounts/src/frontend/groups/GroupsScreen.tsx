import { query as dataQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  Mark,
  Notice,
  Pane,
  StatusRow,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "@/api/client";
import AccountsNav from "../AccountsNav";
import { usePageSwap } from "../lib/page-swap";
import { useListMessages } from "../list-messages";
import { groupDetailMessages } from "./detail/messages";
import { groupTags, markOf } from "./group-mark";
import { type GroupListEntry, groupListEntry } from "./list-entry";
import NewGroupDialog from "./NewGroupDialog";
import { useGroupCreated } from "./new-group";
import { GROUPS_PAGE_PATH, GROUPS_PER_PAGE, type GroupScope, type GroupsState, groupsHref, groupsListState, groupsQuery } from "./query";

type GroupPage = { rows: GroupListEntry[] | null; next: number | null; total: number };

export type GroupsScreenProps = {
  state: GroupsState;
  defaultScope: GroupScope;
  page: number;
  pages: number;
  total: number;
  groups: GroupListEntry[];
  isAdmin: boolean;
  freeIpaEnabled: boolean;
  linuxEnabled: boolean;
  pendingRequests: number;
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
};

/**
 * The groups on v2: which groups and who manages them as statements, the name search in the head, one row per group.
 * Every change shows the list again from the server, which filters it with the person's access.
 */
export default function GroupsScreen(props: GroupsScreenProps) {
  const locale = useLocale();
  const t = useListMessages();
  const { openPage } = usePageSwap();
  const groupCreated = useGroupCreated();
  // the form lives while the dialog is open: a new dialog starts empty
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const query = createMemo(() => groupsQuery(locale(), props.defaultScope));
  const personal = () => groupDetailMessages.resolve([locale()]).t.personal;
  const [state, setState] = createSignal<GroupsState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  // Navigation is separate from loading another batch. A deferred swap leaves this island mounted.
  const [navigation, setNavigation] = createSignal<Promise<unknown>>();
  const navigate = (swap: Promise<unknown>) => {
    setNavigation(swap);
    void swap.finally(() => setNavigation((active) => (active === swap ? undefined : active)));
  };
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();

  // The page swap replaces the island when filters change. While it loads, continue only the displayed list.
  const source = () => groupsHref(query(), props.state, props.page);
  const first = (): GroupPage => ({ rows: props.groups, total: props.total, next: props.page < props.pages ? props.page + 1 : null });
  const groups = dataQuery.createInfinite<string, GroupPage, number>({
    source,
    initial: { source: source(), pages: [first()] },
    loadPage: async (_source, { cursor = props.page, abortSignal }) => {
      const listState = groupsListState(props.state, props.page);
      const response = await apiClient.groups.$get(
        {
          query: {
            page: String(cursor),
            per_page: String(GROUPS_PER_PAGE),
            scope: listState.scope,
            ...(listState.search ? { search: listState.search } : {}),
            ...(listState.provider ? { provider: listState.provider } : {}),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        // The route declares its success response. Authentication can also reject it before the handler runs.
        if ([401, 403].includes(response.status)) return { rows: null, total: 0, next: null };
        throw new Error(t().loadFailed);
      }
      const data = await response.json();
      if (data.pagination.page !== cursor) throw new Error(t().loadFailed);
      const context = { locale: locale(), listState, defaultScope: props.defaultScope };
      return {
        rows: data.groups.map((group) => groupListEntry(group, context)),
        total: data.pagination.total,
        next: data.pagination.has_next ? cursor + 1 : null,
      };
    },
    getNextCursor: (page) => page.next,
  });
  const rows = createMemo(() => {
    const seen = new Map<string, GroupListEntry>();
    for (const page of groups.pages()) {
      if (!page.rows) return null;
      for (const row of page.rows) seen.set(row.id, row);
    }
    return [...seen.values()];
  });
  const total = () => groups.pages().at(-1)?.total ?? props.total;

  // Only an accepted page swap should update the address.
  const change = (next: GroupsState) => {
    setState(next);
    navigate(openPage(groupsHref(query(), next), { replace: true }));
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) navigate(openPage(groupsHref(query(), next), { replace: true }));
  };
  const emptyText = () =>
    changed() || state().search ? t().noGroupMatches : state().filters.scope === "managed" ? t().groupsEmptyManaged : t().groupsEmptyView;

  const newGroup = () => (props.isAdmin ? { label: t().newGroup, icon: "plus", onClick: () => setDialogOpen(true) } : undefined);

  return (
    <Workspace
      // the main action stands at the sidebar's top; search belongs to the filtered list
      sidebar={<AccountsNav active="groups" pendingRequests={props.pendingRequests} isAdmin={props.isAdmin} primary={newGroup()} />}
      head={
        <Bar
          // the relations of groups are a view inside each group's record now
          start={<Text type="body">{t().groups}</Text>}
        />
      }
      primary={newGroup()}
    >
      <Show when={dialogOpen()}>
        <NewGroupDialog
          open
          freeIpaEnabled={props.freeIpaEnabled}
          linuxEnabled={props.linuxEnabled}
          close={(result) => {
            setDialogOpen(false);
            if (result) void groupCreated(result);
          }}
        />
      </Show>
      <Pane
        label={t().groups}
        scrollKey="accounts-groups"
        status={
          <>
            <StatusRow
              lead={rows() ? t().managedInList({ count: number(rows()?.filter((group) => group.managed).length ?? 0) }) : t().loadFailed}
              loading={Boolean(navigation()) || groups.refreshing()}
              facts={rows() ? [{ value: rows()?.filter((group) => group.posix).length ?? 0, after: "POSIX" }] : []}
            />
            <FilterBar
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  name="q"
                  label={t().searchGroups}
                  placeholder={t().searchGroups}
                  value={state().search ?? ""}
                  // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                  send={{
                    action: GROUPS_PAGE_PATH,
                    params: query().serialize({ ...state(), search: undefined }),
                    clearOnEscape: true,
                    onSearch: search,
                  }}
                />
              }
              resultsState={Boolean(navigation()) || groups.refreshing() ? "loading" : !rows() ? "error" : undefined}
              query={query()}
              state={state()}
              onChange={change}
              icons={{ scope: "users-group", provider: "building" }}
              results={t().groupsCount({ count: number(total()) })}
            />
          </>
        }
        above={
          <>
            <Show when={ignored()}>
              {(text) => (
                <Notice tone="warn" title={t().ignoredParts} actions={[{ label: t().hide, onClick: () => setIgnored(null) }]}>
                  {text()}
                </Notice>
              )}
            </Show>
            <Show when={props.page > 1}>
              <Bar
                start={
                  <Button icon="arrow-up" href={groupsHref(query(), props.state)}>
                    {t().fromStart}
                  </Button>
                }
              />
            </Show>
          </>
        }
      >
        <Show
          when={rows()}
          fallback={<Failed illustration={<Illustration name="error" />} text={t().loadFailed} onRetry={() => void groups.refresh()} />}
        >
          {(loaded) => (
            <Table
              label={t().groups}
              rows={loaded()}
              virtual={{ restoreKey: source() }}
              paging={groups}
              loadingShape={{ lead: "avatar" }}
              rowKey={(group) => group.id}
              sticky
              open={(group) => ({ href: group.href })}
              empty={
                changed() || state().search
                  ? {
                      illustration: <Illustration name={state().search ? "search" : "filter"} />,
                      text: emptyText(),
                      inlineAction: {
                        label: t().resetFilters,
                        href: GROUPS_PAGE_PATH,
                        onNavigate: ({ href }) => openPage(href, { replace: true }),
                      },
                    }
                  : { illustration: <Illustration name="welcome" />, text: emptyText() }
              }
              phone={(group) => ({
                lines: [group.name, group.description || t().noDescription],
                mark: markOf(group),
                marks: group.managed ? <Chip yours>{t().managed}</Chip> : undefined,
              })}
              columns={[
                {
                  title: t().group,
                  width: { min: 180, default: 260 },
                  cell: (group) => (
                    <Inline>
                      <Mark icon={markOf(group).icon} color={markOf(group).color} />
                      <Text>{group.name}</Text>
                    </Inline>
                  ),
                },
                { title: t().description, width: { min: 180, default: 320 }, cell: (group) => group.description || "–", drop: true },
                {
                  title: t().managedBy,
                  width: { min: 100, default: 120 },
                  cell: (group) => (group.provider === "ipa" ? "FreeIPA" : t().local),
                  drop: true,
                },
                {
                  title: t().flags,
                  width: { min: 180, default: 208 },
                  // at most two chips: yours, then what the group is (personal, else POSIX)
                  cell: (group) => (
                    <Inline>
                      <Show when={group.managed}>
                        <Chip yours>{t().managed}</Chip>
                      </Show>
                      <Show
                        when={group.personal}
                        fallback={
                          <Show when={group.posix}>
                            <Chip tag icon={groupTags.posix.icon} color={groupTags.posix.color}>
                              POSIX
                            </Chip>
                          </Show>
                        }
                      >
                        <Chip tag icon={groupTags.personal.icon} color={groupTags.personal.color}>
                          {personal()}
                        </Chip>
                      </Show>
                    </Inline>
                  ),
                  drop: true,
                },
              ]}
            />
          )}
        </Show>
      </Pane>
    </Workspace>
  );
}
