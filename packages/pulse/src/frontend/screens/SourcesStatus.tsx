import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Bar, Chip, Icon, Inline, List, Menu, Row, Section, Text } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { SourceAttention, SourceFigures } from "../../contracts";
import { localizedSourceError } from "../../messages";
import type { AlertAttention } from "../../service/base-attention";
import { usePulseMessages } from "../use-messages";
import { compactMoment, type PulseDateContext } from "../workspace/date-format";
import { useScreenMessages } from "./messages";

/**
 * The Quellen head of the headless concept (v3, image 01): one sentence whether everything arrives, then when the
 * newest values came and how many came today. A base without sources and a store that is gone have their own sentence.
 */
export const sourcesLead = (
  figures: SourceFigures,
  words: ReturnType<ReturnType<typeof useScreenMessages>>,
  number: (value: number) => string,
): string => {
  const attention = figures.failingCount + figures.staleCount;
  if (attention > 0) return words.needAttention({ count: attention, formatted: number(attention) });
  const received = Math.max(0, figures.active - figures.waiting);
  return received === figures.total
    ? words.allReceive({ count: number(figures.total) })
    : words.someReceive({ received: number(received), total: number(figures.total) });
};

/** Every source receives: the head leads with the concept's check sign. */
export const sourcesHealthy = (figures: SourceFigures) =>
  figures.failingCount + figures.staleCount === 0 && Math.max(0, figures.active - figures.waiting) === figures.total;

/** "letzter Eingang vor 9 Sekunden" and "142.286 Einträge heute", measured against the server time of the answer. */
export const sourcesFacts = (
  figures: SourceFigures,
  words: ReturnType<ReturnType<typeof useScreenMessages>>,
  number: (value: number) => string,
  context: PulseDateContext,
): string[] => [
  figures.newestAt
    ? `${words.lastInput} ${dates.formatTimeSpan(figures.newestAt, { ...context, base: figures.readAt })}`
    : words.noInputYet,
  ...(figures.today === null ? [] : [`${number(figures.today)} ${words.entriesToday}`]),
];

/**
 * The head of Quellen (concept v3, images 01, 02, 03, 10): an optional sign, the one sentence in the lead size and its
 * facts after it; on a narrow column the facts wrap under the sentence.
 */
export function SourcesHead(props: { sign?: { icon: string; tone: "ok" | "bad"; label: string }; lead: string; facts: string[] }) {
  return (
    <Bar
      start={
        <Inline>
          <Show when={props.sign}>{(sign) => <Icon name={sign().icon} tone={sign().tone} label={sign().label} />}</Show>
          <Text type="lead">{props.lead}</Text>
          <For each={props.facts}>
            {(fact) => (
              <Text type="meta" muted>
                {fact}
              </Text>
            )}
          </For>
        </Inline>
      }
    />
  );
}

/** An interval in the words the list uses: "60 s", "15 min", "2 h" (a minute stays "60 s", as the scrape interval reads). */
export const formatEvery = (seconds: number, number: (value: number) => string) =>
  seconds >= 7200 && seconds % 3600 === 0
    ? `${number(seconds / 3600)} h`
    : seconds >= 120 && seconds % 60 === 0
      ? `${number(seconds / 60)} min`
      : `${number(seconds)} s`;

/**
 * What needs a person (concept v3): sources that fail, sources that are overdue, and alerts that fired, each a row
 * that leads to where it is fixed. The server names at most ATTENTION_SOURCES sources; the rest stand as one count.
 */
export function AttentionSection(props: {
  figures: SourceFigures;
  alerts: AlertAttention[];
  /** The alert the address names (from its notification): its row is marked. */
  selectedAlert?: string;
  context: PulseDateContext;
  sourceHref: (sourceId: string) => string;
  alertHref: (alertId: string) => string;
  adjust: (alertId: string) => void;
  pending: boolean;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const locale = useLocale();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const moment = (value: string) => compactMoment(value, { ...props.context, now: props.figures.readAt });
  const sources = () => props.figures.failingCount + props.figures.staleCount;
  const hidden = () => Math.max(0, sources() - props.figures.attention.length);
  const every = (seconds: number) => formatEvery(seconds, number);
  const sourceLines = (source: SourceAttention): [string, string] => {
    if (source.state === "error")
      return [
        words().failingSinceName({ name: source.name, time: source.since ? moment(source.since) : "–" }),
        localizedSourceError(source.error, t()) ?? "",
      ];
    const expected = source.expectEverySeconds
      ? words().expectedEvery({ every: every(source.expectEverySeconds) })
      : source.expectDailyBy
        ? words().expectedDailyBy({ time: source.expectDailyBy.slice(0, 5) })
        : "";
    const last = source.lastDataAt ? words().lastInputAt({ time: moment(source.lastDataAt) }) : words().noInputYet;
    return [words().staleName({ name: source.name }), [expected, last].filter(Boolean).join(" · ")];
  };
  const alertTitle = (alert: AlertAttention) =>
    alert.state === "firing"
      ? t().alertFired({ name: alert.name })
      : alert.state === "error"
        ? t().alertCannotCheck({ name: alert.name })
        : t().alertNoData({ name: alert.name });
  const alertLine = (alert: AlertAttention) => {
    const condition =
      alert.threshold === null
        ? alert.errorCode
          ? t().alertCheckFailed({ code: alert.errorCode })
          : ""
        : t().alertConditionWords({ comparison: alert.comparison, threshold: String(alert.threshold) });
    const time = moment(alert.since);
    const since = alert.value === null ? t().storeDownSince({ time }) : t().alertSinceValue({ since: time, value: String(alert.value) });
    return [since, condition].filter(Boolean).join(" · ");
  };
  return (
    <Section icon="alert-triangle" title={words().attentionTitle} count={sources() + props.alerts.length}>
      <List label={words().attentionTitle}>
        <For each={props.figures.attention}>
          {(source) => (
            <Row
              icon={source.state === "error" ? "circle-x" : "clock-exclamation"}
              lines={sourceLines(source)}
              href={props.sourceHref(source.id)}
              // the way in, as the concept draws it on every entry
              end={<Icon name="chevron-right" tone="subtle" />}
            />
          )}
        </For>
        <For each={props.alerts}>
          {(alert) => (
            <Row
              icon={alert.state === "firing" ? "bell-ringing" : "help-circle"}
              lines={[alertTitle(alert), alertLine(alert)]}
              current={props.selectedAlert === alert.reference}
              href={props.alertHref(alert.reference)}
              end={
                <>
                  {alert.state === "firing" ? (
                    <Chip status={alert.severity === "critical" ? "bad" : "warn"}>
                      {alert.severity === "critical" ? t().severityCritical : t().severityWarning}
                    </Chip>
                  ) : (
                    <Chip status="warn">{alert.state === "error" ? t().error : t().noDataYet}</Chip>
                  )}
                  {/* the deed is the same on every alarm, so it waits behind the row's "…" */}
                  <Menu
                    label={`${t().adjustWithGustav}: ${alert.name}`}
                    disabled={props.pending}
                    items={[{ label: t().adjustWithGustav, icon: "sparkles", onClick: () => props.adjust(alert.reference) }]}
                  />
                  <Icon name="chevron-right" tone="subtle" />
                </>
              }
            />
          )}
        </For>
        <Show when={hidden() > 0}>
          <Row icon="dots" lines={[words().moreAttention({ count: number(hidden()) })]} />
        </Show>
      </List>
    </Section>
  );
}

/** A base without sources (concept v3, image 03): the ways the first data come in, each opening its form. */
export function SourceWays(props: { push: () => void; pull: () => void; disabled: boolean }) {
  const words = useScreenMessages();
  return (
    <Section icon="plug-connected" title={words().waysTitle}>
      <List label={words().waysTitle}>
        <Row icon="send" lines={[words().wayPush, words().wayPushMeta]} onOpen={props.disabled ? undefined : props.push} />
        <Row icon="download" lines={[words().wayPull, words().wayPullMeta]} onOpen={props.disabled ? undefined : props.pull} />
      </List>
    </Section>
  );
}
