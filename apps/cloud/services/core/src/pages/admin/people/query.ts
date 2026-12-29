import type { PeopleKind } from "@k2b/cloud/contracts";
import { defineListQuery, field, type ListQueryStateOf, type LookupItem } from "@k2b/ui/v2/list-query";
import { peopleMessages } from "./messages";

export const PEOPLE_PATH = "/admin/people";
/** Longest search the list takes. */
const SEARCH_MAX = 200;
/** Most groups one filter names. */
const GROUPS_MAX = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type GroupLookup = {
  load: (text: string, context: { signal: AbortSignal; limit: number }) => Promise<{ items: LookupItem[] }>;
  resolve: (values: readonly string[], context: { signal: AbortSignal }) => Promise<LookupItem[]>;
};

/** The list's filters, its search and its one order in the address; the kind of account is the view (`?view=guests`). */
export const peopleQuery = (locale: string, groups?: GroupLookup) => {
  const t = peopleMessages.resolve([locale]).t;
  return defineListQuery({
    key: "core.admin.people",
    fields: {
      "member-of": field.lookup({
        label: t.group,
        common: true,
        limit: 8,
        load: async (text, context) => (groups ? groups.load(text, context) : { items: [] }),
        resolve: async (values, context) => (groups ? groups.resolve(values, context) : []),
      }),
      admin: field.bool({ label: t.administrator, common: true, labels: { yes: t.yes, no: t.no } }),
      status: field.choice({
        label: t.state,
        common: true,
        options: [
          { value: "active", label: t.active },
          { value: "invited", label: t.invited },
          { value: "locked", label: t.locked },
        ],
      }),
      seen: field.choice({
        label: t.lastSeen,
        common: true,
        multiple: false,
        options: [
          { value: "last-7d", label: t.last7d },
          { value: "last-30d", label: t.last30d },
          { value: "older-90d", label: t.older90d },
          { value: "never", label: t.never },
        ],
      }),
      passkey: field.bool({ label: t.passkey, common: true, labels: { yes: t.yes, no: t.no } }),
      source: field.choice({
        label: t.source,
        common: true,
        multiple: false,
        options: [
          { value: "core", label: "Core" },
          { value: "freeipa", label: "FreeIPA" },
        ],
      }),
    },
    search: { label: t.searchPeople },
    sort: { fixed: { field: "name", direction: "asc", label: t.byName } },
    pageParams: ["new"],
  });
};
export type PeopleListQuery = ReturnType<typeof peopleQuery>;
export type PeopleListState = ListQueryStateOf<PeopleListQuery>;

/** The views of the list: every account, or one kind of it. */
export const PEOPLE_VIEWS = { people: "person", guests: "guest", "service-accounts": "service_account" } as const satisfies Record<
  string,
  PeopleKind
>;
export type PeopleView = keyof typeof PEOPLE_VIEWS;
const isView = (view: string | undefined): view is PeopleView => view !== undefined && Object.hasOwn(PEOPLE_VIEWS, view);

/** The view of a state; an unknown one is the whole list. */
export const viewOf = (state: PeopleListState): PeopleView | undefined => (isView(state.view) ? state.view : undefined);
export const kindOf = (state: PeopleListState): PeopleKind | undefined => {
  const view = viewOf(state);
  return view && PEOPLE_VIEWS[view];
};

/** Reads an address and holds every value to the list's bounds. Never throws. */
export const parsePeople = (query: PeopleListQuery, params: URLSearchParams): PeopleListState => {
  let { state } = query.parse(params);
  // the name of the view in addresses from before
  if (state.view === "agents") state = { ...state, view: "service-accounts" };
  if (state.view !== undefined && !isView(state.view)) state = { ...state, view: undefined };
  if (state.search && state.search.length > SEARCH_MAX) state = { ...state, search: undefined };
  const groups = state.filters["member-of"];
  if (groups && (groups.length > GROUPS_MAX || !groups.every((id) => UUID.test(id)))) state = query.clear(state, "member-of");
  return state;
};

/** The address of the list, or of an account with the list it was opened from. */
export const peopleHref = (query: PeopleListQuery, state: PeopleListState, id?: string): string => {
  const text = query.serialize(state).toString();
  return `${id ? `${PEOPLE_PATH}/${id}` : PEOPLE_PATH}${text ? `?${text}` : ""}`;
};

/** What a state asks the service for, in its own words; the API reads the same. */
export const serviceQuery = (state: PeopleListState) => ({
  kind: kindOf(state),
  search: state.search?.trim() || undefined,
  groupIds: state.filters["member-of"],
  admin: state.filters.admin,
  statuses: state.filters.status,
  seen: state.filters.seen,
  passkey: state.filters.passkey,
  source: state.filters.source,
});

/** The request for one page: the list's own state is its key, so a page belongs to exactly one state. */
export const apiParams = (state: PeopleListState, after?: string): URLSearchParams => {
  const query = serviceQuery(state);
  const yesNo = (value: boolean | undefined) => (value === undefined ? undefined : value ? "yes" : "no");
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries({
    kind: query.kind,
    q: query.search,
    group: query.groupIds?.join(","),
    admin: yesNo(query.admin),
    status: query.statuses?.join(","),
    seen: query.seen,
    passkey: yesNo(query.passkey),
    source: query.source,
    after,
  }))
    if (value) params.set(name, value);
  return params;
};

/** Whether the list is narrowed beyond its view: it then stands by name, without its two groups. */
export const isNarrowed = (state: PeopleListState): boolean =>
  Boolean(state.search?.trim()) || Object.values(state.filters).some((value) => value !== undefined);
