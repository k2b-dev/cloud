import { formatDateTime } from "@k2b/cloud/shared";
import { createSettingsDraft, oneStepFailure } from "@k2b/cloud/ssr/settings-draft";
import { useLocale } from "@k2b/ui";
import { Band, Bar, Button, Check, Choice, confirm, Dialog, Facts, Field, Input, Notice, Text, useToast } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import {
  type HealthApp,
  type HealthWebhook,
  type HealthWebhookInput,
  readCreatedHealthWebhookResponse,
  readHealthWebhookResponse,
  readHealthWebhookSecretResponse,
  responseErrorMessage,
} from "../../frontend/health-webhook-queries";
import { gatewayOpsMessages } from "../../messages";
import { PREVIOUS_SECRET_OVERLAP_HOURS } from "../../webhook-secret-overlap";
import { areaMessages } from "../_components/area-messages";
import { SettingsOutcome } from "../_components/SettingsOutcome";

export const ALERTS_PATH = "/admin/observability/settings";
export const webhookHref = (id: string) => `${ALERTS_PATH}?webhook=${encodeURIComponent(id)}`;

const SEND_ON = ["ok", "warn", "error", "recovery", "every_check"] as const;

export const newWebhook = (): HealthWebhookInput => ({
  name: "",
  url: "",
  method: "GET",
  enabled: true,
  scopeKind: "all",
  scopeAppIds: [],
  sendOn: ["error", "recovery"],
  minStatus: "error",
  repeatIntervalMs: 1_800_000,
  timeoutMs: 5000,
});

const toInput = (webhook: HealthWebhook): HealthWebhookInput => ({
  name: webhook.name,
  url: webhook.url,
  method: webhook.method,
  enabled: webhook.enabled,
  scopeKind: webhook.scopeKind,
  scopeAppIds: [...webhook.scopeAppIds],
  sendOn: [...webhook.sendOn],
  minStatus: webhook.minStatus,
  repeatIntervalMs: webhook.repeatIntervalMs,
  timeoutMs: webhook.timeoutMs,
});

const toggle = <T extends string>(items: T[], item: T, checked: boolean) =>
  checked ? [...new Set([...items, item])] : items.filter((value) => value !== item);

/**
 * One alert's fields in the detail column. An existing alert saves with the button in the column's head; a new one
 * is created there and then opens as itself. The draft registers with `settingsSaveControls`.
 */
export default function WebhookForm(props: { webhook: HealthWebhook | null; apps: HealthApp[]; timeZone: string }) {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const g = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const [testing, setTesting] = createSignal(false);
  const [renewing, setRenewing] = createSignal(false);
  /** A signing secret on screen, shown once; `then` is where a new alert opens once it is put away. */
  const [shown, setShown] = createSignal<{ secret: string; then?: string } | null>(null);
  const [overlapUntil, setOverlapUntil] = createSignal(props.webhook?.previousSecretValidUntil ?? null);
  const form = createSettingsDraft<HealthWebhookInput>({
    initial: props.webhook ? toInput(props.webhook) : newWebhook(),
    locale,
    // A new alert has nothing stored yet, so it can always be created once its fields are valid.
    pending: () => props.webhook === null,
    validate: (value): Record<string, string> => ({
      ...(value.name.trim() ? {} : { name: t().nameRequired }),
      ...(value.url.trim() ? {} : { url: t().urlRequired }),
    }),
    save: async (value) => {
      const response = props.webhook
        ? await apiClient.health.webhooks[":id"].$put({ param: { id: props.webhook.id }, json: value })
        : await apiClient.health.webhooks.$post({ json: value });
      if (!response.ok)
        throw oneStepFailure(
          response.status,
          (await response.json().catch(() => null)) as { message?: string } | null,
          g().saveWebhookFailed,
        );
      if (props.webhook) return toInput(await readHealthWebhookResponse(response, g().unexpectedWebhookResponse));
      // A created alert shows its signing secret once, then opens as itself, so its address names it.
      const created = await readCreatedHealthWebhookResponse(response, g().unexpectedWebhookResponse);
      setShown({ secret: created.secret, then: webhookHref(created.id) });
      return toInput(created);
    },
  });
  const draft = () => form.draft();
  // A field says what is missing once the person has been in it, not before the first word.
  const [edited, setEdited] = createSignal<ReadonlySet<string>>(new Set());
  const edit = (field: "name" | "url", value: string) => {
    if (!edited().has(field)) setEdited(new Set([...edited(), field]));
    form.update({ [field]: value });
  };
  const fieldError = (field: "name" | "url") => (edited().has(field) ? form.errors()[field] : undefined);
  const disabled = () => form.saving();

  const test = async () => {
    if (testing() || !props.webhook) return;
    setTesting(true);
    try {
      const response = await apiClient.health.webhooks[":id"].test.$post({ param: { id: props.webhook.id } });
      if (!response.ok) throw new Error(await responseErrorMessage(response, g().testWebhookFailed));
      toast(g().webhookTestSubmitted, { status: "ok" });
    } catch (error) {
      toast(error instanceof Error ? error.message : g().testWebhookFailed, { status: "bad" });
    } finally {
      setTesting(false);
    }
  };
  const renew = async () => {
    if (renewing() || !props.webhook) return;
    if (
      !(await confirm({
        title: t().renewSecretTitle,
        description: t().renewSecretConfirm({ hours: PREVIOUS_SECRET_OVERLAP_HOURS }),
        confirm: t().renewSecret,
      }))
    )
      return;
    setRenewing(true);
    try {
      const response = await apiClient.health.webhooks[":id"].secret.$post({ param: { id: props.webhook.id } });
      if (!response.ok) throw new Error(await responseErrorMessage(response, t().renewSecretFailed));
      const renewed = await readHealthWebhookSecretResponse(response, g().unexpectedWebhookResponse);
      setOverlapUntil(renewed.previousSecretValidUntil);
      setShown({ secret: renewed.secret });
    } catch (error) {
      toast(error instanceof Error ? error.message : t().renewSecretFailed, { status: "bad" });
    } finally {
      setRenewing(false);
    }
  };
  const putAway = () => {
    const then = shown()?.then;
    setShown(null);
    if (then) location.assign(then);
  };
  const signingHint = () => {
    const until = overlapUntil();
    return until
      ? `${t().signingHint} ${t().signingOverlap({ when: formatDateTime(until, { locale: locale(), timeZone: props.timeZone }) })}`
      : t().signingHint;
  };
  const sendLabel = (value: (typeof SEND_ON)[number]) =>
    ({ ok: g().ok, warn: g().warning, error: g().error, recovery: g().recovery, every_check: g().everyCheck })[value];
  const lastSent = () =>
    props.webhook?.lastSentAt
      ? t().lastTest({
          when: formatDateTime(props.webhook.lastSentAt, { locale: locale(), timeZone: props.timeZone }),
          status: props.webhook.lastError ? g().error : g().ok,
        })
      : t().neverSent;

  return (
    <>
      <SettingsOutcome outcome={form.outcome()} onRetry={() => void form.save()} />
      <Show when={props.webhook?.lastError}>
        {(error) => (
          <Notice tone="bad" title={g().error}>
            {error()}
          </Notice>
        )}
      </Show>
      <Band>
        <Check
          switch
          label={g().enabled}
          checked={draft().enabled}
          onChange={(enabled) => form.update({ enabled })}
          disabled={disabled()}
        />
        <Field label={g().name} hint={g().webhookNameDescription} error={fieldError("name")}>
          <Input value={draft().name} onInput={(name) => edit("name", name)} disabled={disabled()} />
        </Field>
        <Field label="URL" hint={g().urlDescription} error={fieldError("url")}>
          <Input type="url" value={draft().url} onInput={(url) => edit("url", url)} disabled={disabled()} />
        </Field>
        <Field label={g().method} hint={g().methodDescription}>
          <Choice
            name="method"
            options={[
              { value: "GET", label: "GET ping" },
              { value: "POST", label: "POST JSON" },
            ]}
            value={draft().method}
            onChange={(method) => form.update({ method: method === "POST" ? "POST" : "GET" })}
            disabled={disabled()}
          />
        </Field>
      </Band>
      <Band>
        <Field label={g().minimumStatus} hint={g().minimumStatusDescription}>
          <Choice
            name="minStatus"
            options={[
              { value: "ok", label: g().ok },
              { value: "warn", label: g().warning },
              { value: "error", label: g().error },
            ]}
            value={draft().minStatus}
            onChange={(minStatus) => form.update({ minStatus: minStatus === "ok" ? "ok" : minStatus === "warn" ? "warn" : "error" })}
            disabled={disabled()}
          />
        </Field>
        <Field label={g().sendWhen} hint={g().sendWhenDescription}>
          <For each={SEND_ON}>
            {(value) => (
              <Check
                label={sendLabel(value)}
                checked={draft().sendOn.includes(value)}
                onChange={(checked) => form.update({ sendOn: toggle(draft().sendOn, value, checked) })}
                disabled={disabled()}
              />
            )}
          </For>
        </Field>
        <Field label={g().repeatInterval} hint={g().repeatIntervalDescription} optional="min">
          <Input
            type="number"
            min={1}
            value={String(Math.round(draft().repeatIntervalMs / 60_000))}
            onInput={(minutes) => form.update({ repeatIntervalMs: Math.max(1, Number(minutes) || 1) * 60_000 })}
            disabled={disabled()}
          />
        </Field>
      </Band>
      <Band>
        <Field label={g().scope} hint={g().scopeDescription}>
          <Choice
            name="scope"
            options={[
              { value: "all", label: g().allApps },
              { value: "include", label: g().selectedOnly },
              { value: "exclude", label: g().excludeSelected },
            ]}
            value={draft().scopeKind}
            onChange={(scopeKind) =>
              form.update({ scopeKind: scopeKind === "include" ? "include" : scopeKind === "exclude" ? "exclude" : "all" })
            }
            disabled={disabled()}
          />
        </Field>
        <Show when={draft().scopeKind !== "all"}>
          <Field label={g().apps}>
            <For each={props.apps}>
              {(app) => (
                <Check
                  label={app.name}
                  checked={draft().scopeAppIds.includes(app.id)}
                  onChange={(checked) => form.update({ scopeAppIds: toggle(draft().scopeAppIds, app.id, checked) })}
                  disabled={disabled()}
                />
              )}
            </For>
          </Field>
        </Show>
      </Band>
      <Show when={props.webhook}>
        <Band label={t().signing}>
          <Bar
            start={<Text weight="strong">{t().signing}</Text>}
            end={
              <Button icon="key" busy={renewing()} disabled={form.saving()} onClick={() => void renew()}>
                {t().renewSecret}
              </Button>
            }
          />
          <Text type="meta" muted>
            {signingHint()}
          </Text>
        </Band>
      </Show>
      <Dialog
        title={t().secretTitle}
        open={shown() !== null}
        // The secret is shown once: a stray touch must not lose it.
        dismissible={false}
        onOpenChange={(open) => {
          if (!open) putAway();
        }}
        foot={
          <Button variant="primary" onClick={putAway}>
            {t().done}
          </Button>
        }
      >
        <Notice tone="warn">{t().secretCopyOnce}</Notice>
        <Facts items={[{ label: t().secretLabel, value: shown()?.secret ?? "", mono: true, copy: shown()?.secret ?? "" }]} />
      </Dialog>
      <Show when={props.webhook}>
        <Bar
          start={
            <Text type="meta" muted>
              {lastSent()}
            </Text>
          }
          end={
            <Button icon="plug" busy={testing()} disabled={form.saving()} onClick={() => void test()}>
              {g().test}
            </Button>
          }
        />
      </Show>
    </>
  );
}
