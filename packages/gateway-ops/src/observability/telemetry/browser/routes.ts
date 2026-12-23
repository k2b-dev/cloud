import type { WebVitalName, WebVitalsOverview } from "@k2b/cloud/services";
import { type BrowserQuery, type BrowserState, browserHref } from "../query";
import { vitalValue } from "./charts";

/** A route has one row even when just one of the three metrics was reported. */
export function browserRoutePage(data: WebVitalsOverview, query: BrowserQuery, state: BrowserState, locale: string) {
  const routes = new Map<
    string,
    {
      app: string;
      route: string;
      metrics: Partial<Record<WebVitalName, string>>;
    }
  >();
  for (const { appId, route, name, p75, count } of data.routes) {
    const key = `${appId} ${route}`;
    let row = routes.get(key);
    if (!row) {
      row = { app: appId, route, metrics: {} };
      routes.set(key, row);
    }
    row.metrics[name] = `${vitalValue(name, p75, locale)} / ${count}`;
  }
  return {
    page: data.page,
    hasMore: data.page * data.perPage < data.totalRoutes,
    items: Array.from(routes, ([key, { app, route, metrics }]) => ({
      key,
      app,
      route,
      lcp: metrics.LCP ?? "— / 0",
      inp: metrics.INP ?? "— / 0",
      cls: metrics.CLS ?? "— / 0",
      href: browserHref(query, { ...state, filters: { ...state.filters, app, route } }),
    })),
  };
}
export type BrowserRoutePage = ReturnType<typeof browserRoutePage>;
