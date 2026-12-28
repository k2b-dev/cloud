import { type AccountDirectoryEntry, AccountDirectoryEntrySchema, type AccountDirectorySummary } from "@k2b/cloud/contracts";
import { createNavigation } from "@k2b/ssr/nav";
import { query as dataQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  ListOrder,
  Mark,
  Notice,
  Pane,
  StatusRow,
  Table,
  Tabs,
  Text,
  tableOrder,
  Workspace,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, Show } from "solid-js";
import { z } from "zod";
import AccountsNav from "../AccountsNav";
import { type ListMessages, useListMessages } from "../list-messages";
import {
  isUserView,
  parseUsersAddress,
  USER_VIEW_KEYS,
  USER_VIEWS,
  USERS_PAGE_PATH,
  USERS_PER_PAGE,
  type UsersState,
  type UserView,
  userDetailHref,
  usersHref,
  usersQuery,
} from "./query";
import { inSeveralGroups, lastLoginText, type RowGrouping, sharedAddresses, type UserRow, userRows } from "./rows";

export type UsersScreenProps = {
  state: UsersState;
  page: number;
  /** The accounts of the page and how many match in all; null when the list could not be read. */
  entries: AccountDirectoryEntry[] | null;
  total: number;
  /** What matters today over all accounts, for the first row; null when it could not be read. */
  summary: AccountDirectorySummary | null;
  /** Names of the groups the address filters by, which the server resolved. */
  groupNames: LookupItem[];
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  /** The server's time and the person's time zone, so the server and the browser write the same dates. */
  now: string;
  timeZone: string;
  pendingRequests: number;
};

/** How many of a person's groups show as faces before "+n". */
const GROUP_FACES = 3;

type DirectoryPage = Pick<UsersScreenProps, "entries" | "total" | "now"> & { source: string; next: number | null };
const ListResponseSchema = z.object({
  accounts: z.array(AccountDirectoryEntrySchema),
  pagination: z.object({ page: z.number(), total: z.number(), has_next: z.boolean() }),
});
const GroupsResponseSchema = z.object({ groups: z.array(z.object({ id: z.string(), name: z.string() })) });

/** The groups the lookup offers and names: all groups, personal Linux groups left out, through the groups API. */
const searchGroups = async (params: Record<string, string>, signal: AbortSignal): Promise<LookupItem[]> => {
  const response = await fetch(`/api/accounts/groups?${new URLSearchParams({ scope: "all", ...params })}`, { signal });
  if (!response.ok) throw new Error(`groups ${response.status}`);
  return GroupsResponseSchema.parse(await response.json()).groups.map((group) => ({ value: group.id, label: group.name }));
};

const viewLabel = (t: ListMessages, view: UserView): string =>
  ({
    "no-passkey": t.viewNoPasskey,
    invited: t.viewInvited,
    expired: t.viewExpired,
    "inactive-admins": t.viewInactiveAdmins,
    agents: t.viewAgents,
    duplicates: t.viewDuplicates,
  })[view];

/** A state as colour, dot and word. */
const statusChip = (t: ListMessages, entry: AccountDirectoryEntry) =>
  entry.status === "active" ? (
    <Chip status="ok">{t.active}</Chip>
  ) : entry.status === "invited" ? (
    <Chip status="warn">{t.invited}</Chip>
  ) : entry.status === "waiting" ? (
    <Chip status="warn">{t.waiting}</Chip>
  ) : (
    <Chip status="bad">{entry.status === "expired" ? t.expired : t.disabled}</Chip>
  );

const kindWord = (t: ListMessages, entry: AccountDirectoryEntry) => ({ person: t.person, agent: t.agent, "api-key": t.apiKey })[entry.kind];

/** Each kind of service account in its own symbol and colour, so agents and API key accounts stand out among people. */
const SERVICE_LOOK = {
  agent: { icon: "robot", color: "#6d28d9" },
  "api-key": { icon: "key", color: "#0f766e" },
} as const;

/** The picture of an account's own: a person's or an agent's avatar, through the avatar route of Accounts. */
const pictureOf = (entry: AccountDirectoryEntry) =>
  entry.avatarHash ? `/api/accounts/users/${encodeURIComponent(entry.id)}/avatar?rev=${encodeURIComponent(entry.avatarHash)}` : undefined;

/**
 * Where an account opens until the one account record lands: a person's page, an agent's page, and for an API key
 * account (which never had a page of its own) its keys on the API key page, where administrators saw it before.
 */
const recordHref = (entry: AccountDirectoryEntry, context: string) =>
  entry.kind === "person"
    ? userDetailHref(entry.id, context)
    : entry.kind === "agent"
      ? `/app/accounts/agents/${entry.id}`
      : `/app/accounts/api-keys?${new URLSearchParams({ search: entry.name, kind: "resource_bound", automatic: "1" })}`;

/**
 * The accounts of this Cloud on v2: people, agents and API key accounts in one list, with views, filter statements,
 * sort and grouping in the address, one row per account.
 */
export default function UsersScreen(props: UsersScreenProps) {
  const locale = useLocale();
  const t = useListMessages();
  const query = createMemo(() =>
    usersQuery(locale(), {
      load: async (text, context) => ({
        items: await searchGroups({ search: text.trim(), per_page: String(context.limit) }, context.signal),
      }),
      resolve: async (values, context) => searchGroups({ ids: values.join(","), per_page: String(values.length) }, context.signal),
    }),
  );
  const [state, setState] = createSignal<UsersState>(props.state);
  const [page, setPage] = createSignal(props.page);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const source = () => {
    const params = query().serialize({ ...state(), group: undefined });
    params.set("per_page", String(USERS_PER_PAGE));
    if (page() > 1) params.set("page", String(page()));
    return params.toString();
  };
  const accounts = dataQuery.createInfinite<string, DirectoryPage, number>({
    source,
    initial: {
      source: source(),
      pages: [
        {
          source: source(),
          entries: props.entries,
          total: props.total,
          now: props.now,
          next: props.entries && props.page * USERS_PER_PAGE < props.total ? props.page + 1 : null,
        },
      ],
    },
    loadPage: async (params, { cursor, abortSignal }) => {
      const search = new URLSearchParams(params);
      if (cursor !== undefined) search.set("page", String(cursor));
      const response = await fetch(`/api/accounts/accounts?${search}`, { signal: abortSignal });
      const now = new Date().toISOString();
      // Permission loss invalidates the entire directory, including previously loaded rows.
      if (response.status === 401 || response.status === 403) return { source: params, entries: null, total: 0, now, next: null };
      if (!response.ok) throw new Error(t().loadFailed);
      const body = ListResponseSchema.parse(await response.json());
      if (body.pagination.page !== Number(search.get("page") ?? 1)) throw new Error(t().loadFailed);
      return {
        source: params,
        entries: body.accounts,
        total: body.pagination.total,
        now,
        next: body.pagination.has_next ? body.pagination.page + 1 : null,
      };
    },
    getNextCursor: (page) => page.next,
  });
  const first = () => accounts.pages()[0];
  const navigation = createNavigation({
    source: () => ({ state: state(), page: page() }),
    setSource: (next) => {
      setState(next.state);
      setPage(next.page);
    },
    href: (next) => href(next.state, next.page),
    ready: () => first()?.source === source(),
    error: accounts.error,
  });
  navigation.follow((url) => parseUsersAddress(query(), url.searchParams));
  const entries = createMemo(() => {
    if (navigation.failed() || (accounts.error() && first()?.source !== source())) return null;
    const seen = new Set<string>();
    const rows: AccountDirectoryEntry[] = [];
    for (const page of accounts.pages()) {
      if (!page.entries) return null;
      // An account can move across a page boundary between two requests.
      for (const entry of page.entries) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        rows.push(entry);
      }
    }
    return rows;
  });
  // Sorting returns to page one. Keep the confirmed rows and counts until their replacement arrives.
  // Other filters and page changes still get placeholders in the shape of the previous result (#5101).
  const sortingFrom = createMemo(() => {
    const shown = first()?.source;
    if (!shown || !accounts.refreshing()) return;
    const before = new URLSearchParams(shown);
    const after = new URLSearchParams(source());
    if (before.get("sort") === after.get("sort")) return;
    const confirmed = parseUsersAddress(query(), before);
    before.delete("sort");
    before.delete("page");
    after.delete("sort");
    after.delete("page");
    if (before.toString() === after.toString()) return confirmed;
  });
  const displayed = () => {
    const confirmed = sortingFrom();
    return confirmed ? { ...state(), sort: confirmed.state.sort } : state();
  };
  const shownPage = () => sortingFrom()?.page ?? page();
  const refreshing = () => accounts.loading() || (accounts.refreshing() && !sortingFrom());
  const placeholders = () => {
    const shown = Math.min(USERS_PER_PAGE, entries()?.length ?? 0);
    return refreshing() && first()?.source !== source() && shown > 0 ? { rows: shown, lines: 2 as const } : undefined;
  };
  const total = () => accounts.pages().at(-1)?.total ?? props.total;
  const now = () => new Date(first()?.now ?? props.now);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const grouping = createMemo<RowGrouping>(() => state().group);
  const grouped = () => grouping() !== undefined;
  const rows = createMemo(() => userRows(entries() ?? [], grouping(), locale()));
  /** The list address a row carries to the user's page, its page included, so the way back lands where it left. */
  const context = () => href(displayed(), shownPage()).slice(USERS_PAGE_PATH.length + 1);
  const href = (next: UsersState, nextPage = 1) => usersHref(query(), next, nextPage);

  /** The rows a state asks for: everything but the grouping, which only arranges the loaded rows. */
  const rowsOf = (value: UsersState) =>
    query()
      .serialize({ ...value, group: undefined })
      .toString();
  const change = (next: UsersState) =>
    navigation.navigate(
      {
        state: next,
        page: rowsOf(next) === rowsOf(state()) ? page() : 1,
      },
      { replace: true },
    );
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) change(next);
  };

  const currentView = (): UserView | undefined => {
    const view = state().view;
    return isUserView(view) ? view : undefined;
  };
  const base = () => {
    const view = currentView();
    return view ? USER_VIEWS[view](query()) : query().reset();
  };
  const changed = () => query().serialize(state()).toString() !== query().serialize(base()).toString();
  const several = () => (grouping() === "member-of" ? inSeveralGroups(entries() ?? []) : 0);
  const shared = () => (grouping() === "mail" ? sharedAddresses(entries() ?? []) : 0);
  const nameOf = (entry: AccountDirectoryEntry) => (entry.kind === "person" ? entry.displayName || entry.mail || entry.uid : entry.name);
  /** A person's face: their picture, or initials. */
  const avatar = (entry: AccountDirectoryEntry) => ({ name: nameOf(entry), image: pictureOf(entry) });
  /** A service account's sign: its kind's symbol in the kind's colour, or the agent's own picture over it. */
  const mark = (entry: AccountDirectoryEntry & { kind: "agent" | "api-key" }) => ({ ...SERVICE_LOOK[entry.kind], image: pictureOf(entry) });
  /** Every row leads with its sign: a person's avatar, an agent's robot, an API key account's key. */
  const face = (entry: AccountDirectoryEntry) =>
    entry.kind === "person" ? <Avatar {...avatar(entry)} decorative /> : <Mark {...mark(entry)} />;
  const roleWord = (entry: AccountDirectoryEntry) =>
    entry.kind === "person" ? { admin: t().admin, member: t().member, guest: t().guest }[entry.role] : "";
  /** What an account is in the list: a person's role, or the kind of a service account (its mark shows it too). */
  const roleCell = (entry: AccountDirectoryEntry) => (entry.kind === "person" ? roleWord(entry) : kindWord(t(), entry));
  /** A person's first groups by name, as many as their stack shows. */
  const groupWords = (entry: AccountDirectoryEntry) =>
    entry.kind !== "person"
      ? ""
      : entry.groups
          .slice(0, GROUP_FACES)
          .map((group) => group.name)
          .join(", ");
  const groupCount = (entry: AccountDirectoryEntry) => (entry.kind === "person" ? entry.groupCount : 0);
  /**
   * A person's groups as a stack of faces with "+n" for the rest, then the names of those shown. The stack stands
   * first, so the "…" of long names never hides how many groups there are.
   */
  const groupCell = (entry: AccountDirectoryEntry) =>
    entry.kind !== "person" || entry.groups.length === 0 ? (
      "–"
    ) : (
      <>
        <Avatar.Stack
          people={entry.groups.map((group) => ({ name: group.name }))}
          max={GROUP_FACES}
          label={t().groupsCount({ count: number(entry.groupCount) })}
        />{" "}
        {groupWords(entry)}
      </>
    );
  const login = (entry: AccountDirectoryEntry) =>
    lastLoginText(entry.kind === "person" ? entry.lastLogin : entry.lastUsed, t(), {
      locale: locale(),
      timeZone: props.timeZone,
      now: now(),
    });
  /** The second line on the phone: a person's role and groups, a service account's kind (and an API key's app). */
  const about = (entry: AccountDirectoryEntry) =>
    entry.kind !== "person"
      ? [kindWord(t(), entry), entry.resource?.appId].filter(Boolean).join(" · ")
      : [roleWord(entry), groupCount(entry) > 3 ? t().groupsCount({ count: number(groupCount(entry)) }) : groupWords(entry)]
          .filter(Boolean)
          .join(" · ");
  const groupOf = (row: UserRow) => {
    const members = row.members;
    return {
      key: row.group?.id ?? "none",
      head: () => <Text weight="strong">{row.group?.name ?? (grouping() === "mail" ? t().noMail : t().noGroup)}</Text>,
      meta: number(members),
      count: number(members),
    };
  };
  // Only a change in the column set replaces a heading. A new direction updates its existing link.
  const withPeople = createMemo(() => state().filters.kind?.includes("person") ?? true);
  const withKeys = createMemo(() => state().filters.kind?.includes("api-key") ?? true);
  const order = tableOrder({
    query: query(),
    state: displayed,
    pending: () => (sortingFrom() ? state().sort : undefined),
    href,
    onChange: change,
  });
  const resourceWords = (resource: { appId: string; type: string }) => `${resource.appId} · ${resource.type}`;
  /** How many accounts the list shows: a count, so it stands quiet beside the statement of the day. */
  const counted = () => {
    const shown = entries()?.length ?? 0;
    return shown < total() || changed()
      ? t().accountsOf({ count: number(shown), total: number(total()) })
      : t().accountsCount({ count: number(total()) });
  };
  /** The first row says what matters today: who signed in, then what needs a hand (each one a view in the tabs). */
  const today = () => (props.summary ? t().signedInToday({ count: props.summary.signedInToday }) : counted());
  const todo = () => {
    const summary = props.summary;
    if (!summary) return [];
    return [
      { count: summary.invited, label: t().invitedCount },
      { count: summary.expired, label: t().expiredCount },
      { count: summary.withoutPasskey, label: t().withoutPasskeyCount },
      { count: summary.sharedAddresses, label: t().sharedAddressesCount },
    ].filter((item) => item.count > 0);
  };

  const newUser = { label: t().newUser, icon: "user-plus", href: "/app/accounts/users/new" };
  return (
    <Workspace
      // the head keeps the views; the main action stands at the sidebar's top
      sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} primary={newUser} />}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                {
                  label: t().viewAll,
                  href: href(query().reset()),
                  onNavigate: () => navigation.navigate({ state: query().reset(), page: 1 }),
                  current: currentView() === undefined,
                  count: currentView() === undefined && entries() && !refreshing() ? total() : undefined,
                },
                ...USER_VIEW_KEYS.map((view) => ({
                  label: viewLabel(t(), view),
                  href: href(USER_VIEWS[view](query())),
                  onNavigate: () => navigation.navigate({ state: USER_VIEWS[view](query()), page: 1 }),
                  current: currentView() === view,
                  count: currentView() === view && entries() && !refreshing() ? total() : undefined,
                })),
              ]}
            />
          }
        />
      }
      primary={newUser}
    >
      <Pane
        label={t().accounts}
        scrollKey="accounts-users"
        status={
          <>
            <FilterBar
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  name="q"
                  label={t().searchUsers}
                  placeholder={t().searchUsers}
                  value={state().search ?? ""}
                  // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                  send={{
                    action: USERS_PAGE_PATH,
                    params: query().serialize({ ...state(), search: undefined }),
                    clearOnEscape: true,
                    onSearch: search,
                  }}
                />
              }
              resultsState={!entries() ? "error" : refreshing() ? "loading" : undefined}
              query={query()}
              state={state()}
              onChange={change}
              base={base()}
              icons={{
                kind: "users",
                duplicate: "copy",
                role: "id-badge-2",
                "member-of": "users-group",
                status: "circle-dot",
                login: "login",
                passkey: "key",
                provider: "building",
              }}
              names={{ "member-of": props.groupNames }}
              timeZone={props.timeZone}
              results={t().accountsCount({ count: number(total()) })}
              end={<ListOrder history="manual" query={query()} state={state()} onChange={change} sort={false} />}
            />
            <StatusRow
              lead={entries() ? today() : t().loadFailed}
              loading={refreshing()}
              facts={[
                // what needs a hand first, as one quiet line after the day; each one is a view in the head's tabs
                ...todo().map((item) => ({ after: item.label({ count: item.count }) })),
                ...(props.summary && entries() ? [{ after: counted() }] : []),
                ...(several() > 0 ? [{ after: t().inSeveralGroups({ count: several() }) }] : []),
                ...(shared() > 0 ? [{ after: t().sharedInList({ count: shared() }) }] : []),
                ...(grouped() && (entries()?.length ?? 0) < total() ? [{ after: t().groupedLoaded }] : []),
              ]}
            />
          </>
        }
      >
        <Show when={ignored()}>
          {(text) => (
            <Notice tone="warn" title={t().ignoredParts} actions={[{ label: t().hide, onClick: () => setIgnored(null) }]}>
              {text()}
            </Notice>
          )}
        </Show>
        <Show when={shownPage() > 1}>
          <Bar
            start={
              <Button icon="arrow-up" href={href(state())} onNavigate={() => navigation.navigate({ state: state(), page: 1 })}>
                {t().fromStart}
              </Button>
            }
          />
        </Show>
        <Show
          when={entries()}
          fallback={
            <Failed
              illustration={<Illustration name="error" />}
              text={t().loadFailed}
              onRetry={() => (navigation.failed() ? navigation.failed()?.retry() : void accounts.refresh())}
            />
          }
        >
          <Table
            label={t().accounts}
            rows={rows()}
            virtual={{ restoreKey: placeholders() ? undefined : `accounts-users:${first()?.source}:${grouping() ?? ""}`, lines: 2 }}
            paging={accounts}
            loadingShape={{ lead: "avatar" }}
            loading={placeholders()}
            rowKey={(row) => row.key}
            sticky
            group={grouped() ? groupOf : undefined}
            open={(row) => ({ href: recordHref(row.entry, context()) })}
            empty={
              currentView() === "agents" && !changed()
                ? { illustration: <Illustration name="welcome" />, text: t().noAgents }
                : changed()
                  ? {
                      illustration: <Illustration name={state().search ? "search" : "filter"} />,
                      text: t().noAccountMatches,
                      inlineAction: { label: t().resetFilters, href: href(base()), onNavigate: () => change(base()) },
                    }
                  : { illustration: <Illustration name="welcome" />, text: t().noAccounts }
            }
            phone={(row) => ({
              lines: [nameOf(row.entry), about(row.entry)],
              ...(row.entry.kind === "person" ? { avatar: avatar(row.entry) } : { mark: mark(row.entry) }),
              time: login(row.entry),
              marks: statusChip(t(), row.entry),
            })}
            columns={[
              {
                title: t().name,
                sort: order.by("name"),
                width: { min: 180, default: 220 },
                cell: (row) => (
                  <Inline>
                    {face(row.entry)}
                    <Text weight="strong">{nameOf(row.entry)}</Text>
                  </Inline>
                ),
              },
              ...(withPeople()
                ? [
                    {
                      title: t().email,
                      sort: order.by("mail"),
                      width: { min: 160, default: 220 },
                      // the account name and who manages it tell apart two accounts on one address
                      cell: (row: UserRow) =>
                        row.entry.kind === "person"
                          ? {
                              lines: [
                                row.entry.mail || "–",
                                `${row.entry.uid} · ${row.entry.provider === "ipa" ? "FreeIPA" : t().local}`,
                              ] as const,
                            }
                          : row.entry.resource
                            ? { lines: ["–", resourceWords(row.entry.resource)] as const }
                            : "–",
                      drop: true,
                    },
                  ]
                : withKeys()
                  ? [
                      {
                        title: t().app,
                        width: { min: 160, default: 220 },
                        cell: (row: UserRow) =>
                          row.entry.kind !== "person" && row.entry.resource ? resourceWords(row.entry.resource) : "–",
                        drop: true,
                      },
                    ]
                  : []),
              {
                title: withPeople() ? t().role : t().kind,
                width: { min: 90, default: 100 },
                cell: (row: UserRow) => roleCell(row.entry),
                drop: true,
              },
              ...(withPeople()
                ? [{ title: t().groups, width: { min: 140, default: 200 }, cell: (row: UserRow) => groupCell(row.entry), drop: true }]
                : []),
              // wide enough for the longest state, that an account waits for its app
              { title: t().status, width: { min: 168, default: 168 }, cell: (row: UserRow) => statusChip(t(), row.entry) },
              ...(withPeople()
                ? [
                    {
                      title: t().passkey,
                      width: { min: 90, default: 100 },
                      cell: (row: UserRow) => (row.entry.kind !== "person" ? "–" : row.entry.passkey ? t().passkeyYes : t().passkeyNo),
                      drop: true,
                    },
                  ]
                : []),
              {
                title: t().lastActive,
                sort: order.by("login"),
                width: { min: 110, default: 120 },
                align: "end" as const,
                cell: (row: UserRow) => login(row.entry),
              },
            ]}
          />
        </Show>
      </Pane>
    </Workspace>
  );
}
