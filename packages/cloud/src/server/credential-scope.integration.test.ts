import { expect, test } from "bun:test";
import { Hono } from "hono";
import { withAdminOAuth } from "../../../../scripts/fixtures/admin-oauth";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { createTestSession } from "../services/session/session.test-fixture";
import { actorCredentialScopeCeiling, hasCredentialScope } from "./credential-scope";
import { type AuthContext, auth } from "./middleware/auth";

suiteFor(
  "database",
  "nats",
  "valkey",
)("personal credential scope boundary", () => {
  test("issued keys retain raw actor and authority scopes while resolving ceilings", async () => {
    const userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile)
      VALUES (${userId}::uuid, ${`personal-ceiling-${userId}`}, 'local', 'user')`;
    try {
      const sessionToken = await createTestSession(userId);
      const keys = await personalApiKeys(userId, sessionToken);
      const app = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
        const actor = c.get("actor");
        return c.json({
          actorScopes: actor.kind === "service_account" ? actor.scopes : null,
          ceiling: actorCredentialScopeCeiling(actor, "demo"),
          raw: auth.getAuthority(c).scopes,
          subject: c.get("accessSubject"),
          writes: hasCredentialScope(auth.getAuthority(c), "demo", "write", "admin"),
        });
      });
      for (const [headers, raw, ceiling, writes] of [
        [keys.full, [], "admin", true],
        [keys.read, ["read"], "read", false],
        [keys.write, ["write"], "write", true],
      ] as const) {
        const response = await app.request("/", { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ actorScopes: raw, raw, ceiling, subject: { type: "user", userId }, writes });
      }
      expect(
        await sql<{ account: string; name: string; scopes: string[] | null }[]>`
          SELECT sa.name AS account, c.name, c.scopes FROM auth.service_account_credentials c
          JOIN auth.service_accounts sa ON sa.id = c.service_account_id
          WHERE sa.delegated_user_id = ${userId}::uuid ORDER BY c.name`,
      ).toEqual([
        { account: "Full access control", name: "Full access control", scopes: null },
        { account: "Personal API keys", name: "Read control", scopes: ["read"] },
        { account: "Personal API keys", name: "Write control", scopes: ["write"] },
      ]);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE delegated_user_id = ${userId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });

  test(
    "mutation admission orders API scopes and keeps explicit read-only entries",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders, readHeaders, writeHeaders }) => {
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!token) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, token);
          let writes = 0;
          const app = new Hono<AuthContext>()
            .use(auth.requireRole("authenticated"))
            .get("/ceiling", (c) => c.text(actorCredentialScopeCeiling(c.get("actor"), null)))
            .post("/query", auth.readOnly, (c) => c.text("read"))
            .all("/write", (c) => {
              writes++;
              return c.text("written");
            });
          try {
            expect(await (await app.request("/ceiling", { headers: readHeaders })).text()).toBe("read");
            expect(await (await app.request("/ceiling", { headers: sessionHeaders })).text()).toBe("admin");
            for (const [headers, allowed, queryAllowed] of [
              [keys.read, false, true],
              [keys.write, true, true],
              [keys.full, true, true],
              [readHeaders, false, true],
              [writeHeaders, true, false],
              [sessionHeaders, true, true],
            ] as const) {
              expect((await app.request("/query", { method: "POST", headers })).status).toBe(queryAllowed ? 200 : 403);
              for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const before = writes;
                const response = await app.request("/write", { method, headers });
                expect(response.status).toBe(allowed ? 200 : 403);
                expect(writes).toBe(before + Number(allowed));
              }
            }
          } finally {
            await sql`DELETE FROM auth.service_accounts WHERE delegated_user_id = ${userId}::uuid`;
          }
        },
        { admin: false },
      ),
    30_000,
  );
});
