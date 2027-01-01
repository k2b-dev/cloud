import { expect, test } from "bun:test";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { userNotifications } from "./user";

suiteFor("database")("the history of a person's deliveries", () => {
  test("a page and its counts agree: the total of the state asked for, and every failure", async () => {
    const suffix = crypto.randomUUID();
    const appId = `history-test-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`history-${suffix}`}, 'local', 'user', 'History Test') RETURNING id
    `;
    const userId = user!.id;
    try {
      await sql`INSERT INTO notifications.definitions (id, app_id, kind, label, description, recipient_kind, active)
        VALUES (${`${appId}.reply`}, ${appId}, 'reply', 'Reply', 'When someone replies', 'user', true)`;
      // seven notifications, one a minute, the second and the sixth not delivered
      const statuses = ["delivered", "failed", "delivered", "suppressed", "delivered", "failed", "delivered"];
      for (const [index, status] of statuses.entries()) {
        const [event] = await sql<{ id: string }[]>`
          INSERT INTO notifications.events (definition_id, recipient_user_id, recipient_key, idempotency_key, title, created_at)
          VALUES (${`${appId}.reply`}, ${userId}::uuid, ${`user:${userId}`}, ${`${suffix}-${index}`}, ${`Message ${index + 1}`},
            now() - ${`${index} minutes`}::interval) RETURNING id
        `;
        await sql`INSERT INTO notifications.deliveries (event_id, channel, destination_key, destination_label, required, status, attempt_count)
          VALUES (${event!.id}::uuid, 'email', ${`email-${index}`}, 'person@example.test', false, ${status}, 1)`;
      }
      const list = (page: number, status?: "failed" | "pending") => userNotifications.history.list({ userId, page, perPage: 3, status });
      const read = async (...request: Parameters<typeof list>) => {
        const { items, total, failed, totalPages } = await list(...request);
        return { titles: items.map((item) => item.title), total, failed, totalPages };
      };
      expect(await read(1)).toEqual({ titles: ["Message 1", "Message 2", "Message 3"], total: 7, failed: 2, totalPages: 3 });
      expect(await read(3)).toEqual({ titles: ["Message 7"], total: 7, failed: 2, totalPages: 3 });
      expect(await read(1, "failed")).toEqual({ titles: ["Message 2", "Message 6"], total: 2, failed: 2, totalPages: 1 });
      // no entry of this state, and a page behind the last one: the counts are there without entries
      expect(await read(1, "pending")).toEqual({ titles: [], total: 0, failed: 2, totalPages: 0 });
      expect(await read(9)).toEqual({ titles: [], total: 7, failed: 2, totalPages: 3 });
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
      await sql`DELETE FROM notifications.definitions WHERE app_id = ${appId}`;
    }
  });
});
