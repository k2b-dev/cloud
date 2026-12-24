import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertAdminMutationsRejectReadOAuth, withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import verifyRoutes from "../verify";
import "../../../../../../scripts/fixtures/authorization-preload";
import routes from "./index";

suiteFor(
  "database",
  "nats",
  "valkey",
)("proxy-auth administrator OAuth ceiling", () => {
  test("the list keeps the array response and pages only when asked", () =>
    withAdminOAuth(async ({ adminHeaders }) => {
      await migrate();
      const prefix = "batch-" + crypto.randomUUID();
      try {
        await sql`INSERT INTO proxy_auth.clients(name) SELECT ${prefix} || '-' || lpad(i::text,3,'0') FROM generate_series(1,51) AS i`;
        const get = (query: string) => routes.request("/" + query, { headers: adminHeaders });
        const list = await get("");
        expect(list.status).toBe(200);
        const body = await list.json();
        expect(Array.isArray(body)).toBe(true);
        expect(body).toHaveLength(51);
        const next = await get("?page=2&search=" + prefix);
        expect(next.status).toBe(200);
        expect(await next.json()).toMatchObject([{ name: prefix + "-051" }]);
        expect((await get("?page=0")).status).toBe(400);
      } finally {
        await sql`DELETE FROM proxy_auth.clients WHERE starts_with(name,${prefix})`;
      }
    }));
  test("every admin mutation rejects a real read-only administrator token", () =>
    withAdminOAuth(async ({ readHeaders }) => {
      await assertAdminMutationsRejectReadOAuth(routes, readHeaders);
    }));
});

suiteFor(
  "database",
  "nats",
  "valkey",
)("Proxy authentication credential ceiling", () => {
  test("read OAuth cannot obtain unrestricted forwarded identity through GET", () =>
    withAdminOAuth(async ({ readHeaders }) => {
      const response = await verifyRoutes.request("/verify/example", { headers: readHeaders });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
    }));
});
