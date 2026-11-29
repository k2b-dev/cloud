import { formatDateTime } from "@k2b/cloud/shared";
import { createSettingsDraft, oneStepFailure } from "@k2b/cloud/ssr/settings-draft";
import { useLocale } from "@k2b/ui";
import { useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import {
  type HealthApp,
  type HealthWebhook,
  type HealthWebhookInput,
  readHealthWebhookResponse,
  responseErrorMessage,
} from "../../frontend/health-webhook-queries";
import { gatewayOpsMessages } from "../../messages";
import { areaMessages } from "../_components/area-messages";

export const ALERTS_PATH = "/admin/observability/settings";
export const webhookHref = (id: string) => `${ALERTS_PATH}?webhook=${encodeURIComponent(id)}`;

export const SEND_ON = ["ok", "warn", "error", "recovery", "every_check"] as const;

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
 * One alert's draft for the detail column: its fields, their errors, save and test. An existing alert saves with the
 * button in the column's head; a new one is created there and then opens as itself. The draft registers with
 * `settingsSaveControls`. The alerts screen draws the fields (a port of the approved mockup, inside its Canvas).
 */
export const useWebhookForm = (props: { webhook: HealthWebhook | null; apps: HealthApp[]; timeZone: string }) => {
  const locale = useLocale();
  const t = () => areaMessages.resolve([locale()]).t;
  const g = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const [testing, setTesting] = createSignal(false);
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
      const saved = await readHealthWebhookResponse(response, g().unexpectedWebhookResponse);
      // A created alert opens as itself, so its address names it.
      if (!props.webhook) location.assign(webhookHref(saved.id));
      return toInput(saved);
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
  const sendLabel = (value: (typeof SEND_ON)[number]) =>
    ({ ok: g().ok, warn: g().warning, error: g().error, recovery: g().recovery, every_check: g().everyCheck })[value];
  const lastSent = () =>
    props.webhook?.lastSentAt
      ? t().lastTest({
          when: formatDateTime(props.webhook.lastSentAt, { locale: locale(), timeZone: props.timeZone }),
          status: props.webhook.lastError ? g().error : g().ok,
        })
      : t().neverSent;

  return { form, draft, edit, fieldError, disabled, test, testing, sendLabel, lastSent, toggle, SEND_ON };
};
