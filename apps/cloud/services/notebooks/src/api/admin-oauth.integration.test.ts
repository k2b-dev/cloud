import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertAdminMutationsRejectReadOAuth, withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { readAdminActivity } from "../admin-activity";
import { migrate } from "../migrate";
import "../../../../../../scripts/fixtures/authorization-preload";
import "../frontend/[id]/_components/detail/ssr-test-plugin";

const { default: routes } = await import("./index");

suiteFor(
  "database",
  "nats",
  "valkey",
)("notebooks administrator OAuth ceiling", () => {
  test("every admin mutation rejects a real read-only administrator token", () =>
    withAdminOAuth(async ({ readHeaders }) => {
      await assertAdminMutationsRejectReadOAuth(routes, readHeaders, (path) => path.startsWith("/admin/"));
    }));
  test("administration pages require the admin role and expose only filtered metadata, in stable order", async () => {
    await migrate();
    const search = "records-" + testShortId();
    const ids = Array.from({ length: 101 }, () => testShortId());
    const address = "/admin/activity?view=noaccess&search=" + search;
    await withAdminOAuth(
      async ({ sessionHeaders }) => {
        expect((await routes.request(address, { headers: sessionHeaders })).status).toBe(403);
      },
      { admin: false },
    );
    // Every row ties on both name and creation time, even across the page boundary.
    const expected = await sql<{ short_id: string }[]>`WITH added AS (
      INSERT INTO notebooks.notebooks(short_id,name,created_at)
      SELECT short_id, ${search}, '2026-10-10T01:00:00Z' FROM unnest(${ids}::text[]) AS short_id
      RETURNING id,short_id
    ) SELECT short_id FROM added ORDER BY id`;
    try {
      await withAdminOAuth(async ({ readHeaders }) => {
        const load = async (page: number) => {
          const response = await routes.request(address + "&page=" + page, { headers: readHeaders });
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toContain("no-store");
          const result = await response.json();
          expect(result).toMatchObject({ page, total: 101, hasMore: page === 1 });
          expect(result.items.map((row: { id: string }) => row.id)).toEqual(
            expected.slice((page - 1) * 100, page * 100).map((row) => row.short_id),
          );
          expect(Object.keys(result.items[0]).sort()).toEqual(
            ["id", "name", "permissionCount", "changes", "access", "icon", "noteCount", "lastActivityAt"].sort(),
          );
        };
        await load(1);
        await load(2);
        expect((await routes.request(address + "&page=0", { headers: readHeaders })).status).toBe(400);
      });
      const meter = await meterSql();
      try {
        for (const page of [1, 2]) {
          expect(
            await meter.during(() =>
              readAdminActivity({ page, search, view: "noaccess", now: new Date("2026-11-30T10:40:00Z"), timeZone: "Europe/Berlin" }),
            ),
          ).toHaveLength(3);
        }
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE short_id=ANY(${ids}::text[])`;
    }
  }, 120_000);
});
