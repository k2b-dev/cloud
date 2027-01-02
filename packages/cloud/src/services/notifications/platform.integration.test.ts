import { expect, test } from "bun:test";
import { z } from "zod";
import { databaseSuite, testFor } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import "../../../../../scripts/fixtures/authorization-preload";
import { defineApp, notification } from "../..";
import { decryptSecret } from "../secrets";
import { notifications } from ".";
import { browserNotifications } from "./browser";
import { registerNotificationDefinitions } from "./catalog";
import { registerNotificationChannel } from "./channels";
import { processNotificationDelivery } from "./dispatcher";
import { userNotifications } from "./user";

declare module "../../contracts/notification-types" {
  interface NotificationChannelRegistry {
    flaky: true;
    test: true;
  }
}

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

suite("typed notification delivery integration", () => {
  testFor("database", "nats")("an email keeps the language of its subject for the words around its text", async () => {
    const suffix = crypto.randomUUID();
    const app = defineApp({
      id: "notification-locale-test",
      name: "Locale Test",
      icon: "ti ti-bell",
      description: "Email language fixture.",
      baseUrl: "http://notification-locale-test:3000",
      routes: ["/notification-locale-test"],
      notifications: {
        update: notification({
          recipient: "email",
          label: "Update",
          description: "An email in the language of its reader.",
          delivery: { required: ["email"] },
          data: z.object({}),
          render: (_data, { locale }) => ({ title: locale === "de" ? "Betreff" : "Subject" }),
        }),
      },
    });
    try {
      for (const [locale, subject, language] of [
        ["de", "Betreff", "de"],
        [undefined, "Subject", "en"],
      ] as const) {
        const sent = await notifications.send(app.notifications.update, {
          recipient: { email: `locale-${suffix}@example.test` },
          data: {},
          locale,
          idempotencyKey: `${suffix}:${language}`,
        });
        const [delivery] = await sql<{ payload_encrypted: string }[]>`
          SELECT payload_encrypted FROM notifications.deliveries WHERE event_id = ${sent.id}::uuid AND channel = 'email'
        `;
        expect(await decryptSecret(delivery!.payload_encrypted)).toMatchObject({ subject, locale: language });
      }
    } finally {
      await sql`DELETE FROM notifications.events WHERE definition_id = 'notification-locale-test.update'`;
      await sql`DELETE FROM notifications.definitions WHERE app_id = 'notification-locale-test'`;
    }
  });
  testFor("database", "nats")("keeps previews only in encrypted browser deliveries, never events or history", async () => {
    const suffix = crypto.randomUUID();
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${`notification-preview-${suffix}`}, 'local', 'user', 'Preview Test', ${`preview-${suffix}@example.test`}, 'Preview', 'Test')
      RETURNING id
    `;
    const userId = user!.id;
    const subscription = {
      endpoint: `https://push.example.test/subscriptions/${suffix}`,
      expirationTime: null,
      keys: { p256dh: "p".repeat(65), auth: "a".repeat(24) },
    };
    const preview = "Vertrauliche Vorschau";
    const app = defineApp({
      id: "notification-preview-test",
      name: "Preview Test",
      icon: "ti ti-bell",
      description: "Browser preview persistence fixture.",
      baseUrl: "http://notification-preview-test:3000",
      routes: ["/notification-preview-test"],
      notifications: {
        update: notification({
          recipient: "user",
          label: "Update",
          description: "An update with an optional browser preview.",
          delivery: { recommended: ["browser"] },
          data: z.object({}),
          render: (_data, { locale }) => ({
            title: "Ready",
            body: "Private email body",
            preview: locale === "de" ? `  ${preview}\n ` : "Private preview",
          }),
        }),
      },
    });

    try {
      await browserNotifications.registerEndpoint({ userId, subscription, label: "Preview device" });
      const sent = await notifications.send(app.notifications.update, {
        recipient: { userId },
        data: {},
        locale: "de",
        idempotencyKey: suffix,
      });
      expect(sent.status).toBe("queued");
      const [delivery] = await sql<{ id: string; payload_encrypted: string | null }[]>`
        SELECT id, payload_encrypted FROM notifications.deliveries WHERE event_id = ${sent.id}::uuid AND channel = 'browser'
      `;
      expect(delivery?.payload_encrypted).toBeString();
      expect(delivery!.payload_encrypted).not.toContain(preview);
      const payload = await decryptSecret(delivery!.payload_encrypted!);
      expect(payload).toMatchObject({ eventId: sent.id, title: "Ready", preview });
      expect(payload).not.toHaveProperty("body");

      const [event] = await sql<Record<string, unknown>[]>`SELECT * FROM notifications.events WHERE id = ${sent.id}::uuid`;
      expect(event).toBeDefined();
      expect(event).not.toHaveProperty("preview");
      expect(JSON.stringify(event)).not.toContain(preview);
      const history = await userNotifications.history.list({ userId, page: 1, perPage: 20, locale: "de" });
      const item = history.items.find((entry) => entry.eventId === sent.id);
      expect(item).toBeDefined();
      expect(item).not.toHaveProperty("preview");
      expect(JSON.stringify(history)).not.toContain(preview);

      // A terminal attempt clears the encrypted preview without contacting a push service.
      await browserNotifications.disableEndpoint({ userId, subscription });
      expect((await processNotificationDelivery(delivery!.id)).status).toBe("failed");
      const [finished] = await sql<{ payload_encrypted: string | null }[]>`
        SELECT payload_encrypted FROM notifications.deliveries WHERE id = ${delivery!.id}::uuid
      `;
      expect(finished?.payload_encrypted).toBeNull();
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
      await sql`DELETE FROM notifications.definitions WHERE app_id = 'notification-preview-test'`;
    }
  });

  test("persists encrypted delivery state and deduplicates sends", async () => {
    const suffix = crypto.randomUUID();
    const rows = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (
        ${`notification-platform-${suffix}`}, 'local', 'user', 'Notification Platform Test',
        ${`notification-platform-${suffix}@example.test`}, 'Notification', 'Platform'
      )
      RETURNING id
    `;
    const userId = rows[0]!.id;
    const delivered: unknown[] = [];
    let flakyPreparation = true;
    const flakyEventIds: string[] = [];
    const unregister = registerNotificationChannel({
      id: "test",
      resolveDestinations: async () => [{ key: "test-destination", label: "Test device", context: { token: "endpoint-secret" } }],
      createPayload: ({ presentation, destination }) => ({ presentation, destination: destination.context }),
      deliver: async (payload) => {
        delivered.push(payload);
      },
    });
    const unregisterFlaky = registerNotificationChannel({
      id: "flaky",
      resolveDestinations: async () => [{ key: "flaky-destination", label: "Flaky device", context: {} }],
      createPayload: ({ presentation, event }) => {
        flakyEventIds.push(event.id);
        if (flakyPreparation) throw new Error("Temporary preparation failure");
        return presentation;
      },
      deliver: async (payload) => {
        delivered.push(payload);
      },
    });

    const app = defineApp({
      id: "notification-platform-test",
      name: "Notification Platform Test",
      icon: "ti ti-bell",
      description: "Notification platform integration fixture.",
      baseUrl: "http://notification-platform-test:3000",
      routes: ["/notification-platform-test"],
      notifications: {
        completed: notification({
          recipient: "user",
          label: "Completed",
          description: "A test operation completed.",
          delivery: { required: ["test"] },
          data: z.object({ resourceId: z.string() }),
          render: ({ resourceId }) => ({ title: "Completed", body: `Resource ${resourceId}`, targetHref: `/resources/${resourceId}` }),
        }),
        muted: notification({
          recipient: "user",
          label: "Muted",
          description: "A user-disabled test notification.",
          presentation: {
            baseLocale: "en",
            translations: { de: { label: "Stummgeschaltet", description: "Eine vom Benutzer deaktivierte Testbenachrichtigung." } },
          },
          delivery: { recommended: ["test"] },
          data: z.object({ resourceId: z.string() }),
          render: ({ resourceId }) => ({ title: "Muted", body: `Resource ${resourceId}` }),
        }),
        lazyEmail: notification({
          recipient: "user",
          label: "Lazy email",
          description: "Email rendering must not affect another selected channel.",
          delivery: { required: ["test"] },
          data: z.object({ resourceId: z.string() }),
          render: ({ resourceId }) => ({ title: "Lazy email", body: `Resource ${resourceId}` }),
          email: () => {
            throw new Error("Email renderer must stay lazy");
          },
        }),
        browserOnly: notification({
          recipient: "user",
          label: "Browser only",
          description: "Browser delivery requires an active Push endpoint.",
          delivery: { recommended: ["browser"] },
          data: z.object({ resourceId: z.string() }),
          render: ({ resourceId }) => ({ title: "Browser ready", targetHref: `/resources/${resourceId}` }),
        }),
        requiredBrowser: notification({
          recipient: "user",
          label: "Required browser",
          description: "A required browser channel needs an endpoint.",
          delivery: { required: ["browser"] },
          data: z.object({}),
          render: () => ({ title: "Required browser" }),
        }),
        browserFallback: notification({
          recipient: "user",
          label: "Browser fallback",
          description: "An unavailable browser endpoint allows the next configured channel.",
          delivery: { recommended: ["browser", "test"] },
          data: z.object({}),
          render: () => ({ title: "Browser fallback" }),
        }),
        brokenEmail: notification({
          recipient: "user",
          label: "Broken email",
          description: "Selected email preparation failures remain observable.",
          delivery: { required: ["email"] },
          data: z.object({}),
          render: () => ({ title: "Broken email" }),
          email: () => {
            throw new Error("Broken email template");
          },
        }),
        retriablePreparation: notification({
          recipient: "user",
          label: "Retriable preparation",
          description: "Stable events can recover from temporary preparation failures.",
          delivery: { required: ["flaky"] },
          data: z.object({}),
          render: () => ({ title: "Retriable preparation" }),
        }),
      },
    });
    let legacyMessageId: string | null = null;

    try {
      const idempotencyKey = `completion:${suffix}`;
      const first = await notifications.send(app.notifications.completed, {
        recipient: { userId },
        data: { resourceId: "resource-1" },
        idempotencyKey,
      });
      const duplicate = await notifications.send(app.notifications.completed, {
        recipient: { userId },
        data: { resourceId: "resource-1" },
        idempotencyKey,
      });

      expect(first.status).toBe("delivered");
      expect(first.created).toBe(true);
      expect(duplicate.created).toBe(false);
      expect(delivered).toHaveLength(1);

      const deliveryRows = await sql<{ payload_encrypted: string | null; status: string; attempt_count: number }[]>`
        SELECT payload_encrypted, status, attempt_count
        FROM notifications.deliveries
        WHERE event_id = ${first.id}::uuid
      `;
      expect(deliveryRows).toHaveLength(1);
      expect(deliveryRows[0]?.status).toBe("delivered");
      expect(deliveryRows[0]?.attempt_count).toBe(1);
      expect(deliveryRows[0]?.payload_encrypted).toBeNull();

      const lazyEmail = await notifications.send(app.notifications.lazyEmail, {
        recipient: { userId },
        data: { resourceId: "resource-3" },
        idempotencyKey: `lazy-email:${suffix}`,
      });
      expect(lazyEmail.status).toBe("delivered");

      const browserOnly = await notifications.send(app.notifications.browserOnly, {
        recipient: { userId },
        data: { resourceId: "resource-browser" },
        idempotencyKey: `browser-only:${suffix}`,
      });
      expect(browserOnly.status).toBe("suppressed");
      expect(browserOnly.deliveries).toEqual([
        expect.objectContaining({ channel: "browser", status: "suppressed", errorCode: "no_endpoint" }),
      ]);

      const requiredBrowser = await notifications.send(app.notifications.requiredBrowser, {
        recipient: { userId },
        data: {},
        idempotencyKey: `required-browser:${suffix}`,
      });
      expect(requiredBrowser.status).toBe("error");
      expect(requiredBrowser.deliveries).toEqual([
        expect.objectContaining({ channel: "browser", required: true, status: "suppressed", errorCode: "no_endpoint" }),
      ]);
      const fallback = await notifications.send(app.notifications.browserFallback, {
        recipient: { userId },
        data: {},
        idempotencyKey: `browser-fallback:${suffix}`,
      });
      expect(fallback.status).toBe("queued");
      expect(fallback.deliveries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ channel: "browser", status: "suppressed", errorCode: "no_endpoint" }),
          expect.objectContaining({ channel: "test", status: "pending", errorCode: null }),
        ]),
      );
      const fallbackDelivery = fallback.deliveries.find((delivery) => delivery.channel === "test")!;
      expect((await processNotificationDelivery(fallbackDelivery.id)).status).toBe("delivered");

      const brokenEmail = await notifications.send(app.notifications.brokenEmail, {
        recipient: { userId },
        data: {},
        idempotencyKey: `broken-email:${suffix}`,
      });
      expect(brokenEmail).toEqual(
        expect.objectContaining({
          status: "error",
          deliveries: [expect.objectContaining({ channel: "email", status: "failed", errorCode: "preparation_failed" })],
        }),
      );
      const [brokenPayload] = await sql<{ payload_encrypted: string | null }[]>`
        SELECT payload_encrypted FROM notifications.deliveries WHERE event_id = ${brokenEmail.id}::uuid
      `;
      expect(brokenPayload?.payload_encrypted).toBeNull();

      const preparationKey = `retriable-preparation:${suffix}`;
      const failedPreparation = await notifications.send(app.notifications.retriablePreparation, {
        recipient: { userId },
        data: {},
        idempotencyKey: preparationKey,
      });
      expect(failedPreparation.status).toBe("error");
      flakyPreparation = false;
      const recoveredPreparation = await notifications.send(app.notifications.retriablePreparation, {
        recipient: { userId },
        data: {},
        idempotencyKey: preparationKey,
      });
      expect(recoveredPreparation).toEqual(expect.objectContaining({ id: failedPreparation.id, created: false, status: "delivered" }));
      expect(flakyEventIds).toEqual([failedPreparation.id, failedPreparation.id]);

      await registerNotificationDefinitions(app.meta.id, app.notifications);
      await sql`
        INSERT INTO notifications.preferences (user_id, definition_id, channels)
        VALUES (${userId}::uuid, ${app.notifications.muted.id}, '{}'::text[])
      `;
      const muted = await notifications.send(app.notifications.muted, {
        recipient: { userId },
        data: { resourceId: "resource-2" },
        idempotencyKey: `muted:${suffix}`,
      });
      expect(muted.status).toBe("suppressed");
      expect(muted.deliveries).toEqual([expect.objectContaining({ channel: "none", status: "suppressed", errorCode: "disabled_by_user" })]);

      await sql`
        INSERT INTO notifications.preferences (user_id, definition_id, channels)
        VALUES (${userId}::uuid, ${app.notifications.browserOnly.id}, '{}'::text[])
      `;
      const browserMuted = await notifications.send(app.notifications.browserOnly, {
        recipient: { userId },
        data: { resourceId: "muted-browser" },
        idempotencyKey: `browser-muted:${suffix}`,
      });
      expect(browserMuted.status).toBe("suppressed");
      expect(browserMuted.deliveries).toEqual([
        expect.objectContaining({ channel: "none", status: "suppressed", errorCode: "disabled_by_user" }),
      ]);

      const preferences = await userNotifications.preferences.list(userId, "de-CH");
      expect(preferences.availableChannels).toContain("test");
      expect(preferences.definitions.find((definition) => definition.id === app.notifications.muted.id)).toEqual(
        expect.objectContaining({
          label: "Stummgeschaltet",
          description: "Eine vom Benutzer deaktivierte Testbenachrichtigung.",
          customized: true,
          selectedChannels: [],
          effectiveChannels: [],
        }),
      );

      const history = await userNotifications.history.list({ userId, page: 1, perPage: 20, locale: "de-CH" });
      const disabled = history.items.find((item) => item.eventId === muted.id);
      expect(disabled).toEqual(
        expect.objectContaining({
          channel: "none",
          label: "Stummgeschaltet",
          status: "suppressed",
          errorCode: "disabled_by_user",
          errorMessage: "Delivery is disabled in your notification preferences.",
        }),
      );
      expect(disabled && "body" in disabled).toBe(false);

      const reset = await userNotifications.preferences.reset({ userId, definitionId: app.notifications.muted.id, locale: "de-CH" });
      expect(reset).toEqual(
        expect.objectContaining({
          ok: true,
          data: expect.objectContaining({ label: "Stummgeschaltet", customized: false, selectedChannels: ["test"] }),
        }),
      );

      const warnings: unknown[][] = [];
      const originalWarn = console.warn;
      try {
        console.warn = (...args: unknown[]) => warnings.push(args);
        const legacy = await notifications.send({
          type: "email",
          recipient: "legacy-notification@example.test",
          subject: "Legacy notification",
          content: "Compatibility test",
          autoSend: false,
        });
        legacyMessageId = legacy.id;
      } finally {
        console.warn = originalWarn;
      }
      expect(warnings).toContainEqual([
        "[notifications]",
        "Deprecated notification send API used",
        expect.objectContaining({ api: "notifications.send", deprecated: true }),
      ]);
    } finally {
      unregister();
      unregisterFlaky();
      if (legacyMessageId) await sql`DELETE FROM notifications.messages WHERE id = ${legacyMessageId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
      await sql`DELETE FROM notifications.definitions WHERE app_id = 'notification-platform-test'`;
    }
  });
});
