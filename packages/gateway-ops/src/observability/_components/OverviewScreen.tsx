import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { Button, Canvas, Failed, Icon, Menu, type NavProps, Pane, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { gatewayOpsMessages } from "../../messages";
import { type OverviewSignal, type OverviewState, overviewHref, overviewQuery, overviewRanges } from "../overview";

/** A route that answered with errors in the window, worded by the server. */
export type FailingRoute = {
  key: string;
  route: string;
  app: { label: string; icon: string; color?: string };
  errors: string;
  requests: string;
  rate: string;
  /** The share of errors is high enough to stand in red. */
  bad: boolean;
  href: string;
};

/** An app of the registry with its state in the window: online, needs a look, or offline. */
export type OverviewApp = {
  id: string;
  label: string;
  icon: string;
  color?: string;
  status: "ok" | "warn" | "bad";
  /** Its requests in the window, worded; absent when traffic could not be read. */
  requests?: string;
};

/** A figure beside the hero: label above, value with a quiet note after it. */
export type OverviewFigure = { label: string; value: string; note?: string /** Not on narrower screens. */; wide?: boolean };

export type OverviewScreenProps = {
  nav: NavProps;
  state: OverviewState;
  /** When the figures were read, worded in the person's time zone ("14:32"). */
  readAt: string;
  /** The hero: the server errors of the window with their real history, oldest bar first. */
  hero: {
    value: string;
    label: string;
    meta: string;
    href: string;
    bars: number[];
    /** The bars' accessible description. */
    barsLabel: string;
    /** The caption under the bars: where they start, what one bar is, and "now". */
    caption: [start: string, per: string, end: string];
  };
  figures: OverviewFigure[];
  /** The signals that need someone, each a link to where it is looked at; the hero's own figure is not repeated. */
  signals: OverviewSignal[];
  /** What the window says when nothing needs anyone; absent when only the hero has something to say. */
  quiet?: string;
  /** The log severity over the window; `error` when the log store did not answer. */
  logs?: {
    warnings: number[];
    errors: number[];
    totals: { warnings: string; errors: string };
    per: string;
    href: string;
    error: string | null;
  };
  routes: { rows: FailingRoute[]; error: string | null; href: string };
  /** The three services of the infrastructure record, each with its state; none when it did not answer in time. */
  services: { key: string; label: string; icon: string; color: string; href: string; status: "ok" | "warn" | "bad" | undefined }[];
  /** The apps of the registry with their state; null when health could not be read. */
  apps: OverviewApp[] | null;
};

type Tone = "bad" | "warn" | "off" | undefined;

const BARS_H = 56;
const CHART_W = 600;
const CHART_H = 150;

/** The bars of the hero, drawn as the mockup draws them: the last one is now, an empty interval keeps a sliver. */
const Bars = (props: { values: number[]; label: string }) => {
  const max = () => Math.max(1, ...props.values);
  const width = () => props.values.length * 4 - 1;
  return (
    <svg class="gw-ov-bars" viewBox={`0 0 ${width()} ${BARS_H}`} preserveAspectRatio="none" role="img" aria-label={props.label}>
      <For each={props.values}>
        {(value, index) => {
          const height = value > 0 ? Math.max(4, Math.round((value / max()) * BARS_H)) : 4;
          return (
            <rect
              x={index() * 4}
              y={BARS_H - height}
              width={3}
              height={height}
              rx={0.5}
              data-now={index() === props.values.length - 1 ? "" : undefined}
              data-none={value === 0 && index() !== props.values.length - 1 ? "" : undefined}
            />
          );
        }}
      </For>
    </svg>
  );
};

/** The two severity lines over the window, with a base line and a middle line. */
const SeverityChart = (props: { warnings: number[]; errors: number[]; label: string }) => {
  const max = () => Math.max(1, ...props.warnings, ...props.errors);
  const points = (values: number[]) =>
    values
      .map(
        (value, index) =>
          `${((index / Math.max(1, values.length - 1)) * CHART_W).toFixed(1)},${(CHART_H - (value / max()) * (CHART_H - 8)).toFixed(1)}`,
      )
      .join(" ");
  return (
    <svg class="gw-ov-chart" viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" role="img" aria-label={props.label}>
      <line x1="0" x2={CHART_W} y1={CHART_H} y2={CHART_H} />
      <line x1="0" x2={CHART_W} y1={CHART_H / 2} y2={CHART_H / 2} />
      <polyline points={points(props.warnings)} vector-effect="non-scaling-stroke" />
      <polyline points={points(props.errors)} vector-effect="non-scaling-stroke" />
    </svg>
  );
};

/** An object's sign in its colour. */
const Mark = (props: { icon: string; color?: string; size?: 28 }) => (
  <span class="gw-ov-mark" data-size={props.size} style={{ "--gw-c": props.color }} aria-hidden="true">
    <Icon name={props.icon} />
  </span>
);

const State = (props: { tone: Tone; children: JSX.Element }) => (
  <span class="gw-ov-state" data-tone={props.tone}>
    <span class="gw-ov-dot" data-tone={props.tone === "off" ? undefined : props.tone} />
    {props.children}
  </span>
);

/** A section in a column: its title, a quiet count or note, and the way to the page that has it all. */
const Head = (props: { title: string; note?: string; more?: { label: string; href: string } }) => (
  <div class="gw-ov-cshead">
    <h2>{props.title}</h2>
    <Show when={props.note}>
      <em>{props.note}</em>
    </Show>
    <Show when={props.more}>
      {(more) => (
        <a class="gw-ov-more" href={more().href}>
          {more().label}
          <span class="gw-ov-chev" aria-hidden="true">
            <Icon name="chevron-right" />
          </span>
        </a>
      )}
    </Show>
  </div>
);

/**
 * Operations at a glance, ported from the approved mockup (cloud-dev/v2-gwops-rest v7, 01-overview): the window and a
 * new read in the first line, the server errors free as the hero with their history and the key figures beside it,
 * the open signals as one flow line, then the failing routes and the log severity; beside them the services and the
 * apps with their state and requests. Everything comes with the first HTML; a new window is a new address.
 */
export default function OverviewScreen(props: OverviewScreenProps) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const query = () => overviewQuery(locale());
  const range = () => (props.state.filters.range.kind === "preset" ? props.state.filters.range.preset : "24h");
  // an app that needs a look still answers: only an offline one is missing
  const online = () => props.apps?.filter((app) => app.status !== "bad").length ?? 0;
  const signalTone = (signal: OverviewSignal): Tone =>
    signal.severity === "critical" ? "bad" : signal.severity === "warning" ? "warn" : undefined;
  const serviceState = (status: "ok" | "warn" | "bad" | undefined) =>
    status === "bad" ? (
      <State tone="bad">{t().stateDown}</State>
    ) : status === "warn" ? (
      <State tone="warn">{t().stateCheck}</State>
    ) : status === "ok" ? (
      <State tone={undefined}>{t().healthy}</State>
    ) : (
      <State tone="off">{t().unavailable}</State>
    );
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().observability} scrollKey="gateway-ops-overview">
        <Canvas label={t().observability}>
          <div class="gw-ov">
            {/* the window and a new read stand beside the figures they set; no head only names the place */}
            <div class="gw-ov-top">
              <Menu
                variant="secondary"
                // a single choice with its tick at the end; a new window is a new address
                items={overviewRanges(locale()).map((option) => ({
                  label: option.label,
                  checked: option.value === range(),
                  onClick: () =>
                    location.assign(
                      overviewHref(query(), {
                        ...props.state,
                        filters: { ...props.state.filters, range: { kind: "preset", preset: option.value } },
                      }),
                    ),
                }))}
              >
                {t().timeRange} <b>{t().windowShort({ range: range() })}</b>
              </Menu>
              <span class="gw-ov-stamp">{t().readAt({ time: props.readAt })}</span>
              <span class="gw-ov-top-end">
                <Button variant="secondary" icon="refresh" label={t().refresh} href={overviewHref(query(), props.state)} />
              </span>
            </div>

            <div class="gw-ov-band">
              <div class="gw-ov-hrow">
                <a class="gw-ov-hfig" href={props.hero.href}>
                  <span class="gw-ov-hero">{props.hero.value}</span>
                  <span class="gw-ov-what">{props.hero.label}</span>
                  <span class="gw-ov-hmeta">{props.hero.meta}</span>
                </a>
                <Show when={props.hero.bars.length > 1}>
                  <div class="gw-ov-trend">
                    <Bars values={props.hero.bars} label={props.hero.barsLabel} />
                    <div class="gw-ov-tcap" aria-hidden="true">
                      <span>{props.hero.caption[0]}</span>
                      <span>{props.hero.caption[1]}</span>
                      <span>{props.hero.caption[2]}</span>
                    </div>
                  </div>
                </Show>
                <dl class="gw-ov-kfig">
                  <For each={props.figures}>
                    {(figure) => (
                      <div class={figure.wide ? "gw-ov-hide-m" : undefined}>
                        <dt>{figure.label}</dt>
                        <dd>
                          {figure.value}
                          <Show when={figure.note}>
                            <small>{figure.note}</small>
                          </Show>
                        </dd>
                      </div>
                    )}
                  </For>
                </dl>
              </div>
              {/* the exceptions: one flow line, each "● N word · who ›" leading to where it is looked at */}
              <Show when={props.signals.length > 0 || props.quiet}>
                <ul class="gw-ov-exc" aria-label={t().signals}>
                  <Show
                    when={props.signals.length > 0}
                    fallback={
                      <li>
                        <span>
                          <span class="gw-ov-dot" />
                          <b>{props.quiet}</b>
                        </span>
                      </li>
                    }
                  >
                    <For each={props.signals}>
                      {(signal) => (
                        <li>
                          <a href={signal.href} data-tone={signalTone(signal)}>
                            <span class="gw-ov-dot" data-tone={signalTone(signal)} />
                            <b>{signal.title}</b>
                            <span class="gw-ov-who">· {signal.detail}</span>
                            <span class="gw-ov-chev" aria-hidden="true">
                              <Icon name="chevron-right" />
                            </span>
                          </a>
                        </li>
                      )}
                    </For>
                  </Show>
                </ul>
              </Show>
            </div>

            <div class="gw-ov-cols">
              <div class="gw-ov-main">
                <section class="gw-ov-cs" aria-label={t().failingRoutes}>
                  <Head
                    title={t().failingRoutes}
                    note={props.routes.error ? undefined : String(props.routes.rows.length)}
                    more={{ label: t().telemetry, href: props.routes.href }}
                  />
                  <Show when={!props.routes.error} fallback={<Failed text={props.routes.error ?? ""} onRetry={() => location.reload()} />}>
                    <Show when={props.routes.rows.length > 0} fallback={<p class="gw-ov-empty">{t().noFailingRoutes}</p>}>
                      <table class="gw-ov-tbl gw-ov-hide-p">
                        <thead>
                          <tr>
                            <th>{t().route}</th>
                            <th class="gw-ov-col-app">{t().app}</th>
                            <th class="gw-ov-num gw-ov-col-num">{t().errors}</th>
                            <th class="gw-ov-num gw-ov-col-num">{t().requests}</th>
                            <th class="gw-ov-num gw-ov-col-num">{t().errorRate}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={props.routes.rows}>
                            {(row) => (
                              <tr>
                                <td>
                                  <a class="gw-ov-route gw-mono" href={row.href} title={row.route}>
                                    {row.route}
                                  </a>
                                </td>
                                <td>
                                  <span class="gw-ov-cellnm">
                                    <Mark icon={row.app.icon} color={row.app.color} />
                                    <span>{row.app.label}</span>
                                  </span>
                                </td>
                                <td class="gw-ov-num">{row.errors}</td>
                                <td class="gw-ov-num">{row.requests}</td>
                                <td class="gw-ov-num">
                                  <span class="gw-ov-rate" data-bad={row.bad ? "" : undefined}>
                                    {row.rate}
                                  </span>
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                      <ul class="gw-ov-rows" aria-label={t().failingRoutes}>
                        <For each={props.routes.rows}>
                          {(row) => (
                            <li>
                              <a class="gw-ov-r" href={row.href}>
                                <Mark icon={row.app.icon} color={row.app.color} size={28} />
                                <span class="gw-ov-r-main">
                                  <span class="gw-mono">{row.route}</span>
                                  <span class="gw-ov-r-meta">
                                    {row.app.label} · {t().countOf({ count: row.errors, total: row.requests })}
                                  </span>
                                </span>
                                <span class="gw-ov-r-end gw-ov-rate" data-bad={row.bad ? "" : undefined}>
                                  {row.rate}
                                </span>
                              </a>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                  </Show>
                </section>
                <Show when={props.logs}>
                  {(logs) => (
                    <section class="gw-ov-cs gw-ov-hide-p" aria-label={t().logSeverity}>
                      <Head
                        title={t().logSeverity}
                        note={t().logSeverityPer({ per: logs().per })}
                        more={{ label: t().logs, href: logs().href }}
                      />
                      <Show when={!logs().error} fallback={<Failed text={logs().error ?? ""} onRetry={() => location.reload()} />}>
                        <Show when={logs().warnings.length > 1} fallback={<p class="gw-ov-empty">{t().noLogEntries}</p>}>
                          <div class="gw-ov-legend" aria-hidden="true">
                            <span>
                              <i />
                              {t().warnings} {logs().totals.warnings}
                            </span>
                            <span>
                              <i />
                              {t().errors} {logs().totals.errors}
                            </span>
                          </div>
                          <SeverityChart
                            warnings={logs().warnings}
                            errors={logs().errors}
                            label={t().logSeverityLabel({ warnings: logs().totals.warnings, errors: logs().totals.errors })}
                          />
                        </Show>
                      </Show>
                    </section>
                  )}
                </Show>
              </div>

              <aside class="gw-ov-side" aria-label={t().infrastructure}>
                <section class="gw-ov-cs" aria-label={t().services}>
                  <Head title={t().services} more={{ label: t().infrastructure, href: "/admin/observability/infrastructure" }} />
                  <ul class="gw-ov-slist" aria-label={t().services}>
                    <For each={props.services}>
                      {(service) => (
                        <li>
                          <a class="gw-ov-srow" href={service.href}>
                            <Mark icon={service.icon} color={service.color} />
                            <span class="gw-ov-nm">{service.label}</span>
                            {serviceState(service.status)}
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
                <section class="gw-ov-cs" aria-label={t().apps}>
                  <Head
                    title={t().apps}
                    note={props.apps ? t().appsOnlineOf({ online: String(online()), total: String(props.apps.length) }) : undefined}
                  />
                  <Show when={props.apps} fallback={<Failed text={t().unavailable} onRetry={() => location.reload()} />}>
                    {(apps) => (
                      <ul class="gw-ov-slist" aria-label={t().apps}>
                        <For each={apps()}>
                          {(app) => (
                            <li>
                              <a class="gw-ov-srow" href={`/admin/apps?app=${encodeURIComponent(app.id)}`}>
                                <Mark icon={app.icon} color={app.color} />
                                <span class="gw-ov-nm">{app.label}</span>
                                <Show when={app.status === "ok" && app.requests}>
                                  <span class="gw-ov-v gw-ov-hide-m">{app.requests}</span>
                                </Show>
                                {app.status === "bad" ? (
                                  <State tone="bad">{t().offline}</State>
                                ) : app.status === "warn" ? (
                                  <State tone="warn">{t().stateCheck}</State>
                                ) : (
                                  <State tone={undefined}>{t().online}</State>
                                )}
                              </a>
                            </li>
                          )}
                        </For>
                      </ul>
                    )}
                  </Show>
                </section>
              </aside>
            </div>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
