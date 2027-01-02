import { expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "../lib/short-id";
import spacesApi from ".";

const suite = databaseSuite();
setDefaultTimeout(30_000);

suite("Spaces calendar link", () => {
  test("a Space with a name outside Latin-1 gives its events, and the calendar keeps this name", async () => {
    const token = `ical-${crypto.randomUUID()}`;
    const [space] = await sql<{ id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name, ical_token) VALUES (${newShortId()}, 'Team – 2027', ${token}) RETURNING id
    `;
    let accountId: string | null = null;
    try {
      const [column] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'Planned', 1024, false) RETURNING id
      `;
      await sql`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Quarterly review', 1024,
          '2027-03-01T09:00:00Z', '2027-03-01T10:00:00Z')
      `;
      const [account] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind) VALUES (${`Calendar link ${newShortId()}`}, 'agent') RETURNING id
      `;
      accountId = account!.id;
      const credential = await serviceAccountCredentials.createApiToken({
        serviceAccountId: accountId,
        name: "calendar",
        scopes: ["read"],
      });
      if (!credential.ok) throw new Error(credential.error.message);

      const feed = await spacesApi.request(`/calendar/ical/${token}.ics`, {
        headers: { authorization: `Bearer ${credential.data.token}` },
      });

      expect(feed.status).toBe(200);
      expect(feed.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
      expect(feed.headers.get("content-disposition")).toBe(
        `attachment; filename="Team _ 2027.ics"; filename*=UTF-8''Team%20%E2%80%93%202027.ics`,
      );
      expect(await feed.text()).toContain("SUMMARY:Quarterly review");
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
      if (accountId) await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    }
  });
});
