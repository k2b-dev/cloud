import type { CapabilityExecutionContext, CapabilityResult, DashboardWidgetSize } from "@k2b/cloud/contracts";
import { ok } from "@k2b/cloud/server";
import { latestGatewayRouteSnapshot } from "@k2b/cloud/services";
import { formatDurationMs, formatNumber } from "@k2b/cloud/shared";
import { z } from "zod";
import { denied } from "./app-status";
import { buildGatewayHealth } from "./health";
import { gatewayOpsMessages } from "./messages";
import { gatewayLastDay } from "./telemetry";

export const HealthTileInputSchema = z.object({}).strict();
export const HealthTileDataSchema = z
  .object({
    status: z.enum(["ok", "warn", "error"]).describe("The platform's state: every app runs, some need attention, or one fails."),
    apps: z.object({ total: z.number().int().nonnegative(), unhealthy: z.number().int().nonnegative() }).strict(),
    uptimeMs: z.number().nonnegative().nullable().describe("How long the gateway has run; null without a router snapshot."),
    routes: z.number().int().nonnegative(),
    requests: z.number().int().nonnegative(),
    unmatched: z.number().int().nonnegative().describe("Requests no route matched since the gateway started."),
    lastDay: z
      .array(z.enum(["ok", "warn", "bad", "none"]))
      .length(24)
      .describe("The last 24 hours of traffic, oldest first."),
  })
  .strict();
export type HealthTile = z.infer<typeof HealthTileDataSchema>;
type Answer = Pick<CapabilityResult<unknown>, "links" | "view" | "widget">;

const TONES = { ok: "ok", warn: "warning", error: "error" } as const;

/**
 * The platform's state first, then how long the gateway runs as a quiet line (medium adds its routes, requests and
 * unmatched requests), then the last 24 hours of traffic, one tick per hour.
 */
export const healthTileAnswer = (
  health: HealthTile,
  options: { locale: string | undefined; size: DashboardWidgetSize | undefined },
): Answer => {
  const { locale, t } = gatewayOpsMessages.resolve(options.locale ? [options.locale] : []);
  const number = (value: number) => formatNumber(value, { locale });
  const { total, unhealthy } = health.apps;
  // the words fit the tile: a small one says only whether something needs attention, a medium one how many apps
  const state =
    health.status === "ok" && unhealthy === 0
      ? t.widgetAllOk
      : unhealthy === 0 || options.size === "small"
        ? t.needsAttention
        : t.appsNeedAttention({ unhealthy: number(unhealthy), total: number(total) });
  const since = health.uptimeMs === null ? null : formatDurationMs(health.uptimeMs, { locale });
  const uptime = since === null ? null : t.gatewayUptimeShort({ uptime: since });
  const note =
    uptime === null
      ? t.widgetNoRouterSnapshot({ total: number(total) })
      : options.size === "small"
        ? uptime
        : [
            // medium names how many apps run; with apps that need attention the state names them already
            unhealthy === 0 ? t.gatewayUptime({ uptime: since!, total: number(total) }) : uptime,
            t.widgetRoutesCount({ count: number(health.routes) }),
            t.widgetRequestsCount({ count: number(health.requests) }),
            ...(health.unmatched > 0 ? [t.widgetUnmatchedCount({ count: number(health.unmatched) })] : []),
          ].join(" · ");
  const count = (slot: HealthTile["lastDay"][number]) => number(health.lastDay.filter((hour) => hour === slot).length);
  return {
    links: [{ rel: "open", href: "/admin/apps" }],
    view: {
      version: 1,
      blocks: [
        { kind: "Status", items: [{ tone: TONES[health.status], text: state }] },
        {
          kind: "Ticks",
          label: t.widgetLastDayLabel({ ok: count("ok"), warn: count("warn"), bad: count("bad") }),
          slots: [...health.lastDay],
          foot: t.widgetLastDay,
        },
      ],
    },
    widget: { icon: "ti ti-heartbeat", note: note.slice(0, 120) },
  };
};

/** The platform's health for an administrator; the dashboard draws it as a tile in the size it offers. */
export const runHealthTile = async (_input: z.infer<typeof HealthTileInputSchema>, context: CapabilityExecutionContext) => {
  const rejection = denied(context);
  if (rejection) return rejection;
  const [health, snapshot, lastDay] = await Promise.all([buildGatewayHealth(), latestGatewayRouteSnapshot(), gatewayLastDay()]);
  const data: HealthTile = {
    status: health.status,
    apps: { total: health.summary.apps, unhealthy: health.summary.degraded + health.summary.offline },
    uptimeMs: snapshot ? Math.max(0, Date.now() - snapshot.startedAt) : null,
    routes: snapshot?.routeCount ?? 0,
    requests: snapshot?.stats.totalRequests ?? 0,
    unmatched: snapshot?.stats.noRouteCount ?? 0,
    lastDay,
  };
  return ok({ data, ...healthTileAnswer(data, { locale: context.locale, size: context.widget?.size }) });
};
