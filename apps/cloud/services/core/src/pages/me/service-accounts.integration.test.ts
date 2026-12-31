import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { createCoreApiRouter } from "@k2b/cloud/api";
import { CreatePersonServiceAccountResponseSchema } from "@k2b/cloud/contracts/person-service-accounts";
import type { AuthContext } from "@k2b/cloud/server";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";

const root = mkdtempSync(join(tmpdir(), "core-service-accounts-pages-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("core_service_accounts_pages");
  afterAll(() => database.drop());
}
// A real Core identity authority on this database, so everybody signs in as in a running Cloud.
await import("../../../../../../../scripts/fixtures/authorization-preload");
const { withAdminOAuth } = await import("../../../../../../../scripts/fixtures/admin-oauth");
const { createPagesRouter } = await import("../create");

const origin = "https://cloud.example.test";
const ROUTE = "/api/me/service-accounts";
const PAGE = "/me/service-accounts";
const SECURITY = "/me/security";

const noMail = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  notifications: { sendNewBrowserSignIn: noMail, sendMagicLink: noMail, sendIpaLoginHint: noMail, sendPasswordReset: noMail },
});
const cloud = new Hono<AuthContext>()
  .use("*", async (c, next) => {
    c.set("runtime" as never, { apps: [] } as never);
    await next();
  })
  .route("/api", api)
  .route("/", createPagesRouter());

type Headers = Record<string, string>;
const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });
const ask = async (path: string, headers: Headers) => {
  const answer = await cloud.request(origin + path, { headers: { ...headers, "accept-language": "en" } });
  return { status: answer.status, location: answer.headers.get("location"), text: await answer.text() };
};
const create = async (headers: Headers, access: "own" | "owner", name: string) => {
  const answer = await cloud.request(origin + ROUTE, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ access, name, key: {} }),
  });
  expect(answer.status).toBe(201);
  const { account, key } = CreatePersonServiceAccountResponseSchema.parse(await answer.json());
  return { id: account.id, name, keyId: key!.id, headers: bearer(key!.token) };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("the pages about service accounts", () => {
  test("answer only the person who signed in, like the routes", () =>
    withAdminOAuth(
      async ({ userId, readHeaders }) => {
        const browser = bearer(await createTestSession(userId));
        const own = await create(browser, "own", "Website form");
        const owner = await create(browser, "owner", "Home automation");
        const accounts = [own, owner, await create(browser, "own", "Label printer")];
        const facts = accounts.flatMap(({ id, name, keyId }) => [id, name, keyId]);
        const count = "3 service accounts";
        const known = (text: string) => [...facts, count].filter((fact) => text.includes(fact));

        const phone = bearer((await createTestAppSession(userId)).token);
        for (const [way, headers] of Object.entries({ browser, "Cloud app": phone, OAuth: readHeaders }))
          for (const [path, shown] of [
            [ROUTE, facts],
            [PAGE, facts],
            [SECURITY, [count]],
          ] as const) {
            const { status, text } = await ask(path, headers);
            expect({ status, known: known(text) }, `${way} ${path}`).toEqual({ status: 200, known: [...shown] });
          }

        for (const { name, headers } of [own, owner])
          for (const path of [ROUTE, PAGE, SECURITY]) {
            const { status, location, text } = await ask(path, headers);
            expect({ status, location, known: known(text) }, `key of ${name} ${path}`).toEqual({ status: 403, location: null, known: [] });
            // The answer of every page that somebody may not open.
            if (path !== ROUTE) expect(text).toContain("Your account does not have permission to open this page.");
          }

        const [ben] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
          VALUES (${`pages-${crypto.randomUUID()}`}, 'local', 'user', 'Ben Beispiel') RETURNING id`;
        const bens = bearer(await createTestSession(ben!.id));
        for (const path of [ROUTE, PAGE, SECURITY]) {
          const { status, text } = await ask(path, bens);
          expect({ status, known: known(text) }, `Ben ${path}`).toEqual({ status: 200, known: [] });
        }
      },
      { admin: false },
    ));

  test("sign-in and devices finds the key that ends soon among all accounts, and only one that works", async () => {
    const [mia] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`pages-${crypto.randomUUID()}`}, 'local', 'user', 'Mia Muster') RETURNING id`;
    const browser = bearer(await createTestSession(mia!.id));
    const says = async () => {
      const { status, text } = await ask(SECURITY, browser);
      expect(status).toBe(200);
      return { count: text.match(/\d+ service accounts?/)?.[0], soon: text.includes("A key expires soon") };
    };
    const { keyId, id } = await create(browser, "owner", "Night backup");
    const ends = (days: number) =>
      sql`UPDATE auth.service_account_credentials SET expires_at = now() + ${days} * interval '1 day' WHERE id = ${keyId}::uuid`;
    expect((await says()).soon).toBe(false);
    await ends(2);
    expect((await says()).soon).toBe(true);
    // The list has these before the account with the key, so that one stands on its second page.
    await sql`INSERT INTO auth.service_accounts (name, status, owned_by_user_id, account_access)
      SELECT 'Sensor ' || n, 'active', ${mia!.id}::uuid, 'own' FROM generate_series(1, 100) n`;
    expect(await says()).toEqual({ count: "101 service accounts", soon: true });
    for (const [days, soon] of [
      [29, true],
      [31, false],
      [-1, false],
    ] as const) {
      await ends(days);
      expect((await says()).soon, `ends in ${days} days`).toBe(soon);
    }
    await ends(2);
    // A key of a disabled account does not work anyway.
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;
    expect((await says()).soon).toBe(false);
  });
});
