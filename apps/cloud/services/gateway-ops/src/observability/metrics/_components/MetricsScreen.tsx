import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Chip, FilterBar, Illustration, type NavProps, Notice, Pane, StatusRow, Table } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { type KeyCell, KeyCells } from "../../_components/KeyCells";
import { ListSearch } from "../../_components/ListSearch";
import { type MetricsState, metricsHref, metricsQuery } from "../query";

export type MetricRow = {
  name: string;
  source: string;
  type: string;
  series: string;
  status: "ok" | "degraded" | "error";
  error: string | null;
  description: string;
};

export type MetricsScreenProps = {
  nav: NavProps;
  sources: { id: string; label: string }[];
  state: MetricsState;
  ignored: string | null;
  cells: KeyCell[];
  generatedAt: string;
  unhealthy: { name: string; error: string }[];
  metrics: MetricRow[];
  metricsTotal: string;
};

/** Metrics on v2: the scrape endpoint, the service accounts that read it and the catalogue of metrics with its filters. */
export default function MetricsScreen(props: MetricsScreenProps) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const query = createMemo(() => metricsQuery(locale(), props.sources, props.state.filters.source));
  const go = (next: MetricsState) => void swapPage(metricsHref(query(), next), { replace: true });
  const search = (text: string) => go({ ...props.state, search: text.trim() || undefined });
  const filtered = () => query().serialize(props.state).size > 0;

  return (
    <AdminWorkspace nav={props.nav}>
      <Pane
        label={t().metrics}
        scrollKey="gateway-ops-metrics"
        status={
          <>
            <FilterBar
              history="manual"
              statements="below"
              search={
                <ListSearch
                  label={t().searchMetricsLabel}
                  placeholder={t().searchMetrics}
                  href={metricsHref(query(), props.state)}
                  onSearch={search}
                />
              }
              query={query()}
              state={props.state}
              onChange={(next) => go({ ...props.state, filters: next.filters, search: next.search })}
              icons={{ source: "database", type: "chart-dots" }}
            />
            <StatusRow
              lead={t().metricsCount({ count: String(props.metrics.length), total: props.metricsTotal })}
              facts={[{ value: props.generatedAt }]}
            />
          </>
        }
        above={
          <>
            <Show when={props.ignored}>
              {(text) => (
                <Notice tone="warn" title={t().ignoredParts}>
                  {text()}
                </Notice>
              )}
            </Show>
            <KeyCells cells={props.cells} />
            <For each={props.unhealthy}>
              {(collector) => (
                <Notice tone="warn" title={collector.name}>
                  {collector.error}
                </Notice>
              )}
            </For>
            <ServiceAccounts type="gateway-ops.metrics" id="cloud" />
          </>
        }
      >
        <Table
          virtual={{ lines: 1 }}
          label={t().metrics}
          rows={props.metrics}
          rowKey={(row) => row.name}
          empty={
            filtered()
              ? {
                  illustration: <Illustration name="filter" />,
                  text: t().noMatchingMetrics,
                  inlineAction: {
                    label: t().clear,
                    href: "/admin/observability/metrics",
                    onNavigate: ({ href }) => swapPage(href, { replace: true }),
                  },
                }
              : { illustration: <Illustration name="welcome" />, text: t().noMetrics }
          }
          phone={(row) => ({ lines: [row.name, `${row.source} · ${row.type} · ${row.series}`] })}
          columns={[
            { title: t().metric, width: { min: 200, default: 240 }, cell: (row) => row.name },
            { title: t().source, width: { min: 90, default: 110 }, cell: (row) => row.source, drop: true },
            { title: t().type, width: { min: 70, default: 80 }, cell: (row) => row.type, drop: true },
            { title: t().series, width: { min: 70, default: 90 }, align: "end", cell: (row) => row.series, drop: true },
            {
              title: t().status,
              width: { min: 110, default: 130 },
              // Degraded: the collector ran, but its source is unreachable, so the series exist with zeroed values.
              cell: (row) =>
                row.status === "ok" ? (
                  <Chip status="ok">OK</Chip>
                ) : (
                  <Chip status={row.status === "degraded" ? "warn" : "bad"}>{row.status === "degraded" ? t().degraded : t().error}</Chip>
                ),
              drop: true,
            },
            { title: t().description, wrap: true, cell: (row) => row.description, drop: true },
          ]}
        />
      </Pane>
    </AdminWorkspace>
  );
}
