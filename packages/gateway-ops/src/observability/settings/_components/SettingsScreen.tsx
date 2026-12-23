import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { settingsSaveControls } from "@k2b/cloud/ssr/settings-draft";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  confirm,
  Empty,
  Failed,
  Illustration,
  List,
  Menu,
  type NavProps,
  Pane,
  RecordHead,
  Row,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { type HealthApp, type HealthWebhook, responseErrorMessage } from "../../../frontend/health-webhook-queries";
import { gatewayOpsMessages } from "../../../messages";
import { afterMenu } from "../../_components/after-menu";
import { areaMessages } from "../../_components/area-messages";
import { SettingsSaveBar, SettingsSaveDeeds, useSettingsSaveFact } from "../../_components/SettingsSaveBar";
import WebhookForm, { ALERTS_PATH, webhookHref } from "../WebhookForm";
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

const statusOf = (webhook: HealthWebhook) =>
  !webhook.enabled ? null : webhook.lastError ? ("bad" as const) : webhook.lastStatus === "warn" ? ("warn" as const) : ("ok" as const);

/** The host of a webhook's address, as its short identifier; the address itself when it does not parse. */
const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

/** Alerts on v2: the list of health webhooks, the open one (or a new one) beside it. */
export default function SettingsScreen(props: SettingsScreenProps) {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const g = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  // an open alert saves from its record's head: the draft's state stands first among its facts
  const saveFact = useSettingsSaveFact();
  const add = () => ({ label: t().addWebhook, icon: "plus", href: webhookHref("new") });
  const selected = () =>
    props.open && props.open !== "new" ? (props.webhooks?.find((row) => row.id === props.open) ?? props.openWebhook) : null;
  const remove = async (webhook: HealthWebhook) => {
    if (
      !(await confirm({
        title: g().deleteWebhookTitle,
        description: g().deleteWebhookConfirm({ name: webhook.name }),
        confirm: t().deleteAlert,
        danger: true,
      }))
    )
      return;
    const response = await apiClient.health.webhooks[":id"].$delete({ param: { id: webhook.id } });
    if (!response.ok) {
      toast(await responseErrorMessage(response, g().deleteWebhookFailed), { status: "bad" });
      return;
    }
    // Changes to an alert that is gone have nowhere to be saved.
    settingsSaveControls()?.discard();
    void swapPage(ALERTS_PATH);
  };
  const appsOf = (webhook: HealthWebhook) =>
    webhook.scopeKind === "include"
      ? t().appsSelected({ count: webhook.scopeAppIds.length })
      : webhook.scopeKind === "exclude"
        ? t().appsExcept({ count: webhook.scopeAppIds.length })
        : g().allApps;
  const minimumOf = (webhook: HealthWebhook) =>
    webhook.minStatus === "ok" ? g().ok : webhook.minStatus === "warn" ? g().warning : g().error;
  const statusWord = (webhook: HealthWebhook) => {
    const status = statusOf(webhook);
    return status === null ? g().disabled : status === "bad" ? g().error : status === "warn" ? g().warning : g().ok;
  };
  return (
    <AdminWorkspace
      nav={props.nav}
      detail={props.open ? 480 : undefined}
      primary={props.open ? undefined : add()}
      head={
        <Bar
          start={<SettingsTabs current="alerts" />}
          end={
            <Button variant={props.open ? undefined : "primary"} floats={!props.open} icon="plus" href={webhookHref("new")}>
              {t().addWebhook}
            </Button>
          }
        />
      }
    >
      <Pane.Split>
        {/* without a list there is nothing to stand beside: the state takes the whole page and its middle */}
        <Pane label={t().alerts} width={props.webhooks?.length || props.open ? { min: 300, default: 380 } : undefined}>
          <Show
            when={props.webhooks}
            fallback={
              <Failed
                illustration={<Illustration name="error" />}
                text={`${t().loadFailed} ${t().loadFailedKeep}`}
                onRetry={() => void refreshCurrentPath()}
              />
            }
          >
            {(webhooks) => (
              <Show
                when={webhooks().length > 0}
                fallback={<Empty fill illustration={<Illustration name="welcome" />} text={t().noWebhooks} inlineAction={add()} />}
              >
                <List label={t().alerts}>
                  <For each={webhooks()}>
                    {(webhook) => (
                      <Row
                        icon="webhook"
                        lines={[webhook.name, webhook.lastError ?? webhook.url]}
                        current={webhook.id === props.open}
                        href={webhookHref(webhook.id)}
                        end={(() => {
                          const status = statusOf(webhook);
                          return status ? <Chip status={status}>{statusWord(webhook)}</Chip> : <Chip>{statusWord(webhook)}</Chip>;
                        })()}
                      />
                    )}
                  </For>
                </List>
                <Show when={props.more}>
                  <Text type="meta" muted>
                    {t().alertsFirst({ count: webhooks().length })}
                  </Text>
                </Show>
              </Show>
            )}
          </Show>
        </Pane>
        <Show when={props.open}>
          <Pane
            detail
            // an open alert is a record whose head scrolls away; a new one has no record yet and keeps its bar
            headScrolls={Boolean(selected())}
            label={selected()?.name ?? t().addWebhook}
            back={{ label: t().alerts, href: ALERTS_PATH }}
            head={
              <Show
                when={selected()}
                fallback={
                  <Bar
                    start={<Text type="lead">{t().addWebhook}</Text>}
                    end={
                      <>
                        <Show when={props.open === "new"}>
                          <SettingsSaveBar primary={false} />
                        </Show>
                        <Button variant="ghost" icon="x" label={g().close} href={ALERTS_PATH} closes />
                      </>
                    }
                  />
                }
              >
                {(webhook) => (
                  <RecordHead
                    mark={{ icon: "webhook" }}
                    name={webhook().name}
                    meta={hostOf(webhook().url)}
                    facts={[
                      saveFact(),
                      { label: g().apps, value: appsOf(webhook()) },
                      { label: g().minimumStatus, value: minimumOf(webhook()) },
                      { label: g().method, value: webhook().method },
                    ]}
                    // a problem stands in the head, in red, with the reason the target gave
                    note={
                      webhook().enabled && webhook().lastError
                        ? { tone: "bad", icon: "alert-triangle", title: t().alertFailing, text: webhook().lastError ?? undefined }
                        : undefined
                    }
                    actions={
                      <>
                        <SettingsSaveDeeds />
                        <Menu
                          label={g().actions}
                          items={[{ label: t().deleteAlert, icon: "trash", danger: true, onClick: afterMenu(() => remove(webhook())) }]}
                        />
                        <Button variant="ghost" icon="x" label={g().close} href={ALERTS_PATH} closes />
                      </>
                    }
                  />
                )}
              </Show>
            }
          >
            <Show
              when={props.open === "new" || selected()}
              fallback={
                <Empty
                  illustration={<Illustration name="missing" />}
                  text={`${t().webhookGone}. ${t().webhookGoneDetail}`}
                  inlineAction={{ label: t().alerts, href: ALERTS_PATH }}
                />
              }
            >
              <WebhookForm webhook={selected()} apps={props.apps} timeZone={props.timeZone} />
            </Show>
          </Pane>
        </Show>
      </Pane.Split>
    </AdminWorkspace>
  );
}
