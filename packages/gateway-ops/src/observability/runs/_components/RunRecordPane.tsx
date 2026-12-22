import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Empty, Facts, Failed, Icon, Illustration, Pane } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { runsMessages } from "../messages";
import type { RunRef } from "../query";
import type { RunRecord } from "../service";
import { runDurationFormatter } from "./duration";

type Props = {
  ref: RunRef;
  record: { record: RunRecord | null; error: string | null } | null;
  timeZone: string;
  /** The list without the open run. */
  closeHref: string;
  kindLabel: string;
  /** The app the run belongs to, with its sign and colour. */
  app: { label: string; icon: string; color?: string };
};

/**
 * The open run beside the list, ported from the approved mockup (cloud-dev/v2-gwops-rest v7, 03-run-open): a tinted
 * head with the run's sign, its name and kind, its problem and three facts; then its steps (the events), its error, its
 * technical facts and its data. A delivery shows its recipient, channel and error the same way.
 */
export default function RunRecordPane(props: Props) {
  const locale = useLocale();
  const t = () => runsMessages.resolve([locale()]).t;
  const duration = () => runDurationFormatter(locale());
  const clock = (value: string | Date | null | undefined) => {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? String(value)
      : new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
  };
  const when = (value: string | Date | null | undefined) => {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? String(value)
      : new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, dateStyle: "medium", timeStyle: "medium" }).format(date);
  };
  const ms = (value: number | null | undefined) => (value === null || value === undefined ? "—" : (duration()(value) ?? "—"));
  const title = () => {
    const record = props.record?.record;
    if (!record) return props.kindLabel;
    return record.kind === "job" ? record.span.name : record.item.title || record.item.label;
  };
  /** "3 von 3" from a run's own attributes, when it records its attempt. */
  const attemptOf = (attributes: Record<string, unknown> | null | undefined) => {
    const attempt = attributes?.attempt;
    const max = attributes?.maxAttempts;
    if (typeof attempt !== "number" || !Number.isFinite(attempt)) return null;
    return typeof max === "number" && Number.isFinite(max)
      ? t().attemptOf({ attempt: String(attempt), max: String(max) })
      : String(attempt);
  };
  const json = (value: Record<string, unknown> | null | undefined) =>
    value && Object.keys(value).length > 0 ? JSON.stringify(value, null, 2) : null;
  return (
    <Pane detail label={title()} back={{ label: t().runs, href: props.closeHref }}>
      <Canvas label={title()}>
        <div class="gw-rr">
          <Show
            when={props.record?.record}
            fallback={
              <Show
                when={props.record?.error}
                fallback={
                  <Empty
                    illustration={<Illustration name="missing" />}
                    text={t().gone}
                    inlineAction={{ label: t().runs, href: props.closeHref }}
                  />
                }
              >
                <Failed
                  illustration={<Illustration name="error" />}
                  text={t().recordUnavailable}
                  onRetry={() => void refreshCurrentPath()}
                />
              </Show>
            }
          >
            {(record) => {
              const value = record();
              if (value.kind === "job") {
                const span = value.span;
                const failed = span.status === "error";
                const message = span.statusMessage?.trim() ?? "";
                const start = new Date(span.startedAt).getTime();
                return (
                  <>
                    <div class="gw-rr-head">
                      <div class="gw-rr-row">
                        <span class="gw-mark" data-size="40" style={{ "--gw-c": props.app.color }} aria-hidden="true">
                          <Icon name={props.app.icon} />
                        </span>
                        <div class="gw-rr-name">
                          <h1>{span.name}</h1>
                          <p class="gw-rr-meta">{[props.kindLabel, props.app.label, span.source].filter(Boolean).join(" · ")}</p>
                        </div>
                        <span class="gw-rr-acts">
                          <span class="gw-rr-close">
                            <Button variant="ghost" icon="x" label={t().closeRecord} href={props.closeHref} closes />
                          </span>
                        </span>
                      </div>
                      <Show when={failed}>
                        <div class="gw-rr-prob">
                          <span aria-hidden="true">
                            <Icon name="alert-circle" />
                          </span>
                          <span>
                            <b>{t().failedAfter({ duration: ms(span.durationMs) })}</b>
                            <Show when={message}>
                              <span>{message.split("\n")[0]}</span>
                            </Show>
                          </span>
                        </div>
                      </Show>
                      <dl class="gw-rr-facts">
                        <div>
                          <dt>{t().started}</dt>
                          <dd>{clock(span.startedAt)}</dd>
                        </div>
                        <div>
                          <dt>{t().duration}</dt>
                          <dd>{span.endedAt ? ms(span.durationMs) : t().running}</dd>
                        </div>
                        {/* the attempt where the run records it ("3 von 3"), else when it ended */}
                        <Show
                          when={attemptOf(span.attributes)}
                          fallback={
                            <div>
                              <dt>{t().ended}</dt>
                              <dd>{clock(span.endedAt)}</dd>
                            </div>
                          }
                        >
                          {(attempt) => (
                            <div>
                              <dt>{t().attempt}</dt>
                              <dd>{attempt()}</dd>
                            </div>
                          )}
                        </Show>
                      </dl>
                    </div>
                    <div class="gw-rr-body">
                      <section class="gw-rr-sec" aria-label={t().steps}>
                        <h2>
                          {t().steps} <em>{value.events.length}</em>
                        </h2>
                        <Show when={value.events.length > 0} fallback={<p class="gw-rr-empty">{t().noEvents}</p>}>
                          <ul class="gw-rr-steps">
                            <For each={value.events}>
                              {(event) => (
                                <li class="gw-rr-step" data-tone={event.severity === "error" ? "bad" : undefined}>
                                  <span aria-hidden="true">
                                    <Icon name={event.severity === "error" ? "circle-x" : "circle-check"} />
                                  </span>
                                  <span class="gw-rr-sn">
                                    {event.name}
                                    <Show when={event.body}>
                                      <small>{event.body}</small>
                                    </Show>
                                  </span>
                                  <span class="gw-rr-sd" title={when(event.occurredAt)}>
                                    {Number.isNaN(start)
                                      ? clock(event.occurredAt)
                                      : `+${ms(Math.max(0, new Date(event.occurredAt).getTime() - start))}`}
                                  </span>
                                </li>
                              )}
                            </For>
                          </ul>
                        </Show>
                      </section>
                      <Show when={message && (failed || message.includes("\n"))}>
                        <section class="gw-rr-sec" aria-label={t().error}>
                          <h2>{t().error}</h2>
                          <pre class="gw-rr-code">{message}</pre>
                        </section>
                      </Show>
                      <section class="gw-rr-sec" aria-label={t().technical}>
                        <h2>{t().technical}</h2>
                        <div class="gw-rr-kv">
                          <Facts
                            items={[
                              { label: t().run, value: span.spanId, mono: true },
                              {
                                label: t().traceId,
                                value: `${span.traceId}:${span.spanId}`,
                                mono: true,
                                copy: `${span.traceId}:${span.spanId}`,
                              },
                              { label: t().source, value: span.source },
                              { label: t().app, value: props.app.label },
                              { label: t().kind, value: props.kindLabel },
                              { label: t().started, value: when(span.startedAt) },
                              { label: t().ended, value: when(span.endedAt) },
                            ]}
                          />
                        </div>
                      </section>
                      <Show when={json(span.attributes)}>
                        {(data) => (
                          <section class="gw-rr-sec" aria-label={t().data}>
                            <h2>{t().data}</h2>
                            <pre class="gw-rr-code">{data()}</pre>
                          </section>
                        )}
                      </Show>
                    </div>
                  </>
                );
              }
              const item = value.item;
              const problem = item.errorMessage || item.errorCode;
              return (
                <>
                  <div class="gw-rr-head">
                    <div class="gw-rr-row">
                      <span class="gw-mark" data-size="40" style={{ "--gw-c": props.app.color }} aria-hidden="true">
                        <Icon name={props.app.icon} />
                      </span>
                      <div class="gw-rr-name">
                        <h1>{title()}</h1>
                        <p class="gw-rr-meta">{[props.kindLabel, props.app.label, item.recipientLabel].filter(Boolean).join(" · ")}</p>
                      </div>
                      <span class="gw-rr-acts">
                        <Show when={item.targetHref}>
                          {(target) => (
                            <Button icon="external-link" href={target()}>
                              {t().openTarget}
                            </Button>
                          )}
                        </Show>
                        <span class="gw-rr-close">
                          <Button variant="ghost" icon="x" label={t().closeRecord} href={props.closeHref} closes />
                        </span>
                      </span>
                    </div>
                    <Show when={problem}>
                      <div class="gw-rr-prob">
                        <span aria-hidden="true">
                          <Icon name="alert-circle" />
                        </span>
                        <span>
                          <b>{item.errorCode ?? t().error}</b>
                          <Show when={item.errorMessage}>
                            <span>{item.errorMessage}</span>
                          </Show>
                        </span>
                      </div>
                    </Show>
                    <dl class="gw-rr-facts">
                      <div>
                        <dt>{t().started}</dt>
                        <dd>{clock(item.createdAt)}</dd>
                      </div>
                      <div>
                        <dt>{t().status}</dt>
                        <dd>{item.status}</dd>
                      </div>
                      <div>
                        <dt>{t().attempts}</dt>
                        <dd>{String(item.attemptCount)}</dd>
                      </div>
                    </dl>
                  </div>
                  <div class="gw-rr-body">
                    <section class="gw-rr-sec" aria-label={t().technical}>
                      <h2>{t().technical}</h2>
                      <div class="gw-rr-kv">
                        <Facts
                          items={[
                            { label: t().recipient, value: item.recipientLabel ?? "—" },
                            { label: t().channel, value: [item.channel, item.destinationLabel].filter(Boolean).join(" · ") },
                            // only where the mail says more than the delivery, as in the list
                            ...(item.outgoingMailStatus && item.outgoingMailStatus !== "sent"
                              ? [{ label: t().mail, value: t().mailState({ status: item.outgoingMailStatus }) }]
                              : []),
                            { label: t().app, value: item.appId },
                            { label: t().started, value: when(item.createdAt) },
                            { label: t().ended, value: when(item.deliveredAt) },
                            { label: "ID", value: item.id, mono: true, copy: item.id },
                          ]}
                        />
                      </div>
                    </section>
                  </div>
                </>
              );
            }}
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
