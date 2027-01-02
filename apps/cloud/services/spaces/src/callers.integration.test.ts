import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { type CloudRuntime, PWA_COOKIES, type RuntimeAppMeta } from "@k2b/cloud/contracts";
import type { AccessEntry, AuthContext } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { prepareIdentitySigner } from "@k2b/cloud/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { islandProps } from "../../../../../scripts/fixtures/island-props";
import { asCore } from "../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import type { Space } from "./contracts";

// What the pages, the administration and the list of access of Spaces answer to each sort of account. The database, the
// sign-ins and the middleware are real. What the entries of a Space give each of them stands in
// `service-accounts.integration.test.ts`.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("spaces_callers");
  afterAll(() => database.drop());
}
// After the database: the keys that sign a token have to stand where Cloud looks for them.
await import("../../../../../scripts/fixtures/authorization-preload");
const root = mkdtempSync(join(tmpdir(), "spaces-callers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

type Headers = Record<string, string>;
const ORIGIN = "http://localhost:3000";

suiteFor(
  "database",
  "valkey",
  "nats",
)("who calls Spaces", () => {
  // Every test asks many routes as the same few accounts, and the limit counts them by account.
  useTestSettings({ "app.url": ORIGIN, "security.rate_limit_per_second": 1000 });
  const cloud = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  const stubs: { mockRestore(): void }[] = [];
  let anna: string;
  let ben: string;
  let space: { id: string; shortId: string };

  const insert = async (query: Promise<{ id: string }[]>) => {
    const [row] = await query;
    if (!row) throw new Error("The row is missing");
    return row.id;
  };
  const person = (name: string, admin = false) =>
    insert(sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`callers-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`);
  const allRightsOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES ('Laptop', 'user_delegated', ${userId}::uuid) RETURNING id`);
  const ownOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES ('Backup', ${userId}::uuid, 'own') RETURNING id`);
  const accountAt = (type: string, id: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`At ${type}`}, 'resource_bound', 'spaces', ${type}, ${id}) RETURNING id`);
  const ofTheOrganization = () =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Import ${crypto.randomUUID()}`}, 'standalone') RETURNING id`);
  const share = async (principal: { user?: string; account?: string }, permission: "read" | "admin") => {
    const entry = await insert(sql`INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${principal.user ?? null}::uuid, ${principal.account ?? null}::uuid, ${permission}) RETURNING id`);
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space.id}::uuid, ${entry}::uuid)`;
    return entry;
  };

  beforeAll(async () => {
    await initializeTestPlatform("spaces");
    const shell: RuntimeAppMeta = { id: "pwa", name: "Mobile app", icon: "ti ti-device-mobile", description: "", routes: ["/pwa"] };
    const { app } = await import("./config");
    const calendarView = await import("./service/calendar-view");
    const mail = await import("./service/mail-integration");
    stubs.push(
      stubRailSnapshot(),
      // Other applications answer these over HTTP.
      spyOn(calendarView, "loadCalendarSources").mockResolvedValue([]),
      spyOn(mail, "isMailInvitationIntegrationAvailable").mockResolvedValue(false),
    );
    cloud.use("*", async (c, next) => {
      c.set("runtime", { apps: [shell, app.meta] } as unknown as CloudRuntime);
      await next();
    });
    cloud.route("/api/spaces", (await import("./api")).default);
    cloud.route("/app/spaces", (await import("./frontend")).default);
    cloud.route("/pwa/spaces", (await import("./pwa")).pwaRoutes);

    [anna, ben] = [await person("Anna Muster", true), await person("Ben Beispiel")];
    const shortId = testShortId();
    space = { id: await insert(sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${shortId}, 'Garden') RETURNING id`), shortId };
    const column = await insert(sql`INSERT INTO spaces.columns (short_id, space_id, name, rank)
      VALUES (${testShortId()}, ${space.id}::uuid, 'Open', 1024) RETURNING id`);
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title) VALUES (${testShortId()}, ${space.id}::uuid, ${column}::uuid, 'Plan the beds')`;
    for (const user of [anna, ben]) await share({ user }, "admin");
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
    const { issuer } = await getIdentityRuntimeConfig();
    const signed = await new SignJWT({ token_use: "access", client_id: "cloud-cli", scope: "read write admin", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer(issuer)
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

  /**
   * Everybody who asks. Anna is an administrator, Ben is not, and both manage the Space. Code has no key and signs in
   * nowhere.
   */
  const everybody = async () => {
    const [ofSpace, ofOrganization] = [await accountAt("space", space.shortId), await ofTheOrganization()];
    for (const account of [ofSpace, ofOrganization]) await share({ account }, "admin");
    const itself = await accountAt("cloud.app", "spaces");
    return {
      "Anna in the browser": await session(anna),
      "the phone of Anna": await phone(anna),
      "a program that Anna connected": await programOf(anna),
      "a key with all rights of Anna": await keyOf(await allRightsOf(anna)),
      "a key of Anna that only reads": await keyOf(await allRightsOf(anna), ["read"]),
      "Ben in the browser": await session(ben),
      "a key with all rights of Ben": await keyOf(await allRightsOf(ben)),
      "an account of Anna with rights of its own": await keyOf(await ownOf(anna)),
      "an account of the Space that manages it": await keyOf(ofSpace),
      "an account of the organization that manages the Space": await keyOf(ofOrganization),
      "the account with which an app signs in": await token({ service_account_id: itself }, itself),
      nobody: {},
    } satisfies Record<string, Headers>;
  };
  type Who = keyof Awaited<ReturnType<typeof everybody>>;
  type Row<T> = Record<Who, T>;

  const send = (headers: Headers, path: string, json?: unknown, method = json === undefined ? "GET" : "POST") =>
    cloud.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...headers,
        origin: ORIGIN,
        "accept-language": "en",
        "x-forwarded-for": uniqueCallerAddress(),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
  const answersOf = async <T>(ask: (headers: Headers) => Promise<T>) => {
    const answers: [string, T][] = [];
    for (const [who, headers] of Object.entries(await everybody())) answers.push([who, await ask(headers)]);
    return Object.fromEntries(answers);
  };

  test("a page opens for a person and a program with all their rights, and the Cloud app only for its own sign-in", async () => {
    const document = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    const web: Row<number> = {
      "Anna in the browser": 200,
      "the phone of Anna": 302,
      "a program that Anna connected": 200,
      "a key with all rights of Anna": 200,
      "a key of Anna that only reads": 200,
      "Ben in the browser": 200,
      "a key with all rights of Ben": 200,
      "an account of Anna with rights of its own": 403,
      "an account of the Space that manages it": 403,
      "an account of the organization that manages the Space": 403,
      "the account with which an app signs in": 403,
      nobody: 302,
    };
    for (const page of ["", "/calendar", `/${space.shortId}`, `/${space.shortId}/settings`]) {
      const answers = await answersOf(async (headers) => (await send({ ...headers, ...document }, `/app/spaces${page}`)).status);
      expect({ page, answers }).toEqual({ page, answers: web });
    }
    const onlyThePhone = <T>(opens: T, leaves: T) =>
      Object.fromEntries(Object.keys(web).map((who) => [who, who === "the phone of Anna" ? opens : leaves]));
    for (const page of ["", `/${space.shortId}`]) {
      const answers = await answersOf(async (headers) => (await send({ ...headers, ...document }, `/pwa/spaces${page}`)).status);
      expect({ page, answers }).toEqual({ page, answers: onlyThePhone(200, 302) });
    }
    // The page reads its search as JSON.
    const found = await answersOf(async (headers) => {
      const answer = await send({ ...headers, accept: "application/json" }, "/pwa/spaces?q=plan");
      return answer.status === 200 ? ((await answer.json()) as { title: string }[]).map((task) => task.title) : answer.status;
    });
    expect(found).toEqual(onlyThePhone<number | string[]>(["Plan the beds"], 302));
  }, 120_000);

  test("only the rights of an administrator open the administration, and never on a phone", async () => {
    const answers = await answersOf(async (headers) => {
      const principal = { type: "user", userId: await person("New Member") };
      return (await send(headers, `/api/spaces/admin/${space.shortId}/access`, { principal, permission: "read" })).status;
    });
    expect(answers).toEqual({
      "Anna in the browser": 200,
      "the phone of Anna": 403,
      "a program that Anna connected": 200,
      "a key with all rights of Anna": 200,
      "a key of Anna that only reads": 403,
      "Ben in the browser": 403,
      "a key with all rights of Ben": 403,
      "an account of Anna with rights of its own": 403,
      "an account of the Space that manages it": 403,
      "an account of the organization that manages the Space": 403,
      "the account with which an app signs in": 403,
      nobody: 401,
    } satisfies Row<number>);
  }, 60_000);

  test("the list of access leads to the Code of an application only with the rights of an administrator", async () => {
    const link = "/admin/code?sec=code&app=greenhouse";
    const code = await insertCodeAccount("app:greenhouse");
    await share({ account: code.id }, "read");
    const answers = await answersOf<number | string>(async (headers) => {
      const answer = await send(headers, `/api/spaces/${space.shortId}/access`);
      if (!answer.ok) return answer.status;
      const entries = (await answer.json()) as AccessEntry[];
      const entry = entries.find(({ principal }) => principal.type === "service_account" && principal.serviceAccountId === code.id);
      expect(entry?.serviceAccountOwner).toBe("code");
      return entry?.serviceAccountHref ?? "without it";
    });
    expect(answers).toEqual({
      "Anna in the browser": link,
      // The phone signs in without the role of an administrator.
      "the phone of Anna": "without it",
      "a program that Anna connected": link,
      "a key with all rights of Anna": link,
      "a key of Anna that only reads": 403,
      "Ben in the browser": "without it",
      "a key with all rights of Ben": "without it",
      "an account of Anna with rights of its own": 403,
      "an account of the Space that manages it": "without it",
      "an account of the organization that manages the Space": "without it",
      "the account with which an app signs in": 403,
      nobody: 401,
    } satisfies Row<number | string>);
  }, 60_000);

  test("the address of the calendar goes to people and to programs with all rights of their person", async () => {
    const at = `/api/spaces/${space.shortId}`;
    /** What the answer holds: an address, and whether it opens the calendar, `null` for every Space, or the status of a refusal. */
    const address = async (headers: Headers, path: string, json?: unknown, method?: string) => {
      const answer = await send(headers, path, json, method);
      if (!answer.ok) return answer.status;
      const text = await answer.text();
      const html = answer.headers.get("content-type")?.startsWith("text/html");
      const held = [...(html ? JSON.stringify(islandProps(text).islands) : text).matchAll(/"icalToken":(null|"[^"]*")/g)].map(
        ([, value]) => JSON.parse(value!) as string | null,
      );
      if (held.length === 0) return "without the field";
      const token = held.find((value) => value !== null);
      if (token === undefined) return "null";
      return (await send(headers, `/api/spaces/calendar/ical/${token}.ics`)).ok ? "opens" : "does not open";
    };
    /** A new Space is answered like its details, which the table asks for too. */
    const created = async (headers: Headers) => {
      const answer = await send(headers, "/api/spaces", { name: "Yard", color: "#22c55e" });
      if (!answer.ok) return answer.status;
      const { id, icalToken } = (await answer.json()) as Space;
      const details = (await (await send(headers, `/api/spaces/${id}`)).json()) as Space;
      return icalToken === details.icalToken ? "like its details" : "another address";
    };
    const answers = async (headers: Headers) => {
      const page = { ...headers, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
      return {
        renewed: await address(headers, `${at}/regenerate-ical-token`, {}),
        list: await address(headers, "/api/spaces"),
        resolved: await address(headers, `/api/spaces/resolve?space=${space.shortId}`),
        details: await address(headers, at),
        changed: await address(headers, at, { description: "Beds and paths" }, "PATCH"),
        settings: await address(headers, `${at}/settings-context`),
        page: await address(page, `/app/spaces/${space.shortId}`),
        settingsPage: await address(page, `/app/spaces/${space.shortId}/settings`),
        created: await created(headers),
      };
    };
    type Answers = Awaited<ReturnType<typeof answers>>;
    const person: Answers = {
      renewed: "opens",
      list: "opens",
      resolved: "opens",
      details: "opens",
      changed: "opens",
      settings: "opens",
      page: "opens",
      settingsPage: "opens",
      created: "like its details",
    };
    const manages: Answers = {
      renewed: 403,
      list: "null",
      resolved: "null",
      details: "null",
      changed: "null",
      settings: 403,
      page: 403,
      settingsPage: 403,
      created: 403,
    };
    const reads: Answers = { ...manages, changed: 403 };

    const other = testShortId();
    await sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${other}, 'Orchard')`;
    const callers = { ...(await everybody()), "an account of another Space": await keyOf(await accountAt("space", other)) };
    // Every account may read a public Space.
    const open = await share({}, "read");
    try {
      for (const [who, expected] of [
        ["Ben in the browser", person],
        ["a key with all rights of Ben", person],
        ["an account of the Space that manages it", manages],
        ["an account of the organization that manages the Space", manages],
        ["an account of another Space", reads],
        ["an account of Anna with rights of its own", reads],
        ["the account with which an app signs in", reads],
      ] as const)
        expect({ who, answers: await answers(callers[who]) }).toEqual({ who, answers: expected });
    } finally {
      await sql`DELETE FROM auth.access WHERE id = ${open}::uuid`;
    }
  }, 120_000);
});
