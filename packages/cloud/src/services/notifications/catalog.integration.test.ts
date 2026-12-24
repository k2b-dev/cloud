import { expect, test } from "bun:test";
import { z } from "zod";
import { migrate } from "../../../../../apps/cloud/services/core/src/migrate/core/notifications";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { bindNotificationDefinitions, notification } from "../../contracts/notification-types";
import { sql } from "../../runtime/clients";
import { registerNotificationDefinitions, startNotificationDefinitionRegistration } from "./catalog";

databaseSuite()("notification catalog schema recovery with Bun SQL", () => {
  test("idempotently persists excluded channels and localized reasons and clears removed exclusions", async () => {
    await migrate();
    await migrate();
    const appId = `excluded-${crypto.randomUUID()}`;
    const input = {
      recipient: "user" as const,
      label: "Updates",
      description: "Status updates.",
      data: z.object({}),
      render: () => ({ title: "Update" }),
    };
    const definitions = bindNotificationDefinitions(appId, {
      update: notification({
        ...input,
        delivery: { recommended: ["browser"], excluded: ["email"] },
        excludedReason: "Too frequent.",
        presentation: { baseLocale: "en", translations: { de: { excludedReason: "Zu häufig." } } },
      }),
    });
    try {
      await registerNotificationDefinitions(appId, definitions);
      await registerNotificationDefinitions(appId, definitions);
      const [stored] =
        await sql`SELECT excluded_channels, excluded_reason, presentation FROM notifications.definitions WHERE app_id = ${appId}`;
      expect(stored).toMatchObject({
        excluded_channels: ["email"],
        excluded_reason: "Too frequent.",
        presentation: { baseLocale: "en", translations: { de: { excludedReason: "Zu häufig." } } },
      });
      await registerNotificationDefinitions(appId, bindNotificationDefinitions(appId, { update: notification(input) }));
      const [cleared] = await sql`SELECT excluded_channels, excluded_reason FROM notifications.definitions WHERE app_id = ${appId}`;
      expect(cleared).toEqual({ excluded_channels: [], excluded_reason: null });
    } finally {
      await sql`DELETE FROM notifications.definitions WHERE app_id = ${appId}`;
    }
  });

  test("a kind that moved to another app keeps the choices people made, once, and never overwrites a newer one", async () => {
    await migrate();
    const tag = crypto.randomUUID().slice(0, 8);
    const [from, to] = [`old-${tag}`, `new-${tag}`];
    const input = {
      recipient: "user" as const,
      label: "Sign-in device revoked",
      description: "Security notice.",
      data: z.object({}),
      delivery: { recommended: ["email" as const, "browser" as const] },
      render: () => ({ title: "Revoked" }),
    };
    const [ada, ben] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, source, profile, display_name) VALUES (${`moved-ada-${tag}`}, 'core', 'user', 'Ada'), (${`moved-ben-${tag}`}, 'core', 'user', 'Ben')
      RETURNING id`;
    try {
      await registerNotificationDefinitions(from, bindNotificationDefinitions(from, { deviceRevoked: notification(input) }));
      await sql`INSERT INTO notifications.preferences (user_id, definition_id, channels)
        VALUES (${ada!.id}::uuid, ${`${from}.deviceRevoked`}, ARRAY['browser']), (${ben!.id}::uuid, ${`${from}.deviceRevoked`}, ARRAY['email'])`;
      const moved = bindNotificationDefinitions(to, { deviceRevoked: notification({ ...input, formerly: [`${from}.deviceRevoked`] }) });
      await registerNotificationDefinitions(to, moved);
      // Ben chooses anew on the moved kind; a later registration keeps his choice
      await sql`UPDATE notifications.preferences SET channels = ARRAY['browser'] WHERE user_id = ${ben!.id}::uuid AND definition_id = ${`${to}.deviceRevoked`}`;
      await registerNotificationDefinitions(to, moved);
      const rows = await sql<{ user_id: string; channels: string[] }[]>`
        SELECT user_id, channels FROM notifications.preferences WHERE definition_id = ${`${to}.deviceRevoked`} ORDER BY user_id`;
      expect(Object.fromEntries(rows.map((row) => [row.user_id, row.channels]))).toEqual({
        [ada!.id]: ["browser"],
        [ben!.id]: ["browser"],
      });
      // Ada resets the moved kind to its default; a restart registers again and must not bring the old choice back
      await sql`DELETE FROM notifications.preferences WHERE user_id = ${ada!.id}::uuid AND definition_id = ${`${to}.deviceRevoked`}`;
      await registerNotificationDefinitions(to, moved);
      const [reset] = await sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM notifications.preferences
        WHERE user_id = ${ada!.id}::uuid AND definition_id = ${`${to}.deviceRevoked`}`;
      expect(reset!.count).toBe(0);
    } finally {
      await sql`DELETE FROM notifications.definitions WHERE app_id IN (${from}, ${to})`;
      await sql`DELETE FROM auth.users WHERE uid LIKE ${`moved-%-${tag}`}`;
    }
  });

  for (const [sqlState, query] of [
    ["42P01", () => sql`SELECT * FROM pg_catalog.notification_catalog_missing_relation_test`],
    ["42703", () => sql`SELECT notification_catalog_missing_column FROM pg_catalog.pg_class`],
  ] as const) {
    test(`defers registration for the actual driver error ${sqlState}`, async () => {
      let attempts = 0;
      const registered = Promise.withResolvers<void>();
      const stop = await startNotificationDefinitionRegistration(
        "rollout-test",
        {},
        {
          retryMs: 1,
          register: async () => {
            attempts += 1;
            if (attempts === 1) {
              try {
                await query();
              } catch (error) {
                expect(error).toMatchObject({ code: "ERR_POSTGRES_SERVER_ERROR", errno: sqlState });
                throw error;
              }
              throw new Error("The missing schema object unexpectedly exists");
            }
            registered.resolve();
          },
        },
      );

      try {
        await registered.promise;
        expect(attempts).toBe(2);
      } finally {
        stop();
      }
    });
  }
});
