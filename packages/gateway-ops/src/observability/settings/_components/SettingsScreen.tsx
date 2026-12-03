import { formatDateTime } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Check, confirm, Empty, Failed, Icon, Input, Menu, type NavProps, Pane, Select, useToast } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { type HealthApp, type HealthWebhook, responseErrorMessage } from "../../../frontend/health-webhook-queries";
import { gatewayOpsMessages } from "../../../messages";
import { afterMenu } from "../../_components/after-menu";
import { areaMessages } from "../../_components/area-messages";
import { SettingsOutcome } from "../../_components/SettingsOutcome";
import { SettingsSaveBar } from "../../_components/SettingsSaveBar";
import { ALERTS_PATH, SEND_ON, useWebhookForm, webhookHref } from "../WebhookForm";
import { SettingsTabs } from "./SettingsTabs";

export type SettingsScreenProps = {
  nav: NavProps;
  timeZone: string;
  /** The first alerts in name order; null when they could not be read. */
  webhooks: HealthWebhook[] | null;
  /** More alerts exist than the list shows. */
  more: boolean;
  /** The open alert, read on its own, so one beyond the list opens too. */
  openWebhook: HealthWebhook | null;
  apps: HealthApp[];
  /** The open alert: an id, "new" for the form of a new one, or null. */
  open: string | null;
};

type Tone = "bad" | "warn" | "off" | undefined;

const toneOf = (webhook: HealthWebhook): Tone =>
  !webhook.enabled ? "off" : webhook.lastError ? "bad" : webhook.lastStatus === "warn" ? "warn" : undefined;

/** The host and path of a webhook's address, as the mockup shows it; the address itself when it does not parse. */
const shortOf = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
};

/**
 * Alerts, ported from the approved mockup (cloud-dev/v2-gwops-rest v7, 04-alerts): the alerts as rows with their state
 * as a dot and a word, the open one beside them with a tinted head (its sign, name, target, problem and three facts,
 * the save bar), then its settings as rows (label and hint left, the control at a fixed width) and its last delivery.
 */
export default function SettingsScreen(props: SettingsScreenProps) {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const g = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const add = () => ({ label: t().addWebhook, icon: "plus", href: webhookHref("new") });
  const selected = () =>
    props.open && props.open !== "new" ? (props.webhooks?.find((row) => row.id === props.open) ?? props.openWebhook) : null;
  const remove = async (webhook: HealthWebhook) => {
    if (
      !(await confirm({
        title: g().deleteWebhookTitle,
        description: g().deleteWebhookConfirm({ name: webhook.name }),
        confirm: t().deleteAlert,
      }))
    )
      return;
    const response = await apiClient.health.webhooks[":id"].$delete({ param: { id: webhook.id } });
    if (!response.ok) {
      toast(await responseErrorMessage(response, g().deleteWebhookFailed), { status: "bad" });
      return;
    }
    location.assign(ALERTS_PATH);
  };
  const appsOf = (webhook: { scopeKind: HealthWebhook["scopeKind"]; scopeAppIds: string[] }) =>
    webhook.scopeKind === "include"
      ? t().appsSelected({ count: webhook.scopeAppIds.length })
      : webhook.scopeKind === "exclude"
        ? t().appsExcept({ count: webhook.scopeAppIds.length })
        : g().allApps;
  const minimumOf = (status: HealthWebhook["minStatus"]) => (status === "ok" ? g().ok : status === "warn" ? g().warning : g().error);
  const stateWord = (webhook: HealthWebhook) => {
    const tone = toneOf(webhook);
    return tone === "off" ? t().stateOff : tone === "bad" ? t().stateFailed : tone === "warn" ? g().warning : t().stateDelivered;
  };
  const when = (value: string | null | undefined) => (value ? formatDateTime(value, { locale: locale(), timeZone: props.timeZone }) : "—");
  return (
    <AdminWorkspace
      nav={props.nav}
      detail={props.open ? 520 : undefined}
      primary={props.open ? undefined : add()}
      head={
        <Bar
          start={<SettingsTabs current="alerts" alerts={props.webhooks?.length} />}
          end={
            <Button floats={!props.open} icon="plus" href={webhookHref("new")}>
              {t().addWebhook}
            </Button>
          }
        />
      }
    >
      <Pane.Split>
        <Pane label={t().alerts} width={{ min: 300, default: 380 }}>
          <Show
            when={props.webhooks}
            fallback={<Failed text={`${t().loadFailed} ${t().loadFailedKeep}`} onRetry={() => location.reload()} />}
          >
            {(webhooks) => (
              <Show when={webhooks().length > 0} fallback={<Empty icon="webhook" text={t().noWebhooksDetail} action={add()} />}>
                <Canvas label={t().alerts}>
                  <ul class="gw-al-list" aria-label={t().alerts}>
                    <For each={webhooks()}>
                      {(webhook) => (
                        <li>
                          <a class="gw-al-r" href={webhookHref(webhook.id)} aria-current={webhook.id === props.open ? "page" : undefined}>
                            <span class="gw-al-mark" data-size="28" aria-hidden="true">
                              <Icon name="webhook" />
                            </span>
                            <span class="gw-al-main">
                              <b>{webhook.name}</b>
                              {/* a failing alert says why in its row; else its target */}
                              <Show
                                when={webhook.enabled && webhook.lastError}
                                fallback={<span class="gw-mono">{shortOf(webhook.url)}</span>}
                              >
                                {(error) => <span class="gw-al-why">{error()}</span>}
                              </Show>
                            </span>
                            <span class="gw-al-state" data-tone={toneOf(webhook)}>
                              <span class="gw-al-dot" data-tone={toneOf(webhook)} />
                              {stateWord(webhook)}
                            </span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                  <Show when={props.more}>
                    <p class="gw-al-more">{t().alertsFirst({ count: webhooks().length })}</p>
                  </Show>
                </Canvas>
              </Show>
            )}
          </Show>
        </Pane>
        <Show when={props.open}>
          <Pane detail label={selected()?.name ?? t().addWebhook} back={{ label: t().alerts, href: ALERTS_PATH }}>
            <Show
              when={props.open === "new" || selected()}
              fallback={
                <Empty
                  icon="webhook-off"
                  text={`${t().webhookGone}. ${t().webhookGoneDetail}`}
                  action={{ label: t().alerts, href: ALERTS_PATH }}
                />
              }
            >
              {(_open) => {
                const webhook = selected();
                const f = useWebhookForm({ webhook, apps: props.apps, timeZone: props.timeZone });
                return (
                  <Canvas label={webhook?.name ?? t().addWebhook}>
                    <div class="gw-al">
                      {/* the open alert's head: its sign, name and target, its problem in red, three facts, the save bar */}
                      <div class="gw-al-head">
                        <div class="gw-al-row">
                          <span class="gw-al-mark" data-size="40" data-tone={webhook ? toneOf(webhook) : undefined} aria-hidden="true">
                            <Icon name="webhook" />
                          </span>
                          <div class="gw-al-name">
                            <h1>{webhook?.name || f.draft().name || t().addWebhook}</h1>
                            <Show when={webhook}>{(open) => <p class="gw-mono">{shortOf(open().url)}</p>}</Show>
                          </div>
                          <span class="gw-al-acts">
                            <SettingsSaveBar primary={false} />
                            <Show when={webhook}>
                              {(open) => (
                                <Menu
                                  label={g().actions}
                                  items={[
                                    { label: t().deleteAlert, icon: "trash", danger: true, onClick: afterMenu(() => remove(open())) },
                                  ]}
                                />
                              )}
                            </Show>
                            <span class="gw-al-close">
                              <Button variant="ghost" icon="x" label={g().close} href={ALERTS_PATH} />
                            </span>
                          </span>
                        </div>
                        <Show when={webhook?.enabled && webhook.lastError}>
                          {(error) => (
                            <div class="gw-al-prob">
                              <span aria-hidden="true">
                                <Icon name="alert-circle" />
                              </span>
                              <span>
                                <b>{t().alertFailing}</b>
                                <span>
                                  {[error(), webhook?.lastSentAt ? `${t().deliveryAttempted} ${when(webhook.lastSentAt)}` : ""]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              </span>
                            </div>
                          )}
                        </Show>
                        <dl class="gw-al-facts">
                          <div>
                            <dt>{g().apps}</dt>
                            <dd>{appsOf(f.draft())}</dd>
                          </div>
                          <div>
                            <dt>{g().minimumStatus}</dt>
                            <dd>{minimumOf(f.draft().minStatus)}</dd>
                          </div>
                          <div>
                            <dt>{g().method}</dt>
                            <dd>{f.draft().method}</dd>
                          </div>
                        </dl>
                      </div>

                      <div class="gw-al-body">
                        <SettingsOutcome outcome={f.form.outcome()} onRetry={() => void f.form.save()} />
                        <section class="gw-al-sec" aria-label={t().alertSection}>
                          <h2>{t().alertSection}</h2>
                          <div class="gw-al-set">
                            <div class="gw-al-sl">
                              <b>{g().name}</b>
                              <span>{g().webhookNameDescription}</span>
                            </div>
                            <div class="gw-al-ctl">
                              <Input
                                label={g().name}
                                value={f.draft().name}
                                onInput={(name) => f.edit("name", name)}
                                disabled={f.disabled()}
                              />
                              <Show when={f.fieldError("name")}>
                                {(error) => (
                                  <p class="gw-al-err" role="alert">
                                    {error()}
                                  </p>
                                )}
                              </Show>
                            </div>
                          </div>
                          <div class="gw-al-set">
                            <div class="gw-al-sl">
                              <b>{t().alertTarget}</b>
                              <span>{g().urlDescription}</span>
                            </div>
                            <div class="gw-al-ctl">
                              <Input
                                type="url"
                                label={t().alertTarget}
                                value={f.draft().url}
                                onInput={(url) => f.edit("url", url)}
                                disabled={f.disabled()}
                              />
                              <Show when={f.fieldError("url")}>
                                {(error) => (
                                  <p class="gw-al-err" role="alert">
                                    {error()}
                                  </p>
                                )}
                              </Show>
                            </div>
                          </div>
                          <div class="gw-al-set">
                            <div class="gw-al-sl">
                              <b>{g().apps}</b>
                              <span>{g().scopeDescription}</span>
                            </div>
                            <div class="gw-al-ctl">
                              <Select
                                label={g().scope}
                                options={[
                                  { value: "all", label: g().allApps },
                                  { value: "include", label: g().selectedOnly },
                                  { value: "exclude", label: g().excludeSelected },
                                ]}
                                value={f.draft().scopeKind}
                                onChange={(scopeKind) =>
                                  f.form.update({
                                    scopeKind: scopeKind === "include" ? "include" : scopeKind === "exclude" ? "exclude" : "all",
                                  })
                                }
                                disabled={f.disabled()}
                              />
                              <Show when={f.draft().scopeKind !== "all"}>
                                <div class="gw-al-checks" role="group" aria-label={g().apps}>
                                  <For each={props.apps}>
                                    {(app) => (
                                      <Check
                                        label={app.name}
                                        checked={f.draft().scopeAppIds.includes(app.id)}
                                        onChange={(checked) =>
                                          f.form.update({ scopeAppIds: f.toggle(f.draft().scopeAppIds, app.id, checked) })
                                        }
                                        disabled={f.disabled()}
                                      />
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </div>
                          </div>
                          <div class="gw-al-set">
                            <div class="gw-al-sl">
                              <b>{g().minimumStatus}</b>
                              <span>{g().minimumStatusDescription}</span>
                            </div>
                            <div class="gw-al-ctl">
                              <Select
                                label={g().minimumStatus}
                                options={[
                                  { value: "ok", label: g().ok },
                                  { value: "warn", label: g().warning },
                                  { value: "error", label: g().error },
                                ]}
                                value={f.draft().minStatus}
                                onChange={(minStatus) =>
                                  f.form.update({ minStatus: minStatus === "ok" ? "ok" : minStatus === "warn" ? "warn" : "error" })
                                }
                                disabled={f.disabled()}
                              />
                            </div>
                          </div>
                          <div class="gw-al-set">
                            <div class="gw-al-sl">
                              <b>{g().enabled}</b>
                              <span>{t().enabledHint}</span>
                            </div>
                            <div class="gw-al-ctl">
                              <Check
                                switch
                                label={g().enabled}
                                checked={f.draft().enabled}
                                onChange={(enabled) => f.form.update({ enabled })}
                                disabled={f.disabled()}
                              />
                            </div>
                          </div>
                          {/* the rarer settings stay one press away; closed, they keep their values (they stay in the page) */}
                          <details class="gw-al-adv">
                            <summary>{t().advanced}</summary>
                            <div class="gw-al-set">
                              <div class="gw-al-sl">
                                <b>{g().method}</b>
                                <span>{g().methodDescription}</span>
                              </div>
                              <div class="gw-al-ctl">
                                <Select
                                  label={g().method}
                                  options={[
                                    { value: "GET", label: "GET ping" },
                                    { value: "POST", label: "POST JSON" },
                                  ]}
                                  value={f.draft().method}
                                  onChange={(method) => f.form.update({ method: method === "POST" ? "POST" : "GET" })}
                                  disabled={f.disabled()}
                                />
                              </div>
                            </div>
                            <div class="gw-al-set">
                              <div class="gw-al-sl">
                                <b>{g().sendWhen}</b>
                                <span>{g().sendWhenDescription}</span>
                              </div>
                              <div class="gw-al-ctl">
                                <div class="gw-al-checks" role="group" aria-label={g().sendWhen}>
                                  <For each={SEND_ON}>
                                    {(value) => (
                                      <Check
                                        label={f.sendLabel(value)}
                                        checked={f.draft().sendOn.includes(value)}
                                        onChange={(checked) => f.form.update({ sendOn: f.toggle(f.draft().sendOn, value, checked) })}
                                        disabled={f.disabled()}
                                      />
                                    )}
                                  </For>
                                </div>
                              </div>
                            </div>
                            <div class="gw-al-set">
                              <div class="gw-al-sl">
                                <b>{g().repeatInterval} (min)</b>
                                <span>{g().repeatIntervalDescription}</span>
                              </div>
                              <div class="gw-al-ctl">
                                <Input
                                  type="number"
                                  min={1}
                                  label={g().repeatInterval}
                                  value={String(Math.round(f.draft().repeatIntervalMs / 60_000))}
                                  onInput={(minutes) => f.form.update({ repeatIntervalMs: Math.max(1, Number(minutes) || 1) * 60_000 })}
                                  disabled={f.disabled()}
                                />
                              </div>
                            </div>
                          </details>
                        </section>
                        <Show when={webhook}>
                          {(open) => (
                            <section class="gw-al-sec" aria-label={t().lastDelivery}>
                              <div class="gw-al-sechead">
                                <h2>{t().lastDelivery}</h2>
                                <Button icon="plug" busy={f.testing()} disabled={f.form.saving()} onClick={() => void f.test()}>
                                  {g().test}
                                </Button>
                              </div>
                              <dl class="gw-al-kv">
                                <dt>{t().deliveryState}</dt>
                                <dd>
                                  <span class="gw-al-state" data-tone={open().lastError ? "bad" : open().lastSentAt ? undefined : "off"}>
                                    <span class="gw-al-dot" data-tone={open().lastError ? "bad" : undefined} />
                                    {open().lastError ?? (open().lastSentAt ? t().stateDelivered : t().neverSent)}
                                  </span>
                                </dd>
                                <dt>{t().deliveryAttempted}</dt>
                                <dd>{when(open().lastSentAt)}</dd>
                                <dt>{g().method}</dt>
                                <dd class="gw-mono">{open().method === "POST" ? "POST JSON" : "GET ping"}</dd>
                              </dl>
                            </section>
                          )}
                        </Show>
                      </div>
                    </div>
                  </Canvas>
                );
              }}
            </Show>
          </Pane>
        </Show>
      </Pane.Split>
    </AdminWorkspace>
  );
}
