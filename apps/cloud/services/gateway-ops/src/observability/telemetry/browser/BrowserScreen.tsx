import { api } from "@k2b/cloud/browser";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { Illustration, useLocale } from "@k2b/ui";
import { Bar, Button, Facts, Failed, FilterBar, type NavProps, Pane, Section, StatusRow, Table, Tabs, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { type KeyCell, KeyCells } from "../../_components/KeyCells";
import { OpsChartSection } from "../../_components/OpsChartSection";
import type { OpsChart } from "../../_components/ops-chart";
import { createTablePages } from "../../_components/table-pages";
import type telemetryApi from "../api";
import { type BrowserQuery, type BrowserState, browserHref, browserQuery } from "../query";
import CollectionSwitch from "./CollectionSwitch";
import { browserMessages } from "./messages";
import { type BrowserRoutePage, browserRoutePage } from "./routes";

const client = api.create<typeof telemetryApi>({ baseUrl: "/api/gateway/telemetry" });

export type BrowserScreenProps = {
  nav: NavProps;
  apps: { id: string; label: string }[];
  state: BrowserState;
  /** The server view with the same range and app. */
  serverHref: string;
  enabled: boolean | null;
  /** null: the measurements could not be read. */
  data: {
    cells: KeyCell[];
    charts: OpsChart[];
    initial: BrowserRoutePage;
    total: string;
  } | null;
};

/** Browser telemetry on v2: the collection switch, what the vitals mean, their p75 over time and per route. */
export default function BrowserScreen(props: BrowserScreenProps) {
  const locale = useLocale();
  const t = () => browserMessages.resolve([locale()]).t;
  const query = createMemo(() => browserQuery(locale(), props.apps, props.state.filters.app));
  const change = (next: Pick<BrowserState, "filters">) =>
    void swapPage(browserHref(query(), { ...props.state, filters: next.filters }), { replace: true });
  const filtered = () => Boolean(props.state.filters.app || props.state.filters.route);
  const [denied, setDenied] = createSignal(false);
  const content = () => (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          start={
            <Tabs
              label={t().navigation}
              items={[
                { label: t().server, icon: "server", href: props.serverHref },
                { label: t().browser, icon: "browser", href: browserHref(query(), props.state), current: true },
              ]}
            />
          }
          end={<Button variant="ghost" icon="refresh" label={t().reload} href={browserHref(query(), props.state)} />}
        />
      }
    >
      <Pane
        label={t().title}
        scrollKey="gateway-ops-telemetry-browser"
        status={
          <>
            <Show when={props.data}>{(data) => <StatusRow lead={t().p75Summary({ count: data().total })} />}</Show>
            <FilterBar
              history="manual"
              query={query()}
              state={props.state}
              onChange={change}
              icons={{ range: "clock", app: "apps", route: "route" }}
            />
          </>
        }
        above={
          <>
            <CollectionSwitch enabled={props.enabled} />
            <Section
              icon="help-circle"
              title={t().metricsTitle}
              summary={t().guidance}
              more={{ label: t().learnMore, href: "https://web.dev/articles/vitals" }}
            >
              <Facts
                items={[
                  { label: "LCP", value: t().lcpHelp },
                  { label: "INP", value: t().inpHelp },
                  { label: "CLS", value: t().clsHelp },
                ]}
              />
            </Section>
            <Show when={props.data}>
              {(data) => (
                <>
                  <KeyCells cells={data().cells} />
                  <Text type="meta" muted>
                    {t().note}
                  </Text>
                  {/* without any measurement the list of routes says so, once; a filter that leaves none keeps their room */}
                  <Show when={filtered() || data().charts.some((chart) => chart.error || chart.table.rows.length > 0)}>
                    <For each={data().charts}>
                      {(chart) => (
                        <OpsChartSection
                          chart={chart}
                          icon="chart-line"
                          motif={filtered() ? "filter" : "welcome"}
                          empty={filtered() ? t().noMatches : t().empty}
                        />
                      )}
                    </For>
                  </Show>
                  <Section icon="route" title={t().routes} count={data().total} />
                </>
              )}
            </Show>
          </>
        }
      >
        <Show when={props.data} fallback={<Failed text={t().error} onRetry={() => void refreshCurrentPath()} />}>
          {(data) => <BrowserRoutes query={query()} state={props.state} initial={data().initial} onDenied={() => setDenied(true)} />}
        </Show>
      </Pane>
    </AdminWorkspace>
  );

  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav}>
          <Pane label={t().title}>
            <Failed text={gatewayOpsMessages.resolve([locale()]).t.apiAccessDenied} onRetry={() => void refreshCurrentPath()} />
          </Pane>
        </AdminWorkspace>
      }
    >
      {content()}
    </Show>
  );
}

function BrowserRoutes(props: { query: BrowserQuery; state: BrowserState; initial: BrowserRoutePage; onDenied: () => void }) {
  const locale = useLocale();
  const t = () => browserMessages.resolve([locale()]).t;
  const { range, app, route } = props.state.filters;
  const { pages, paging } = createTablePages(props.initial, async (page, signal) => {
    const response = await client.browser.$get(
      { query: { page: String(page), app, route, range: range.kind === "preset" ? range.preset : "24h" } },
      { init: { signal } },
    );
    if (!signal.aborted && [401, 403].includes(response.status)) props.onDenied();
    if (!response.ok) throw new Error(t().error);
    const data = await response.json();
    if (data.page !== page) throw new Error(t().error);
    return browserRoutePage(data, props.query, props.state, locale());
  });
  const rows = createMemo(() => {
    const seen = new Set<string>();
    return pages().flatMap((page) =>
      page.items.filter((row) => {
        if (seen.has(row.key)) return false;
        seen.add(row.key);
        return true;
      }),
    );
  });
  return (
    <Table
      virtual={{ lines: 1 }}
      label={t().routes}
      rows={rows()}
      paging={paging}
      rowKey={(row) => row.key}
      open={(row) => ({ href: row.href })}
      empty={
        app || route
          ? {
              illustration: <Illustration name="filter" />,
              text: t().noMatches,
              inlineAction: {
                label: t().clear,
                href: browserHref(props.query, { ...props.state, filters: { ...props.state.filters, app: undefined, route: undefined } }),
                onNavigate: ({ href }) => swapPage(href, { replace: true }),
              },
            }
          : { illustration: <Illustration name="welcome" />, text: t().empty }
      }
      phone={(row) => ({ lines: [row.route, `${row.app} · LCP ${row.lcp} · INP ${row.inp} · CLS ${row.cls}`] })}
      columns={[
        { title: t().app, width: { min: 90, default: 110 }, cell: (row) => row.app, drop: true },
        { title: t().route, width: { min: 180, default: 240 }, rest: true, cell: (row) => row.route },
        { title: "LCP · p75 / n", width: { min: 120, default: 140 }, align: "end", cell: (row) => row.lcp },
        { title: "INP · p75 / n", width: { min: 120, default: 140 }, align: "end", cell: (row) => row.inp, drop: true },
        { title: "CLS · p75 / n", align: "end", cell: (row) => row.cls, drop: true },
      ]}
    />
  );
}
