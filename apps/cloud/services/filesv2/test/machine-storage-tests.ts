import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { type ProcessSync, redis, sql, startProcessSync } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { type AccessSubject, type AuthContext, auth, type RequestActor, type RequestAuthority, requireInvocation } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { accounts, coreSettings, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { invocationAuthorityFromRequest } from "@k2b/cloud/services/identity/invocation-authority";
import { issueInvocationToken } from "@k2b/cloud/services/identity/issue-invocation";
import * as settings from "@k2b/cloud/services/settings";
import { Filegate, FilegateError } from "@k2b/filegate";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId } from "../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import api from "../src/api";
import { filesCapabilities } from "../src/capabilities";
import { app } from "../src/config";
import type { ConfigurationInput, DownloadLease, EntriesResult, EntryResult, OfficeEditorLaunch, TagPage } from "../src/contracts";
import { entryRef } from "../src/data/references";
import { uploads } from "../src/data/uploads";
import { fileActions, fileQueries } from "../src/file-capabilities";
import { migrate } from "../src/migrate";
import { publicApi } from "../src/public";
import { entryRefId } from "../src/resource-ref";
import { filesService as service } from "../src/service";
import { verifyEditorToken } from "../src/service/collabora";
import { FilesRoot } from "../src/service/filegate-facade";
import { readFilePreview } from "../src/service/previews";
import { S3_ROOT, S3RootClient } from "../src/service/s3-root";
import { S3_SEGMENT_BYTES as SEGMENT } from "../src/service/s3-sessions";
import { templateService } from "../src/service/templates";
import { activityFilegate } from "./activity-filegate";
import { testCall } from "./files-call";
import { assertPrivateDatabase } from "./private-database";

useTestAppRegistry(["filesv2"]);

const BUCKET = {
  "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
  "storage.region": process.env.CLOUD_TEST_S3_REGION,
  "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
  "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
  "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
};
/**
 * Every rule of machine storage holds in both stores: the same tests run with a Filegate alone and with a bucket alone,
 * each in a process and database of its own.
 */
export function machineStorageTests(store: "filegate" | "s3"): void {
  let runtime: ProcessSync | undefined;
  let gateway: Awaited<ReturnType<typeof activityFilegate>> | undefined;
  let admin: Extract<RequestActor, { kind: "user" }>;
  let personalAccountId: string;
  let configuration: ConfigurationInput;
  /** The store under test, read past Files to see what is really there. */
  let stored: Pick<S3RootClient, "stat" | "list" | "remove" | "contentRaw" | "mkdir">;
  const administrator = "files-machine-admin";
  let office: ReturnType<typeof Bun.serve> | undefined;
  let oauthPrivateKey: CryptoKey;
  let oauthPublicKey: Awaited<ReturnType<typeof exportJWK>>;
  const oauthKid = "d2b94f53-f6d2-4b4f-9e90-e5bbd0f3ce10";
  const originalIdentityOrigin = process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
  const originalJwksOrigin = process.env.CLOUD_OAUTH_JWKS_ORIGIN;
  const prefix = `machine-access-${Bun.randomUUIDv7()}`;
  const call = () => testCall(admin);
  const callerNetworks = new Set<string>();
  const callerAddress = () => {
    const address = uniqueCallerAddress();
    callerNetworks.add(`ip6:${address.split(":").slice(0, 4).join(":")}::/64`);
    return address;
  };
  const publicRoutes = new Hono<AuthContext>()
    .use(
      "*",
      requireAppAccess(app.meta, async (c, message) => c.text(message, 403)),
    )
    .route("/share/filesv2", publicApi);
  // Every synthetic client gets an independent per-IP budget in shared test Valkey.
  const publicRequest = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("x-real-ip", callerAddress());
    return publicRoutes.request(`/share/filesv2${path}`, { ...init, headers });
  };
  async function token(id: string, scopes: string[]) {
    const result = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: id,
      actor: admin.user,
      name: "Files fixture",
      scopes,
    });
    if (!result.ok) throw new Error(result.error.code);
    return result.data;
  }
  const request = (key: string, path: string, method = "GET", body?: unknown) =>
    api.request(path, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "x-request-id": "machine-files-fixture",
        "x-real-ip": callerAddress(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function data<T>(response: Response): Promise<T> {
    expect(response.status).toBe(200);
    return response.json();
  }
  async function denied(response: Response) {
    expect([401, 403, 404]).toContain(response.status);
  }
  const capture = new Hono<AuthContext>()
    .use(auth.requireRole("authenticated"))
    .get("/", (c) => c.json({ actor: c.get("actor"), subject: c.get("accessSubject"), authority: auth.getAuthority(c) }));
  async function capabilityContext(key: string): Promise<CapabilityExecutionContext> {
    const identity = await data<{ actor: RequestActor; subject: AccessSubject }>(
      await capture.request("/", { headers: { authorization: `Bearer ${key}` } }),
    );
    return {
      actor: identity.actor,
      accessSubject: identity.subject,
      user: null,
      locale: "en",
      origin: "http",
      requestId: "machine-capability-fixture",
      signal: new AbortController().signal,
      idempotencyKey: Bun.randomUUIDv7(),
    };
  }
  async function revokedPublication(share: { id: string; url: string }, directory: string, revoke: () => Promise<unknown>) {
    const racingToken = new URL(share.url).pathname.split("/").at(-1)!;
    const racingUpload = await service.publicInboxUpload(racingToken, {
      name: "revoked-publication.txt",
      size: 3,
      idempotencyKey: Bun.randomUUIDv7(),
    });
    const racingPath = new URL(racingUpload.url!).pathname.replace("/share/filesv2", "");
    expect((await publicRequest(`${racingPath}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
    const reservation = await uploads.getForShare(racingUpload.id, share.id);
    if (!reservation?.filegate_session_id) throw new Error("Missing session receipt");
    const sessionId = reservation.filegate_session_id;
    let inspected = 0;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const originalSession = FilesRoot.prototype.session;
    const inspection = spyOn(FilesRoot.prototype, "session").mockImplementation(async function (this: FilesRoot, ...args) {
      const session = await originalSession.apply(this, args);
      // First inspection reconciles the receipt; the second precedes publication.
      if (args[0] === sessionId && ++inspected === 2) {
        entered.resolve();
        await release.promise;
      }
      return session;
    });
    const committing = service.publicInboxCommit(racingToken, racingUpload.id).then(
      (value) => ({ value, error: null }),
      (error) => ({ value: null, error }),
    );
    try {
      await Promise.race([
        entered.promise,
        committing.then(() => {
          throw new Error("Commit finished before the inspection barrier");
        }),
      ]);
      await revoke();
      release.resolve();
      expect((await committing).error).toMatchObject({ status: 404 });
      expect((await uploads.getForShare(racingUpload.id, share.id))?.state).toBe("open");
      await expect(service.publicInboxCommit(racingToken, racingUpload.id)).rejects.toMatchObject({ status: 404 });
      await expect(stored.stat(`${directory}/revoked-publication.txt`)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      release.resolve();
      await committing;
      inspection.mockRestore();
    }
  }
  /** The administrator's own storage, on the store under test; on a Filegate it needs a Linux identity. */
  async function withPersonalStorage(run: (baseId: string) => Promise<void>) {
    const { DEFAULT_LINUX_IDENTITY_CONFIGURATION } = await import("@k2b/cloud/contracts/posix");
    const previousLinux = await coreSettings.get("linux.identity_config");
    const groupId = crypto.randomUUID();
    try {
      await coreSettings.set(
        "linux.identity_config",
        JSON.stringify({ ...DEFAULT_LINUX_IDENTITY_CONFIGURATION, enabled: true, rangeStart: 200000, rangeEnd: 300000 }),
      );
      await sql`INSERT INTO auth.groups(id,cn,name,provider,gid_number) VALUES (${groupId}::uuid,'editor-scope-personal','editor-scope-personal','local',210001)`;
      await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell) VALUES (${admin.user.id}::uuid,'local',210001,210001,${groupId}::uuid,${`/home/${administrator}`},'/bin/bash')`;
      await service.provision(call(), { area: "cloud", kind: "users", identityId: admin.user.id });
      await run(`cloud:users:${admin.user.id}`);
    } finally {
      await coreSettings.set("linux.identity_config", previousLinux ?? JSON.stringify(DEFAULT_LINUX_IDENTITY_CONFIGURATION));
      await sql`DELETE FROM auth.user_posix WHERE user_id=${admin.user.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id=${groupId}::uuid`;
    }
  }
  beforeAll(async () => {
    await assertPrivateDatabase();
    // Use real Core schemas and public services; no stand-in authentication or grant resolver.
    for (const name of ["auth", "rail-preferences", "rail-shortcuts", "settings", "audit", "logging"]) {
      const path = `../../core/src/migrate/core/${name}.ts`;
      const module = await import(path);
      await module.migrate();
    }
    const { migrate: migrateOAuth } = await import("../../oauth/src/migrate");
    await migrateOAuth();
    await migrate();
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    const pair = await generateKeyPair("RS256", { extractable: true });
    oauthPrivateKey = pair.privateKey;
    oauthPublicKey = await exportJWK(pair.publicKey);
    const adminId = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${adminId}::uuid,${administrator},'local','user',true,'Fixture administrator')`;
    const user = await accounts.users.get({ id: adminId });
    if (!user) throw new Error("Missing administrator");
    admin = { kind: "user", user };
    const personalAccount = await serviceAccounts.createUserDelegated({ name: "Personal Files fixture", delegatedUserId: user.id });
    if (!personalAccount.ok) throw new Error("Delegated fixture account failed");
    personalAccountId = personalAccount.data.id;
    await coreSettings.set("app.url", "http://files-machine.test");
    runtime = await startProcessSync({ application: "filesv2" });
    if (store === "filegate") {
      gateway = await activityFilegate();
      stored = new Filegate({ baseUrl: gateway.url, token: gateway.token, transferBaseUrl: gateway.url }).root("cloud");
      await stored.mkdir(prefix, { ownership: { dirMode: "0700" } });
    } else {
      for (const [key, value] of Object.entries(BUCKET)) await settings.set(key, value);
      stored = new S3RootClient(S3_ROOT);
    }
    office = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname.startsWith("/.well-known/")
          ? Response.json({ keys: [{ ...oauthPublicKey, kid: oauthKid, alg: "RS256", use: "sig" }] })
          : new Response(
              `<wopi-discovery><net-zone name="external-http"><app name="writer"><action ext="odt" name="edit" urlsrc="https://office.example.test/browser/editor?"/><action ext="odt" name="view" urlsrc="https://office.example.test/browser/editor?"/></app></net-zone></wopi-discovery>`,
            ),
    });
    process.env.CLOUD_OAUTH_JWKS_ORIGIN = office.url.origin;
    process.env.CLOUD_IDENTITY_JWKS_ORIGIN = office.url.origin;
    configuration = {
      url: gateway?.url ?? "",
      token: gateway?.token ?? "",
      activityRetentionDays: 365,
      cloud: {
        enabled: true,
        root: "cloud",
        prefix,
        homes: "users",
        groups: "groups",
        archive: "archive",
        autoCreate: false,
        autoArchive: true,
      },
      freeipa: {
        enabled: false,
        root: "freeipa",
        prefix,
        homes: "users",
        groups: "groups",
        archive: "archive",
        autoCreate: false,
      },
      collabora: { url: "https://office.example.test", internalUrl: office.url.origin, wopiOrigin: "", documentFormat: "odf" },
    };
    await service.saveConfiguration(call(), configuration);
  }, 60000);
  beforeEach(async () => {
    // A test that counts statements starts the platform again, and that forgets which application this is.
    bindProcessApplicationId("filesv2");
    // Time stands still inside a test only: the database and the stores compare expiry times with their own clocks.
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
  });
  afterAll(async () => {
    if (gateway) await stored.remove(prefix, true).catch(() => undefined);
    const rateKeys = await redis.send("KEYS", ["cloud:rate-limit:*:ip6:2001:db8:*"]);
    if (Array.isArray(rateKeys))
      for (const key of rateKeys)
        if (typeof key === "string" && [...callerNetworks].some((network) => key.includes(`:${network}:`))) await redis.del(key);
    setSystemTime();
    if (originalJwksOrigin === undefined) delete process.env.CLOUD_OAUTH_JWKS_ORIGIN;
    else process.env.CLOUD_OAUTH_JWKS_ORIGIN = originalJwksOrigin;
    if (originalIdentityOrigin === undefined) delete process.env.CLOUD_IDENTITY_JWKS_ORIGIN;
    else process.env.CLOUD_IDENTITY_JWKS_ORIGIN = originalIdentityOrigin;
    office?.stop(true);
    await gateway?.stop();
    await runtime?.stop();
  });
  test("Code account names use the title snapshot in both managed Files share lists", async () => {
    const owner = await serviceAccounts.createStandalone({ name: "Name fixture", kind: "agent", createdBy: admin.user.id });
    if (!owner.ok) throw new Error(owner.error.code);
    const storage = await service.createMachineStorage(call(), { ownerId: owner.data.id, area: "cloud" });
    const ownerId = crypto.randomUUID();
    const [code] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,title)
      VALUES (${`code:demo.item:${ownerId}`},'code','Snapshot title') RETURNING id`;
    const template = await templateService.upload(call(), {
      name: "Code names",
      description: "",
      filename: "names.md",
      content: Buffer.from("Names").toString("base64"),
    });
    try {
      const principal = { type: "service_account" as const, serviceAccountId: code!.id };
      await service.grantStorage(call(), storage.id, { path: "", principal, permission: "read" });
      await templateService.grant(call(), template.id, principal);
      for (const rows of [(await service.storageGrants(call(), storage.id)).items, await templateService.grants(call(), template.id)]) {
        const entry = rows.find((row) => row.principal.type === "service_account" && row.principal.serviceAccountId === code!.id);
        expect(entry?.displayName).toBe("Code of Snapshot title");
        expect(JSON.stringify(entry)).not.toContain(ownerId);
        expect(JSON.stringify(entry)).not.toContain("code:demo.item:");
      }
      // The Service accounts section lists Code accounts alone; the path grants list everyone else.
      const listed = async (accounts: "code" | "other") =>
        (await service.storageGrants(call(), storage.id, undefined, accounts)).items.map((row) => row.serviceAccountKind);
      expect(await listed("code")).toEqual(["code"]);
      expect(await listed("other")).not.toContain("code");
      expect(await service.machineStorageById(call(), storage.id)).toMatchObject({ id: storage.id });
      await expect(service.machineStorageById(call(), crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
      const unprivileged = await token(owner.data.id, ["admin"]);
      const context = await capabilityContext(unprivileged.token);
      await expect(service.machineStorageById(testCall(context.actor), storage.id)).rejects.toMatchObject({
        code: "user_required",
        status: 401,
      });
    } finally {
      await sql`DELETE FROM filesv2.templates WHERE id=${template.id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${code!.id}::uuid,${owner.data.id}::uuid)`;
    }
  });
  test("a shared file's tags, suggestions and search use current path grants, including a read-only grant", async () => {
    const created = await serviceAccounts.createStandalone({ name: "Entry tags", kind: "agent", createdBy: admin.user.id });
    if (!created.ok) throw new Error(created.error.code);
    const credential = await token(created.data.id, ["admin"]);
    const storage = await service.createMachineStorage(call(), { ownerId: created.data.id, area: "cloud" });
    const principal = { type: "service_account" as const, serviceAccountId: created.data.id };
    const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
    const req = (path: string, body?: unknown) => request(credential.token, path, body ? "POST" : "GET", body);
    const make = async (path: string, tag: string) => {
      const result = await data<{ entry: { resourceId: string } }>(await req(`/bases/${storage.baseId}/directories`, { path }));
      const endpoint = `/entries/${encodeURIComponent(result.entry.resourceId)}`;
      expect(await data<{ tags: string[] }>(await req(endpoint + "/tags", { tag, attached: true }))).toEqual({ tags: [tag] });
      return endpoint;
    };
    const seen = await make("Invoices", "Office");
    const hidden = await make("Invoices-private", "Private");
    await service.revokeStorage(call(), storage.id, grant.id);
    const scoped = await service.grantStorage(call(), storage.id, { path: "Invoices", principal, permission: "read" });
    expect(await data<EntryResult>(await req(seen))).toMatchObject({ tags: ["Office"], entry: { actions: { write: false } } });
    expect((await req(seen + "/tags", { tag: "Office", attached: false })).status).toBe(403);
    expect([403, 404]).toContain((await req(hidden + "/tags", { tag: "Test", attached: true })).status);
    expect(await data<TagPage>(await req("/tags"))).toEqual({ suggestions: ["Office"], items: [], next: null });
    expect(await data<TagPage>(await req("/tags?tag=private"))).toEqual({ suggestions: [], items: [], next: null });
    expect(await data<TagPage>(await req("/tags?tag=office"))).toMatchObject({ items: [{ entry: { path: "Invoices" } }] });
    await service.revokeStorage(call(), storage.id, scoped.id);
    expect(await data<TagPage>(await req("/tags"))).toEqual({ suggestions: [], items: [], next: null });
  }, 30000);

  test("search lookup batches machine-storage path grants and omits revoked paths", async () => {
    const account = await serviceAccounts.createStandalone({ name: "Lookup storage", kind: "agent", createdBy: admin.user.id });
    if (!account.ok) throw new Error(account.error.code);
    const credential = await token(account.data.id, ["admin"]);
    const storage = await service.createMachineStorage(call(), { ownerId: account.data.id, area: "cloud" });
    const principal = { type: "service_account" as const, serviceAccountId: account.data.id };
    const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
    const refs: { type: string; id: string }[] = [];
    for (let index = 0; index < 20; index++) {
      const entry = await data<{ entry: { resourceId: string } }>(
        await request(credential.token, `/bases/${storage.baseId}/directories`, "POST", { path: `folder-${index}` }),
      );
      expect(entry.entry.resourceId).toStartWith("n:");
      refs.push({ type: "filesv2.entry", id: index % 2 ? entry.entry.resourceId : entryRefId(storage.baseId, `folder-${index}`)! });
    }
    const context = await capabilityContext(credential.token);
    const read = async (count: number, requested = refs) => {
      const result = await filesCapabilities.queries["entry.search"].run(
        { query: "ignored", tags: [], limit: count, refs: requested.slice(0, count) },
        context,
      );
      if (!result.ok) throw new Error("Search lookup failed");
      return result.data.data;
    };
    await read(2);
    // Two refs, one by path and one by ID, cost what twenty cost. Filegate answers the names in requests of its own.
    const statements = store === "filegate" ? 7 : 11;
    const meter = await meterSql();
    try {
      const two = await meter.during(() => read(2));
      const twenty = await meter.during(() => read(20));
      expect([two.length, twenty.length]).toEqual([statements, statements]);
    } finally {
      await meter.close();
    }
    expect(await read(20)).toHaveLength(20);
    const otherOwner = await serviceAccounts.createStandalone({ name: "Second lookup storage", kind: "agent", createdBy: admin.user.id });
    if (!otherOwner.ok) throw new Error(otherOwner.error.code);
    const otherStorage = await service.createMachineStorage(call(), { ownerId: otherOwner.data.id, area: "cloud" });
    const otherGrant = await service.grantStorage(call(), otherStorage.id, { path: "", principal, permission: "admin" });
    const across = [refs[0]!];
    for (let index = 0; index < 19; index++) {
      const entry = await data<{ entry: { resourceId: string } }>(
        await request(credential.token, `/bases/${otherStorage.baseId}/directories`, "POST", { path: `folder-${index}` }),
      );
      across.push({ type: "filesv2.entry", id: entry.entry.resourceId });
    }
    const acrossMeter = await meterSql();
    try {
      const two = await acrossMeter.during(() => read(2, across));
      const twenty = await acrossMeter.during(() => read(20, across));
      expect([two.length, twenty.length]).toEqual([statements, statements]);
    } finally {
      await acrossMeter.close();
    }
    const [before] = await sql<{ id: number }[]>`SELECT COALESCE(max(id), 0)::int AS id FROM audit.events`;
    expect(await read(20, across)).toHaveLength(20);
    const audits = await sql<{ target_id: string; outcome: string; metadata: { paths: { pathHash: string; outcome: string }[] } }[]>`
      SELECT target_id, outcome, metadata FROM audit.events WHERE id > ${before!.id} AND action = 'files.storage.read' AND metadata->>'lookup' = 'true'`;
    expect(audits.map((row) => row.target_id).sort()).toEqual([storage.id, otherStorage.id].sort());
    expect(
      audits.every(
        (row) =>
          row.outcome === "allowed" &&
          row.metadata.paths.every((path) => /^[a-f0-9]{64}$/.test(path.pathHash) && path.outcome === "allowed"),
      ),
    ).toBe(true);
    await service.revokeStorage(call(), otherStorage.id, otherGrant.id);
    await service.revokeStorage(call(), storage.id, grant.id);
    const scoped = await service.grantStorage(call(), storage.id, { path: "folder-0", principal, permission: "read" });
    expect((await read(20)).map((row) => row.ref)).toEqual([refs[0]!]);
    const [partial] = await sql<
      { outcome: string; metadata: { checked: number; readable: number; paths: { pathHash: string; outcome: string }[] } }[]
    >`
      SELECT outcome, metadata FROM audit.events WHERE action = 'files.storage.read' AND target_id = ${storage.id} AND metadata->>'lookup' = 'true' ORDER BY id DESC LIMIT 1`;
    expect(partial).toMatchObject({ outcome: "denied", metadata: { checked: 20, readable: 1 } });
    expect(partial!.metadata.paths.filter((path) => path.outcome === "allowed")).toHaveLength(1);
    await service.revokeStorage(call(), storage.id, scoped.id);
    expect(await read(20)).toEqual([]);
  }, 60000); // The two SQL budgets exclude setup, which creates 39 directories through real API calls.
  test("a machine account reads its storage while people's Cloud bases live in S3", async () => {
    // A machine has no own Cloud base, so its requests ask for none, whatever lives in S3.
    const person = crypto.randomUUID();
    await sql`INSERT INTO filesv2.bases (area, kind, identity_id, identity_name, root, path)
      VALUES ('cloud', 'users', ${person}, ${`s3-${person.slice(0, 8)}`}, ${S3_ROOT}, ${`users/s3-${person.slice(0, 8)}`})`;
    const created = await serviceAccounts.createStandalone({ name: "Files beside S3", kind: "standalone", createdBy: admin.user.id });
    if (!created.ok) throw new Error(created.error.code);
    const credential = await token(created.data.id, ["admin"]);
    const storage = await service.createMachineStorage(call(), { ownerId: created.data.id, area: "cloud" });
    const principal = { type: "service_account" as const, serviceAccountId: created.data.id };
    const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
    const bases = await data<{ items: { id: string }[] }>(await request(credential.token, "/bases"));
    expect(bases.items.map((item) => item.id)).toContain(storage.baseId);
    expect(bases.items.map((item) => item.id)).not.toContain(`cloud:users:${person}`);
    await data(await request(credential.token, `/bases/${storage.baseId}/entries`));
    await service.revokeStorage(call(), storage.id, grant.id);
  });
  test("Read editor credentials stay read-only through API, SSR and WOPI on personal and shared storage", async () => {
    const { wopiApi } = await import("../src/api/wopi");
    await import("./solid-ssr-preload");
    const { stubRailSnapshot } = await import("../../../../../tests/fixtures/rail-snapshot");
    const layoutSettings = await import("@k2b/cloud/server/middleware/settings");
    const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
    const stops = [
      stubRailSnapshot(),
      spyOn(layoutSettings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
      spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
    ];
    const { default: frontend } = await import("../src/frontend");
    const pages = new Hono<AuthContext & { Variables: { runtime: import("@k2b/cloud/contracts").CloudRuntime } }>()
      .use(async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      })
      .route("/", frontend);
    const issued = await serviceAccountCredentials.createApiToken({
      serviceAccountId: personalAccountId,
      name: "Editor Read ceiling",
      scopes: ["read"],
    });
    if (!issued.ok) throw new Error("Missing Read key");
    const clientId = `editor-user-${crypto.randomUUID()}`;
    await sql`INSERT INTO oauth.clients(name,client_id,redirect_uris,scopes) VALUES ('Editor user',${clientId},ARRAY[]::text[],ARRAY['read','write'])`;
    const [user] = await sql<
      { auth_epoch: number }[]
    >`SELECT auth_epoch::int AS auth_epoch FROM auth.users WHERE id=${admin.user.id}::uuid`;
    const oauth = await new SignJWT({
      token_use: "access",
      client_id: clientId,
      id: admin.user.id,
      auth_epoch: user!.auth_epoch,
      scope: "read",
    })
      .setProtectedHeader({ alg: "RS256", kid: oauthKid })
      .setIssuer("http://files-machine.test")
      .setSubject(admin.user.id)
      .setAudience("cloud")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(oauthPrivateKey);
    const controlKey = await serviceAccountCredentials.createApiToken({
      serviceAccountId: personalAccountId,
      name: "Editor Write control",
      scopes: ["write"],
    });
    if (!controlKey.ok) throw new Error("Missing Write key");
    const owner = await serviceAccounts.createStandalone({ name: "Editor shared owner", kind: "agent", createdBy: admin.user.id });
    if (!owner.ok) throw new Error("Missing storage owner");
    const shared = await service.createMachineStorage(call(), { ownerId: owner.data.id, area: "cloud" });
    const grant = await service.grantStorage(call(), shared.id, {
      path: "",
      principal: { type: "user", userId: admin.user.id },
      permission: "write",
    });
    try {
      await withPersonalStorage(async (personalBase) => {
        for (const baseId of [personalBase, shared.baseId]) {
          const document = await service.createDocument(call(), { baseId, path: `Scope-${crypto.randomUUID()}`, kind: "text" });
          const path = document.entry.path;
          const id = await entryRef(baseId, { path });
          if (!id) throw new Error("Missing stable editor reference");
          for (const transport of ["api", "ssr-api", "ssr-oauth"] as const) {
            let editorToken: string;
            if (transport === "api") {
              const launch = await data<OfficeEditorLaunch>(await request(issued.data.token, `/bases/${baseId}/editor`, "POST", { path }));
              editorToken = launch.token;
            } else {
              const response = await pages.request(`/app/filesv2?${new URLSearchParams({ base: baseId, view: "edit", file: path })}`, {
                headers: { authorization: `Bearer ${transport === "ssr-api" ? issued.data.token : oauth}`, "x-real-ip": callerAddress() },
              });
              expect(response.status).toBe(200);
              const html = await response.text();
              const found = [...html.matchAll(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/g)]
                .map((match) => match[0])
                .find((value) => verifyEditorToken(value)?.baseId === baseId);
              if (!found) throw new Error("Missing rendered Office token");
              editorToken = found;
            }
            const url = `/files/${id}?access_token=${encodeURIComponent(editorToken)}`;
            const contents = `/files/${id}/contents?access_token=${encodeURIComponent(editorToken)}`;
            const original = await wopiApi.request(contents);
            expect(original.status).toBe(200);
            const before = await original.arrayBuffer();
            const saved = await wopiApi.request(contents, {
              method: "POST",
              headers: { "content-length": "7", "x-real-ip": callerAddress() },
              body: "changed",
            });
            expect({ transport, baseId, status: saved.status }).toMatchObject({ status: 403 });
            expect((await (await wopiApi.request(url)).json()).UserCanWrite).toBe(false);
            expect(Buffer.from(await (await wopiApi.request(contents)).arrayBuffer()).equals(Buffer.from(before))).toBe(true);
          }
          // Own-user read marks and reproducible previews must not change file authority or content.
          const [binding] = await sql<
            { id: string }[]
          >`SELECT id FROM filesv2.bases WHERE area='cloud' AND kind='users' AND identity_id=${baseId.split(":").at(-1)!}`;
          if (!binding) throw new Error("Missing bound storage");
          const authorityState = () => sql`SELECT
          (SELECT jsonb_agg(a ORDER BY a.id) FROM auth.access a WHERE a.user_id=${admin.user.id}::uuid) AS grants,
          (SELECT jsonb_agg(jsonb_build_object('id',k.id,'scopes',k.scopes,'status',k.status,'expires_at',k.expires_at) ORDER BY k.id) FROM auth.service_account_credentials k WHERE k.service_account_id=${personalAccountId}::uuid) AS credentials,
          (SELECT jsonb_agg(sh ORDER BY sh.id) FROM filesv2.shares sh WHERE sh.base_id=${binding.id}::uuid) AS decisions,
          (SELECT jsonb_agg(r ORDER BY r.user_id,r.path) FROM filesv2.recent r WHERE r.user_id<>${admin.user.id}::uuid) AS other_receipts`;
          await sql`DELETE FROM filesv2.recent WHERE user_id=${admin.user.id}::uuid`;
          await sql`INSERT INTO filesv2.recent(user_id,base_id,path,name,directory,kind,marked_at)
          SELECT ${admin.user.id}::uuid,${binding.id}::uuid,'old-'||n,'old-'||n,false,'opened','2026-01-01T00:00:00Z'::timestamptz FROM generate_series(1,30) n`;
          const immutable = await authorityState();
          const tickets = () => sql`SELECT digest,base_id,principal_id,principal_kind,delegated_user_id,credential_id,
          oauth_client_id,credential_expires_at,scopes,path,permission,share_id,expires_at,
          expires_at > now() AND expires_at <= now() + interval '60 seconds' AS bounded
          FROM filesv2.transfer_tickets WHERE base_id=${binding.id}::uuid ORDER BY digest`;
          const expected = [...(await tickets())];
          const download = async () => {
            const lease = await data<DownloadLease>(await request(issued.data.token, `/bases/${baseId}/download`, "POST", { path }));
            const route = new URL(lease.url).pathname.replace("/share/filesv2", "");
            const response = await (baseId === shared.baseId ? publicRequest(route) : fetch(lease.url));
            expect(response.status).toBe(200);
            const bytes = await response.arrayBuffer();
            if (baseId === shared.baseId) {
              const digest = new Bun.CryptoHasher("sha256").update(route.slice("/transfer/".length)).digest("hex");
              expected.push({
                digest,
                base_id: binding.id,
                principal_id: personalAccountId,
                principal_kind: "service_account",
                delegated_user_id: admin.user.id,
                credential_id: issued.data.credential.id,
                oauth_client_id: null,
                credential_expires_at: null,
                scopes: ["read"],
                path,
                permission: "read",
                share_id: null,
                expires_at: new Date(lease.expires),
                bounded: true,
              });
              expected.sort((a, b) => a.digest.localeCompare(b.digest));
              expect((await publicRequest(`${route}?segment=0`, { method: "PUT", body: "changed" })).status).toBe(403);
              expect((await publicRequest(route, { method: "DELETE" })).status).toBe(403);
            }
            expect([...(await tickets())]).toEqual(expected);
            return bytes;
          };
          const content = await download();
          let history: { path: string }[] = [];
          const deadline = AbortSignal.timeout(5000);
          do {
            deadline.throwIfAborted();
            history = await sql<{ path: string }[]>`SELECT path FROM filesv2.recent WHERE user_id=${admin.user.id}::uuid`;
            if (history.length === 30 && history.some((row) => row.path === path)) break;
            await Bun.sleep(10);
          } while (true);
          const { setupPreviews, createPreviewsStore } = await import("@k2b/cloud/services/previews/store");
          const { filePreviewSource } = await import("../src/service/previews");
          await setupPreviews(sql);
          const rootPath = baseId === shared.baseId ? `${prefix}/users/machine-${owner.data.id}` : `${prefix}/users/${administrator}`;
          const node = await stored.stat(`${rootPath}/${path}`);
          const source = filePreviewSource(document.base, path, node);
          const cache = createPreviewsStore(sql, "filesv2");
          await cache.put(source, "failed", {}, "EXTRACTION_FAILED");
          const processIdentity = await import("../../../../../scripts/fixtures/platform");
          processIdentity.bindProcessApplicationId("filesv2");
          // With a bucket, a retry also asks the runtime of the application to draw the preview again.
          const { setPreviewSubmit } = await import("@k2b/cloud/services/previews/index");
          const submitted: string[] = [];
          setPreviewSubmit(async (again) => {
            submitted.push(again.key);
          });
          try {
            expect((await request(issued.data.token, `/bases/${baseId}/preview/retry`, "POST", { path })).status).toBe(200);
            expect(await cache.find(source)).toBeNull();
            expect(submitted).toEqual(store === "s3" ? [source.key] : []);
          } finally {
            setPreviewSubmit(async () => {
              throw new Error("Preview runtime is not started");
            });
            processIdentity.clearProcessApplicationId();
          }
          const after = await download();
          expect(Buffer.from(content).equals(Buffer.from(after))).toBe(true);
          expect(JSON.stringify(await authorityState()) === JSON.stringify(immutable)).toBe(true);
          const control = await data<OfficeEditorLaunch>(await request(controlKey.data.token, `/bases/${baseId}/editor`, "POST", { path }));
          expect(control.canWrite).toBe(true);
          const contents = `/files/${id}/contents?access_token=${encodeURIComponent(control.token)}`;
          const saved = await wopiApi.request(contents, {
            method: "POST",
            headers: { "content-length": "7", "x-real-ip": callerAddress() },
            body: "changed",
          });
          expect(saved.status).toBe(200);
          expect(await (await wopiApi.request(contents)).text()).toBe("changed");
        }
      });
    } finally {
      for (const stop of stops) stop.mockRestore();
      await service.revokeStorage(call(), shared.id, grant.id);
      await serviceAccountCredentials.revoke({ credentialId: issued.data.credential.id, actor: admin.user });
      await serviceAccountCredentials.revoke({ credentialId: controlKey.data.credential.id, actor: admin.user });
      await sql`DELETE FROM oauth.clients WHERE client_id=${clientId}`;
    }
  }, 60000);

  for (const kind of ["agent", "standalone"] as const) {
    test(`${kind}: no grant, exact grants, path/resource/scope caps, transfers, sharing, revoke and disable`, async () => {
      const created = await serviceAccounts.createStandalone({ name: `Files ${kind}`, kind, createdBy: admin.user.id });
      if (!created.ok) throw new Error(created.error.code);
      const account = created.data;
      const credential = await token(account.id, ["admin"]);
      const readOnly = await token(account.id, ["read"]);
      const noScope = await token(account.id, ["openid"]);
      const storage = await service.createMachineStorage(call(), { ownerId: account.id, area: "cloud" });
      const base = `/bases/${storage.baseId}`;
      await denied(await request(credential.token, `${base}/entries`));
      await denied(await request(credential.token, "/admin/machine-storage"));
      await denied(
        await request(credential.token, `/admin/machine-storage/${storage.id}/grants`, "POST", {
          principal: { type: "service_account", serviceAccountId: account.id },
          path: "",
          permission: "admin",
        }),
      );
      expect((await service.storageGrants(call(), storage.id)).items.length).toBe(0);
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
      expect((await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" })).id).toBe(grant.id);
      expect((await service.storageGrants(call(), storage.id)).items.length).toBe(1);
      const bases = await data<{ items: { id: string; owner?: { id: string } }[] }>(await request(credential.token, "/bases"));
      expect(bases.items.some((item) => item.id === storage.baseId && item.owner?.id === account.id)).toBe(true);
      await data(await request(credential.token, `${base}/entries`));
      await denied(await request(noScope.token, `${base}/entries`));
      await denied(await request(readOnly.token, `${base}/directories`, "POST", { path: "scope-denied" }));
      // All writes go through the actual Files API and its audit guard.
      await data(await request(credential.token, `${base}/directories`, "POST", { path: "allowed" }));
      const uploadId = Bun.randomUUIDv7();
      const opened = await data<{ id: string; url?: string; chunkSize: number }>(
        await request(credential.token, `${base}/uploads`, "POST", {
          idempotencyKey: uploadId,
          path: "note.txt",
          size: 3,
          onConflict: "error",
        }),
      );
      expect(Boolean(opened.url?.includes("/share/filesv2/transfer/"))).toBe(true);
      const ticket = new URL(opened.url!).pathname.replace("/share/filesv2", "");
      const segment = await publicRequest(`${ticket}?segment=0`, { method: "PUT", body: "abc" });
      expect(segment.ok).toBe(true);
      await data(await request(credential.token, `${base}/uploads/${opened.id}/commit`, "POST", {}));
      const download = await data<{ url: string }>(await request(credential.token, `${base}/download`, "POST", { path: "note.txt" }));
      const downloadPath = new URL(download.url).pathname.replace("/share/filesv2", "");
      const bytes = await publicRequest(downloadPath);
      expect(bytes.status).toBe(200);
      expect(await bytes.text()).toBe("abc");
      const otherCreated = await serviceAccounts.createStandalone({ name: `Other ${kind}`, kind, createdBy: admin.user.id });
      if (!otherCreated.ok) throw new Error(otherCreated.error.code);
      const other = await service.createMachineStorage(call(), { ownerId: otherCreated.data.id, area: "cloud" });
      await denied(await request(credential.token, `/bases/${other.baseId}/entries`));
      // A read grant cannot administer public sharing, even with an admin-scoped token.
      await service.revokeStorage(call(), storage.id, grant.id);
      const readGrant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "read" });
      await denied(
        await request(credential.token, `${base}/shares`, "POST", {
          kind: "download",
          title: "Fixture",
          paths: ["note.txt"],
          expiresIn: "1d",
        }),
      );
      const copyLeafWrite = await service.grantStorage(call(), storage.id, { path: "note.txt", principal, permission: "write" });
      const writeToken = await token(account.id, ["write"]);
      const copyInput = { paths: ["note.txt"], targetBaseId: storage.baseId, folder: "" };
      const directory = `${prefix}/users/machine-${account.id}`;
      const beforeCopy = await stored.list(directory);
      const deniedCopy = await data<EntriesResult>(await request(writeToken.token, `${base}/copy`, "POST", copyInput));
      expect(deniedCopy.results).toEqual([{ path: "note.txt", ok: false, error: "forbidden" }]);
      expect(deniedCopy.entries).toEqual([]);
      expect((await stored.list(directory)).items.map((item) => item.path).sort()).toEqual(
        beforeCopy.items.map((item) => item.path).sort(),
      );
      // Parent write authority permits the intended same-folder conflict rename.
      const parentWrite = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "write" });
      const copied = await data<EntriesResult>(await request(writeToken.token, `${base}/copy`, "POST", copyInput));
      expect(copied.results).toMatchObject([{ path: "note.txt", ok: true }]);
      expect(copied.entries).toHaveLength(1);
      const sibling = copied.entries[0]!.path;
      expect(sibling).not.toBe("note.txt");
      expect(sibling.includes("/")).toBe(false);
      expect(await (await stored.contentRaw(`${directory}/${sibling}`)).text()).toBe("abc");
      await stored.remove(`${directory}/${sibling}`);
      expect(parentWrite.id).toBe(readGrant.id);
      await service.revokeStorage(call(), storage.id, parentWrite.id);
      await service.revokeStorage(call(), storage.id, copyLeafWrite.id);
      const adminGrant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
      const actor: RequestActor = {
        kind: "service_account",
        serviceAccount: account,
        delegatedUser: null,
        scopes: ["admin"],
        credentialId: credential.credential.id,
      };
      const machineCall = testCall(actor);
      const cleanupShare = await data<{ id: string }>(
        await request(credential.token, `${base}/shares`, "POST", {
          kind: "download",
          title: "Scope fixture",
          paths: ["note.txt"],
          expiresIn: "1d",
        }),
      );
      await denied(await request(readOnly.token, `/shares/${cleanupShare.id}/revoke`, "POST", {}));
      await data(await request(credential.token, `/shares/${cleanupShare.id}/revoke`, "POST", {}));
      const share = await service.createShare(machineCall, {
        baseId: storage.baseId,
        kind: "download",
        title: "Fixture",
        paths: ["note.txt"],
        expiresIn: "1d",
      });
      const shareToken = new URL(share.url).pathname.split("/").at(-1)!;
      const publicLease = await service.publicShareDownload(shareToken, "note.txt");
      const publicPath = new URL(publicLease.url).pathname.replace("/share/filesv2", "");
      const publicBytes = await publicRequest(publicPath);
      expect(publicBytes.status).toBe(200);
      expect(await publicBytes.text()).toBe("abc");
      const archive = await service.publicShareArchive(shareToken);
      const archivePath = new URL(archive.url).pathname.replace("/share/filesv2", "");
      const archived = await publicRequest(archivePath, { method: "POST", body: new URLSearchParams({ manifest: archive.manifest }) });
      expect(archived.status).toBe(200);
      await archived.arrayBuffer();
      await service.revokeShare(machineCall, { id: share.id });
      await denied(await publicRequest(publicPath));
      await denied(await publicRequest(archivePath, { method: "POST" }));
      const inbox = await service.createShare(machineCall, {
        baseId: storage.baseId,
        kind: "inbox",
        title: "Inbox fixture",
        folder: "allowed",
        expiresIn: "1d",
      });
      const inboxToken = new URL(inbox.url).pathname.split("/").at(-1)!;
      const inboxUpload = await service.publicInboxUpload(inboxToken, { name: "visitor.txt", size: 3, idempotencyKey: Bun.randomUUIDv7() });
      const inboxPath = new URL(inboxUpload.url!).pathname.replace("/share/filesv2", "");
      expect((await publicRequest(`${inboxPath}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
      await service.revokeShare(machineCall, { id: inbox.id });
      await denied(await publicRequest(`${inboxPath}?segment=0`, { method: "PUT", body: "abc" }));
      await expect(service.publicInboxLease(inboxToken, inboxUpload.id)).rejects.toMatchObject({ status: 404 });
      await expect(service.publicInboxCommit(inboxToken, inboxUpload.id)).rejects.toMatchObject({ status: 404 });
      const racingInbox = await data<{ id: string; url: string }>(
        await request(credential.token, `${base}/shares`, "POST", {
          kind: "inbox",
          title: "Publication fixture",
          folder: "allowed",
          expiresIn: "1d",
        }),
      );
      await revokedPublication(racingInbox, `${prefix}/users/machine-${account.id}/allowed`, async () =>
        data(await request(credential.token, `/shares/${racingInbox.id}/revoke`, "POST", {})),
      );
      const pending = await data<{ id: string; url: string }>(
        await request(credential.token, `${base}/uploads`, "POST", {
          idempotencyKey: Bun.randomUUIDv7(),
          path: "pending.txt",
          size: 3,
          onConflict: "error",
        }),
      );
      const pendingPath = new URL(pending.url).pathname.replace("/share/filesv2", "");
      expect((await publicRequest(`${pendingPath}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
      const c = await capabilityContext(credential.token);
      const providers = await fileQueries["provider.list"].run({ limit: 50 }, c);
      if (!providers.ok) throw new Error("Provider listing failed");
      expect(providers.data.data.items.some((item) => item.name === account.name)).toBe(true);
      const rootRef = await entryRef(storage.baseId, { path: "" });
      const folder = await fileQueries["provider.list"].run({ parent: rootRef, limit: 50 }, c);
      if (!folder.ok) throw new Error("Folder listing failed");
      expect(folder.data.data.writable).toBe(true);
      const saved = await fileActions["provider.save"].run({ parent: rootRef, name: "provider.txt", size: 3, mediaType: "text/plain" }, c);
      if (!saved.ok || !saved.data.stream) throw new Error("Missing provider upload stream");
      const receipt = await fileActions["provider.save"].stream.write(saved.data.stream, new Blob(["xyz"]).stream(), c);
      expect(receipt.data.file?.name).toBe("provider.txt");
      const sourceRef = await entryRef(storage.baseId, { path: "provider.txt" });
      // Discussion views retain current grants and the credential ceiling for both Types.
      expect((await service.resourceEntry(machineCall, rootRef, true)).view.permission).toBe("admin");
      const readCall = testCall({ ...actor, scopes: ["read"], credentialId: readOnly.credential.id });
      expect((await service.resourceEntry(readCall, rootRef, true)).view.permission).toBe("read");
      const discussionItem = await service.resourceEntry(readCall, sourceRef);
      expect(discussionItem.view.permission).toBe("read");
      expect(discussionItem.view.container?.ref).toEqual({ type: "filesv2.folder", id: rootRef });
      const reading = await fileQueries["content.read"].run({ id: sourceRef }, c);
      if (!reading.ok || !reading.data.stream) throw new Error("Missing provider download stream");
      expect(await (await fileQueries["content.read"].stream.read(reading.data.stream, c)).text()).toBe("xyz");
      const template = await templateService.upload(call(), {
        name: "Machine template",
        description: "",
        filename: "template.odt",
        content: Buffer.from("template").toString("base64"),
      });
      await denied(
        await request(credential.token, `/templates/${template.id}/use`, "POST", { baseId: storage.baseId, path: "template.odt" }),
      );
      const templateGrant = await templateService.grant(call(), template.id, principal);
      const scoped = await token(account.id, ["filesv2:read"]);
      await data(await request(scoped.token, `/templates/${template.id}`));
      await denied(await request(noScope.token, `/templates/${template.id}`));
      await data(
        await request(credential.token, `/templates/${template.id}/use`, "POST", { baseId: storage.baseId, path: "template.odt" }),
      );
      await denied(
        await request(readOnly.token, `/templates/${template.id}/use`, "POST", { baseId: storage.baseId, path: "read-only.md" }),
      );
      const editor = await data<OfficeEditorLaunch>(await request(credential.token, `${base}/editor`, "POST", { path: "template.odt" }));
      const editorToken = editor.token;
      expect(verifyEditorToken(editorToken)?.machine?.credentialId).toBe(credential.credential.id);
      const editorRef = new URL(new URL(editor.action).searchParams.get("WOPISrc")!).pathname.split("/").at(-1)!;
      expect((await service.editorFileInfo(editorToken, editorRef, "machine-editor-fixture")).BaseFileName).toBe("template.odt");
      const readEditor = await data<OfficeEditorLaunch>(await request(readOnly.token, `${base}/editor`, "POST", { path: "template.odt" }));
      expect((await service.editorFileInfo(readEditor.token, editorRef)).UserCanWrite).toBe(false);
      await templateService.revoke(call(), template.id, templateGrant.id);
      await denied(await request(credential.token, `/templates/${template.id}`));
      await denied(
        await request(credential.token, `/templates/${template.id}/use`, "POST", { baseId: storage.baseId, path: "revoked-template.odt" }),
      );
      const revokedKey = await token(account.id, ["read"]);
      const revokeLease = await data<{ url: string }>(await request(revokedKey.token, `${base}/download`, "POST", { path: "note.txt" }));
      const revoked = await serviceAccountCredentials.revoke({ credentialId: revokedKey.credential.id, actor: admin.user });
      expect(revoked.ok).toBe(true);
      await denied(await publicRequest(new URL(revokeLease.url).pathname.replace("/share/filesv2", "")));
      const expiringKey = await token(account.id, ["read"]);
      const expiryLease = await data<{ url: string }>(await request(expiringKey.token, `${base}/download`, "POST", { path: "note.txt" }));
      await sql`UPDATE auth.service_account_credentials SET expires_at='2000-01-01T00:00:00Z' WHERE id=${expiringKey.credential.id}::uuid`;
      await denied(await publicRequest(new URL(expiryLease.url).pathname.replace("/share/filesv2", "")));
      await service.revokeStorage(call(), storage.id, adminGrant.id);
      await expect(service.resourceEntry(machineCall, rootRef, true)).rejects.toMatchObject({ status: 404 });
      await expect(service.resourceEntry(machineCall, sourceRef)).rejects.toMatchObject({ status: 404 });
      await denied(await request(credential.token, `${base}/entries`));
      await denied(await publicRequest(downloadPath));
      await expect(service.editorFileInfo(editorToken, editorRef, "machine-editor-fixture")).rejects.toMatchObject({ status: 404 });
      await denied(await publicRequest(pendingPath));
      await denied(await publicRequest(`${pendingPath}?segment=0`, { method: "PUT", body: "abc" }));
      await denied(await request(credential.token, `${base}/uploads/${pending.id}/lease`, "POST", {}));
      await denied(await request(credential.token, `${base}/uploads/${pending.id}/commit`, "POST", {}));
      await expect(fileQueries["content.read"].stream.read(reading.data.stream, c)).rejects.toMatchObject({ status: 404 });
      await denied(await publicRequest(`${ticket}?segment=0`, { method: "PUT", body: "abc" }));
      await denied(await request(credential.token, `${base}/uploads/${opened.id}/commit`, "POST", {}));
      const exact = await service.grantStorage(call(), storage.id, { path: "note.txt", principal, permission: "read" });
      await data(await request(credential.token, `${base}/download`, "POST", { path: "note.txt" }));
      await denied(await request(credential.token, `${base}/entries`));
      await denied(await request(credential.token, `${base}/download`, "POST", { path: "note.txt-other" }));
      await service.revokeStorage(call(), storage.id, exact.id);
      const fileAdmin = await service.grantStorage(call(), storage.id, { path: "note.txt", principal, permission: "admin" });
      const fileShare = await service.createShare(machineCall, {
        baseId: storage.baseId,
        kind: "download",
        title: "One file",
        paths: ["note.txt"],
        expiresIn: "1d",
      });
      expect(fileShare.createdByKind).toBe(kind);
      const fileShareToken = new URL(fileShare.url).pathname.split("/").at(-1)!;
      expect((await service.publicShare(fileShareToken, "download")).items.map((item) => item.name)).toEqual(["note.txt"]);
      await service.publicShareDownload(fileShareToken, "note.txt");
      await service.revokeStorage(call(), storage.id, fileAdmin.id);
      await denied(await request(readOnly.token, `/shares/${fileShare.id}/revoke`, "POST", {}));
      await data(await request(credential.token, `/shares/${fileShare.id}/revoke`, "POST", {}));
      await expect(service.publicShareDownload(fileShareToken, "note.txt")).rejects.toMatchObject({ status: 404 });
      const leafWrite = await service.grantStorage(call(), storage.id, { path: "leaf.txt", principal, permission: "write" });
      const leaf = await data<{ id: string; url: string }>(
        await request(credential.token, `${base}/uploads`, "POST", {
          idempotencyKey: Bun.randomUUIDv7(),
          path: "leaf.txt",
          size: 3,
          onConflict: "error",
        }),
      );
      expect(
        (await publicRequest(`${new URL(leaf.url).pathname.replace("/share/filesv2", "")}?segment=0`, { method: "PUT", body: "abc" }))
          .status,
      ).toBe(200);
      await data(await request(credential.token, `${base}/uploads/${leaf.id}/commit`, "POST", {}));
      await denied(await request(credential.token, `${base}/entries`));
      const removed = await service.remove(machineCall, { baseId: storage.baseId, paths: ["leaf.txt"] });
      const removedItem = removed.results[0];
      if (!removedItem?.ok) throw new Error(removedItem?.error ?? "Missing trash result");
      expect((await service.trash(machineCall, { baseId: storage.baseId })).entries.map((item) => item.name)).toEqual(["leaf.txt"]);
      expect((await service.restoreTrash(machineCall, { baseId: storage.baseId, id: removedItem.entry.id })).entry.path).toBe("leaf.txt");
      await service.revokeStorage(call(), storage.id, leafWrite.id);
      const active = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
      const liveLease = await service.download(machineCall, { baseId: storage.baseId, path: "note.txt" });
      const liveShare = await service.createShare(machineCall, {
        baseId: storage.baseId,
        kind: "download",
        title: "Live account fixture",
        paths: ["note.txt"],
        expiresIn: "1d",
      });
      const liveShareToken = new URL(liveShare.url).pathname.split("/").at(-1)!;
      const livePublicLease = await service.publicShareDownload(liveShareToken, "note.txt");
      // Human grantees receive the same revocable transfer boundary for machine-owned storage.
      const humanGrant = await service.grantStorage(call(), storage.id, {
        path: "note.txt",
        principal: { type: "user", userId: admin.user.id },
        permission: "read",
      });
      // Linux identity provisioning stays disabled: a human grant also uses the storage's service identity.
      expect((await service.bases(call())).items.some((item) => item.id === storage.baseId)).toBe(true);
      const humanLease = await service.download(call(), { baseId: storage.baseId, path: "note.txt" });
      const humanBytes = await publicRequest(new URL(humanLease.url).pathname.replace("/share/filesv2", ""));
      expect(await humanBytes.text()).toBe("abc");
      const personalKey = await serviceAccountCredentials.createApiToken({
        serviceAccountId: personalAccountId,
        name: `Personal ${kind} fixture`,
        scopes: [],
      });
      if (!personalKey.ok) throw new Error("Delegated fixture key failed");
      const personalLease = await data<{ url: string }>(
        await request(personalKey.data.token, `${base}/download`, "POST", { path: "note.txt" }),
      );
      const personalBytes = await publicRequest(new URL(personalLease.url).pathname.replace("/share/filesv2", ""));
      expect(await personalBytes.text()).toBe("abc");
      const humanTemplateGrant = await service.grantStorage(call(), storage.id, {
        path: "template.odt",
        principal: { type: "user", userId: admin.user.id },
        permission: "read",
      });
      const personalEditor = await data<OfficeEditorLaunch>(
        await request(personalKey.data.token, `${base}/editor`, "POST", { path: "template.odt" }),
      );
      expect(verifyEditorToken(personalEditor.token)?.userId).toBe(personalAccountId);
      const personalInfo = await service.editorFileInfo(personalEditor.token, editorRef);
      expect(personalInfo.UserCanWrite).toBe(false);
      expect(personalInfo.UserId).toBe(admin.user.id);
      expect((await serviceAccountCredentials.revoke({ credentialId: personalKey.data.credential.id, actor: admin.user })).ok).toBe(true);
      await denied(await publicRequest(new URL(personalLease.url).pathname.replace("/share/filesv2", "")));
      await expect(service.editorFileInfo(personalEditor.token, editorRef)).rejects.toMatchObject({ status: 403 });
      await service.revokeStorage(call(), storage.id, humanTemplateGrant.id);
      await service.revokeStorage(call(), storage.id, humanGrant.id);
      await denied(await publicRequest(new URL(humanLease.url).pathname.replace("/share/filesv2", "")));
      await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account.id}::uuid`;
      await denied(await request(credential.token, `${base}/entries`));
      await denied(await publicRequest(new URL(liveLease.url).pathname.replace("/share/filesv2", "")));
      await denied(await publicRequest(new URL(livePublicLease.url).pathname.replace("/share/filesv2", "")));
      await expect(service.publicShareDownload(liveShareToken, "note.txt")).rejects.toMatchObject({ status: 404 });
      await expect(service.download(machineCall, { baseId: storage.baseId, path: "note.txt" })).rejects.toMatchObject({ status: 403 });
      await expect(service.editorFileInfo(editorToken, editorRef, "machine-editor-fixture")).rejects.toMatchObject({ status: 403 });
      await service.revokeStorage(call(), storage.id, active.id);
      const [audit] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM filesv2.activity WHERE actor_service_account_id=${account.id}::uuid`;
      expect(audit!.count).toBeGreaterThan(0);
      const [accessAudit] = await sql<
        { request_id: string; metadata: { principalId: string; pathHash: string }; outcome: string }[]
      >`SELECT request_id,metadata,outcome FROM audit.events WHERE action='files.storage.read' AND target_id=${storage.id} AND request_id='machine-files-fixture' AND metadata->>'principalId'=${account.id} ORDER BY id DESC LIMIT 1`;
      expect(accessAudit?.request_id).toBe("machine-files-fixture");
      expect(accessAudit?.metadata.principalId).toBe(account.id);
      expect(accessAudit?.metadata.pathHash).toMatch(/^[a-f0-9]{64}$/);
      const [misattributed] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM filesv2.activity WHERE actor_service_account_id=${account.id}::uuid AND (actor_user_id IS NOT NULL OR actor_kind<>'service_account')`;
      expect(misattributed!.count).toBe(0);
      expect((await serviceAccounts.delete({ id: account.id })).ok).toBe(true);
      const retained = (await service.machineStorage(call())).items.find((item) => item.id === storage.id);
      expect(retained?.owner).toEqual({ id: account.id, name: account.name, kind });
      expect((await service.listShares(call(), { admin: true })).items.find((item) => item.id === liveShare.id)?.createdByKind).toBe(kind);
      await denied(await publicRequest(new URL(liveLease.url).pathname.replace("/share/filesv2", "")));
      await expect(service.createMachineStorage(call(), { ownerId: otherCreated.data.id, area: "freeipa" })).rejects.toMatchObject({
        code: "identity_incomplete",
      });
    }, 60000);
  }
  for (const kind of ["standalone", "agent"] as const) {
    test(`${kind}: administrator OAuth storage changes require administrative scope`, async () => {
      const created = await serviceAccounts.createStandalone({ name: `Admin OAuth storage ${kind}`, kind, createdBy: admin.user.id });
      if (!created.ok) throw new Error(created.error.code);
      const owner = created.data;
      const clientId = `files-admin-oauth-${Bun.randomUUIDv7()}`;
      await sql`INSERT INTO oauth.clients(name,client_id,redirect_uris,scopes) VALUES(${`Files administrator ${kind} fixture`},${clientId},ARRAY[]::text[],ARRAY['read','write','admin'])`;
      const [current] = await sql<
        { auth_epoch: number }[]
      >`SELECT auth_epoch::int AS auth_epoch FROM auth.users WHERE id=${admin.user.id}::uuid`;
      const sign = (scope: string) =>
        new SignJWT({ token_use: "access", client_id: clientId, id: admin.user.id, auth_epoch: current!.auth_epoch, scope })
          .setProtectedHeader({ alg: "RS256", kid: oauthKid })
          .setIssuer("http://files-machine.test")
          .setSubject(admin.user.id)
          .setAudience("cloud")
          .setIssuedAt(Math.floor(Date.now() / 1000))
          .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
          .sign(oauthPrivateKey);
      const administrative = await sign("admin");
      const restricted = await Promise.all([sign("read"), sign("write")]);
      const storageInput = { ownerId: owner.id, area: "cloud" };
      const grantsInput = { principal: { type: "user", userId: admin.user.id }, path: "", permission: "admin" };
      for (const bearer of restricted) {
        await data(await request(bearer, "/admin/machine-storage"));
        expect((await request(bearer, "/admin/machine-storage", "POST", storageInput)).status).toBe(403);
      }
      const [absent] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM filesv2.machine_storage WHERE owner_id=${owner.id}::uuid`;
      expect(absent!.count).toBe(0);
      await expect(stored.stat(`${prefix}/users/machine-${owner.id}`)).rejects.toMatchObject({ status: 404 });
      const storage = await data<{ id: string; baseId: string }>(
        await request(administrative, "/admin/machine-storage", "POST", storageInput),
      );
      expect((await stored.stat(`${prefix}/users/machine-${owner.id}`)).directory).toBe(true);
      expect((await service.storageGrants(call(), storage.id)).items).toHaveLength(0);
      const grantsPath = `/admin/machine-storage/${storage.id}/grants`;
      for (const bearer of restricted) expect((await request(bearer, grantsPath, "POST", grantsInput)).status).toBe(403);
      expect((await service.storageGrants(call(), storage.id)).items).toHaveLength(0);
      const grant = await data<{ id: string }>(await request(administrative, grantsPath, "POST", grantsInput));
      for (const bearer of restricted) {
        expect((await request(bearer, `${grantsPath}/${grant.id}`, "DELETE")).status).toBe(403);
        expect((await service.storageGrants(call(), storage.id)).items.map((item) => item.id)).toEqual([grant.id]);
      }
      await data(await request(administrative, `${grantsPath}/${grant.id}`, "DELETE"));
      expect((await service.storageGrants(call(), storage.id)).items).toHaveLength(0);
    }, 60000);
  }
  for (const delegated of [false, true]) {
    test(`${delegated ? "personal delegated" : "human"}: publication guard and owner cleanup survive storage grant removal`, async () => {
      const owner = await serviceAccounts.createStandalone({
        name: `${delegated ? "Delegated" : "Human"} share storage`,
        kind: "standalone",
        createdBy: admin.user.id,
      });
      if (!owner.ok) throw new Error(owner.error.code);
      const storage = await service.createMachineStorage(call(), { ownerId: owner.data.id, area: "cloud" });
      const grant = await service.grantStorage(call(), storage.id, {
        path: "",
        principal: { type: "user", userId: admin.user.id },
        permission: "admin",
      });
      let personal: string | null = null;
      if (delegated) {
        const credential = await serviceAccountCredentials.createApiToken({
          serviceAccountId: personalAccountId,
          name: "Personal share cleanup",
          scopes: [],
        });
        if (!credential.ok) throw new Error(credential.error.code);
        personal = credential.data.token;
      }
      const create = async () => {
        const input = { kind: "inbox" as const, title: "Human publication fixture", folder: "", expiresIn: "1d" as const };
        return personal
          ? data<{ id: string; url: string }>(await request(personal, `/bases/${storage.baseId}/shares`, "POST", input))
          : service.createShare(call(), { ...input, baseId: storage.baseId });
      };
      const revoke = async (id: string) =>
        personal ? data(await request(personal, `/shares/${id}/revoke`, "POST", {})) : service.revokeShare(call(), { id });
      const racing = await create();
      await revokedPublication(racing, `${prefix}/users/machine-${owner.data.id}`, () => revoke(racing.id));
      const cleanup = await create();
      await service.revokeStorage(call(), storage.id, grant.id);
      await revoke(cleanup.id);
    }, 60000);
  }
  for (const kind of ["standalone", "agent"] as const) {
    test(`${kind}: signed OAuth authority survives in transfers and editors only while its client is live`, async () => {
      const created = await serviceAccounts.createStandalone({ name: `OAuth Files ${kind}`, kind, createdBy: admin.user.id });
      if (!created.ok) throw new Error(created.error.code);
      const account = created.data;
      const storage = await service.createMachineStorage(call(), { ownerId: account.id, area: "cloud" });
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
      const clientId = `files-oauth-${Bun.randomUUIDv7()}`;
      await sql`INSERT INTO oauth.clients(name,client_id,redirect_uris,service_account_id,scopes) VALUES(${`Files ${kind} fixture`},${clientId},ARRAY[]::text[],${account.id}::uuid,ARRAY['read','write','admin'])`;
      const sign = (scope: string, expires: number) =>
        new SignJWT({
          token_use: "access",
          client_id: clientId,
          service_account_id: account.id,
          scope,
        })
          .setProtectedHeader({ alg: "RS256", kid: oauthKid })
          .setIssuer("http://files-machine.test")
          .setSubject(account.id)
          .setAudience("cloud")
          .setIssuedAt(Math.floor(Date.now() / 1000))
          .setExpirationTime(expires)
          .sign(oauthPrivateKey);
      const expiry = Math.floor(Date.now() / 1000) + 3600;
      const bearer = await sign("admin", expiry);
      const readBearer = await sign("read", expiry);
      const base = `/bases/${storage.baseId}`;
      const captureResponse = await capture.request("/", { headers: { authorization: `Bearer ${bearer}` } });
      const identity = await data<{ actor: RequestActor; authority: RequestAuthority }>(captureResponse);
      expect(identity.actor).toMatchObject({ kind: "service_account", credentialId: null, oauthClientId: clientId });
      const upload = await data<{ id: string; url: string }>(
        await request(bearer, `${base}/uploads`, "POST", {
          idempotencyKey: Bun.randomUUIDv7(),
          path: "oauth.odt",
          size: 3,
          onConflict: "error",
        }),
      );
      const uploadPath = new URL(upload.url).pathname.replace("/share/filesv2", "");
      expect((await publicRequest(`${uploadPath}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
      await data(await request(bearer, `${base}/uploads/${upload.id}/commit`, "POST", {}));
      const download = await data<{ url: string }>(await request(bearer, `${base}/download`, "POST", { path: "oauth.odt" }));
      const transferPath = new URL(download.url).pathname.replace("/share/filesv2", "");
      expect(await (await publicRequest(transferPath)).text()).toBe("abc");
      const editor = await data<OfficeEditorLaunch>(await request(bearer, `${base}/editor`, "POST", { path: "oauth.odt" }));
      const ref = new URL(new URL(editor.action).searchParams.get("WOPISrc")!).pathname.split("/").at(-1)!;
      expect(verifyEditorToken(editor.token)?.machine).toMatchObject({
        oauthClientId: clientId,
        credentialExpiresAt: new Date(expiry * 1000).toISOString(),
        scopes: ["admin"],
      });
      expect((await service.editorFileInfo(editor.token, ref)).UserCanWrite).toBe(true);
      expect(await service.editorSave(editor.token, ref, { timestamp: null, read: async () => new Blob(["abc"]) })).toHaveProperty(
        "modified",
      );
      // An editor session can save, so launching one needs write scope; a read-only token is refused at the route.
      await denied(await request(readBearer, `${base}/editor`, "POST", { path: "oauth.odt" }));
      await denied(await request(readBearer, `${base}/directories`, "POST", { path: "scope-denied" }));
      await denied(await request(await sign("admin", Math.floor(Date.now() / 1000) - 1), `${base}/entries`));
      const originalTime = Date.now();
      const shortBearer = await sign("read write", Math.floor(originalTime / 1000) + 1);
      const shortTransfer = await data<{ url: string }>(await request(shortBearer, `${base}/download`, "POST", { path: "oauth.odt" }));
      const shortEditor = await data<OfficeEditorLaunch>(await request(shortBearer, `${base}/editor`, "POST", { path: "oauth.odt" }));
      try {
        setSystemTime(originalTime + 2000);
        await denied(await publicRequest(new URL(shortTransfer.url).pathname.replace("/share/filesv2", "")));
        await expect(service.editorFileInfo(shortEditor.token, ref)).rejects.toMatchObject({ status: 403 });
      } finally {
        setSystemTime(originalTime);
      }
      // Only safe identity references are retained; upstream lease material stays encrypted.
      const [ticket] = await sql<
        { oauth_client_id: string; payload: string; scopes: string[] }[]
      >`SELECT oauth_client_id,payload,scopes FROM filesv2.transfer_tickets WHERE base_id=${storage.id}::uuid AND permission='read' AND scopes=ARRAY['admin']::text[] ORDER BY expires_at DESC LIMIT 1`;
      expect(ticket?.oauth_client_id).toBe(clientId);
      expect(ticket?.scopes).toEqual(["admin"]);
      expect(JSON.stringify(ticket)).not.toContain(bearer);
      expect(Buffer.from(editor.token.split(".")[0]!, "base64url").toString()).not.toContain(bearer);
      const invocationInput = {
        issuer: "http://files-machine.test",
        callingAppId: "core",
        targetAppId: "filesv2",
        operation: "capability.query:content.read",
        schemaHash: null,
        authority: invocationAuthorityFromRequest(identity.authority),
        signer: { key: oauthPrivateKey, kid: oauthKid, signUntil: new Date(expiry * 1000) },
      };
      const signedInvocation = await issueInvocationToken(invocationInput);
      const invocationEndpoint = new Hono<AuthContext>()
        .use(requireInvocation(() => ({ targetAppId: "filesv2", operation: "capability.query:content.read", schemaHash: null })))
        .get("/", (c) => c.json({ actor: c.get("actor") }));
      const invoke = () => invocationEndpoint.request("/", { headers: { authorization: `Bearer ${signedInvocation.token}` } });
      const transported = await data<{ actor: RequestActor }>(await invoke());
      expect(transported.actor).toMatchObject({ oauthClientId: clientId, scopes: ["admin"] });
      const invocationCall = testCall(transported.actor);
      const invocationDownload = await service.download(invocationCall, { baseId: storage.baseId, path: "oauth.odt" });
      const invocationPath = new URL(invocationDownload.url).pathname.replace("/share/filesv2", "");
      expect(await (await publicRequest(invocationPath)).text()).toBe("abc");
      const invocationEditor = await service.editor(invocationCall, { baseId: storage.baseId, path: "oauth.odt", canWrite: true });
      if (invocationEditor.kind === "markdown") throw new Error("Expected office editor");
      expect((await service.editorFileInfo(invocationEditor.token, ref)).UserCanWrite).toBe(true);
      // Issuance revalidation uses the caller's transaction, including its live client view.
      const rollback = new Error("Rollback OAuth authority fixture");
      await expect(
        sql.begin(async (tx) => {
          await tx`DELETE FROM oauth.clients WHERE client_id=${clientId}`;
          await expect(issueInvocationToken(invocationInput, { db: tx })).rejects.toMatchObject({ code: "app_access_denied" });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      await data(await invoke());
      await sql`DELETE FROM oauth.clients WHERE client_id=${clientId}`;
      expect((await serviceAccounts.get({ id: account.id }))?.status).toBe("active");
      expect((await service.storageGrants(call(), storage.id)).items.some((item) => item.id === grant.id)).toBe(true);
      await expect(issueInvocationToken(invocationInput)).rejects.toMatchObject({ code: "app_access_denied" });
      await denied(await invoke());
      await denied(await publicRequest(invocationPath));
      await expect(service.editorFileInfo(invocationEditor.token, ref)).rejects.toMatchObject({ status: 403 });
      await denied(await request(bearer, `${base}/entries`));
      await denied(await publicRequest(transferPath));
      await denied(await publicRequest(`${uploadPath}?segment=0`, { method: "PUT", body: "abc" }));
      await expect(service.editorFileInfo(editor.token, ref)).rejects.toMatchObject({ status: 403 });
      await expect(service.editorContent(editor.token, ref)).rejects.toMatchObject({ status: 403 });
      await expect(
        service.editorSave(editor.token, ref, { timestamp: null, read: async () => new Blob(["denied"]) }),
      ).rejects.toMatchObject({ status: 403 });
    }, 60000);
  }
  /** A machine account with its storage, one key and a full grant: what an administrator sets up. */
  async function machine(name: string) {
    const created = await serviceAccounts.createStandalone({ name, kind: "agent", createdBy: admin.user.id });
    if (!created.ok) throw new Error(created.error.code);
    const storage = await service.createMachineStorage(call(), { ownerId: created.data.id, area: "cloud" });
    const principal = { type: "service_account" as const, serviceAccountId: created.data.id };
    const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
    const credential = await token(created.data.id, ["admin"]);
    const base = `/bases/${storage.baseId}`;
    return {
      account: created.data,
      storage,
      principal,
      grant,
      credential,
      base,
      directory: `${prefix}/users/machine-${created.data.id}`,
      get: (path: string) => request(credential.token, `${base}${path}`),
      post: (path: string, body: unknown) => request(credential.token, `${base}${path}`, "POST", body),
    };
  }
  type Machine = Awaited<ReturnType<typeof machine>>;
  /** The public route behind an address that a machine account got; it always belongs to Cloud. */
  const route = (url: string | undefined) => {
    const { origin, pathname } = new URL(url!);
    expect(origin).toBe("http://files-machine.test");
    expect(pathname).toStartWith("/share/filesv2/transfer/");
    return pathname.replace("/share/filesv2", "");
  };
  async function put(agent: Machine, path: string, content: string, expectedRevision?: string): Promise<EntryResult> {
    const opened = await data<{ id: string; url: string }>(
      await agent.post("/uploads", {
        idempotencyKey: Bun.randomUUIDv7(),
        path,
        size: Buffer.byteLength(content),
        onConflict: expectedRevision ? "overwrite" : "error",
        ...(expectedRevision ? { expectedRevision } : {}),
      }),
    );
    expect((await publicRequest(`${route(opened.url)}?segment=0`, { method: "PUT", body: content })).status).toBe(200);
    return data<EntryResult>(await agent.post(`/uploads/${opened.id}/commit`, {}));
  }
  const ENDINGS = {
    "a withdrawn permission": (agent: Machine) => service.revokeStorage(call(), agent.storage.id, agent.grant.id),
    "a blocked account": (agent: Machine) => sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${agent.account.id}::uuid`,
    "a revoked key": (agent: Machine) =>
      serviceAccountCredentials.revoke({ credentialId: agent.credential.credential.id, actor: admin.user }),
    "an expired credential": (agent: Machine) =>
      sql`UPDATE auth.service_account_credentials SET expires_at='2000-01-01T00:00:00Z' WHERE id=${agent.credential.credential.id}::uuid`,
  };
  for (const [reason, end] of Object.entries(ENDINGS)) {
    test(`${reason} ends an upload that continues, a download with ranges, a ZIP and a preview at once`, async () => {
      const agent = await machine(`Ending ${reason}`);
      const content = "0123456789";
      const { entry } = await put(agent, "note.txt", content);
      // Two segments: the first one arrives before the access ends.
      const size = SEGMENT + 3;
      const upload = await data<{ id: string; url: string; chunkSize: number }>(
        await agent.post("/uploads", { idempotencyKey: Bun.randomUUIDv7(), path: "large.bin", size, onConflict: "error" }),
      );
      expect(upload.chunkSize).toBe(SEGMENT);
      const uploading = route(upload.url);
      expect((await publicRequest(`${uploading}?segment=0`, { method: "PUT", body: new Uint8Array(SEGMENT) })).status).toBe(200);
      expect(await data<{ received: number }>(await publicRequest(uploading))).toMatchObject({ received: SEGMENT });
      const download = route((await data<DownloadLease>(await agent.post("/download", { path: "note.txt" }))).url);
      const range = (start: number, last: number, headers = {}) =>
        publicRequest(download, { headers: { range: `bytes=${start}-${last}`, ...headers } });
      const part = await range(0, 3);
      expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 0-3/10", "0123"]);
      const archive = async () => route((await data<{ url: string }>(await agent.post("/archive", { paths: ["note.txt"] }))).url);
      const unzip = (path: string) => publicRequest(path, { method: "POST", body: new URLSearchParams({ manifest: "" }) });
      const zipped = await unzip(await archive());
      expect(zipped.status).toBe(200);
      expect(Buffer.from(await zipped.arrayBuffer()).includes(content)).toBe(true);
      const waiting = await archive();
      const preview = `/preview?${new URLSearchParams({ path: "note.txt", rev: entry.revision ?? "none", size: "large" })}`;
      const { previews } = await import("@k2b/cloud/services");
      // The picture is the file itself: only the drawing is left out, not the way to its bytes.
      const drawing = spyOn(previews, "read").mockImplementation(async (source, _size, options) => {
        const body = await (await readFilePreview(source, options?.signal ?? new AbortController().signal)).blob();
        return { state: "ready", body, type: "text/plain", bytes: body.size };
      });
      try {
        expect(await (await agent.get(preview)).text()).toBe(content);
        drawing.mockClear();
        await end(agent);
        await denied(await publicRequest(`${uploading}?segment=1`, { method: "PUT", body: "end" }));
        await denied(await publicRequest(uploading));
        await denied(await publicRequest(uploading, { method: "DELETE" }));
        await denied(await agent.post(`/uploads/${upload.id}/lease`, {}));
        await denied(await agent.post(`/uploads/${upload.id}/commit`, {}));
        await denied(await range(4, 9));
        await denied(await publicRequest(download, { method: "HEAD" }));
        await denied(await agent.post("/download", { path: "note.txt" }));
        await denied(await unzip(waiting));
        await denied(await agent.post("/archive", { paths: ["note.txt"] }));
        await denied(await agent.get(preview));
        expect(drawing).not.toHaveBeenCalled();
      } finally {
        drawing.mockRestore();
      }
      await expect(stored.stat(`${agent.directory}/large.bin`)).rejects.toMatchObject({ status: 404 });
    }, 60000);
  }
  test("a download keeps ranges, conditions and HEAD, and names no address of the store", async () => {
    const agent = await machine("Ranges");
    await put(agent, "Grüße.txt", "0123456789");
    const lease = await data<DownloadLease>(await agent.post("/download", { path: "Grüße.txt" }));
    const path = route(lease.url);
    const whole = await publicRequest(path);
    expect([whole.status, whole.headers.get("content-length"), await whole.text()]).toEqual([200, "10", "0123456789"]);
    expect(whole.headers.get("content-disposition")).toContain("attachment");
    expect(whole.headers.get("cache-control")).toContain("no-store");
    const etag = whole.headers.get("etag")!;
    expect(etag).toBeTruthy();
    const head = await publicRequest(path, { method: "HEAD" });
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, "10", ""]);
    const read = async (headers: Record<string, string>) => {
      const response = await publicRequest(path, { headers });
      return [response.status, response.headers.get("content-range"), response.ok ? await response.text() : null];
    };
    expect(await read({ range: "bytes=7-" })).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await read({ range: "bytes=-2" })).toEqual([206, "bytes 8-9/10", "89"]);
    expect(await read({ range: "bytes=2-3", "if-range": etag })).toEqual([206, "bytes 2-3/10", "23"]);
    // The file behind an earlier part has changed: the whole file is sent, never a part of another one.
    expect(await read({ range: "bytes=2-3", "if-range": '"another"' })).toEqual([200, null, "0123456789"]);
    expect((await read({ range: "bytes=20-30" }))[0]).toBe(416);
    // The ticket opens this one file for reading, and nothing else.
    for (const method of ["PUT", "POST", "DELETE"]) expect((await publicRequest(path, { method })).status).toBe(403);
  });
  test("a grant on a path ends at its folder for every operation, name, identity and version", async () => {
    const agent = await machine("Boundaries");
    for (const path of ["open", "open/inner", "open-other", "closed"]) await data(await agent.post("/directories", { path }));
    const texts = {
      "open/needle.txt": "open one",
      "open/inner/needle.txt": "open two",
      "open-other/needle.txt": "beside",
      "closed/needle.txt": "secret",
    };
    const entries = new Map<string, EntryResult>();
    for (const [path, content] of Object.entries(texts)) entries.set(path, await put(agent, path, content));
    const secret = entries.get("closed/needle.txt")!.entry;
    // A version of a file outside the grant, and an entry outside it in the trash.
    await put(agent, "closed/needle.txt", "secret 2", secret.revision!);
    const [version] = await data<{ id: string }[]>(await agent.get("/versions?path=closed/needle.txt"));
    expect(version).toBeDefined();
    await put(agent, "closed/gone.txt", "gone");
    const removed = await data<{ results: { ok: boolean; entry?: { id: string } }[] }>(
      await agent.post("/delete", { paths: ["closed/gone.txt"] }),
    );
    const trashed = removed.results[0]!.entry!.id;
    const secretRef = (await entryRef(agent.storage.baseId, secret))!;
    const secretFolder = (await entryRef(agent.storage.baseId, { path: "closed" }))!;
    const rootRef = (await entryRef(agent.storage.baseId, { path: "" }))!;
    const context = await capabilityContext(agent.credential.token);
    await service.revokeStorage(call(), agent.storage.id, agent.grant.id);
    const grant = await service.grantStorage(call(), agent.storage.id, { path: "open", principal: agent.principal, permission: "admin" });
    const names = async (response: Response) => (await data<{ items: { path: string }[] }>(response)).items.map((item) => item.path).sort();

    expect(await names(await agent.get("/entries?path=open"))).toEqual(["open/inner", "open/needle.txt"]);
    for (const path of ["", "closed", "open-other"]) await denied(await agent.get(`/entries?path=${path}`));
    const found = await agent.get("/search?q=needle&path=open");
    const text = await found.clone().text();
    expect(await names(found)).toEqual(["open/inner/needle.txt", "open/needle.txt"]);
    expect(text).not.toContain("closed");
    expect(text).not.toContain("open-other");
    for (const path of ["", "closed", "open-other"]) await denied(await agent.get(`/search?q=needle&path=${path}`));

    const outside = "closed/needle.txt";
    for (const [path, body] of [
      ["/download", { path: outside }],
      ["/archive", { paths: ["open", outside] }],
      ["/archive", { paths: ["closed"] }],
      ["/versions/download", { path: outside, id: version!.id }],
      ["/versions/restore", { path: outside, id: version!.id }],
      ["/versions/restore-as", { path: outside, id: version!.id, name: "copy.txt" }],
      // The version belongs to another file than the one the grant covers.
      ["/versions/download", { path: "open/needle.txt", id: version!.id }],
      ["/versions/restore", { path: "open/needle.txt", id: version!.id }],
      ["/versions/restore-as", { path: "open/needle.txt", id: version!.id, name: "copy.txt" }],
      ["/rename", { path: outside, name: "renamed.txt" }],
      ["/directories", { path: "closed/new" }],
      ["/directories", { path: "open-other/new" }],
      ["/editor", { path: outside }],
      ["/shares", { kind: "download", title: "Outside", paths: [outside], expiresIn: "1d" }],
      ["/shares", { kind: "inbox", title: "Outside", folder: "closed", expiresIn: "1d" }],
      [`/trash/${trashed}/restore`, {}],
      ["/uploads", { idempotencyKey: Bun.randomUUIDv7(), path: "closed/new.txt", size: 3, onConflict: "error" }],
    ] as const) {
      const response = await agent.post(path, body);
      expect({ path, body, refused: [403, 404].includes(response.status) ? true : response.status }).toEqual({ path, body, refused: true });
    }
    await denied(await agent.get(`/versions?path=${outside}`));
    await denied(await agent.get(`/preview?${new URLSearchParams({ path: outside, rev: "x", size: "large" })}`));
    for (const ref of [secretRef, secretFolder]) {
      await denied(await request(agent.credential.token, `/entries/${encodeURIComponent(ref)}`));
      await denied(await request(agent.credential.token, `/entries/${encodeURIComponent(ref)}/image?rev=x`));
    }
    // The file chooser and the search of other applications know the entry by its identity.
    for (const parent of [rootRef, secretFolder]) {
      const chosen = await Promise.resolve(fileQueries["provider.list"].run({ parent, limit: 50 }, context)).catch(() => null);
      expect(chosen?.ok ?? false).toBe(false);
    }
    const reading = await Promise.resolve(fileQueries["content.read"].run({ id: secretRef }, context)).catch(() => null);
    expect(reading?.ok ?? false).toBe(false);
    const looked = await filesCapabilities.queries["entry.search"].run(
      { query: "ignored", tags: [], limit: 5, refs: [{ type: "filesv2.entry", id: secretRef }] },
      context,
    );
    expect(looked.ok && looked.data.data).toEqual([]);

    const batch = async (path: string, body: unknown) =>
      (await data<{ results: { ok: boolean }[] }>(await agent.post(path, body))).results.map((result) => result.ok);
    expect(await batch("/copy", { paths: [outside, "open-other"], folder: "open", targetBaseId: agent.storage.baseId })).toEqual([
      false,
      false,
    ]);
    expect(await batch("/move", { paths: [outside, "open-other"], folder: "open" })).toEqual([false, false]);
    expect(await batch("/delete", { paths: [outside, "open-other"] })).toEqual([false, false]);
    await denied(await agent.post("/copy", { paths: ["open/needle.txt"], folder: "closed", targetBaseId: agent.storage.baseId }));
    await denied(await agent.post("/move", { paths: ["open/needle.txt"], folder: "closed" }));
    expect(await batch("/copy", { paths: ["open/inner"], folder: "open", targetBaseId: agent.storage.baseId })).toEqual([true]);
    expect(await batch("/delete", { paths: ["open/needle.txt"] })).toEqual([true]);
    const bin = await agent.get("/trash");
    const binText = await bin.clone().text();
    expect((await data<{ entries: { original: string }[] }>(bin)).entries.map((item) => item.original)).toEqual(["open/needle.txt"]);
    expect(binText).not.toContain("gone.txt");

    // Nothing outside the grant has changed.
    expect((await stored.list(`${agent.directory}/closed`)).items.map((item) => item.path)).toEqual([`${agent.directory}/${outside}`]);
    expect(await (await stored.contentRaw(`${agent.directory}/${outside}`)).text()).toBe("secret 2");
    expect((await stored.list(`${agent.directory}/open-other`)).items).toHaveLength(1);
    await service.revokeStorage(call(), agent.storage.id, grant.id);
  }, 60000);
  test("copies between machine storage and the storage of a person check both sides", async () => {
    const agent = await machine("Both sides");
    for (const path of ["shared", "private"]) await data(await agent.post("/directories", { path }));
    await put(agent, "shared/a.txt", "shared");
    await put(agent, "private/b.txt", "private");
    await withPersonalStorage(async (own) => {
      const person = call();
      const user = { type: "user" as const, userId: admin.user.id };
      await service.mkdir(person, { baseId: own, path: "mine" });
      const copy = async (from: string, path: string, to: string, folder: string) => {
        try {
          const { results } = await service.copy(person, { baseId: from, paths: [path], targetBaseId: to, folder });
          return results[0]!.ok ? "copied" : "refused";
        } catch (error) {
          expect(error).toMatchObject({ status: expect.any(Number) });
          return "refused";
        }
      };
      const base = agent.storage.baseId;
      expect(await copy(base, "shared/a.txt", own, "")).toBe("refused");
      const read = await service.grantStorage(call(), agent.storage.id, { path: "shared", principal: user, permission: "read" });
      expect(await copy(base, "shared/a.txt", own, "")).toBe("copied");
      expect(await copy(base, "private/b.txt", own, "")).toBe("refused");
      expect(await copy(own, "mine", base, "shared")).toBe("refused");
      const write = await service.grantStorage(call(), agent.storage.id, { path: "shared", principal: user, permission: "write" });
      expect(write.id).toBe(read.id);
      expect(await copy(own, "mine", base, "shared")).toBe("copied");
      expect(await copy(own, "mine", base, "private")).toBe("refused");
      expect(await copy(own, "mine", base, "")).toBe("refused");
      // The machine account has no way into the storage of the person, neither as a source nor as a target.
      await denied(await agent.post("/copy", { paths: ["shared/a.txt"], targetBaseId: own, folder: "" }));
      const taken = await data<EntriesResult>(
        await request(agent.credential.token, `/bases/${own}/copy`, "POST", { paths: ["mine"], targetBaseId: base, folder: "" }),
      );
      expect(taken.results).toEqual([expect.objectContaining({ ok: false })]);
      expect((await stored.list(agent.directory)).items.map((item) => item.path.split("/").at(-1)).sort()).toEqual(["private", "shared"]);
      await denied(await request(agent.credential.token, `/bases/${own}/entries`));
      // A copy stays what it was when the permission on its source ends.
      await service.revokeStorage(call(), agent.storage.id, write.id);
      expect(await copy(base, "shared/a.txt", own, "mine")).toBe("refused");
      expect((await service.entry(person, { baseId: own, path: "a.txt" })).entry.size).toBe(6);
    });
  }, 60000);
  test("two requests at once create one storage, and the next try finishes an interrupted one", async () => {
    const owner = async (name: string) => {
      const created = await serviceAccounts.createStandalone({ name, kind: "standalone", createdBy: admin.user.id });
      if (!created.ok) throw new Error(created.error.code);
      return created.data;
    };
    const create = (ownerId: string) => service.createMachineStorage(call(), { ownerId, area: "cloud" });
    const counted = async (ownerId: string) =>
      (await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM filesv2.bases WHERE identity_id=${ownerId}::uuid`)[0]!.count;
    const parallel = await owner("Parallel creation");
    // Creation runs one step at a time for each store: a second request may have to come again, and then finds the same storage.
    const created = await Promise.allSettled([create(parallel.id), create(parallel.id)]);
    const storage = await create(parallel.id);
    expect(created.some((result) => result.status === "fulfilled")).toBe(true);
    for (const result of created)
      if (result.status === "fulfilled") expect(result.value).toEqual(storage);
      else expect(result.reason).toMatchObject({ code: "operation_busy", status: 409 });
    expect(await counted(parallel.id)).toBe(1);
    expect(storage).toMatchObject({ backend: store, path: `${prefix}/users/machine-${parallel.id}`, state: "active" });

    const interrupted = await owner("Interrupted creation");
    const target = `${prefix}/users/machine-${interrupted.id}`;
    const mkdir = FilesRoot.prototype.mkdir;
    const refusal = spyOn(FilesRoot.prototype, "mkdir").mockImplementation(function (this: FilesRoot, ...args) {
      if (args[0] === target) throw new FilegateError(403, "forbidden", "The store refuses the storage.");
      return mkdir.apply(this, args);
    });
    try {
      await expect(create(interrupted.id)).rejects.toBeDefined();
    } finally {
      refusal.mockRestore();
    }
    const listed = async () => (await service.machineStorage(call())).items.find((item) => item.owner.id === interrupted.id);
    expect((await listed())?.state ?? "absent").not.toBe("active");
    const finished = await create(interrupted.id);
    expect(finished.state).toBe("active");
    expect(await counted(interrupted.id)).toBe(1);
    expect(await listed()).toEqual(finished);
    expect((await stored.stat(target)).directory).toBe(true);
  }, 60000);
  if (store === "filegate")
    test("existing machine storage stays on the file server beside a new one in object storage", async () => {
      const older = await machine("On the file server");
      await put(older, "old.txt", "old");
      for (const [key, value] of Object.entries(BUCKET)) await settings.set(key, value);
      try {
        await service.saveConfiguration(call(), { ...configuration, cloud: { ...configuration.cloud, newStorage: "s3" } });
        const newer = await machine("In object storage");
        await put(newer, "new.txt", "new");
        expect([older.storage.backend, newer.storage.backend]).toEqual(["filegate", "s3"]);
        expect(await service.createMachineStorage(call(), { ownerId: older.account.id, area: "cloud" })).toEqual(older.storage);
        const listed = (await service.machineStorage(call())).items;
        for (const agent of [older, newer]) expect(listed.find((item) => item.id === agent.storage.id)).toEqual(agent.storage);
        const read = async (agent: Machine, path: string) =>
          (await publicRequest(route((await data<DownloadLease>(await agent.post("/download", { path }))).url))).text();
        expect(await read(older, "old.txt")).toBe("old");
        expect(await read(newer, "new.txt")).toBe("new");
        // One account that may use both still copies only inside one store.
        await service.grantStorage(call(), newer.storage.id, { path: "", principal: older.principal, permission: "write" });
        const across = await older.post("/copy", { paths: ["old.txt"], targetBaseId: newer.storage.baseId, folder: "" });
        expect(await across.text()).toContain("different_storage");

        // Object storage does not notice that the address of the file server changes or goes away.
        const uploading = await data<{ id: string; url: string }>(
          await newer.post("/uploads", { idempotencyKey: Bun.randomUUIDv7(), path: "later.txt", size: 5, onConflict: "error" }),
        );
        await service.resetConfiguration(call());
        await service.saveConfiguration(call(), {
          ...configuration,
          url: "",
          token: "",
          cloud: { ...configuration.cloud, newStorage: "s3" },
        });
        expect((await publicRequest(`${route(uploading.url)}?segment=0`, { method: "PUT", body: "later" })).status).toBe(200);
        await data(await newer.post(`/uploads/${uploading.id}/commit`, {}));
        expect(await read(newer, "later.txt")).toBe("later");
        expect(await service.createMachineStorage(call(), { ownerId: newer.account.id, area: "cloud" })).toEqual(newer.storage);
        await denied(await older.get("/entries"));
      } finally {
        await service.saveConfiguration(call(), configuration);
        for (const key of Object.keys(BUCKET)) await settings.remove(key);
      }
      expect((await older.get("/entries")).status).toBe(200);
    }, 60000);
  else
    test("without a bucket the refusal names what is missing, and an unreachable one leaves nothing half made", async () => {
      const created = await serviceAccounts.createStandalone({ name: "No bucket yet", kind: "agent", createdBy: admin.user.id });
      if (!created.ok) throw new Error(created.error.code);
      const input = { ownerId: created.data.id, area: "cloud" as const };
      const listed = async () => (await service.machineStorage(call())).items.filter((item) => item.owner.id === created.data.id);
      const { errorMessage } = await import("../src/api/messages");
      try {
        await settings.remove("storage.bucket");
        await expect(service.createMachineStorage(call(), input)).rejects.toMatchObject({ code: "not_configured" });
        expect(errorMessage("not_configured", "en")).toContain("object storage");
        expect(await listed()).toEqual([]);
        await settings.set("storage.bucket", BUCKET["storage.bucket"]);
        await settings.set("storage.endpoint", "http://127.0.0.1:9");
        // Only the database knows the empty storage, so it is complete although the bucket does not answer.
        const storage = await service.createMachineStorage(call(), input);
        expect(await listed()).toEqual([storage]);
        expect(storage.state).toBe("active");
      } finally {
        for (const [key, value] of Object.entries(BUCKET)) await settings.set(key, value);
      }
      const agent = await machine("Bucket is back");
      await put(agent, "back.txt", "back");
    }, 60000);
}
