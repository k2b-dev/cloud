/**
 * Prometheus metrics snapshot and catalogue.
 */
import { command, flag } from "../index";
import { apiGet, formatMs, printJsonOrTable, truncate } from "./shared";

export type MetricsCollector = {
  id: string;
  name: string;
  description: string;
  status: "ok" | "error";
  series: number;
  durationMs: number;
  lastRunAt: string;
  error: string | null;
  metricNames: string[];
};

export const metricsCommands = [
  command("metrics status", {
    summary: "Show metric collector status",
    run: async ({ ctx }) => {
      const result = await apiGet<{ generatedAt: string; series: number; collectors: MetricsCollector[] }>(
        ctx,
        "/api/gateway/metrics/snapshot",
      );
      const rows = result.collectors.map((collector) => ({
        id: collector.id,
        status: collector.status,
        series: collector.series,
        duration: formatMs(collector.durationMs),
        metrics: collector.metricNames.length,
        error: truncate(collector.error, 60),
      }));
      printJsonOrTable(ctx, result, rows, [
        { key: "id" },
        { key: "status" },
        { key: "series" },
        { key: "duration" },
        { key: "metrics" },
        { key: "error" },
      ]);
    },
  }),
  command("metrics read", {
    summary: "Read raw Prometheus metrics",
    run: async ({ ctx }) => {
      const response = await ctx.fetch("/metrics");
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`${response.status} ${text.trim() || response.statusText}`);
      }
      ctx.print((await response.text()).trimEnd());
    },
  }),
  command("metrics catalogue", {
    summary: "List exposed metric names by collector",
    flags: {
      search: flag.string({ aliases: ["q"], description: "Search metric or collector text" }),
      category: flag.string({ description: "Collector id or name filter" }),
    },
    run: async ({ ctx, flags }) => {
      const result = await apiGet<{ generatedAt: string; series: number; collectors: MetricsCollector[] }>(
        ctx,
        "/api/gateway/metrics/snapshot",
      );
      const search = flags.search?.toLowerCase();
      const category = flags.category?.toLowerCase();
      const rows = result.collectors
        .filter((collector) => !category || collector.id.toLowerCase() === category || collector.name.toLowerCase() === category)
        .flatMap((collector) =>
          collector.metricNames.map((metric) => ({
            collector: collector.id,
            name: metric,
            status: collector.status,
            series: collector.series,
            description: truncate(collector.description, 90),
          })),
        )
        .filter((row) => {
          if (!search) return true;
          return `${row.collector} ${row.name} ${row.description}`.toLowerCase().includes(search);
        })
        .sort((a, b) => a.collector.localeCompare(b.collector) || a.name.localeCompare(b.name));
      printJsonOrTable(ctx, { generatedAt: result.generatedAt, items: rows }, rows, [
        { key: "collector" },
        { key: "name" },
        { key: "status" },
        { key: "series" },
        { key: "description" },
      ]);
    },
  }),
];
