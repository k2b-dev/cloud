import { lazySync, sql } from "@k2b/cloud";
import { audit, createAllowedNetworkFetch, logger, secrets, trace } from "@k2b/cloud/services";
import { NetworkTargetBlockedError } from "@k2b/cloud/services/network-security";
import { parseNetworkAllowlistEnv } from "@k2b/cloud/shared";
import type { Worker } from "@k2b/sync";
import { app } from "./config";
import { buildGatewayHealth, type GatewayHealth, type GatewayHealthStatus, scopeGatewayHealth } from "./health";
import { PREVIOUS_SECRET_OVERLAP_HOURS } from "./webhook-secret-overlap";
import { generateWebhookSecret, webhookSignatureHeaders } from "./webhook-signing";

export const webhookAllowlist = async () =>
  parseNetworkAllowlistEnv("gateway.webhook_allowed_targets", await app.settings.get("gateway.webhook_allowed_targets"));

const log = logger("gateway:webhooks");
const MAX_REPEAT_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type HealthWebhook = {
  id: string;
  name: string;
  url: string;
  method: "GET" | "POST";
  enabled: boolean;
  scopeKind: "all" | "include" | "exclude";
  scopeAppIds: string[];
  sendOn: ("ok" | "warn" | "error" | "recovery" | "every_check")[];
  minStatus: GatewayHealthStatus;
  repeatIntervalMs: number;
  timeoutMs: number;
  lastStatus: GatewayHealthStatus | null;
  lastSentAt: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  deliveryCount: number;
  failureCount: number;
  /** Until when the secret before the last renewal still signs; null outside a renewal. Secrets themselves never leave the server after they were shown. */
  previousSecretValidUntil: string | null;
};

/** The answer to creating an alert or renewing its secret: the only time the signing secret is returned. */
export type HealthWebhookSecret = { secret: string; previousSecretValidUntil: string | null };

type DbWebhook = {
  id: string;
  name: string;
  url: string;
  method: string;
  enabled: boolean;
  scope_kind: string;
  scope_app_ids: unknown;
  send_on: unknown;
  min_status: string;
  repeat_interval_ms: number;
  timeout_ms: number;
  last_status: string | null;
  last_sent_at: Date | string | null;
  last_success_at: Date | string | null;
  last_error_at: Date | string | null;
  last_error: string | null;
  delivery_count: number;
  failure_count: number;
  previous_signing_secret_expires_at: Date | string | null;
};

export type HealthWebhookInput = Omit<
  HealthWebhook,
  | "id"
  | "lastStatus"
  | "lastSentAt"
  | "lastSuccessAt"
  | "lastErrorAt"
  | "lastError"
  | "deliveryCount"
  | "failureCount"
  | "previousSecretValidUntil"
>;

const asIso = (value: Date | string | null) => (value ? new Date(value).toISOString() : null);
const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
export const isHealthWebhookId = (id: string): boolean => UUID_RE.test(id);

export class HealthWebhookInputError extends Error {
  constructor(readonly code: "url_protocol" | "name_required") {
    super(code);
    this.name = "HealthWebhookInputError";
  }
}

const mapWebhook = (row: DbWebhook): HealthWebhook => ({
  id: row.id,
  name: row.name,
  url: row.url,
  method: row.method === "POST" ? "POST" : "GET",
  enabled: row.enabled,
  scopeKind: row.scope_kind === "include" || row.scope_kind === "exclude" ? row.scope_kind : "all",
  scopeAppIds: asStringArray(row.scope_app_ids),
  sendOn: asStringArray(row.send_on).filter((item): item is HealthWebhook["sendOn"][number] =>
    ["ok", "warn", "error", "recovery", "every_check"].includes(item),
  ),
  minStatus: row.min_status === "warn" || row.min_status === "error" ? row.min_status : "ok",
  repeatIntervalMs: row.repeat_interval_ms,
  timeoutMs: row.timeout_ms,
  lastStatus: row.last_status === "ok" || row.last_status === "warn" || row.last_status === "error" ? row.last_status : null,
  lastSentAt: asIso(row.last_sent_at),
  lastSuccessAt: asIso(row.last_success_at),
  lastErrorAt: asIso(row.last_error_at),
  lastError: row.last_error,
  deliveryCount: row.delivery_count,
  failureCount: row.failure_count,
  previousSecretValidUntil:
    row.previous_signing_secret_expires_at && new Date(row.previous_signing_secret_expires_at).getTime() > Date.now()
      ? asIso(row.previous_signing_secret_expires_at)
      : null,
});

export const normalizeHealthWebhookInput = (input: HealthWebhookInput): HealthWebhookInput => {
  const url = new URL(input.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new HealthWebhookInputError("url_protocol");
  const name = input.name.trim();
  if (!name) throw new HealthWebhookInputError("name_required");
  const repeatIntervalMs = Number.isFinite(input.repeatIntervalMs)
    ? Math.max(60_000, Math.min(MAX_REPEAT_INTERVAL_MS, Math.trunc(input.repeatIntervalMs)))
    : 1_800_000;
  const timeoutMs = Number.isFinite(input.timeoutMs) ? Math.max(1000, Math.min(30_000, Math.trunc(input.timeoutMs))) : 5000;
  return {
    ...input,
    name,
    url: url.toString(),
    method: input.method === "POST" ? "POST" : "GET",
    scopeKind: input.scopeKind === "include" || input.scopeKind === "exclude" ? input.scopeKind : "all",
    scopeAppIds: Array.from(new Set(input.scopeAppIds.map((id) => id.trim()).filter(Boolean))),
    sendOn: input.sendOn.length > 0 ? input.sendOn : ["error", "recovery"],
    minStatus: input.minStatus,
    repeatIntervalMs,
    timeoutMs,
  };
};

/** Every alert, or at most `limit` in name order for a page that shows them; delivery always reads them all. */
export const listHealthWebhooks = async (options: { limit?: number } = {}): Promise<HealthWebhook[]> => {
  const rows =
    options.limit === undefined
      ? await sql<DbWebhook[]>`
          SELECT *
          FROM gateway.health_webhooks
          ORDER BY name ASC, created_at ASC
        `
      : await sql<DbWebhook[]>`
          SELECT *
          FROM gateway.health_webhooks
          ORDER BY name ASC, created_at ASC
          LIMIT ${options.limit}
        `;
  return rows.map(mapWebhook);
};

export const getHealthWebhook = async (id: string): Promise<HealthWebhook | null> => {
  if (!isHealthWebhookId(id)) return null;
  const [row] = await sql<DbWebhook[]>`SELECT * FROM gateway.health_webhooks WHERE id = ${id}::uuid`;
  return row ? mapWebhook(row) : null;
};

/** A new alert with its own signing secret; the answer carries the secret this once. */
export const createHealthWebhook = async (raw: HealthWebhookInput): Promise<HealthWebhook & HealthWebhookSecret> => {
  const input = normalizeHealthWebhookInput(raw);
  const secret = generateWebhookSecret();
  const [row] = await sql<DbWebhook[]>`
    INSERT INTO gateway.health_webhooks (
      name, url, method, enabled, scope_kind, scope_app_ids, send_on,
      min_status, repeat_interval_ms, timeout_ms, signing_secret_encrypted
    )
    VALUES (
      ${input.name}, ${input.url}, ${input.method}, ${input.enabled},
      ${input.scopeKind}, ${JSON.stringify(input.scopeAppIds)}::text::jsonb,
      ${JSON.stringify(input.sendOn)}::text::jsonb, ${input.minStatus},
      ${input.repeatIntervalMs}, ${input.timeoutMs}, ${await secrets.encrypt(secret)}
    )
    RETURNING *
  `;
  return { ...mapWebhook(row!), secret };
};

/**
 * Replaces the signing secret and returns the new one this once. The secret it replaces keeps signing beside it for
 * {@link PREVIOUS_SECRET_OVERLAP_HOURS} hours; a renewal during that time drops the oldest one. The renewal and its
 * audit entry commit together: without the entry nothing changes, so a secret is never replaced without being returned.
 */
export const rotateHealthWebhookSecret = async (id: string, actor: { userId: string }): Promise<HealthWebhookSecret | null> => {
  if (!isHealthWebhookId(id)) return null;
  const secret = generateWebhookSecret();
  const encrypted = await secrets.encrypt(secret);
  return sql.begin(async (tx) => {
    // Every right-hand side reads the row as it was before this update.
    const [row] = await tx<{ previous_signing_secret_expires_at: Date | string | null }[]>`
      UPDATE gateway.health_webhooks
      SET
        previous_signing_secret_encrypted = signing_secret_encrypted,
        previous_signing_secret_expires_at = CASE
          WHEN signing_secret_encrypted IS NULL THEN NULL
          ELSE now() + make_interval(hours => ${PREVIOUS_SECRET_OVERLAP_HOURS})
        END,
        signing_secret_encrypted = ${encrypted},
        updated_at = now()
      WHERE id = ${id}::uuid
      RETURNING previous_signing_secret_expires_at
    `;
    if (!row) return null;
    await audit.record({ action: "gateway.webhook.secret_rotate", outcome: "allowed", actor, target: { type: "health_webhook", id } }, tx);
    return { secret, previousSecretValidUntil: asIso(row.previous_signing_secret_expires_at) };
  });
};

/** The signing secret could not be decrypted, typically after an `APP_SECRET` change; a renewal replaces it. */
export class HealthWebhookSecretUnreadableError extends Error {
  constructor() {
    super("The signing secret of this alert cannot be read. Renew the secret to sign deliveries again.");
    this.name = "HealthWebhookSecretUnreadableError";
  }
}

/**
 * The secrets that sign the next delivery: the current one, then the previous one while it is still valid. An alert
 * created before signing receives its secret here, at its first delivery; nobody has seen that secret, so receivers that
 * check signatures start after the operator renews it, and receivers that ignore the headers notice no change.
 */
const deliverySecrets = async (id: string): Promise<string[]> => {
  const [row] = await sql<{ current: string | null; previous: string | null }[]>`
    SELECT
      signing_secret_encrypted AS current,
      CASE WHEN previous_signing_secret_expires_at > now() THEN previous_signing_secret_encrypted END AS previous
    FROM gateway.health_webhooks
    WHERE id = ${id}::uuid
  `;
  if (!row) return [];
  // COALESCE keeps a secret a concurrent delivery stored first.
  const current =
    row.current ??
    (
      await sql<{ current: string }[]>`
        UPDATE gateway.health_webhooks
        SET signing_secret_encrypted = COALESCE(signing_secret_encrypted, ${await secrets.encrypt(generateWebhookSecret())})
        WHERE id = ${id}::uuid
        RETURNING signing_secret_encrypted AS current
      `
    )[0]?.current;
  if (!current) return [];
  const secret = await readSecret(current);
  if (!secret) throw new HealthWebhookSecretUnreadableError();
  // An unreadable previous secret only ends the overlap early.
  const previous = row.previous ? await readSecret(row.previous) : null;
  return previous ? [secret, previous] : [secret];
};

const readSecret = async (encrypted: string): Promise<string | null> => {
  const value = await secrets.decrypt<unknown>(encrypted).catch(() => null);
  return typeof value === "string" ? value : null;
};

export const updateHealthWebhook = async (id: string, raw: HealthWebhookInput): Promise<HealthWebhook | null> => {
  if (!isHealthWebhookId(id)) return null;
  const input = normalizeHealthWebhookInput(raw);
  const [row] = await sql<DbWebhook[]>`
    UPDATE gateway.health_webhooks
    SET
      name = ${input.name},
      url = ${input.url},
      method = ${input.method},
      enabled = ${input.enabled},
      scope_kind = ${input.scopeKind},
      scope_app_ids = ${JSON.stringify(input.scopeAppIds)}::text::jsonb,
      send_on = ${JSON.stringify(input.sendOn)}::text::jsonb,
      min_status = ${input.minStatus},
      repeat_interval_ms = ${input.repeatIntervalMs},
      timeout_ms = ${input.timeoutMs},
      updated_at = now()
    WHERE id = ${id}::uuid
    RETURNING *
  `;
  return row ? mapWebhook(row) : null;
};

export const deleteHealthWebhook = async (id: string): Promise<boolean> => {
  if (!isHealthWebhookId(id)) return false;
  const result = await sql`DELETE FROM gateway.health_webhooks WHERE id = ${id}::uuid`;
  return result.count > 0;
};

const scopedHealth = async (webhook: HealthWebhook, baseHealth?: GatewayHealth): Promise<GatewayHealth> => {
  if (webhook.scopeKind === "all" && !baseHealth) return buildGatewayHealth();
  const all = baseHealth ?? (await buildGatewayHealth());
  if (webhook.scopeKind === "all") return all;
  const ids = new Set(webhook.scopeAppIds);
  const scopeIds = webhook.scopeKind === "include" ? webhook.scopeAppIds : all.apps.filter((app) => !ids.has(app.id)).map((app) => app.id);
  return scopeGatewayHealth(all, scopeIds);
};

const statusRank = { ok: 0, warn: 1, error: 2 } satisfies Record<GatewayHealthStatus, number>;

const shouldSend = (webhook: HealthWebhook, status: GatewayHealthStatus, now: number): boolean => {
  if (!webhook.enabled) return false;
  if (webhook.sendOn.includes("every_check")) return true;
  const previous = webhook.lastStatus;
  const changed = previous !== status;
  const recovered = previous && previous !== "ok" && status === "ok";
  const repeated = webhook.lastSentAt ? now - new Date(webhook.lastSentAt).getTime() >= webhook.repeatIntervalMs : true;
  if (recovered && webhook.sendOn.includes("recovery")) return true;
  if (statusRank[status] < statusRank[webhook.minStatus]) return false;
  if (changed && webhook.sendOn.includes(status)) return true;
  return status !== "ok" && webhook.sendOn.includes(status) && repeated;
};

const markResult = async (webhook: HealthWebhook, health: GatewayHealth, ok: boolean, error?: string) => {
  await sql`
    UPDATE gateway.health_webhooks
    SET
      last_status = ${health.status},
      last_sent_at = now(),
      last_success_at = CASE WHEN ${ok} THEN now() ELSE last_success_at END,
      last_error_at = CASE WHEN ${ok} THEN last_error_at ELSE now() END,
      last_error = ${ok ? null : (error ?? "Webhook delivery failed")},
      delivery_count = delivery_count + 1,
      failure_count = CASE WHEN ${ok} THEN 0 ELSE failure_count + 1 END,
      updated_at = now()
    WHERE id = ${webhook.id}::uuid
  `;
};

/** The endpoint rejected or never answered; the outcome is already recorded on the webhook row. */
export class HealthWebhookDeliveryError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HealthWebhookDeliveryError";
  }
}

/**
 * Sends one signed attempt. `messageId` is the Standard Webhooks `webhook-id`: one message keeps it on every attempt,
 * so a receiver can drop a repeat; the timestamp and signatures are those of this attempt. A GET ping signs an empty body.
 */
export const deliverHealthWebhook = async (
  webhook: HealthWebhook,
  health: GatewayHealth,
  mode: "scheduled" | "test",
  messageId: string,
): Promise<void> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), webhook.timeoutMs);
  try {
    const body = webhook.method === "POST" ? JSON.stringify({ mode, health }) : "";
    const signature = webhookSignatureHeaders({
      id: messageId,
      timestamp: Math.floor(Date.now() / 1000),
      body,
      secrets: await deliverySecrets(webhook.id),
    });
    const init: RequestInit =
      webhook.method === "POST"
        ? {
            method: "POST",
            headers: { ...signature, "Content-Type": "application/json" },
            body,
            signal: controller.signal,
          }
        : { method: "GET", headers: signature, signal: controller.signal };
    const response = await createAllowedNetworkFetch(await webhookAllowlist())(webhook.url, init);
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Webhook returned HTTP ${response.status}`);
    await markResult(webhook, health, true);
    log.info("Health webhook delivered", { webhookId: webhook.id, messageId, name: webhook.name, mode, status: health.status });
  } catch (error) {
    const message =
      error instanceof NetworkTargetBlockedError
        ? "Webhook target is on an internal network. An operator can allow it with gateway.webhook_allowed_targets."
        : error instanceof Error
          ? error.message
          : String(error);
    await markResult(webhook, health, false, message);
    log.error("Health webhook failed", {
      webhookId: webhook.id,
      messageId,
      name: webhook.name,
      mode,
      status: health.status,
      error: message,
    });
    throw new HealthWebhookDeliveryError(message, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * One message to one alert. `health` is the snapshot the message reports, taken when it was submitted: every attempt
 * sends this same body under the same `webhook-id`, so a receiver that drops repeats never drops a different report.
 */
type HealthWebhookDelivery = { webhookId: string; mode?: "scheduled" | "test"; health?: GatewayHealth };

export const healthWebhookDeliveryJob = lazySync((sync) => {
  const job = sync.job<HealthWebhookDelivery>({
    id: "gateway:health-webhook-delivery",
    delivery: { ackWaitMs: 60_000, maxAttempts: 3, backoffMs: [1_000, 2_000] },
  });

  return job;
});

/** The `webhook-id` of one delivery job: the job keeps its id on every redelivery, so its attempts share it. */
export const webhookMessageId = (jobId: string): string => `msg_${jobId}`;

let deliveryWorker: Worker | undefined;
export const startHealthWebhookDelivery = async (): Promise<void> => {
  deliveryWorker ??= await healthWebhookDeliveryJob().process({}, async (context) => {
    const snapshot = context.input.health;
    // A job submitted before snapshots travelled with it reads the health anew on each attempt, so each attempt is its
    // own message.
    const messageId = snapshot ? webhookMessageId(context.jobId) : `${webhookMessageId(context.jobId)}_${context.attempt}`;
    await trace
      .withSpan(
        {
          name: "Gateway health webhook delivery",
          source: "gateway:health-webhook-delivery",
          appId: "gateway-ops",
          category: "job",
          attributes: {
            "cloud.gateway.webhook_id": context.input.webhookId,
            "cloud.gateway.webhook_mode": context.input.mode ?? "scheduled",
            "cloud.gateway.webhook_message_id": messageId,
          },
        },
        async () => {
          const webhook = await getHealthWebhook(context.input.webhookId);
          if (!webhook) return;
          await deliverHealthWebhook(webhook, snapshot ?? (await scopedHealth(webhook)), context.input.mode ?? "scheduled", messageId);
        },
      )
      .catch((error: unknown) => {
        // An unreachable or rejecting endpoint is a routine outcome: the webhook row
        // carries it and the next health check re-sends. Only infrastructure
        // failures (database, health snapshot) retry and reach the dead-letter store.
        if (!(error instanceof HealthWebhookDeliveryError)) throw error;
      });
  });
};
export const stopHealthWebhookDelivery = async (): Promise<void> => {
  await deliveryWorker?.drain();
  deliveryWorker = undefined;
};

export const runHealthWebhookCheck = async (): Promise<{ checked: number; submitted: number }> => {
  const webhooks = await listHealthWebhooks();
  const baseHealth = await buildGatewayHealth();
  const now = Date.now();
  let submitted = 0;
  for (const webhook of webhooks) {
    const health = await scopedHealth(webhook, baseHealth);
    await sql`UPDATE gateway.health_webhooks SET last_status = ${health.status}, updated_at = now() WHERE id = ${webhook.id}::uuid`;
    if (!shouldSend(webhook, health.status, now)) continue;
    await healthWebhookDeliveryJob().submit({
      key: `${webhook.id}:${health.status}:${Math.floor(now / 60_000)}`,
      input: { webhookId: webhook.id, health },
    });
    submitted += 1;
  }
  log.info("Health webhook check completed", { checked: webhooks.length, submitted });
  return { checked: webhooks.length, submitted };
};

export const testHealthWebhook = async (webhook: HealthWebhook): Promise<string> =>
  (
    await healthWebhookDeliveryJob().submit({
      key: `test:${webhook.id}:${Date.now()}`,
      input: { webhookId: webhook.id, mode: "test", health: await scopedHealth(webhook) },
    })
  ).jobId;
