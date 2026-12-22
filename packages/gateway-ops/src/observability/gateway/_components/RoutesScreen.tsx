import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Empty, Failed, Figures, FilterBar, Icon, Illustration, Input, type NavProps, Notice, Pane } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { type RoutesState, routesHref, routesQuery } from "../query";

/** One prefix of the router's table with the window's traffic, worded by the server. */
export type RouteRow = {
  prefix: string;
  app: { id: string; label: string; icon: string; color?: string };
  requests: string;
  errors: string;
  /** The prefix answered with errors in the window. */
  failing: boolean;
};

/** A figure beside the hero: label above, value with a quiet note after it. */
export type RoutesFigure = { label: string; value: string; note?: string /** Not on narrower screens. */; wide?: boolean };

export type RoutesScreenProps = {
  nav: NavProps;
  apps: { id: string; label: string }[];
  state: RoutesState;
  /** The hero: the requests of the window with their real history (and the errors among them), oldest bar first. */
  hero: {
    value: string;
    label: string;
    meta: string;
    bars: { requests: number; errors: number }[];
    barsLabel: string;
    caption: [start: string, end: string];
  };
  figures: RoutesFigure[];
  /** What the router reported about its table, such as two apps claiming one prefix. */
  warnings: string[];
  rows: RouteRow[];
  /** All prefixes of the table, before the filters. */
  total: number;
  /** The traffic of the window could not be read; the router's table still stands. */
  trafficError: string | null;
  /** The apps with the most requests in the window, most first. */
  byApp: { id: string; label: string; icon: string; color?: string; requests: number }[];
};

const BARS_H = 56;

/** The hero's bars as the mockup draws them: the requests of a slice, the errors among them over its foot in red. */
const barRects = (bars: { requests: number; errors: number }[]) => {
  const max = Math.max(1, ...bars.map((bar) => bar.requests));
  return bars.map((bar, index) => {
    const height = bar.requests > 0 ? Math.max(4, Math.round((bar.requests / max) * BARS_H)) : 4;
    const errors = bar.errors > 0 ? Math.min(height, Math.max(2, Math.round((bar.errors / max) * BARS_H))) : 0;
    return { x: index * 4, y: BARS_H - height, height, errors, now: index === bars.length - 1 };
  });
};

/**
 * Gateway routes, ported from the approved mockup (cloud-dev/v2-gwops-rest v7, 06-routes): the requests of the window
 * free as the hero with their history and the router's figures beside them, the router's notices and the failing
 * prefixes as one exceptions line, the router's table with each prefix's traffic, and beside it the requests by app.
 * A prefix opens its app in Administration › Apps. Everything comes with the first HTML; a filter is a new address.
 */
export default function RoutesScreen(props: RoutesScreenProps) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const query = createMemo(() => routesQuery(locale(), props.apps, props.state.filters.app));
  const number = (value: number) => value.toLocaleString(locale());
  const go = (next: RoutesState) => void swapPage(routesHref(query(), next), { replace: true });
  const filtered = () => props.rows.length !== props.total;
  const failing = () => props.rows.filter((row) => row.failing);
  const byAppMax = () => props.byApp[0]?.requests ?? 0;
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane
        label={t().gatewayRoutesTitle}
        scrollKey="gateway-ops-routes"
        status={
          <FilterBar
            history="manual"
            query={query()}
            state={props.state}
            onChange={go}
            base={query().reset()}
            icons={{ range: "clock", app: "apps" }}
          />
        }
      >
        <Show when={props.trafficError}>
          {(error) => (
            <Notice tone="bad" title={t().trafficUnavailable}>
              {error()}
            </Notice>
          )}
        </Show>
        <Canvas label={t().gatewayRoutesTitle}>
          <div class="gw-ro">
            <div class="gw-ro-band">
              {/* a new read stands at the end of the first content line; no head only names the place */}
              <span class="gw-ro-refresh">
                <Button variant="secondary" icon="refresh" label={t().refresh} href={routesHref(query(), props.state)} />
              </span>
              <div class="gw-ro-hrow">
                <div class="gw-ro-hfig">
                  <span class="gw-ro-hero">{props.hero.value}</span>
                  <span class="gw-ro-what">{props.hero.label}</span>
                  <span class="gw-ro-hmeta">{props.hero.meta}</span>
                </div>
                <Show when={props.hero.bars.length > 1}>
                  <div class="gw-ro-trend">
                    <svg
                      class="gw-ro-bars"
                      viewBox={`0 0 ${props.hero.bars.length * 4 - 1} ${BARS_H}`}
                      preserveAspectRatio="none"
                      role="img"
                      aria-label={props.hero.barsLabel}
                    >
                      <For each={barRects(props.hero.bars)}>
                        {(bar) => (
                          <>
                            <rect x={bar.x} y={bar.y} width={3} height={bar.height} rx={0.5} data-now={bar.now ? "" : undefined} />
                            <Show when={bar.errors > 0}>
                              <rect x={bar.x} y={BARS_H - bar.errors} width={3} height={bar.errors} data-errors="" />
                            </Show>
                          </>
                        )}
                      </For>
                    </svg>
                    <div class="gw-ro-tcap" aria-hidden="true">
                      <span>{props.hero.caption[0]}</span>
                      <span>
                        {t().routesBarsCaption} · <em>{t().routesBarsErrors}</em>
                      </span>
                      <span>{props.hero.caption[1]}</span>
                    </div>
                  </div>
                </Show>
                <div class="gw-ro-kfig">
                  <Figures.List
                    figures={props.figures.map((figure) => ({
                      label: figure.label,
                      value: figure.value,
                      unit: figure.note,
                      wide: figure.wide,
                    }))}
                  />
                </div>
              </div>
              {/* the exceptions: the router's notices and the failing prefixes, one line, each with whom it concerns */}
              <Show when={props.warnings.length > 0 || failing().length > 0}>
                <ul class="gw-ro-exc" aria-label={t().signals}>
                  <Show when={props.warnings.length > 0}>
                    <li title={props.warnings.join("\n")}>
                      <span data-tone="warn">
                        <span class="gw-dot" data-tone="warn" />
                        <b>{t().routesNotices({ count: props.warnings.length })}</b>
                        <span class="gw-ro-who">· {props.warnings.join(" · ")}</span>
                      </span>
                    </li>
                  </Show>
                  <Show when={failing().length > 0}>
                    <li>
                      <span data-tone="bad">
                        <span class="gw-dot" data-tone="bad" />
                        <b>{t().routesFailing({ count: failing().length })}</b>
                        <span class="gw-ro-who">
                          ·{" "}
                          {failing()
                            .map((row) => row.prefix)
                            .join(", ")}
                        </span>
                      </span>
                    </li>
                  </Show>
                </ul>
              </Show>
            </div>

            <div class="gw-ro-cols">
              <div class="gw-ro-main">
                {/* the list's own filter: its count and a search over prefix and app, quiet above the table */}
                <div class="gw-ro-listhead">
                  <span>
                    {filtered()
                      ? t().filteredRoutesCount({ count: number(props.rows.length), total: number(props.total) })
                      : t().routesCount({ count: props.total })}
                  </span>
                  <span class="gw-ro-search">
                    <Input
                      type="search"
                      icon="search"
                      label={t().filterRoutesLabel}
                      placeholder={t().filterRoutes}
                      value={props.state.search ?? ""}
                      onKeyDown={(event) => {
                        if (isComposingKey(event)) return;
                        const input = event.currentTarget as HTMLInputElement;
                        if (event.key === "Enter") go({ ...props.state, search: input.value.trim() || undefined });
                        if (event.key === "Escape" && input.value) go({ ...props.state, search: undefined });
                      }}
                    />
                  </span>
                </div>
                <Show
                  when={props.rows.length > 0}
                  fallback={
                    filtered() || props.state.search ? (
                      <Empty
                        illustration={<Illustration name="search" />}
                        text={t().noMatchingRoutes({ query: props.state.search ?? "" })}
                        inlineAction={{
                          label: t().clear,
                          href: routesHref(query(), query().reset()),
                          onNavigate: () => go(query().reset()),
                        }}
                      />
                    ) : (
                      <Empty illustration={<Illustration name="missing" />} text={t().noRouterSnapshot} />
                    )
                  }
                >
                  <table class="gw-ro-tbl gw-ro-hide-p" aria-label={t().gatewayRoutesTitle}>
                    <thead>
                      <tr>
                        <th>{t().prefix}</th>
                        <th class="gw-ro-col-app">{t().app}</th>
                        <th class="gw-ro-num gw-ro-col-num">{t().requests}</th>
                        <th class="gw-ro-num gw-ro-col-num">{t().errors}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={props.rows}>
                        {(row) => (
                          <tr>
                            <td>
                              <a class="gw-ro-prefix gw-mono" href={`/admin/apps?app=${encodeURIComponent(row.app.id)}`} title={row.prefix}>
                                {row.prefix}
                              </a>
                            </td>
                            <td>
                              <span class="gw-ro-cellnm">
                                <span class="gw-mark" style={{ "--gw-c": row.app.color }} aria-hidden="true">
                                  <Icon name={row.app.icon} />
                                </span>
                                <span>{row.app.label}</span>
                              </span>
                            </td>
                            <td class="gw-ro-num">{row.requests}</td>
                            <td class="gw-ro-num">
                              {row.failing ? <span class="gw-ro-bad">{row.errors}</span> : <span class="gw-ro-none">—</span>}
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <ul class="gw-ro-rows" aria-label={t().gatewayRoutesTitle}>
                    <For each={props.rows}>
                      {(row) => (
                        <li>
                          <a class="gw-ro-r" href={`/admin/apps?app=${encodeURIComponent(row.app.id)}`}>
                            <span class="gw-mark" data-size="28" style={{ "--gw-c": row.app.color }} aria-hidden="true">
                              <Icon name={row.app.icon} />
                            </span>
                            <span class="gw-ro-r-main">
                              <span class="gw-mono">{row.prefix}</span>
                              <span class="gw-ro-r-meta">{[row.app.label, row.requests].join(" · ")}</span>
                            </span>
                            <Show when={row.failing}>
                              <span class="gw-ro-state">
                                <span class="gw-dot" data-tone="bad" />
                                {row.errors}
                              </span>
                            </Show>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
                <p class="gw-ro-source">{t().routesSource}</p>
              </div>
              {/* beside the table on a large screen: where the traffic of the window goes */}
              <aside class="gw-ro-side gw-ro-hide-p" aria-label={t().requestsByApp}>
                <div class="gw-ro-cshead">
                  <h2>{t().requestsByApp}</h2>
                  <em>
                    {t().routesWindow({ range: props.state.filters.range.kind === "preset" ? props.state.filters.range.preset : "24h" })}
                  </em>
                </div>
                <Show
                  when={!props.trafficError}
                  fallback={
                    <Failed
                      illustration={<Illustration name="error" />}
                      text={t().trafficUnavailable}
                      onRetry={() => void refreshCurrentPath()}
                    />
                  }
                >
                  <ul class="gw-ro-shares" aria-label={t().requestsByApp}>
                    <For each={props.byApp}>
                      {(app) => (
                        <li>
                          <a
                            class="gw-ro-share"
                            style={{ "--gw-c": app.color }}
                            href={routesHref(query(), { ...props.state, filters: { ...props.state.filters, app: app.id } })}
                          >
                            <span class="gw-ro-nm2">
                              <span class="gw-mark" aria-hidden="true">
                                <Icon name={app.icon} />
                              </span>
                              <span>{app.label}</span>
                            </span>
                            <svg class="gw-ro-track" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
                              <rect x="0" y="0" width="100" height="6" rx="3" />
                              <rect
                                x="0"
                                y="0"
                                width={Math.max(1, (app.requests / Math.max(1, byAppMax())) * 100)}
                                height="6"
                                rx="3"
                                data-fill=""
                              />
                            </svg>
                            <span class="gw-ro-n">{number(app.requests)}</span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </aside>
            </div>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
