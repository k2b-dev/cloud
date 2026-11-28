import { principalLabel } from "@k2b/cloud/access/ui";
import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { navigateTo } from "@k2b/ssr/nav";
import { text } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Empty,
  Inline,
  Input,
  List,
  Nav,
  Pane,
  Progress,
  Section,
  Table,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { NAV_BASES, type PulseBase } from "../../contracts";
import { usePulseMessages } from "../use-messages";
import { baseStoreMessages } from "../workspace/base-store-messages";
import { DeletingBase, NewBaseDialog } from "./base-lifecycle";
import { createBaseNav } from "./base-nav";
import { useScreenMessages } from "./messages";
import { baseColor, iconName, StoreChip, storeState } from "./store-state";

export type OverviewScreenProps = {
  bases: PulseBase[];
  /** Bases the person administers whose deletion still runs or failed; they stay here until the deletion finishes. */
  deletingBases: PulseBase[];
  initialQuery: string;
  /** Where the shown page of the list starts (`?offset=`), so reload and back show the same rows. */
  initialOffset?: number;
};

/**
 * Rows the base table shows at a time. A row draws faces and a storage bar; measured with 1,000 bases in WebKit on the
 * test VM (26.11.2026, VM under load): 100 rows 1643 ms, 50 rows 1317–1538 ms, 30 rows 1175–1441 ms against the
 * 1.5 s budget of the scale test.
 */
const PAGE = 30;
const baseHref = (base: PulseBase) => `/app/pulse/${base.id}`;

const matches = (base: PulseBase, query: string) => {
  const needle = query.trim().toLowerCase();
  return !needle || `${base.name} ${base.description ?? ""} ${base.id}`.toLowerCase().includes(needle);
};

/** The bases a person can open: one table, a search in the head, and "New base" as the one main action. */
export default function OverviewScreen(props: OverviewScreenProps) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const store = () => baseStoreMessages.resolve([locale()]).t;
  const toast = useToast();
  const [query, setQuery] = createSignal(props.initialQuery);
  const [creating, setCreating] = createSignal(false);
  // Only bases whose store does not take data are worth a word in the first row; healthy ones need none.
  const troubled = (base: PulseBase) => storeState(base.store, store()).status !== "ok";
  const troubledBases = () => props.bases.filter(troubled);
  const bytes = (value: number) => text.pprintBytes(value, { locale: locale(), mode: "si" });
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const shown = createMemo(() => props.bases.filter((base) => matches(base, query())));
  // k2b-ui gap: tables do not virtualize yet (lane MW); the table shows one page of PAGE (30) rows, and the next page
  // replaces it, so the DOM never holds more than one page. The page is the address's while its search stands.
  const start = () => {
    const offset = query().trim() === props.initialQuery.trim() ? (props.initialOffset ?? 0) : 0;
    return offset < shown().length ? offset : 0;
  };
  const pageHref = (offset: number) => {
    const params = new URLSearchParams();
    if (query().trim()) params.set("q", query().trim());
    if (offset > 0) params.set("offset", String(offset));
    return `/app/pulse${params.size ? `?${params}` : ""}`;
  };

  // The search filters the list as it is typed; the address keeps it for reload and back.
  const search = (value: string) => {
    setQuery(value);
    if (isServer) return;
    const url = new URL(location.href);
    if (value.trim()) url.searchParams.set("q", value.trim());
    else url.searchParams.delete("q");
    // a new search starts on its first page
    url.searchParams.delete("offset");
    history.replaceState(history.state, "", `${url.pathname}${url.search}`);
  };

  const statement = () =>
    query().trim()
      ? words().matchesCount({ count: shown().length, total: props.bases.length })
      : troubledBases().length > 0
        ? // the exception names its object: the first base, then how many more (short, so the head keeps its deeds)
          words().storeCheck({
            name: troubledBases()[0]!.name,
            more: troubledBases().length > 1 ? ` +${troubledBases().length - 1}` : "",
          })
        : undefined;
  // the bases stay places in the sidebar here too, with "Alle Basen" as the current one
  const nav = createBaseNav(
    {
      bases: props.bases.slice(0, NAV_BASES).map((base) => ({
        id: base.id,
        name: base.name,
        icon: base.icon,
        color: base.color,
        state: base.store.state === "failed" ? "failed" : "ok",
      })),
    },
    () => "",
    // the overview's own "Neue Basis" dialog serves the sidebar's deed too
    () => setCreating(true),
  );
  const groups = nav.groups;
  return (
    <>
      <V2WorkspaceNavigation label={t().appName} groups={groups()} />
      <Workspace
        sidebar={<Nav title={t().appName} icon="activity-heartbeat" groups={groups()} />}
        sidebarLabel={words().basesNav}
        // one head: the statement on the left (only when there is something to act on or a search found less than all),
        // the search and "New base" on the right; no second row under it
        head={
          <Bar
            start={statement() ? <Text type="lead">{statement()}</Text> : undefined}
            end={
              <>
                <Input
                  type="search"
                  icon="search"
                  label={t().searchBases}
                  placeholder={t().searchBasesPlaceholder}
                  value={query()}
                  onInput={search}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query()) {
                      event.preventDefault();
                      search("");
                    }
                  }}
                />
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  {t().newBase}
                </Button>
              </>
            }
          />
        }
        primary={{ label: t().newBase, icon: "plus", onClick: () => setCreating(true) }}
      >
        <Pane label={t().yourBases} scrollKey="pulse-bases">
          <Show
            when={props.bases.length > 0}
            fallback={
              <Empty
                icon="activity-heartbeat"
                text={t().firstBaseDescription}
                action={{ label: t().newBase, icon: "plus", onClick: () => setCreating(true) }}
              />
            }
          >
            {/* k2b-ui gap: v2 lists do not virtualize yet (lane MW); PAGE (30) rows show at a time. */}
            <Show
              when={shown().length > 0}
              fallback={
                <Empty icon="search" text={t().noMatchingBases} action={{ label: words().clearSearch, onClick: () => search("") }} />
              }
            >
              <Table
                label={t().yourBases}
                rows={shown().slice(start(), start() + PAGE)}
                rowKey={(base) => base.id}
                open={(base) => ({ href: baseHref(base) })}
                phone={(base) => ({
                  mark: { icon: iconName(base.icon), color: baseColor(base.color) },
                  lines: [base.name, base.description ?? words().membersMeta({ count: base.memberCount })],
                  marks: troubled(base) ? <StoreChip store={base.store} t={store()} /> : undefined,
                })}
                columns={[
                  {
                    title: words().baseColumn,
                    width: { min: 200, default: 280 },
                    mark: (base) => ({ icon: iconName(base.icon), color: baseColor(base.color) }),
                    // the raw data's retention is worth a word only where it differs from the usual 30 days
                    // one line per base (identity B, rule 4): the description belongs to the base itself
                    cell: (base) => <Text weight="strong">{base.name}</Text>,
                  },
                  {
                    title: words().membersColumn,
                    width: { min: 150, default: 170 },
                    drop: true,
                    cell: (base) => (
                      <Inline>
                        {/* an admin of the base sees who works in it; everyone else sees the number only */}
                        <Show when={base.members?.length}>
                          <Avatar.Stack
                            people={(base.members ?? []).map((member) => ({ name: principalLabel(member, locale()) }))}
                            max={3}
                            label={`${words().membersMeta({ count: base.memberCount })}: ${(base.members ?? []).map((member) => principalLabel(member, locale())).join(", ")}`}
                          />
                        </Show>
                        <Text type="meta" muted>
                          {words().membersMeta({ count: base.memberCount })}
                        </Text>
                      </Inline>
                    ),
                  },
                  {
                    title: words().storageColumn,
                    width: { min: 230, default: 250 },
                    // a store that does not take data says why; a working one shows how full it is
                    cell: (base) =>
                      troubled(base) ? (
                        <StoreChip store={base.store} t={store()} />
                      ) : base.store.usage ? (
                        <Progress
                          value={base.store.usage.bytes}
                          of={base.store.limits.storageBytes}
                          label={`${bytes(base.store.usage.bytes)} / ${bytes(base.store.limits.storageBytes)}`}
                        />
                      ) : (
                        <Text type="meta" muted>
                          {words().notMeasured}
                        </Text>
                      ),
                  },
                ]}
              />
            </Show>
            <Show when={shown().length > PAGE}>
              <Bar
                start={
                  <Text type="meta" muted>
                    {words().rowsOf({
                      from: number(start() + 1),
                      to: number(Math.min(start() + PAGE, shown().length)),
                      total: number(shown().length),
                    })}
                  </Text>
                }
                end={
                  <>
                    <Button
                      icon="chevron-left"
                      disabled={start() === 0}
                      href={start() > 0 ? pageHref(Math.max(0, start() - PAGE)) : undefined}
                    >
                      {words().previousPage}
                    </Button>
                    <Button
                      icon="chevron-right"
                      disabled={start() + PAGE >= shown().length}
                      href={start() + PAGE < shown().length ? pageHref(start() + PAGE) : undefined}
                    >
                      {words().nextPage}
                    </Button>
                  </>
                }
              />
            </Show>
          </Show>
          <Show when={props.deletingBases.length > 0}>
            <Section icon="trash" title={words().deletingTitle} count={props.deletingBases.length}>
              <List label={words().deletingTitle}>
                <For each={props.deletingBases}>{(base) => <DeletingBase base={base} />}</For>
              </List>
            </Section>
          </Show>
        </Pane>
        <NewBaseDialog
          open={creating()}
          onOpenChange={setCreating}
          onCreated={(base) => {
            toast(t().baseCreated, { status: "ok" });
            navigateTo(baseHref(base));
          }}
        />
      </Workspace>
    </>
  );
}
