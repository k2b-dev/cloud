import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { Button, Canvas, Empty, Failed, Figures, Icon, Illustration, Menu, type NavProps, Pane, useLocale } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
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

/** The hero's bars as the mockup draws them: the last one is now, an empty interval keeps a sliver. */
const barRects = (values: number[]) => {
  const max = Math.max(1, ...values);
  return values.map((value, index) => {
    const height = value > 0 ? Math.max(4, Math.round((value / max) * BARS_H)) : 4;
    return { x: index * 4, y: BARS_H - height, height, now: index === values.length - 1, none: value === 0 && index !== values.length - 1 };
  });
};

/** A severity line over the window as SVG points, against the larger of both series. */
const linePoints = (values: number[], max: number) =>
  values
    .map(
      (value, index) =>
        `${((index / Math.max(1, values.length - 1)) * CHART_W).toFixed(1)},${(CHART_H - (value / Math.max(1, max)) * (CHART_H - 8)).toFixed(1)}`,
    )
    .join(" ");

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
  // a state in a dot and a word: neutral when good, colour only for a problem
  const serviceState = (status: "ok" | "warn" | "bad" | undefined): { tone: Tone; word: string } =>
    status === "bad"
      ? { tone: "bad", word: t().stateDown }
      : status === "warn"
        ? { tone: "warn", word: t().stateCheck }
        : status === "ok"
          ? { tone: undefined, word: t().healthy }
          : { tone: "off", word: t().unavailable };
  const appState = (status: OverviewApp["status"]): { tone: Tone; word: string } =>
    status === "bad"
      ? { tone: "bad", word: t().offline }
      : status === "warn"
        ? { tone: "warn", word: t().stateCheck }
        : { tone: undefined, word: t().online };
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
                    void swapPage(
                      overviewHref(query(), {
                        ...props.state,
                        filters: { ...props.state.filters, range: { kind: "preset", preset: option.value } },
                      }),
                      { replace: true },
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
                    <svg
                      class="gw-ov-bars"
                      viewBox={`0 0 ${props.hero.bars.length * 4 - 1} ${BARS_H}`}
                      preserveAspectRatio="none"
                      role="img"
                      aria-label={props.hero.barsLabel}
                    >
                      <For each={barRects(props.hero.bars)}>
                        {(bar) => (
                          <rect
                            x={bar.x}
                            y={bar.y}
                            width={3}
                            height={bar.height}
                            rx={0.5}
                            data-now={bar.now ? "" : undefined}
                            data-none={bar.none ? "" : undefined}
                          />
                        )}
                      </For>
                    </svg>
                    <div class="gw-ov-tcap" aria-hidden="true">
                      <span>{props.hero.caption[0]}</span>
                      <span>{props.hero.caption[1]}</span>
                      <span>{props.hero.caption[2]}</span>
                    </div>
                  </div>
                </Show>
                <div class="gw-ov-kfig">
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
                  <div class="gw-ov-cshead">
                    <h2>{t().failingRoutes}</h2>
                    <Show when={props.routes.error ? undefined : String(props.routes.rows.length)}>{(note) => <em>{note()}</em>}</Show>
                    <a class="gw-ov-more" href={props.routes.href}>
                      {t().telemetry}
                      <span class="gw-ov-chev" aria-hidden="true">
                        <Icon name="chevron-right" />
                      </span>
                    </a>
                  </div>
                  <Show
                    when={!props.routes.error}
                    fallback={<Failed text={props.routes.error ?? ""} onRetry={() => void refreshCurrentPath()} />}
                  >
                    <Show
                      when={props.routes.rows.length > 0}
                      fallback={<Empty illustration={<Illustration name="done" />} text={t().noFailingRoutes} />}
                    >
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
                                    <span class="gw-ov-mark" style={{ "--gw-c": row.app.color }} aria-hidden="true">
                                      <Icon name={row.app.icon} />
                                    </span>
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
                                <span class="gw-ov-mark" data-size="28" style={{ "--gw-c": row.app.color }} aria-hidden="true">
                                  <Icon name={row.app.icon} />
                                </span>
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
                      <div class="gw-ov-cshead">
                        <h2>{t().logSeverity}</h2>
                        <Show when={t().logSeverityPer({ per: logs().per })}>{(note) => <em>{note()}</em>}</Show>
                        <a class="gw-ov-more" href={logs().href}>
                          {t().logs}
                          <span class="gw-ov-chev" aria-hidden="true">
                            <Icon name="chevron-right" />
                          </span>
                        </a>
                      </div>
                      <Show when={!logs().error} fallback={<Failed text={logs().error ?? ""} onRetry={() => void refreshCurrentPath()} />}>
                        <Show
                          when={logs().warnings.length > 1}
                          fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noLogEntries} />}
                        >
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
                          <svg
                            class="gw-ov-chart"
                            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                            preserveAspectRatio="none"
                            role="img"
                            aria-label={t().logSeverityLabel({ warnings: logs().totals.warnings, errors: logs().totals.errors })}
                          >
                            <line x1="0" x2={CHART_W} y1={CHART_H} y2={CHART_H} />
                            <line x1="0" x2={CHART_W} y1={CHART_H / 2} y2={CHART_H / 2} />
                            <polyline
                              points={linePoints(logs().warnings, Math.max(...logs().warnings, ...logs().errors))}
                              vector-effect="non-scaling-stroke"
                            />
                            <polyline
                              points={linePoints(logs().errors, Math.max(...logs().warnings, ...logs().errors))}
                              vector-effect="non-scaling-stroke"
                            />
                          </svg>
                        </Show>
                      </Show>
                    </section>
                  )}
                </Show>
              </div>

              <aside class="gw-ov-side" aria-label={t().infrastructure}>
                <section class="gw-ov-cs" aria-label={t().services}>
                  <div class="gw-ov-cshead">
                    <h2>{t().services}</h2>
                    <a class="gw-ov-more" href={"/admin/observability/infrastructure"}>
                      {t().infrastructure}
                      <span class="gw-ov-chev" aria-hidden="true">
                        <Icon name="chevron-right" />
                      </span>
                    </a>
                  </div>
                  <ul class="gw-ov-slist" aria-label={t().services}>
                    <For each={props.services}>
                      {(service) => (
                        <li>
                          <a class="gw-ov-srow" href={service.href}>
                            <span class="gw-ov-mark" style={{ "--gw-c": service.color }} aria-hidden="true">
                              <Icon name={service.icon} />
                            </span>
                            <span class="gw-ov-nm">{service.label}</span>
                            {(() => {
                              const state = serviceState(service.status);
                              return (
                                <span class="gw-ov-state" data-tone={state.tone}>
                                  <span class="gw-ov-dot" data-tone={state.tone === "off" ? undefined : state.tone} />
                                  {state.word}
                                </span>
                              );
                            })()}
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
                <section class="gw-ov-cs" aria-label={t().apps}>
                  <div class="gw-ov-cshead">
                    <h2>{t().apps}</h2>
                    <Show when={props.apps ? t().appsOnlineOf({ online: String(online()), total: String(props.apps.length) }) : undefined}>
                      {(note) => <em>{note()}</em>}
                    </Show>
                  </div>
                  <Show when={props.apps} fallback={<Failed text={t().unavailable} onRetry={() => void refreshCurrentPath()} />}>
                    {(apps) => (
                      <ul class="gw-ov-slist" aria-label={t().apps}>
                        <For each={apps()}>
                          {(app) => (
                            <li>
                              <a class="gw-ov-srow" href={`/admin/apps?app=${encodeURIComponent(app.id)}`}>
                                <span class="gw-ov-mark" style={{ "--gw-c": app.color }} aria-hidden="true">
                                  <Icon name={app.icon} />
                                </span>
                                <span class="gw-ov-nm">{app.label}</span>
                                <Show when={app.status === "ok" && app.requests}>
                                  <span class="gw-ov-v gw-ov-hide-m">{app.requests}</span>
                                </Show>
                                {(() => {
                                  const state = appState(app.status);
                                  return (
                                    <span class="gw-ov-state" data-tone={state.tone}>
                                      <span class="gw-ov-dot" data-tone={state.tone === "off" ? undefined : state.tone} />
                                      {state.word}
                                    </span>
                                  );
                                })()}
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
