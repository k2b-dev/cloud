import { createHash } from "node:crypto";
import webpush from "web-push";
import { z } from "zod";
import { notificationGroupTag } from "../../contracts/notification-group";
import { isSafeNotificationTargetHref } from "../../contracts/notification-types";
import { type BrowserPushSubscription, BrowserPushSubscriptionSchema } from "../../contracts/user-notifications";
import { sql } from "../../runtime/clients";
import { withoutRequestSql } from "../../runtime/request-sql";
import { decryptSecret, encryptSecret } from "../secrets";
import { coreSettings } from "../settings/api";
import { invalidateSettingsCache, readKeyState, SettingUnreadableError, writeKey } from "../settings/store";
import { type NotificationDestination, registerNotificationChannel } from "./channels";
import { NOTIFICATION_PREVIEW_LIMIT } from "./preview";
import { sendPinnedWebPush } from "./web-push-transport";

type EndpointRow = {
  id: string;
  endpoint_hash: string;
  label: string;
  secret_encrypted: string;
};

type BrowserDeliveryPayload = {
  endpointId: string;
  subscription: BrowserPushSubscription;
  eventId: string;
  title: string;
  preview?: string;
  targetHref?: string;
  group?: string;
  badge?: number;
  createdAt?: number;
  alert?: false;
};

// RFC 8030 section 7.2 guarantees 4,096 bytes; aes128gcm adds a header, tag, and padding delimiter.
const WEB_PUSH_PLAINTEXT_BUDGET = 4_096 - 86 - 16 - 1;

const browserPushMessage = (payload: BrowserDeliveryPayload): string =>
  JSON.stringify({
    type: "cloud-notification",
    eventId: payload.eventId,
    title: payload.title,
    ...(payload.preview !== undefined ? { preview: payload.preview } : {}),
    targetHref: payload.targetHref,
    ...(payload.group !== undefined ? { group: payload.group } : {}),
    ...(payload.badge !== undefined ? { badge: payload.badge } : {}),
    ...(payload.createdAt !== undefined ? { createdAt: payload.createdAt } : {}),
    ...(payload.alert === false ? { alert: false } : {}),
  });

const BrowserDeliveryPayloadSchema = z.object({
  endpointId: z.uuid(),
  subscription: BrowserPushSubscriptionSchema,
  eventId: z.uuid(),
  title: z.string().min(1).max(200),
  preview: z.string().min(1).max(NOTIFICATION_PREVIEW_LIMIT).optional(),
  targetHref: z.string().max(4_000).refine(isSafeNotificationTargetHref).optional(),
  group: z
    .string()
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional(),
  badge: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  createdAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  alert: z.literal(false).optional(),
});

const BrowserDestinationContextSchema = z.object({
  endpointId: z.uuid(),
  subscription: BrowserPushSubscriptionSchema,
});

const endpointHash = (endpoint: string): string => createHash("sha256").update(endpoint).digest("hex");

let vapidConfigPromise: Promise<{ publicKey: string; privateKey: string }> | null = null;
let webPushConfigurationPromise: Promise<void> | null = null;
let unregisterDriver: (() => void) | null = null;

const ensureVapidConfig = (): Promise<{ publicKey: string; privateKey: string }> => {
  if (vapidConfigPromise) return vapidConfigPromise;
  const keys = ["notifications.web_push_public_key", "notifications.web_push_private_key"] as const;
  let created = false;
  vapidConfigPromise = withoutRequestSql(() =>
    sql
      .begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('notifications:web-push-vapid', 0))`;
        // Stay on the lock-owning connection. A pool query can queue behind a
        // concurrent index build waiting for this transaction to finish.
        const states = await Promise.all(keys.map((key) => readKeyState(key, tx)));
        for (const [index, state] of states.entries()) {
          if (state.stored === "unreadable") {
            const key = keys[index]!;
            console.warn(`[notifications] cannot read setting "${key}"; keeping stored VAPID keys unchanged`);
            throw new SettingUnreadableError(key);
          }
        }
        let [publicKey, privateKey] = states.map((state) => (typeof state.value === "string" ? state.value : ""));
        if (!publicKey || !privateKey) {
          const generated = webpush.generateVAPIDKeys();
          publicKey = generated.publicKey;
          privateKey = generated.privateKey;
          await writeKey(keys[0], publicKey, tx);
          await writeKey(keys[1], privateKey, tx);
          created = true;
        }
        return { publicKey, privateKey };
      })
      .then(async (config) => {
        // Both keys commit together before other processes can refill their cache.
        if (created) await invalidateSettingsCache(keys);
        return config;
      })
      .catch((error) => {
        vapidConfigPromise = null;
        throw error;
      }),
  );
  return vapidConfigPromise;
};

const vapidSubject = async (): Promise<string> => {
  const [configuredUrl, contactEmail] = await Promise.all([
    coreSettings.get<string>("app.url"),
    coreSettings.get<string>("app.contact_email"),
  ]);
  const rawUrl = configuredUrl?.trim();
  if (rawUrl) {
    try {
      const parsed = new URL(/^https?:\/\//.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
      const isLocalhost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
      if (parsed.protocol === "https:" && !isLocalhost) return parsed.origin;
    } catch {
      // Fall through to the deployment contact below.
    }
  }
  return contactEmail?.trim() ? `mailto:${contactEmail.trim()}` : "mailto:notifications@cloud.local";
};

const ensureWebPushConfigured = (): Promise<void> => {
  if (webPushConfigurationPromise) return webPushConfigurationPromise;
  webPushConfigurationPromise = withoutRequestSql(() =>
    Promise.all([ensureVapidConfig(), vapidSubject()])
      .then(([config, subject]) => {
        webpush.setVapidDetails(subject, config.publicKey, config.privateKey);
      })
      .catch((error) => {
        webPushConfigurationPromise = null;
        throw error;
      }),
  );
  return webPushConfigurationPromise;
};

const disableEndpoint = async (endpointId: string): Promise<void> => {
  await sql`
    UPDATE notifications.endpoints
    SET disabled_at = now(), updated_at = now()
    WHERE id = ${endpointId}::uuid AND channel = 'browser'
  `;
};

const browserDriver = {
  id: "browser" as const,
  resolveDestinations: async (recipient: { userId: string | null }) => {
    if (!recipient.userId) return [];
    const rows = await sql<EndpointRow[]>`
      SELECT id, endpoint_hash, label, secret_encrypted
      FROM notifications.endpoints
      WHERE user_id = ${recipient.userId}::uuid
        AND channel = 'browser'
        AND verified_at IS NOT NULL
        AND disabled_at IS NULL
      ORDER BY last_seen_at DESC, id
    `;
    const destinations: NotificationDestination[] = [];
    for (const row of rows) {
      try {
        const subscription = BrowserPushSubscriptionSchema.parse(await decryptSecret(row.secret_encrypted));
        if (subscription.expirationTime && subscription.expirationTime <= Date.now()) {
          await disableEndpoint(row.id);
          continue;
        }
        destinations.push({
          key: row.endpoint_hash,
          label: row.label,
          endpointId: row.id,
          context: { endpointId: row.id, subscription },
        });
      } catch {
        await disableEndpoint(row.id);
      }
    }
    return destinations;
  },
  createPayload: ({ presentation, destination, event }) => {
    const context = BrowserDestinationContextSchema.parse(destination.context);
    const group =
      presentation.group === undefined
        ? undefined
        : notificationGroupTag(event.definitionId.slice(0, event.definitionId.lastIndexOf(".")), presentation.group);
    if (group === null) throw new Error("Invalid notification group tag");
    const payload = BrowserDeliveryPayloadSchema.parse({
      endpointId: context.endpointId,
      subscription: context.subscription,
      eventId: event.id,
      title: presentation.title,
      ...(presentation.preview !== undefined ? { preview: presentation.preview } : {}),
      targetHref: presentation.targetHref,
      ...(group !== undefined ? { group } : {}),
      ...(presentation.badge !== undefined ? { badge: presentation.badge } : {}),
      ...(presentation.group !== undefined || presentation.badge !== undefined ? { createdAt: Date.now() } : {}),
      ...(presentation.alert === false ? { alert: false } : {}),
    });
    if (payload.preview !== undefined && Buffer.byteLength(browserPushMessage(payload), "utf8") > WEB_PUSH_PLAINTEXT_BUDGET) {
      const { preview: _preview, ...titleOnlyPayload } = payload;
      return titleOnlyPayload;
    }
    return payload;
  },
  deliver: async (value: unknown) => {
    const payload: BrowserDeliveryPayload = BrowserDeliveryPayloadSchema.parse(value);
    // A queued payload can outlive logout, disable, or rebinding this browser to another user.
    const [endpoint] = await sql<{ id: string }[]>`
      SELECT id FROM notifications.endpoints
      WHERE id = ${payload.endpointId}::uuid AND channel = 'browser'
        AND verified_at IS NOT NULL AND disabled_at IS NULL
    `;
    if (!endpoint) {
      throw Object.assign(new Error("Browser notification endpoint is no longer registered"), {
        code: "endpoint_gone",
        retryable: false,
      });
    }
    await ensureWebPushConfigured();
    try {
      await sendPinnedWebPush(payload.subscription, browserPushMessage(payload), {
        TTL: 24 * 60 * 60,
        urgency: "normal",
        topic: createHash("sha256").update(payload.eventId).digest("base64url").slice(0, 32),
      });
    } catch (error) {
      const statusCode = error && typeof error === "object" && "statusCode" in error ? Number(error.statusCode) : null;
      if (statusCode === 404 || statusCode === 410) {
        await disableEndpoint(payload.endpointId);
        throw Object.assign(new Error("Browser notification endpoint is no longer registered"), {
          code: "endpoint_gone",
          retryable: false,
        });
      }
      if (statusCode !== null && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 429) {
        throw Object.assign(new Error("Browser push provider rejected the delivery"), {
          code: "provider_rejected",
          retryable: false,
        });
      }
      throw error;
    }
  },
} satisfies import("./channels").NotificationChannelDriver;

// Every app process may create deliveries; Core remains the only process that
// runs the durable delivery queue.
unregisterDriver = registerNotificationChannel(browserDriver);

export const browserNotifications = {
  start: async (): Promise<void> => {
    unregisterDriver ??= registerNotificationChannel(browserDriver);
    try {
      await ensureWebPushConfigured();
    } catch (error) {
      if (!(error instanceof SettingUnreadableError)) throw error;
    }
  },
  stop: (): void => {
    unregisterDriver?.();
    unregisterDriver = null;
  },
  configuration: async (): Promise<{ publicKey: string }> => {
    const config = await ensureVapidConfig();
    return { publicKey: config.publicKey };
  },
  registerEndpoint: async (config: {
    userId: string;
    subscription: BrowserPushSubscription;
    label: string;
  }): Promise<{ id: string; label: string }> => {
    const subscription = BrowserPushSubscriptionSchema.parse(config.subscription);
    const hash = endpointHash(subscription.endpoint);
    const encrypted = await encryptSecret(subscription);
    const label = config.label.trim().slice(0, 120) || "This browser";
    const rows = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`notifications:browser:${hash}`}, 0))`;
      await tx`
        UPDATE notifications.endpoints
        SET disabled_at = now(), updated_at = now()
        WHERE channel = 'browser' AND endpoint_hash = ${hash}
          AND user_id <> ${config.userId}::uuid AND disabled_at IS NULL
      `;
      return tx<{ id: string; label: string }[]>`
        INSERT INTO notifications.endpoints (
          user_id, channel, endpoint_hash, label, secret_encrypted,
          verified_at, last_seen_at, disabled_at, updated_at
        ) VALUES (
          ${config.userId}::uuid, 'browser', ${hash}, ${label}, ${encrypted},
          now(), now(), NULL, now()
        )
        ON CONFLICT (user_id, channel, endpoint_hash) DO UPDATE
        SET label = EXCLUDED.label, secret_encrypted = EXCLUDED.secret_encrypted,
            verified_at = now(), last_seen_at = now(), disabled_at = NULL, updated_at = now()
        RETURNING id, label
      `;
    });
    return rows[0]!;
  },
  disableEndpoint: async (config: { userId: string; subscription: BrowserPushSubscription }): Promise<boolean> => {
    const subscription = BrowserPushSubscriptionSchema.parse(config.subscription);
    const rows = await sql<{ id: string }[]>`
      UPDATE notifications.endpoints
      SET disabled_at = now(), updated_at = now()
      WHERE user_id = ${config.userId}::uuid AND channel = 'browser'
        AND endpoint_hash = ${endpointHash(subscription.endpoint)} AND disabled_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  },
} as const;
