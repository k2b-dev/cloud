import type { WidgetBlock, WidgetResponse } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, getWidgetRequest } from "@k2b/cloud/server";
import { latestGatewayRouteSnapshot } from "@k2b/cloud/services";
import { formatDurationMs, formatNumber } from "@k2b/cloud/shared";
import { type Context, Hono } from "hono";
import { buildGatewayHealth } from "./health";
import { gatewayOpsMessages } from "./messages";
import { gatewayLastDay } from "./telemetry";

/**
 * Platform health widget — admin only. Status includes app liveness and the
 * operational signals evaluated by the central health service; the medium
 * size adds the counts as pills.
 */
export const gatewayHealthWidgetHandler = async (c: Context<AuthContext>) => {
  const actor = c.get("actor") as AuthContext["Variables"]["actor"] | undefined;
  const user = actor?.kind === "user" ? actor.user : actor?.delegatedUser;
  // 403 = admin-only widget; non-admins see it as locked in the dashboard modal.
  if (!user || !hasRole(user, "admin")) return c.body(null, 403);
  const locale = getLocale(c);
  const { t } = gatewayOpsMessages.resolve([locale]);

  const [health, snapshot, day] = await Promise.all([buildGatewayHealth(), latestGatewayRouteSnapshot(), gatewayLastDay()]);
  const { apps: total, healthy, degraded, offline } = health.summary;
  const unhealthy = degraded + offline;
  const { size } = getWidgetRequest(c);
  const uptime = snapshot ? formatDurationMs(Date.now() - snapshot.startedAt, { locale }) : undefined;
  const message = () =>
    uptime
      ? t.gatewayUptime({ uptime, total: formatNumber(total, { locale }) })
      : t.widgetNoRouterSnapshot({ total: formatNumber(total, { locale }) });
  // A small frame, on a phone only 8.5rem wide, has room for a short second line: the uptime while all apps run.
  const smallMessage = () => (uptime && unhealthy === 0 ? t.gatewayUptimeShort({ uptime }) : undefined);

  const blocks: WidgetBlock[] = [
    {
      kind: "status",
      grow: true,
      tone: health.status,
      title:
        unhealthy === 0 && health.status === "ok"
          ? t.allSystemsOperational
          : unhealthy === 0
            ? t.needsAttention
            : t.appsNeedAttention({ unhealthy: formatNumber(unhealthy, { locale }), total: formatNumber(total, { locale }) }),
      message: size === "small" ? smallMessage() : message(),
    },
  ];
  // the last 24 hours of traffic, one tick per hour: how the platform has been, not only how it is now
  blocks.push({
    kind: "slots",
    label: t.widgetLastDayLabel({
      ok: formatNumber(day.filter((hour) => hour === "ok").length, { locale }),
      warn: formatNumber(day.filter((hour) => hour === "warn").length, { locale }),
      bad: formatNumber(day.filter((hour) => hour === "bad").length, { locale }),
    }),
    slots: day,
    foot: t.widgetLastDay,
  });
  if (size !== "small") {
    blocks.push({
      kind: "pills",
      pills: [
        {
          label: t.apps,
          value: `${formatNumber(healthy, { locale })}/${formatNumber(total, { locale })}`,
          tone: unhealthy === 0 ? "emerald" : health.status === "error" ? "red" : "amber",
        },
        { label: t.routes, value: formatNumber(snapshot?.routeCount ?? 0, { locale }) },
        { label: t.requests, value: formatNumber(snapshot?.stats.totalRequests ?? 0, { locale }) },
        ...(snapshot && snapshot.stats.noRouteCount > 0
          ? [{ label: t.unmatched, value: formatNumber(snapshot.stats.noRouteCount, { locale }), tone: "amber" as const }]
          : []),
      ],
    });
  }

  const body: WidgetResponse = {
    title: t.platformHealth,
    icon: "ti ti-heartbeat",
    href: "/admin/apps",
    blocks,
  };
  return c.json(body);
};

export const widgetRoutes = new Hono<AuthContext>().use(auth.requireRole("*")).get("/health", gatewayHealthWidgetHandler);
