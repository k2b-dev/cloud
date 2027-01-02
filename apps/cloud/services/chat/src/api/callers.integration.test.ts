import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { type CloudRuntime, PWA_COOKIES, type RuntimeAppMeta } from "@k2b/cloud/contracts";
import { type AuthContext, createAccess } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { prepareIdentitySigner } from "@k2b/cloud/services/identity/key-ring";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { fromJSON } from "seroval";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";

// What the pages, the administration and the read state of Chat do for each sort of account. The database, the sign-ins
// and the middleware are real. What the entries of a chat give each of them stands in `service-accounts.integration.test.ts`.
// Code has no key and signs in nowhere, so it is missing here.
const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("chat_callers") : null;
// It signs with a key of the database that is selected when it loads.
await import("../../../../../../scripts/fixtures/authorization-preload");
if (database) afterAll(() => database.drop());
const root = mkdtempSync(join(tmpdir(), "chat-callers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });
setDefaultTimeout(120_000);

type Headers = Record<string, string>;
const ORIGIN = "http://localhost:3000";

suiteFor(
  "database",
  "valkey",
  "nats",
)("who calls Chat", () => {
  // Every test asks many routes as the same few accounts, and the limit counts them by account.
  useTestSettings({ "app.url": ORIGIN, "security.rate_limit_per_second": 1000 });
  const cloud = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  const stubs: { mockRestore(): void }[] = [];
  let anna: string;
  let gina: string;
  let chat: { id: string; shortId: string };

  const insert = async (query: Promise<{ id: string }[]>) => {
    const [row] = await query;
    if (!row) throw new Error("The row is missing");
    return row.id;
  };
  const person = (name: string, profile: "user" | "guest", admin: boolean) =>
    insert(sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`callers-${crypto.randomUUID()}`}, 'local', ${profile}, ${name}, ${admin}) RETURNING id`);
  const allRightsOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES ('Laptop', 'user_delegated', ${userId}::uuid) RETURNING id`);
  const ownOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES ('Backup', ${userId}::uuid, 'own') RETURNING id`);
  const accountAt = (appId: string, type: string, id: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`At ${type}`}, 'resource_bound', ${appId}, ${type}, ${id}) RETURNING id`);
  const ofTheOrganization = () =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Import ${crypto.randomUUID()}`}, 'standalone') RETURNING id`);
  const share = async (principal: { user?: string; account?: string }, permission: "read" | "admin") => {
    const made = await createAccess({
      principal: principal.user
        ? { type: "user", userId: principal.user }
        : { type: "service_account", serviceAccountId: principal.account! },
      permission,
      resourceAccess: {
        own: sql`SELECT access_id FROM chat.conversation_access WHERE conversation_id = ${chat.id}::uuid AND role = 'member'`,
        inherited: null,
      },
      requestedBy: { type: "user", userId: anna },
      object: { type: "chat.conversation", id: chat.shortId },
    });
    if (!made.ok) throw new Error(made.error.message);
    await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
      VALUES (${chat.id}::uuid, ${made.data.id}::uuid, 'member', 'user', ${anna}::uuid)`;
    await sql`INSERT INTO chat.participants (conversation_id, principal_type, principal_id, origin, joined_seq)
      VALUES (${chat.id}::uuid, ${principal.user ? "user" : "service_account"}, ${principal.user ?? principal.account}::uuid, 'direct', 0)`;
  };

  beforeAll(async () => {
    await initializeTestPlatform("chat");
    await (await import("../migrate")).migrate();
    const shell: RuntimeAppMeta = { id: "pwa", name: "Mobile app", icon: "ti ti-device-mobile", description: "", routes: ["/pwa"] };
    const { app } = await import("../config");
    stubs.push(stubRailSnapshot());
    cloud.use("*", async (c, next) => {
      c.set("runtime", { apps: [shell, app.meta] } as unknown as CloudRuntime);
      await next();
    });
    const pages = await import("../frontend");
    cloud.route("/api/chat", (await import(".")).default);
    cloud.route("/app/chat", pages.default);
    cloud.route("/pwa/chat", pages.pwaPages);

    [anna, gina] = [await person("Anna Muster", "user", true), await person("Gina Gast", "guest", false)];
    const shortId = testShortId();
    chat = {
      id: await insert(sql`INSERT INTO chat.conversations (short_id, created_by_type, created_by_id)
        VALUES (${shortId}, 'user', ${anna}::uuid) RETURNING id`),
      shortId,
    };
    await share({ user: anna }, "admin");
    await share({ user: gina }, "read");
  }, 60_000);
  afterAll(() => {
    for (const stub of stubs) stub.mockRestore();
  });

  const session = async (userId: string): Promise<Headers> => ({ cookie: `session_token=${await createTestSession(userId)}` });
  const phone = async (userId: string): Promise<Headers> => ({
    cookie: `${PWA_COOKIES.session}=${(await createTestAppSession(userId)).token}`,
  });
  const keyOf = async (accountId: string, scopes: string[] | null = null): Promise<Headers> => {
    const key = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Key", scopes }));
    if (!key.ok) throw new Error(key.error.message);
    return { authorization: `Bearer ${key.data.token}` };
  };
  const token = async (claims: Record<string, unknown>, subject: string): Promise<Headers> => {
    const signer = await prepareIdentitySigner("oauth");
    const signed = await new SignJWT({ token_use: "access", client_id: "cloud-cli", scope: "read write admin", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer(ORIGIN)
      .setAudience("cloud")
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signer.key);
    return { authorization: `Bearer ${signed}` };
  };
  const programOf = async (userId: string) => {
    const [row] = await sql<{ epoch: string }[]>`SELECT auth_epoch AS epoch FROM auth.users WHERE id = ${userId}::uuid`;
    return token({ id: userId, auth_epoch: Number(row!.epoch) }, userId);
  };

  /** Everybody who asks. Anna is an administrator, Gina is a guest. Every account but the last one is in the chat. */
  const everybody = async () => {
    const accounts = {
      own: await ownOf(anna),
      chat: await accountAt("chat", "conversation", chat.shortId),
      shared: await ofTheOrganization(),
    };
    for (const account of Object.values(accounts)) await share({ account }, "read");
    const itself = await accountAt("chat", "cloud.app", "chat");
    return {
      "Anna in the browser": await session(anna),
      "the phone of Anna": await phone(anna),
      "a program that Anna connected": await programOf(anna),
      "a key with all rights of Anna": await keyOf(await allRightsOf(anna)),
      "Gina in the browser": await session(gina),
      "a program that Gina connected": await programOf(gina),
      "a key with all rights of Gina": await keyOf(await allRightsOf(gina)),
      "an account of Anna with rights of its own": await keyOf(accounts.own),
      "an account of the chat": await keyOf(accounts.chat),
      "an account of the organization": await keyOf(accounts.shared),
      "the account with which an app signs in": await token({ service_account_id: itself }, itself),
    } satisfies Record<string, Headers>;
  };
  type Row<T> = Record<keyof Awaited<ReturnType<typeof everybody>>, T>;
  const send = (headers: Headers, path: string, method = "GET", json?: unknown) =>
    cloud.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        "accept-language": "en",
        "x-forwarded-for": uniqueCallerAddress(),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
  const answersOf = async <T>(ask: (headers: Headers) => Promise<T>) => {
    const answers: [string, T][] = [];
    for (const [who, headers] of Object.entries(await everybody())) answers.push([who, await ask(headers)]);
    return Object.fromEntries(answers);
  };

  test("a page opens for a person and a program with all their rights, and knows a guest through either", async () => {
    const ask = (path: string) =>
      answersOf<number | string>(async (headers) => {
        const answer = await send({ ...headers, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, path);
        if (answer.status !== 200) return answer.status;
        const island = /data-file="Chat(?:Workspace|WorkspaceV2|PanelV2)\.island\.tsx"><!--ssr-props:([\s\S]*?)-->/.exec(
          await answer.text(),
        );
        if (!island) throw new Error(`No Chat on ${path}`);
        return fromJSON<{ guest: boolean }>(JSON.parse(island[1]!)).guest ? "a guest" : "no guest";
      });
    const web: Row<number | string> = {
      "Anna in the browser": "no guest",
      "the phone of Anna": 302,
      "a program that Anna connected": "no guest",
      "a key with all rights of Anna": "no guest",
      "Gina in the browser": "a guest",
      "a program that Gina connected": "a guest",
      "a key with all rights of Gina": "a guest",
      "an account of Anna with rights of its own": 403,
      "an account of the chat": 403,
      "an account of the organization": 403,
      "the account with which an app signs in": 403,
    };
    for (const page of ["", `/c/${chat.shortId}`, `/panel/c/${chat.shortId}`])
      expect({ page, answers: await ask(`/app/chat${page}`) }).toEqual({ page, answers: web });
    const app = Object.fromEntries(Object.keys(web).map((who) => [who, who === "the phone of Anna" ? "no guest" : 302]));
    for (const page of ["", `/c/${chat.shortId}`]) expect({ page, answers: await ask(`/pwa/chat${page}`) }).toEqual({ page, answers: app });
  });

  test("only the rights of an administrator change a setting, and the audit log names that person", async () => {
    const answers = await answersOf(async (headers) => {
      const since = await insert(sql`SELECT COALESCE(MAX(created_at), '-infinity')::text AS id FROM audit.events`);
      const { status } = await send(headers, "/api/chat/admin/settings/chat.push_preview", "PUT", { value: true });
      const [event] = await sql<{ actor_user_id: string | null }[]>`SELECT actor_user_id FROM audit.events
        WHERE action = 'settings.update' AND target_id = 'chat.push_preview' AND created_at > ${since}::timestamptz`;
      return [status, event ? (event.actor_user_id === anna ? "Anna" : "somebody else") : null];
    });
    expect(answers).toEqual({
      "Anna in the browser": [200, "Anna"],
      "the phone of Anna": [403, null],
      "a program that Anna connected": [200, "Anna"],
      "a key with all rights of Anna": [200, "Anna"],
      "Gina in the browser": [403, null],
      "a program that Gina connected": [403, null],
      "a key with all rights of Gina": [403, null],
      "an account of Anna with rights of its own": [403, null],
      "an account of the chat": [403, null],
      "an account of the organization": [403, null],
      "the account with which an app signs in": [403, null],
    } satisfies Row<[number, string | null]>);
  });

  test("Chat keeps the language of a person who reads, and never the one of a service account", async () => {
    const answers = await answersOf(async (headers) => {
      await sql`DELETE FROM chat.account_prefs`;
      const { status } = await send({ ...headers, "accept-language": "de" }, `/api/chat/conversations/${chat.shortId}/read`, "POST", {
        seq: 1,
        thread: "all",
      });
      const kept = await sql<{ principal_id: string; locale: string | null }[]>`SELECT principal_id, locale FROM chat.account_prefs`;
      return [
        status,
        ...kept.map((row) => `${row.principal_id === anna ? "Anna" : row.principal_id === gina ? "Gina" : "account"} ${row.locale}`),
      ];
    });
    expect(answers).toEqual({
      "Anna in the browser": [200, "Anna de"],
      "the phone of Anna": [200, "Anna de"],
      "a program that Anna connected": [200, "Anna de"],
      "a key with all rights of Anna": [200],
      "Gina in the browser": [200, "Gina de"],
      "a program that Gina connected": [200, "Gina de"],
      "a key with all rights of Gina": [200],
      "an account of Anna with rights of its own": [200],
      "an account of the chat": [200],
      "an account of the organization": [200],
      "the account with which an app signs in": [404],
    } satisfies Row<(number | string)[]>);
  });
});
