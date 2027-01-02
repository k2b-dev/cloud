import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "@k2b/cloud";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { accounts } from "@k2b/cloud/services/accounts";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../../scripts/fixtures/object-service-accounts-http";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import {
  initializeTestPlatform,
  requireInfraUrl,
  testFor,
  testInfra,
  useMigratedDatabase,
} from "../../../../../../scripts/fixtures/test-infra";
import { installFirstPartyModules } from "../../../../cli/test/fixtures/first-party";
import { gridsCapabilities } from "../capabilities";
import { app } from "../config";
import { applySchema } from "../engine/schema-change";
import { testIdentity } from "../v2/access.test-fixture";
import { openEngine } from "../v2/bases";
import { clearTestObjects, configureTestObjects } from "../v2/file-objects.test-fixture";
import { installRetentionGuards } from "../v2/retention-guard";
import { TRANSFER_CHUNK_BYTES } from "../v2/transfer-contracts";
import { runTransfer } from "../v2/transfer-jobs";
import { createTransfer, downloadTransfer, finishTransferUpload, getTransfer, uploadTransferChunk } from "../v2/transfers";
import gridsApi from ".";

// Every request goes through the routes of the running application, with a real session or a real API key.

const accountTest = testFor("s3", "database", "valkey", "rsql", "nats");
type Headers = Record<string, string>;
type Level = "read" | "write" | "admin";
type Principal = Record<string, string>;
type Entry = {
  id: string;
  permission: Level;
  ofBase?: true;
  atRest?: true;
  serviceAccountOwnerName?: string;
  serviceAccountOwner?: string;
  principal: { serviceAccountId?: string; userId?: string };
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

// The identity authority reads its signing keys once, so the test selects its database first.
const database =
  testInfra.database && testInfra.rsql && testInfra.nats && testInfra.valkey && testInfra.s3
    ? await useMigratedDatabase("grids_base_service_accounts")
    : undefined;
// Only the application that owns a base can end it.
if (database) await initializeTestPlatform("grids");
await import("../../../../../../scripts/fixtures/authorization-preload");

describe("The service accounts of a base", () => {
  useRegisteredTestApp("grids");
  const bases = new Set<string>();
  let http: ReturnType<typeof capabilityHttp>;
  // the query check's program lies in the package's assets, whatever directory the runner starts in
  const previousAppDir = process.env.APP_DIR;

  beforeAll(async () => {
    if (!database) return;
    process.env.APP_DIR = resolve(import.meta.dir, "../..");
    createAppEventTestHarness("grids", gridsCapabilities);
    installRetentionGuards();
    await configureTestObjects();
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    // Few people send all requests, and the limit counts them by person.
    await writeKey("security.rate_limit_per_second", 1000);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets", "security.rate_limit_per_second"]);
    http = capabilityHttp("grids", gridsCapabilities);
  }, 120_000);
  afterAll(async () => {
    if (!database) return;
    await clearTestObjects([...bases]);
    if (previousAppDir === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = previousAppDir;
    await database.drop();
  }, 120_000);

  /** Mounted as in the running application. */
  const router = new Hono().route("/", objectServiceAccountsHttp(app.meta, gridsCapabilities)).route("/api/grids", gridsApi);
  const requestOf = (headers: Headers, method: string, body?: unknown): RequestInit => ({
    method,
    headers: {
      ...headers,
      "x-forwarded-for": uniqueCallerAddress(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const send = async (headers: Headers, method: string, path: string, body?: unknown): Promise<Response> =>
    router.request(`/api/grids${path}`, requestOf(headers, method, body));
  const read = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    // A change without a result answers with an empty body.
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  };
  const refusal = async (response: Response) => `${response.status} ${((await response.json()) as { code?: string }).code}`;
  const accountsAt = (base: string, path = "") => `/_cloud/service-accounts/base/${base}${path}`;

  let people = 0;
  const signedIn = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, last_login_local)
      VALUES (${`base-accounts-${++people}`}, 'local', 'user', ${name}, now()) RETURNING id`;
    return { id: row!.id, headers: { cookie: `session_token=${await createTestSession(row!.id)}` } as Headers };
  };
  type Person = Awaited<ReturnType<typeof signedIn>>;
  const newBase = async (by: Person, template?: string) => {
    const { id } = await read<{ id: string }>(
      await send(by.headers, "POST", "/bases", { name: "Workshop", ...(template ? { template } : {}) }),
    );
    bases.add(id);
    return id;
  };
  /** A base with one table and one record. */
  const filledBase = async (by: Person) => {
    const id = await newBase(by);
    await applySchema(
      must(await openEngine(id)),
      { id: `account:${by.id}` },
      { version: 2, tables: [{ name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} }] },
      { expectVersion: 1, backupName: "accounts" },
    );
    await read(await send(by.headers, "POST", `/bases/${id}/tables/entry/records`, { values: { body: "Kept" } }));
    return id;
  };
  const share = (by: Person, base: string, principal: Principal, permission: Level) =>
    send(by.headers, "POST", `/bases/${base}/access`, { principal, permission });
  const accessOf = async (by: Person, base: string) => read<Entry[]>(await send(by.headers, "GET", `/bases/${base}/access`));
  const create = async (by: Person, base: string, name: string, level: Level) => {
    const response = await send(by.headers, "POST", accountsAt(base), { name, level, key: { expiresAt: null } });
    expect(response.status).toBe(201);
    const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
    return { id: account.id, headers: { authorization: `Bearer ${key.token}` } as Headers };
  };
  const listed = async (by: Person, base: string) =>
    (await read<{ items: { name: string; level: Level | null }[] }>(await send(by.headers, "GET", accountsAt(base)))).items
      .map(({ name, level }) => `${name}: ${level}`)
      .sort();
  /** The level that a caller has at the base, or the status that it answers. */
  const reaches = async (by: { headers: Headers }, base: string) => {
    const response = await send(by.headers, "GET", `/bases/${base}`);
    return response.ok ? ((await response.json()) as { permission: Level }).permission : response.status;
  };
  const toTrash = async (by: Person, base: string) => {
    await read(await send(by.headers, "DELETE", `/bases/${base}`));
    return (await read<{ deletion: { deletionId: string } }>(await send(by.headers, "GET", `/trash/bases/${base}`))).deletion.deletionId;
  };

  accountTest(
    "only a person who manages the base sees and changes its accounts, and each account has its own level",
    async () => {
      const [anna, editor, stranger] = [await signedIn("Anna"), await signedIn("Ben"), await signedIn("Cem")];
      const base = await filledBase(anna);
      const other = await filledBase(anna);
      await read(await share(anna, base, { type: "user", userId: editor.id }, "write"));
      const made = {
        read: await create(anna, base, "Reports", "read"),
        write: await create(anna, base, "Scale", "write"),
        admin: await create(anna, base, "Backup", "admin"),
      };
      for (const [level, account] of Object.entries(made)) {
        expect(await reaches(account, base)).toBe(level as Level);
        expect(await reaches(account, other)).toBe(404);
      }
      const code = await insertCodeAccount(`grids.base:${base}`, { title: "Entry form" });
      await read(await share(anna, base, { type: "service_account", serviceAccountId: code.id }, "write"));
      expect(await listed(anna, base)).toEqual(["Backup: admin", "Entry form: write", "Reports: read", "Scale: write"]);
      // The list of the base says which entries belong to its own accounts, its Code included.
      const entries = await accessOf(anna, base);
      expect(
        entries
          .filter(({ ofBase }) => ofBase)
          .map(({ principal }) => principal.serviceAccountId!)
          .sort(),
      ).toEqual([made.read.id, made.write.id, made.admin.id, code.id].sort());
      expect(entries).toHaveLength(6);

      for (const [who, caller, status] of [
        ["Edit", editor, 403],
        ["no access", stranger, 404],
        ["an account with Edit", made.write, 403],
        ["an account with Manage", made.admin, 403],
        ["nobody", { headers: {} as Headers }, 401],
      ] as const)
        for (const [method, path, body] of [
          ["GET", "", undefined],
          ["POST", "", { name: "Mine", level: "read", key: null }],
          ["PATCH", `/${made.read.id}`, { level: "admin" }],
          ["DELETE", `/${made.read.id}`, undefined],
        ] as const)
          expect(`${who} ${method} ${(await send(caller.headers, method, accountsAt(base, path), body)).status}`).toBe(
            `${who} ${method} ${status}`,
          );

      // An account with Manage may do what a person with Manage may, except look after the accounts.
      const everyone = { type: "authenticated" };
      expect((await send(made.write.headers, "POST", `/bases/${base}/access`, { principal: everyone, permission: "read" })).status).toBe(
        403,
      );
      const opened = await read<Entry>(
        await send(made.admin.headers, "POST", `/bases/${base}/access`, { principal: everyone, permission: "read" }),
      );
      expect(await reaches(stranger, base)).toBe("read");
      await read(await send(made.admin.headers, "DELETE", `/bases/${base}/access/${opened.id}`));
      expect(await reaches(stranger, base)).toBe(404);

      expect((await send(anna.headers, "PATCH", accountsAt(base, `/${made.read.id}`), { level: "write" })).status).toBe(200);
      expect(await reaches(made.read, base)).toBe("write");
      expect((await send(anna.headers, "DELETE", accountsAt(base, `/${made.read.id}`))).status).toBe(200);
      expect(await reaches(made.read, base)).toBe(401);
      expect(await sql`SELECT id FROM auth.access WHERE service_account_id = ${made.read.id}::uuid`).toHaveLength(0);
    },
    120_000,
  );

  accountTest(
    "an account works in views, queries, search and when it copies records, always only where it has access",
    async () => {
      const anna = await signedIn("Anna");
      const [base, source, shut] = [await filledBase(anna), await filledBase(anna), await filledBase(anna)];
      const account = await create(anna, base, "Scale", "write");
      await read(await share(anna, source, { type: "service_account", serviceAccountId: account.id }, "read"));
      const as = (method: string, path: string, body?: unknown) => send(account.headers, method, `/bases/${path}`, body);

      const records = async (at: string) => {
        const response = await as("POST", `${at}/tables/entry/records/query`, {});
        return response.ok ? JSON.stringify(await response.json()).includes("Kept") : response.status;
      };
      expect([await records(base), await records(source), await records(shut)]).toEqual([true, true, 404]);
      const copy = async (at: string) => (await as("POST", `${at}/tables/entry/records`, { values: { body: "Kept" } })).status;
      expect([await copy(base), await copy(source), await copy(shut)]).toEqual([200, 403, 404]);
      const query = async (at: string) => (await as("POST", `${at}/sql`, { sql: "SELECT body FROM entry" })).status;
      expect([await query(base), await query(source), await query(shut)]).toEqual([200, 200, 404]);
      const views = async (at: string) => (await as("GET", `${at}/tables/entry/views`)).status;
      expect([await views(base), await views(source), await views(shut)]).toEqual([200, 200, 404]);

      const found = await http.request(
        "/api/capabilities/v1/queries/grids/base.search",
        requestOf(account.headers, "POST", { input: { query: "Workshop", tags: [], limit: 50 } }),
      );
      const text = JSON.stringify(await read(found));
      expect([base, source, shut].map((id) => text.includes(id))).toEqual([true, true, false]);
      const bases = JSON.stringify(await read(await send(account.headers, "GET", "/bases")));
      expect([base, source, shut].map((id) => bases.includes(id))).toEqual([true, true, false]);
      expect((await send(account.headers, "POST", "/bases", { name: "Mine" })).status).toBe(403);
    },
    120_000,
  );

  accountTest(
    "an account works on after the person who created it is locked, rests with the base in the trash, and ends with it for good",
    async () => {
      const [anna, ben] = [await signedIn("Anna"), await signedIn("Ben")];
      const [base, other] = [await filledBase(anna), await filledBase(ben)];
      await read(await share(anna, base, { type: "user", userId: ben.id }, "admin"));
      const account = await create(anna, base, "Scale", "write");
      const neighbour = await create(ben, other, "Reports", "read");
      await read(await share(ben, other, { type: "service_account", serviceAccountId: account.id }, "read"));
      await read(await share(ben, base, { type: "service_account", serviceAccountId: neighbour.id }, "read"));
      const write = async () =>
        (await send(account.headers, "POST", `/bases/${base}/tables/entry/records`, { values: { body: "Weighed" } })).status;

      await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna.id}::uuid`;
      expect(await reaches(anna, base)).toBe(401);
      expect([await reaches(account, base), await write()]).toEqual(["write", 200]);

      const deletion = await toTrash(ben, base);
      expect([await reaches(account, base), await write(), await reaches(account, other)]).toEqual([404, 404, "read"]);
      expect((await send(account.headers, "GET", `/trash/bases/${base}`)).status).toBe(404);
      expect((await send(account.headers, "POST", `/trash/bases/${base}/restore`, { deletionId: deletion })).status).toBe(404);
      // Nobody changes the accounts of a base in the trash either.
      for (const [method, path, body] of [
        ["GET", "", undefined],
        ["POST", "", { name: "Late", level: "read", key: null }],
        ["DELETE", `/${account.id}`, undefined],
      ] as const)
        expect((await send(ben.headers, method, accountsAt(base, path), body)).status).toBe(404);

      await read(await send(ben.headers, "POST", `/trash/bases/${base}/restore`, { deletionId: deletion }));
      expect([await reaches(account, base), await write()]).toEqual(["write", 200]);
      expect(await listed(ben, base)).toEqual(["Scale: write"]);

      // The address may name the base in capitals. Its accounts carry the stored ID, and they end all the same.
      const again = await toTrash(ben, base);
      await read(await send(ben.headers, "DELETE", `/trash/bases/${base.toUpperCase()}?deletionId=${again}`));
      expect([await reaches(account, base), await reaches(account, other)]).toEqual([401, 401]);
      expect([await reaches(neighbour, base), await reaches(neighbour, other)]).toEqual([404, "read"]);
      expect(await sql`SELECT id FROM auth.access WHERE service_account_id = ${account.id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT id FROM auth.access WHERE service_account_id = ${neighbour.id}::uuid`).toHaveLength(1);
    },
    120_000,
  );

  accountTest(
    "the section knows a base only by its stored ID",
    async () => {
      const anna = await signedIn("Anna");
      const base = await newBase(anna);
      for (const id of [base.toUpperCase(), "workshop", crypto.randomUUID()]) {
        expect((await send(anna.headers, "GET", accountsAt(id))).status).toBe(404);
        expect((await send(anna.headers, "POST", accountsAt(id), { name: "Scale", level: "read", key: null })).status).toBe(404);
      }
      expect(await listed(anna, base)).toEqual([]);
    },
    60_000,
  );

  accountTest(
    "with several entries the highest level counts, and a change or removal applies to all of them",
    async () => {
      const anna = await signedIn("Anna");
      const base = await newBase(anna);
      const account = await create(anna, base, "Scale", "write");
      const further = (level: Level) => sql`WITH entry AS (
          INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, ${level}::auth.permission_level) RETURNING id
        ) INSERT INTO grids.base_access (base_id, access_id) SELECT ${base}::uuid, id FROM entry`;
      const entries = async () =>
        (await accessOf(anna, base))
          .filter(({ principal }) => principal.serviceAccountId === account.id)
          .map(({ permission }) => permission);
      await further("admin");
      await further("read");
      expect(await listed(anna, base)).toEqual(["Scale: admin"]);
      expect(await reaches(account, base)).toBe("admin");
      expect((await send(anna.headers, "PATCH", accountsAt(base, `/${account.id}`), { level: "read" })).status).toBe(200);
      expect([await entries(), await reaches(account, base)]).toEqual([["read"], "read"]);
      await further("admin");
      expect((await send(anna.headers, "DELETE", accountsAt(base, `/${account.id}`))).status).toBe(200);
      expect(await entries()).toEqual([]);
    },
    60_000,
  );

  accountTest(
    "a sign-in does no more than its scopes allow",
    async () => {
      const anna = await signedIn("Anna");
      const base = await newBase(anna);
      const account = await create(anna, base, "Reports", "read");
      await withAdminOAuth(
        async ({ userId, oauthHeaders }) => {
          await read(await share(anna, base, { type: "user", userId }, "admin"));
          for (const scope of ["read", "read write"]) {
            const headers = await oauthHeaders(scope);
            expect((await send(headers, "GET", accountsAt(base))).status).toBe(403);
            expect((await send(headers, "POST", accountsAt(base), { name: "Mine", level: "read", key: null })).status).toBe(403);
            expect((await send(headers, "PATCH", accountsAt(base, `/${account.id}`), { level: "admin" })).status).toBe(403);
            expect((await send(headers, "DELETE", `/bases/${base}`)).status).toBe(403);
          }
          const full = await oauthHeaders("read write admin");
          expect((await send(full, "PATCH", accountsAt(base, `/${account.id}`), { level: "write" })).status).toBe(200);
        },
        { admin: false },
      );
      expect(await reaches(account, base)).toBe("write");
    },
    60_000,
  );

  accountTest(
    "a refused share says why in the language of the reader and changes nothing",
    async () => {
      const [anna, ben] = [await signedIn("Anna"), await signedIn("Ben")];
      const [base, other, open] = [await newBase(anna), await newBase(anna), await newBase(anna)];
      const foreign = await create(anna, other, "Backup", "admin");
      const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Script", userId: ben.id })));
      const gone = must(await serviceAccounts.createStandalone({ name: "Old import" }));
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${gone.id}::uuid`;
      const signsIn = must(
        await serviceAccounts.createResourceBound({
          name: "Greenhouse",
          appId: "greenhouse",
          resourceType: "cloud.app",
          resourceId: "greenhouse",
        }),
      );
      const before = await accessOf(anna, base);
      const told = async (serviceAccountId: string, permission: Level, by = anna, at = base) => {
        const says: string[] = [];
        for (const language of ["en", "de"]) {
          const response = await send({ ...by.headers, "accept-language": language }, "POST", `/bases/${at}/access`, {
            principal: { type: "service_account", serviceAccountId },
            permission,
          });
          says.push(`${response.status} ${((await response.json()) as { message: string }).message}`);
        }
        return says;
      };
      expect(await told(foreign.id, "admin")).toEqual([
        "403 This service account belongs to something else, so it can edit this base at most.",
        "403 Dieses Dienstkonto gehört zu etwas anderem und kann diese Base deshalb höchstens bearbeiten.",
      ]);
      expect(await told(signsIn.id, "read")).toEqual([
        expect.stringMatching(/^403 An app only signs in with this service account/),
        expect.stringMatching(/^403 Mit diesem Dienstkonto meldet sich nur eine App an/),
      ]);
      // The account of another person, a disabled one and one that does not exist get the same answer.
      const unknown = await told(crypto.randomUUID(), "read");
      expect(unknown).toEqual([
        expect.stringMatching(/^403 This service account cannot be added here\./),
        expect.stringMatching(/^403 Dieses Dienstkonto lässt sich hier nicht hinzufügen\./),
      ]);
      expect([await told(own.id, "read"), await told(gone.id, "read")]).toEqual([unknown, unknown]);
      expect(await accessOf(anna, base)).toEqual(before);
      // Ben manages this base only because it is shared publicly, so his own account has nothing to rest on.
      await read(await share(anna, open, { type: "public" }, "admin"));
      expect(await told(own.id, "read", ben, open)).toEqual([
        expect.stringMatching(/^403 You do not manage this base through a share with you or your group\./),
        expect.stringMatching(/^403 Du verwaltest diese Base nicht über eine Freigabe für dich oder deine Gruppe\./),
      ]);
      expect((await accessOf(anna, open)).some(({ principal }) => principal.serviceAccountId === own.id)).toBe(false);
    },
    60_000,
  );

  /** An account of this person: with rights of its own, or with all rights of the person and an API key for `cld`. */
  const ownOf = async (by: Person, name: string) => must(await asCore(() => serviceAccounts.createOwnOfPerson({ name, userId: by.id }))).id;
  const keyOf = async (serviceAccountId: string) =>
    must(await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes: null }))).token;
  const personalKeyOf = async (by: Person) => {
    const { id } = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "cld", delegatedUserId: by.id })));
    return { id, token: await keyOf(id) };
  };
  const entryOf = async (by: Person, base: string, id: string) =>
    (await accessOf(by, base)).find(({ principal }) => principal.userId === id || principal.serviceAccountId === id);
  const setLevel = async (by: Person, base: string, entry: Entry | undefined, permission: Level) =>
    read(await send(by.headers, "PATCH", `/bases/${base}/access/${entry?.id}`, { permission }));

  accountTest(
    "only the person who owns an account adds it, and for somebody else who manages the base it does not exist, also while it is paused",
    async () => {
      const [anna, ben] = [await signedIn("Anna"), await signedIn("Ben")];
      const base = await newBase(anna);
      await read(await share(anna, base, { type: "user", userId: ben.id }, "admin"));
      const account = await ownOf(anna, "Night script");
      const { id: allRights } = await personalKeyOf(anna);
      const add = async (by: Person, serviceAccountId: string, permission: Level = "read") => {
        const response = await share(by, base, { type: "service_account", serviceAccountId }, permission);
        return { status: response.status, body: (await response.json()) as unknown };
      };

      const unknown = await add(ben, crypto.randomUUID());
      expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
      for (const id of [account, allRights])
        for (const permission of ["read", "write", "admin"] as const) expect(await add(ben, id, permission)).toEqual(unknown);
      expect(await entryOf(ben, base, account)).toBeUndefined();
      expect(await add(anna, allRights)).toMatchObject({ status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });

      expect(await add(anna, account)).toMatchObject({ status: 200, body: { permission: "read", serviceAccountOwnerName: "Anna" } });
      const added = await entryOf(ben, base, account);
      expect(added).toMatchObject({ permission: "read", serviceAccountOwner: "person", serviceAccountOwnerName: "Anna" });

      // While Anna does not manage the base, the entry is paused, and Ben cannot make it count again.
      await setLevel(ben, base, await entryOf(ben, base, anna.id), "write");
      expect(await add(ben, account)).toEqual(unknown);
      expect(await entryOf(ben, base, account)).toMatchObject({ id: added?.id, atRest: true });
      // Without Manage, the list does not say who owns an account, not even to Anna.
      const shown = await entryOf(anna, base, account);
      expect(shown).toMatchObject({ id: added?.id, permission: "read", atRest: true, serviceAccountOwner: "person" });
      expect(shown).not.toHaveProperty("serviceAccountOwnerName");
      await setLevel(ben, base, await entryOf(ben, base, anna.id), "admin");
      expect(await entryOf(ben, base, account)).not.toHaveProperty("atRest");

      // Ben can still remove the entry. Then he cannot add it back.
      await read(await send(ben.headers, "DELETE", `/bases/${base}/access/${added?.id}`));
      expect(await add(ben, account)).toEqual(unknown);
      expect(await entryOf(ben, base, account)).toBeUndefined();
    },
    60_000,
  );

  accountTest(
    "in cld a person adds their own account, and somebody else reads the same refusal as for an unknown ID",
    async () => {
      const [anna, ben] = [await signedIn("Anna"), await signedIn("Ben")];
      const base = await newBase(anna);
      await read(await share(anna, base, { type: "user", userId: ben.id }, "admin"));
      const account = await ownOf(anna, "Backup script");
      const home = await mkdtemp(join(tmpdir(), "cld-grids-own-"));
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: router.fetch });
      try {
        await installFirstPartyModules(home, ["grids"]);
        const entry = resolve(import.meta.dir, "../../../../cli/src/index.ts");
        const cldOf = async (by: Person) => {
          const { token } = await personalKeyOf(by);
          return async (...args: string[]) => {
            const child = Bun.spawn({
              cmd: [process.execPath, "run", entry, "--server", server.url.origin, "--token", token, "grids", "access", ...args],
              cwd: home,
              env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            });
            const [code, out, err] = await Promise.all([
              child.exited,
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ]);
            return { code, out, err };
          };
        };
        const [asAnna, asBen] = [await cldOf(anna), await cldOf(ben)];
        const grant = (by: typeof asAnna, id: string) => by("grant", base, "--service-account", id, "--permission", "write");

        const [foreign, unknown] = [await grant(asBen, account), await grant(asBen, crypto.randomUUID())];
        expect(foreign).toEqual(unknown);
        expect(foreign.code).not.toBe(0);
        expect(foreign.err).toContain("Only the person who owns an account can add it");
        expect(await entryOf(ben, base, account)).toBeUndefined();

        expect(await grant(asAnna, account)).toMatchObject({ code: 0, err: "" });
        expect(await entryOf(ben, base, account)).toMatchObject({ permission: "write" });
        expect((await asBen("list", base)).out).toMatch(/OWNER[\s\S]*Backup script +service account +Anna +write /);
      } finally {
        await server.stop(true);
        await rm(home, { recursive: true, force: true });
      }
    },
    120_000,
  );

  accountTest(
    "at a base that is only shared publicly a query runs, and the list of runs and the saved queries answer 404",
    async () => {
      const [anna, ben] = [await signedIn("Anna"), await signedIn("Ben")];
      const [base, own] = [await filledBase(anna), await filledBase(anna)];
      const account = await create(anna, own, "Scale", "read");
      const annas = { headers: { authorization: `Bearer ${await keyOf(await ownOf(anna, "Night script"))}` } as Headers };
      await read(await share(anna, base, { type: "public" }, "read"));
      // A query that fails answers 200 too, so the value counts.
      const value = async (by: { headers: Headers }, query: string) => {
        const { outcome, rows } = await read<{ outcome: string; rows?: unknown[][] }>(
          await send(by.headers, "POST", `/bases/${base}/sql`, { sql: query }),
        );
        return outcome === "rows" ? String(rows?.[0]?.[0]) : outcome;
      };
      const answers = async (by: { headers: Headers }) => [
        await value(by, "SELECT 42"),
        await value(by, "SELECT body FROM entry"),
        (await send(by.headers, "GET", `/bases/${base}/sql/runs`)).status,
        (await send(by.headers, "GET", `/bases/${base}/sql/saved`)).status,
      ];
      expect([await answers(ben), await answers(account), await answers(annas)]).toEqual([
        ["42", "Kept", 404, 404],
        ["42", "Kept", 404, 404],
        ["42", "Kept", 404, 404],
      ]);
      // An entry that names Ben opens the list, with the runs from before.
      await read(await share(anna, base, { type: "user", userId: ben.id }, "read"));
      const { items } = await read<{ items: unknown[] }>(await send(ben.headers, "GET", `/bases/${base}/sql/runs`));
      expect(items).toHaveLength(2);
    },
    60_000,
  );

  accountTest(
    "a template and an import bring no account and no access of the accounts that another base has",
    async () => {
      const anna = await signedIn("Anna");
      const user = (await asCore(() => accounts.users.get({ id: anna.id })))!;
      const caller = testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: anna.id } });
      const base = await filledBase(anna);
      const account = await create(anna, base, "Scale", "write");
      const code = await insertCodeAccount(`grids.base:${base}`, { title: "Entry form" });
      await read(await share(anna, base, { type: "service_account", serviceAccountId: code.id }, "write"));
      const old = [account.id, code.id];
      const context = { signal: new AbortController().signal, heartbeat: async () => {} };
      const exported = must(await createTransfer({ kind: "export", key: crypto.randomUUID(), baseId: base }, caller));
      await runTransfer(exported.id, 1, context);
      const file = must(await downloadTransfer(exported.id, caller, context.signal));
      const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
      const begun = must(
        await createTransfer(
          { kind: "import", key: crypto.randomUUID(), name: "Imported", fileName: "base.sqlite", bytes: bytes.byteLength },
          caller,
        ),
      );
      for (let part = 0; part * TRANSFER_CHUNK_BYTES < bytes.byteLength; part++)
        must(
          await uploadTransferChunk(begun.id, part, bytes.subarray(part * TRANSFER_CHUNK_BYTES, (part + 1) * TRANSFER_CHUNK_BYTES), caller),
        );
      must(await finishTransferUpload(begun.id, caller));
      await runTransfer(begun.id, 1, context);
      const imported = must(await getTransfer(begun.id, caller)).baseId!;
      bases.add(imported);
      // A template with Code gets a new account for this Code, so only the accounts of the old base must be missing there.
      for (const id of [imported, await newBase(anna, "rechnungen")]) {
        const { items } = await read<{ items: { id: string; name: string }[] }>(await send(anna.headers, "GET", accountsAt(id)));
        expect(items.filter((item) => old.includes(item.id) || item.name === "Scale")).toEqual([]);
        const entries = await accessOf(anna, id);
        expect(entries.filter(({ principal }) => old.includes(principal.serviceAccountId ?? ""))).toEqual([]);
        expect(entries.some(({ principal }) => principal.userId === anna.id)).toBe(true);
        expect(await reaches(account, id)).toBe(404);
      }
      expect(await listed(anna, imported)).toEqual([]);
    },
    120_000,
  );

  /** Until so many requests wait for a lock. */
  const waiting = async (count: number, change: string) => {
    const deadline = performance.now() + 5_000;
    for (;;) {
      const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row?.count === count) return;
      if (performance.now() > deadline) throw new Error(`${change}: ${row?.count} of ${count} requests wait for a lock`);
      await Bun.sleep(5);
    }
  };

  accountTest(
    "a table that is saved already never answers 'try again' when PostgreSQL ends the request after that",
    async () => {
      const anna = await signedIn("Anna");
      const base = await filledBase(anna);
      const add = () => send(anna.headers, "POST", `/bases/${base}/tables`, { version: 2, name: "Second" });
      const holder = await sql.reserve();
      let answer: Response;
      try {
        await holder`BEGIN`;
        await holder`SET LOCAL deadlock_timeout = '1min'`;
        await holder`LOCK TABLE events.outbox IN SHARE MODE`.simple();
        // The request holds the base, has added the table, and waits to announce it. This transaction now waits for the base.
        const asked = add();
        await waiting(1, "add a table");
        const circle = holder`SELECT id FROM grids.bases WHERE id = ${base}::uuid FOR UPDATE`.then(() => "got it");
        answer = await asked;
        expect(await circle).toBe("got it");
        await holder`ROLLBACK`;
      } finally {
        holder.release();
      }
      expect(answer.status).toBe(500);
      expect(await answer.text()).not.toContain("CONFLICT");
      const stored = await read<{ schemaVersion: number; tables: { label: string }[] }>(await send(anna.headers, "GET", `/bases/${base}`));
      expect([stored.schemaVersion, ...stored.tables.map(({ label }) => label)]).toEqual([3, "Entries", "Second"]);
      // The same request names an old version now: it has to read the base again, and adds no second table.
      const again = await add();
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ code: "CONFLICT", message: expect.stringContaining("Reload") });
    },
    60_000,
  );

  accountTest(
    "a permanent deletion that waits too long for an account says that it has started, and the same request finishes it",
    async () => {
      const anna = await signedIn("Anna");
      const base = await filledBase(anna);
      const account = await create(anna, base, "Scale", "write");
      const deletion = await toTrash(anna, base);
      const remove = () => send(anna.headers, "DELETE", `/trash/bases/${base}?deletionId=${deletion}`);
      const holder = await sql.reserve();
      let answer: Response;
      try {
        await holder`BEGIN`;
        await holder`SELECT id FROM auth.service_accounts WHERE id = ${account.id}::uuid FOR UPDATE`;
        answer = await remove();
        await holder`ROLLBACK`;
      } finally {
        holder.release();
      }
      // The contents can be gone by then, so the answer never says that nothing was changed.
      expect(answer.status).toBe(409);
      expect(await answer.json()).toEqual({ code: "PURGE_PENDING", message: expect.stringContaining("same deletion ID") });
      const started = () => sql`SELECT id FROM grids.bases WHERE id = ${base}::uuid AND purge_started_at IS NOT NULL`;
      expect(await started()).toHaveLength(1);
      expect(await refusal(await send(anna.headers, "POST", `/trash/bases/${base}/restore`, { deletionId: deletion }))).toBe(
        "409 BASE_PURGING",
      );

      expect((await remove()).status).toBe(200);
      expect(await started()).toHaveLength(0);
      expect(await reaches(account, base)).toBe(401);
    },
    60_000,
  );

  accountTest(
    "a request that blocks others and is ended by PostgreSQL answers 'try again', saves nothing and works the second time",
    async () => {
      const [anna, ben, cem] = [await signedIn("Anna"), await signedIn("Ben"), await signedIn("Cem")];
      const base = await filledBase(anna);
      const editor = (await read<Entry>(await share(anna, base, { type: "user", userId: ben.id }, "write"))).id;
      const record = `/bases/${base}/tables/entry/records/1`;
      const { record: draft } = await read<{ record: { revision: number } }>(await send(anna.headers, "GET", record));
      await read(await send(anna.headers, "DELETE", `${record}?revision=${draft.revision}`));
      const { entries } = await read<{ entries: { record: { revision: number } }[] }>(
        await send(anna.headers, "GET", `/trash/bases/${base}/tables/entry/records`),
      );
      const hold = crypto.randomUUID();
      let deletion = "";
      const trashed = async () => {
        const answer = await send(anna.headers, "GET", `/trash/bases/${base}`);
        if (answer.ok) deletion = ((await answer.json()) as { deletion: { deletionId: string } }).deletion.deletionId;
        return answer.status;
      };
      const changes: [string, string, () => string, (() => unknown)?][] = [
        ["rename", "PATCH", () => `/bases/${base}`, () => ({ name: "Workshop two" })],
        ["share", "POST", () => `/bases/${base}/access`, () => ({ principal: { type: "authenticated" }, permission: "read" })],
        ["change the access of a person", "PATCH", () => `/bases/${base}/access/${editor}`, () => ({ permission: "read" })],
        ["revoke the access of a person", "DELETE", () => `/bases/${base}/access/${editor}`],
        ["add a table", "POST", () => `/bases/${base}/tables`, () => ({ version: 2, name: "Second" })],
        [
          "keep the base",
          "POST",
          () => `/bases/${base}/retention/holds`,
          () => ({ id: hold, scope: { type: "base" }, reason: "Fictional review" }),
        ],
        ["release the base", "DELETE", () => `/bases/${base}/retention/holds/${hold}`, () => ({ reason: "Reviewed" })],
        [
          "restore a record",
          "POST",
          () => `/trash/bases/${base}/tables/entry/records/1/restore`,
          () => ({ revision: entries[0]!.record.revision }),
        ],
        ["move the base to the trash", "DELETE", () => `/bases/${base}`],
        ["restore the base", "POST", () => `/trash/bases/${base}/restore`, () => ({ deletionId: deletion })],
        ["move it to the trash again", "DELETE", () => `/bases/${base}`],
        ["remove the base for good", "DELETE", () => `/trash/bases/${base}?deletionId=${deletion}`],
      ];
      const state = async () => {
        const [row] = await sql<
          { state: string }[]
        >`SELECT to_jsonb(b)::text || (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id), '[]')::text
          FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id WHERE ba.base_id = b.id) AS state FROM grids.bases b WHERE b.id = ${base}::uuid`;
        return row?.state;
      };
      for (const [change, method, path, body] of changes) {
        await trashed();
        const before = await state();
        const ask = (by: Person) => send(by.headers, method, path(), body?.());
        const holder = await sql.reserve();
        let answers: Response[];
        try {
          await holder`BEGIN`;
          await holder`SET LOCAL deadlock_timeout = '1min'`;
          const [self] = await holder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          await holder`SELECT id FROM grids.bases WHERE id = ${base}::uuid FOR UPDATE`;
          // The first one only waits for the base. The second one waits behind it and holds the account of Cem, for which the
          // transaction of this test waits. The first one waits longest, so PostgreSQL finds the circle there and ends it.
          // Then the test gives up its own wait, and the second one goes on.
          const first = ask(anna);
          await waiting(1, change);
          const second = send(cem.headers, "POST", `/bases/${base}/access`, { principal: { type: "public" }, permission: "read" });
          await waiting(2, change);
          const circle = holder`SELECT id FROM auth.users WHERE id = ${cem.id}::uuid FOR UPDATE`.then(
            () => "got it",
            () => "gave up",
          );
          const ended = await first;
          await sql`SELECT pg_cancel_backend(${self!.pid})`;
          expect(await circle).toBe("gave up");
          await holder`ROLLBACK`;
          answers = [ended, await second];
        } finally {
          holder.release();
        }
        expect(`${change}: ${await refusal(answers[0]!)}`).toBe(`${change}: 409 CONFLICT`);
        expect(await state()).toBe(before);
        const again = await ask(anna);
        expect(`${change}: ${again.status}`).toBe(`${change}: 200`);
      }
    },
    120_000,
  );
});
