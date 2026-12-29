import { coreClient } from "@k2b/cloud/clients/core";
import { type PeopleEntry, type PeopleOverview, type PeoplePage, PeoplePageSchema } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { createNavigation, swapPage } from "@k2b/ssr/nav";
import { query as dataQuery } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, Failed, FilterBar, Illustration, Input, type NavProps, Pane, Tabs, VirtualList } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, Show } from "solid-js";
import { z } from "zod";
import { searchEntries } from "../groups/group-deeds";
import { groupsMessages } from "../groups/messages";
import { peopleMessages } from "./messages";
import PersonRecordPane, { type OpenPerson } from "./PersonRecordPane";
import { ColumnHead, EndStrip, Hero, PersonRow, type PortContext, RowPlaceholders } from "./people.port";
import { type DefaultDays, NewPersonDialog } from "./person-deeds";
import {
  apiParams,
  isNarrowed,
  kindOf,
  PEOPLE_PATH,
  type PeopleListState,
  type PeopleView,
  parsePeople,
  peopleHref,
  peopleQuery,
  viewOf,
} from "./query";
import { type Clock, stripEnd } from "./words";

export type PeopleScreenProps = {
  nav: NavProps;
  state: PeopleListState;
  /** The account open beside the list. */
  open: OpenPerson | null;
  /** The first page; null when it could not be read. */
  first: PeoplePage | null;
  /** The figures over the list; null when they could not be read. */
  overview: PeopleOverview | null;
  /** The names of the groups the address filters by. */
  groupNames: LookupItem[];
  /** The server's moment, so the server and the first browser render write the same words. */
  now: string;
  timeZone: string;
  defaultDays: DefaultDays;
};

type Loaded = PeoplePage & { source: string };

const GroupsSchema = z.object({
  items: z.array(
    z.object({
      kind: z.literal("group"),
      group: z.object({ id: z.string(), name: z.string(), label: z.string().optional(), description: z.string().nullish() }),
    }),
  ),
});
/** Groups for the filter, through the directory the access editors use. */
const searchGroups = async (params: Record<string, string>, locale: string, signal: AbortSignal): Promise<LookupItem[]> => {
  const response = await fetch(`/api/accounts/entities?${new URLSearchParams({ kinds: "group", ...params })}`, { signal });
  if (!response.ok) throw new Error(`groups ${response.status}`);
  return GroupsSchema.parse(await response.json()).items.map(({ group }) => ({
    value: group.id,
    label: groupDisplayName(group, locale),
    meta: [group.name, group.description].filter(Boolean).join(" · "),
  }));
};

const FILTER_ICONS = {
  "member-of": "users-group",
  admin: "shield-check",
  status: "lock",
  seen: "clock",
  passkey: "fingerprint",
  source: "building-fortress",
} as const;

/**
 * Personen: the accounts that need an administrator and why, then every person, guest and service account by name. Ported from the
 * approved mockup cloud/core-personen-v2 v3. The first page comes with the first HTML; the address holds the kind of
 * account, the filters and the search.
 */
export default function PeopleScreen(props: PeopleScreenProps) {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const clock = (): Clock => ({ now: props.now, locale: locale(), timeZone: props.timeZone });
  const ctx = (): PortContext => ({ t: t(), clock: clock(), number });
  const query = createMemo(() =>
    peopleQuery(locale(), {
      load: async (text, context) => ({
        items: await searchGroups({ search: text.trim(), per_page: String(context.limit) }, locale(), context.signal),
      }),
      resolve: (values, context) =>
        searchGroups({ group_ids: values.join(","), per_page: String(values.length) }, locale(), context.signal),
    }),
  );
  const [state, setState] = createSignal<PeopleListState>(props.state);
  const [asking, setAsking] = createSignal(false);
  /** Who "new" makes here: service accounts come with their keys and stay with their own page for now. */
  const newKind = () => (kindOf(state()) === "guest" ? "guest" : kindOf(state()) === "service_account" ? null : "person");
  const source = () => apiParams(state()).toString();
  // Only the first failed server read waits for a retry. Returning here after another search is itself a request.
  const [enabled, setEnabled] = createSignal(props.first !== null);
  const navigation = createNavigation({
    source: state,
    setSource(next) {
      setEnabled(true);
      setState(next);
    },
    href: (next) => peopleHref(query(), next, props.open?.id),
    ready: (): boolean => current(),
    error: (): Error | null => list.error(),
  });
  navigation.follow((url) => parsePeople(query(), url.searchParams));
  const list = dataQuery.createInfinite<string, Loaded, string>({
    source,
    initial: { source: source(), pages: props.first ? [{ ...props.first, source: source() }] : [] },
    enabled: () => enabled() && !navigation.failed(),
    loadPage: async (wanted, { cursor, abortSignal }) => {
      const params = Object.fromEntries(new URLSearchParams(wanted));
      const response = await coreClient.admin.core.people.$get(
        { query: { ...params, ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadFailed);
      return { ...PeoplePageSchema.parse(await response.json()), source: wanted };
    },
    getNextCursor: (page) => page.next,
  });
  const pages = () => list.pages();
  /** The rows on screen are another list's until this one's first page came. */
  const current = () => pages()[0]?.source === source();
  const entries = createMemo((): PeopleEntry[] => {
    // an account that moved to a later page while the list loaded shows once
    const seen = new Set<string>();
    return pages()
      .flatMap((page) => page.items)
      .filter((entry) => !seen.has(entry.id) && seen.add(entry.id));
  });
  const total = () => pages()[0]?.total ?? 0;
  const narrowed = () => isNarrowed(state());
  const failed = () => !!navigation.failed() || (pages().length === 0 ? !list.loading() : !current() && list.error() !== null);
  const replacing = () => !failed() && !current() && pages().length > 0;

  const kind = () => kindOf(state());
  const figures = () => {
    const overview = props.overview;
    if (!overview) return null;
    const kinds = kind() ? [overview[kind()!]] : [overview.person, overview.guest, overview.service_account];
    return {
      total: kinds.reduce((sum, entry) => sum + entry.total, 0),
      needs: kinds.reduce((sum, entry) => sum + entry.needs, 0),
      ends: (kinds[0]?.ends ?? []).map((_, day) => kinds.reduce((sum, entry) => sum + (entry.ends[day] ?? 0), 0)),
    };
  };
  /** The whole list leads with who needs someone; a narrowed one, and one where nobody does, is one list by name. */
  const grouped = () => !narrowed() && (figures()?.needs ?? 0) > 0;
  /** Whether a row ends its group, or the list. */
  const lastOf = (index: number) => {
    const next = entries()[index + 1];
    return next ? grouped() && Boolean(entries()[index]?.need) !== Boolean(next.need) : !list.hasMore();
  };
  // Rows give way to placeholders of their shape; an empty result stays until the next one is here.
  const listed = () => entries().length > 0;
  const none = () => figures()?.total === 0;

  const href = (next: PeopleListState) => peopleHref(query(), next);
  const viewState = (view: PeopleView | undefined): PeopleListState => ({ ...query().reset(), view });
  const resultCount = () =>
    narrowed() && current() ? t().shownOf({ shown: number(total()), total: number(figures()?.total ?? total()) }) : undefined;
  const tab = (view: PeopleView | undefined, label: string, count: number | undefined) => ({
    label,
    count: viewOf(state()) === view ? (resultCount() ?? count) : count,
    href: href(viewState(view)),
    // With a record open this link also closes the record and leaves its path.
    onNavigate: props.open ? undefined : () => navigation.navigate(viewState(view)),
    current: viewOf(state()) === view,
  });
  const counts = () => {
    const overview = props.overview;
    return (
      overview && {
        all: overview.person.total + overview.guest.total + overview.service_account.total,
        people: overview.person.total,
        guests: overview.guest.total,
        "service-accounts": overview.service_account.total,
      }
    );
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (!next) return;
    navigation.navigate(next, { replace: true });
  };

  const base = (of = state()) => viewState(viewOf(of));
  /** The state whose result is on screen: one still on its way has found nothing yet. */
  const shown = createMemo<PeopleListState>((last) => (current() ? state() : last), props.state);
  const empty = () =>
    shown().search && !Object.values(shown().filters).some((value) => value !== undefined) ? (
      <Empty
        illustration={<Illustration name="search" />}
        text={t().noSearchMatch({ search: shown().search ?? "" })}
        inlineAction={{ label: t().clearSearch, onClick: () => search("") }}
      />
    ) : isNarrowed(shown()) ? (
      <Empty
        illustration={<Illustration name="filter" />}
        text={t().noMatch}
        inlineAction={{
          label: t().clearFilters,
          href: peopleHref(query(), base(shown()), props.open?.id),
          onNavigate: () => navigation.navigate(base(shown()), { replace: true }),
        }}
      />
    ) : (
      <Empty
        illustration={<Illustration name="welcome" />}
        text={
          { service_account: `${t().noServiceAccounts} ${t().noServiceAccountsText}`, guest: t().noGuests, person: t().noPeople }[
            kindOf(shown()) ?? "person"
          ]
        }
      />
    );

  const strip = () =>
    !props.overview || none() || kind() === "service_account" ? undefined : (
      <EndStrip ctx={ctx()} ends={figures()?.ends ?? []} endLabel={stripEnd(clock(), figures()?.ends.length ?? 30)} />
    );
  const hero = (phone = false) => (
    <Hero
      figure={figures() ? number(figures()?.needs ?? 0) : null}
      word={
        !props.overview
          ? t().unknown
          : none() && kind() === "service_account"
            ? t().serviceAccounts
            : t().needYou({ count: figures()?.needs ?? 0 })
      }
      meta={
        !props.overview || none()
          ? null
          : { person: t().ofPeople, guest: t().ofGuests, service_account: t().ofServiceAccounts, all: t().ofAll }[kind() ?? "all"]({
              count: number(figures()?.total ?? 0),
            })
      }
      // beside an open account the figure stands alone, as the mockup draws it
      beside={props.open ? undefined : strip()}
      phone={phone}
      action={
        phone || !newKind() ? undefined : props.open ? (
          <Button icon="plus" label={newKind() === "guest" ? t().newGuest : t().newPerson} onClick={() => setAsking(true)} />
        ) : (
          <Button variant="primary" icon="plus" onClick={() => setAsking(true)}>
            {newKind() === "guest" ? t().newGuest : t().newPerson}
          </Button>
        )
      }
      grouped={grouped() && listed() && !failed()}
    />
  );

  const pane = () => (
    <Pane
      label={t().people}
      scrollKey="admin-people"
      width={props.open ? { min: 340, default: 432 } : undefined}
      head={
        <>
          <Canvas label={t().people}>{hero()}</Canvas>
          <Bar
            start={
              <Tabs
                label={t().kinds}
                items={[
                  tab(undefined, t().all, counts()?.all),
                  tab("people", t().internal, counts()?.people),
                  tab("guests", t().guests, counts()?.guests),
                  tab("service-accounts", t().serviceAccounts, counts()?.["service-accounts"]),
                ]}
              />
            }
          />
          <FilterBar
            history="manual"
            statements="below"
            search={
              <Input
                type="search"
                icon="search"
                name="q"
                label={t().searchPeople}
                placeholder={t().searchPeople}
                value={state().search ?? ""}
                send={{
                  action: props.open ? `${PEOPLE_PATH}/${props.open.id}` : PEOPLE_PATH,
                  params: query().serialize({ ...state(), search: undefined }),
                  onSearch: search,
                  clearOnEscape: true,
                }}
              />
            }
            resultsState={failed() ? "error" : replacing() || list.loading() ? "loading" : undefined}
            query={query()}
            state={state()}
            onChange={(next) => navigation.navigate(next, { replace: true })}
            base={base()}
            icons={FILTER_ICONS}
            names={{ "member-of": props.groupNames }}
            timeZone={props.timeZone}
            results={resultCount()}
          />
          {/* the columns' names stay while the rows scroll under them */}
          <Show when={listed() && !failed()}>
            <Canvas label={t().people}>
              <ColumnHead t={t()} grouped={grouped()} />
            </Canvas>
          </Show>
        </>
      }
    >
      {/* on the phone the figures stand under the tabs and scroll away with the rows */}
      <Canvas label={t().people}>{hero(true)}</Canvas>
      <Show
        when={!failed()}
        fallback={
          <Failed
            illustration={<Illustration name="error" />}
            text={t().loadFailed}
            onRetry={() => (navigation.failed() ? navigation.failed()?.retry() : enabled() ? void list.refresh() : setEnabled(true))}
          />
        }
      >
        <Show when={listed()} fallback={empty()}>
          <Canvas label={t().people}>
            <div class="pl pl-list" data-beside={props.open && grouped() ? "" : undefined}>
              <Show when={!replacing()} fallback={<RowPlaceholders rows={Math.min(entries().length, 40)} />}>
                <VirtualList
                  label={t().people}
                  items={entries()}
                  rowKey={(entry) => entry.id}
                  restoreKey={`admin-people:${list.pages()[0]?.source ?? source()}`}
                  marked
                  // two lines beside an open account
                  lines={props.open ? 2 : 1}
                  group={
                    !grouped()
                      ? undefined
                      : (entry) =>
                          entry.need
                            ? { key: "need", label: t().needYouHead, count: number(figures()?.needs ?? 0) }
                            : { key: "rest", label: t().everyoneElse, count: number((figures()?.total ?? 0) - (figures()?.needs ?? 0)) }
                  }
                  paging={list}
                  row={(entry, index) => (
                    <PersonRow
                      ctx={ctx()}
                      entry={entry()}
                      href={peopleHref(query(), state(), entry().id)}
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
  return (
    <AdminWorkspace
      nav={props.nav}
      // the room of a record beside the list, also while none is open: the bar stays where it is when one opens
      detail={400}
      // on the phone the new person floats; beside an open account the record is the page
      primary={
        props.open || !newKind()
          ? undefined
          : { label: newKind() === "guest" ? t().newGuest : t().newPerson, icon: "plus", onClick: () => setAsking(true) }
      }
    >
      {/* without an open account the list is the page: a split would keep a place for "nothing chosen" */}
      <Show when={props.open} fallback={pane()}>
        {(open) => (
          <Pane.Split>
            {pane()}
            <PersonRecordPane
              open={open()}
              clock={clock()}
              defaultDays={props.defaultDays}
              back={peopleHref(query(), state())}
              onChanged={() => void list.refresh()}
            />
          </Pane.Split>
        )}
      </Show>
      <Show when={asking() && newKind()}>
        {(kind) => (
          <NewPersonDialog
            t={t()}
            kind={kind()}
            defaultDays={props.defaultDays}
            timeZone={props.timeZone}
            loadGroups={searchEntries(["group"], groupsMessages.resolve([locale()]).t, locale())}
            close={(id) => {
              setAsking(false);
              if (id) void swapPage(peopleHref(query(), state(), id));
            }}
          />
        )}
      </Show>
    </AdminWorkspace>
  );
}
