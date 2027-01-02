import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { type ProcessSync, redis, sql, startProcessSync } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { type AccessSubject, type AuthContext, auth, type RequestActor, type RequestAuthority, requireInvocation } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { accounts, coreSettings, mandates, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { invocationAuthorityFromMandate, resolveInvocationAuthority } from "@k2b/cloud/services/identity";
import { invocationAuthorityFromRequest } from "@k2b/cloud/services/identity/invocation-authority";
import { issueInvocationToken } from "@k2b/cloud/services/identity/issue-invocation";
import { Filegate } from "@k2b/filegate";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { useTestAppRegistry } from "../../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { activityFilegate } from "../../test/activity-filegate";
import { testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import api from "../api";
import { filesCapabilities } from "../capabilities";
import { app } from "../config";
import type { DownloadLease, EntriesResult, EntryResult, OfficeEditorLaunch, TagPage } from "../contracts";
import { entryRef } from "../data/references";
import { uploads } from "../data/uploads";
import { fileActions, fileQueries } from "../file-capabilities";
import { migrate } from "../migrate";
import { publicApi } from "../public";
import { entryRefId } from "../resource-ref";
import { filesService as service } from ".";
import { verifyEditorToken } from "./collabora";
import { FilesRoot } from "./filegate-facade";
import { currentLinkActor } from "./machine-access";
import { S3_ROOT } from "./s3-root";
import { templateService } from "./templates";

useTestAppRegistry(["filesv2"]);

const suite = suiteFor("database", "nats", "valkey");
suite("Files machine storage through actual API tokens", () => {
  let runtime: ProcessSync | undefined;
  let gateway: Awaited<ReturnType<typeof activityFilegate>> | undefined;
  let admin: Extract<RequestActor, { kind: "user" }>;
  let client: Filegate;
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
  /** An account of the person for the keys of one test, because it ends with the last of its keys. */
  async function personalAccount() {
    if (admin.kind !== "user") throw new Error("Missing person");
    const account = await serviceAccounts.createUserDelegated({ name: "Personal Files fixture", delegatedUserId: admin.user.id });
    if (!account.ok) throw new Error("Delegated fixture account failed");
    return account.data.id;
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
    if (!reservation?.filegate_session_id) throw new Error("Missing Filegate session receipt");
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
      await expect(client.root("cloud").stat(`${directory}/revoked-publication.txt`)).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      release.resolve();
      await committing;
      inspection.mockRestore();
    }
  }
  beforeAll(async () => {
    await assertPrivateDatabase();
    // Use real Core schemas and public services; no stand-in authentication or grant resolver.
    for (const name of ["auth", "rail-preferences", "rail-shortcuts", "settings", "audit", "logging"]) {
      const path = `../../../core/src/migrate/core/${name}.ts`;
      const module = await import(path);
      await module.migrate();
    }
    const { migrate: migrateOAuth } = await import("../../../oauth/src/migrate");
    await migrateOAuth();
    await migrate();
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    const pair = await generateKeyPair("RS256", { extractable: true });
    oauthPrivateKey = pair.privateKey;
    oauthPublicKey = await exportJWK(pair.publicKey);
    const adminId = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${adminId}::uuid,'files-machine-admin','local','user',true,'Fixture administrator')`;
    const user = await accounts.users.get({ id: adminId });
    if (!user) throw new Error("Missing administrator");
    admin = { kind: "user", user };
    await coreSettings.set("app.url", "http://files-machine.test");
    runtime = await startProcessSync({ application: "filesv2" });
    gateway = await activityFilegate();
    client = new Filegate({ baseUrl: gateway.url, token: gateway.token, transferBaseUrl: gateway.url });
    await client.root("cloud").mkdir(prefix, { ownership: { dirMode: "0700" } });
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
    await service.saveConfiguration(call(), {
      url: gateway.url,
      token: gateway.token,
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
    });
  }, 60000);
  afterAll(async () => {
    if (client)
      await client
        .root("cloud")
        .remove(prefix, true)
        .catch(() => undefined);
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
      const german = (await service.storageGrants({ ...call(), locale: "de" }, storage.id)).items;
      expect(german.find((row) => row.serviceAccountKind === "code")).toMatchObject({
        displayName: "Code von Snapshot title",
        serviceAccountDescription: "Dienstkonto eines Objekts",
      });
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
  test("a folder and a template refuse the account with which an app signs in, and say so", async () => {
    const owner = await serviceAccounts.createStandalone({ name: "Refusal fixture", kind: "agent", createdBy: admin.user.id });
    if (!owner.ok) throw new Error(owner.error.code);
    const signIn = await serviceAccounts.createResourceBound({
      name: "Greenhouse",
      appId: "greenhouse",
      resourceType: "cloud.app",
      resourceId: "greenhouse",
    });
    if (!signIn.ok) throw new Error(signIn.error.code);
    const storage = await service.createMachineStorage(call(), { ownerId: owner.data.id, area: "cloud" });
    const template = await templateService.upload(call(), {
      name: "Refused share",
      description: "",
      filename: "refused.md",
      content: Buffer.from("Refused").toString("base64"),
    });
    try {
      const principal = { type: "service_account" as const, serviceAccountId: signIn.data.id };
      const refused = { code: "account_not_shareable", status: 403 };
      await expect(service.grantStorage(call(), storage.id, { path: "", principal, permission: "read" })).rejects.toMatchObject(refused);
      await expect(templateService.grant(call(), template.id, principal)).rejects.toMatchObject(refused);
    } finally {
      await sql`DELETE FROM filesv2.templates WHERE id=${template.id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${signIn.data.id}::uuid,${owner.data.id}::uuid)`;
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
    await read(1);
    const meter = await meterSql();
    try {
      const one = await meter.during(() => read(1));
      const twenty = await meter.during(() => read(20));
      expect([one.length, twenty.length]).toEqual([7, 7]);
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
      const one = await acrossMeter.during(() => read(1, across));
      const twenty = await acrossMeter.during(() => read(20, across));
      expect([one.length, twenty.length]).toEqual([7, 7]);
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
    const { wopiApi } = await import("../api/wopi");
    await import("../../test/solid-ssr-preload");
    const { stubRailSnapshot } = await import("../../../../../../tests/fixtures/rail-snapshot");
    const layoutSettings = await import("@k2b/cloud/server/middleware/settings");
    const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
    const stops = [
      stubRailSnapshot(),
      spyOn(layoutSettings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
      spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
    ];
    const { default: frontend } = await import("../frontend");
    const pages = new Hono<AuthContext & { Variables: { runtime: import("@k2b/cloud/contracts").CloudRuntime } }>()
      .use(async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      })
      .route("/", frontend);
    const personalAccountId = await personalAccount();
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
    const { DEFAULT_LINUX_IDENTITY_CONFIGURATION } = await import("@k2b/cloud/contracts/posix");
    const previousLinux = await coreSettings.get("linux.identity_config");
    const groupId = crypto.randomUUID();
    try {
      await coreSettings.set(
        "linux.identity_config",
        JSON.stringify({ ...DEFAULT_LINUX_IDENTITY_CONFIGURATION, enabled: true, rangeStart: 200000, rangeEnd: 300000 }),
      );
      await sql`INSERT INTO auth.groups(id,cn,name,provider,gid_number) VALUES (${groupId}::uuid,'editor-scope-personal','editor-scope-personal','local',210001)`;
      await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell) VALUES (${admin.user.id}::uuid,'local',210001,210001,${groupId}::uuid,'/home/files-machine-admin','/bin/bash')`;
      await service.provision(call(), { area: "cloud", kind: "users", identityId: admin.user.id });
      for (const baseId of [`cloud:users:${admin.user.id}`, shared.baseId]) {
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
        const { filePreviewSource } = await import("./previews");
        await setupPreviews(sql);
        const rootPath = baseId === shared.baseId ? `${prefix}/users/machine-${owner.data.id}` : `${prefix}/users/files-machine-admin`;
        const node = await client.root("cloud").stat(`${rootPath}/${path}`);
        const source = filePreviewSource(document.base, path, node);
        const cache = createPreviewsStore(sql, "filesv2");
        await cache.put(source, "failed", {}, "EXTRACTION_FAILED");
        const processIdentity = await import("../../../../../../scripts/fixtures/platform");
        processIdentity.bindProcessApplicationId("filesv2");
        try {
          expect((await request(issued.data.token, `/bases/${baseId}/preview/retry`, "POST", { path })).status).toBe(200);
          expect(await cache.find(source)).toBeNull();
        } finally {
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
    } finally {
      for (const stop of stops) stop.mockRestore();
      await coreSettings.set("linux.identity_config", previousLinux ?? JSON.stringify(DEFAULT_LINUX_IDENTITY_CONFIGURATION));
      await sql`DELETE FROM auth.user_posix WHERE user_id=${admin.user.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id=${groupId}::uuid`;
      await service.revokeStorage(call(), shared.id, grant.id);
      await serviceAccountCredentials.revoke({ credentialId: issued.data.credential.id, actor: admin.user });
      await serviceAccountCredentials.revoke({ credentialId: controlKey.data.credential.id, actor: admin.user });
      await sql`DELETE FROM oauth.clients WHERE client_id=${clientId}`;
    }
  }, 60000);

  test("a stored link never works for the account of an object or an app, also with a key without scopes", async () => {
    for (const [resourceType, resourceId] of [
      ["book", crypto.randomUUID()],
      ["cloud.app", "contacts"],
    ] as const) {
      const created = await serviceAccounts.createResourceBound({ name: "Contacts key", appId: "contacts", resourceType, resourceId });
      if (!created.ok) throw new Error(created.error.message);
      const serviceAccount = created.data;
      const stored = { kind: "service_account" as const, serviceAccount, delegatedUser: null, scopes: [] };
      await expect(currentLinkActor(stored)).rejects.toMatchObject({ status: 403 });
    }
  });
  test("links and editor sessions of an agent's key without scopes work, and an empty list still allows nothing", async () => {
    const created = await serviceAccountCredentials.createServiceAccountWithKey({
      owner: { type: "organization", actor: admin.user },
      name: "Files new key",
    });
    if (!created.ok) throw new Error(created.error.code);
    const { token: key, credential } = created.data;
    expect(credential.scopes).toBeNull();
    const id = credential.serviceAccountId;
    const storage = await service.createMachineStorage(call(), { ownerId: id, area: "cloud" });
    const principal = { type: "service_account" as const, serviceAccountId: id };
    await service.grantStorage(call(), storage.id, { path: "", principal, permission: "admin" });
    const base = `/bases/${storage.baseId}`;
    const linkPath = (url: string) => new URL(url).pathname.replace("/share/filesv2", "");
    const opened = await data<{ id: string; url: string }>(
      await request(key, `${base}/uploads`, "POST", {
        idempotencyKey: Bun.randomUUIDv7(),
        path: "report.odt",
        size: 3,
        onConflict: "error",
      }),
    );
    expect((await publicRequest(`${linkPath(opened.url)}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
    await data(await request(key, `${base}/uploads/${opened.id}/commit`, "POST", {}));
    const download = await data<{ url: string }>(await request(key, `${base}/download`, "POST", { path: "report.odt" }));
    const bytes = await publicRequest(linkPath(download.url));
    expect({ status: bytes.status, body: await bytes.text() }).toEqual({ status: 200, body: "abc" });
    const editor = await data<OfficeEditorLaunch>(await request(key, `${base}/editor`, "POST", { path: "report.odt" }));
    const editorRef = new URL(new URL(editor.action).searchParams.get("WOPISrc")!).pathname.split("/").at(-1)!;
    expect((await service.editorFileInfo(editor.token, editorRef)).UserCanWrite).toBe(true);

    // The same link and session with a key from before that has an empty list.
    await sql`UPDATE auth.service_account_credentials SET scopes = '{}' WHERE id = ${credential.id}::uuid`;
    await denied(await publicRequest(linkPath(download.url)));
    await expect(service.editorFileInfo(editor.token, editorRef)).rejects.toMatchObject({ status: 403 });
  }, 60_000);
  test("a download link under a mandate for an account of a person opens while the account, the person and the mandate are current", async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
      VALUES('files-mandate-person','local','user','Fixture person') RETURNING id`;
    const person = await accounts.users.get({ id: row!.id });
    if (!person) throw new Error("Missing person");
    const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    // A storage of another account that is shared with the person, and with an account of the organization.
    const organization = valueOf(
      await serviceAccountCredentials.createServiceAccountWithKey({
        owner: { type: "organization", actor: admin.user },
        name: "Files mandate storage",
      }),
    );
    const organizationId = organization.credential.serviceAccountId;
    const storage = await service.createMachineStorage(call(), { ownerId: organizationId, area: "cloud" });
    await service.grantStorage(call(), storage.id, {
      path: "",
      principal: { type: "service_account", serviceAccountId: organizationId },
      permission: "write",
    });
    await service.grantStorage(call(), storage.id, { path: "", principal: { type: "user", userId: person.id }, permission: "read" });
    const base = `/bases/${storage.baseId}`;
    const upload = await data<{ id: string; url: string }>(
      await request(organization.token, `${base}/uploads`, "POST", {
        idempotencyKey: Bun.randomUUIDv7(),
        path: "report.txt",
        size: 3,
        onConflict: "error",
      }),
    );
    const linkPath = (url: string) => new URL(url).pathname.replace("/share/filesv2", "");
    expect((await publicRequest(`${linkPath(upload.url)}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
    await data(await request(organization.token, `${base}/uploads/${upload.id}/commit`, "POST", {}));
    const id = await entryRef(storage.baseId, { path: "report.txt" });

    const operation = "capability.query:content.download";
    const create = async (
      subject: { type: "user" | "service_account"; id: string },
      authority: Parameters<typeof mandates.create>[0]["authority"] = { kind: "interactive", userId: person.id },
    ) =>
      valueOf(
        await mandates.create({
          subject,
          ownerAppId: "filesv2",
          workloadType: "fixture.job",
          workloadId: crypto.randomUUID(),
          policy: { version: 1, apps: ["filesv2"], operations: [operation], actions: "deny" },
          authority,
        }),
      );
    const contextOf = (actor: RequestActor, accessSubject: AccessSubject): CapabilityExecutionContext => ({
      actor,
      accessSubject,
      user: null,
      locale: "en",
      origin: "http",
      requestId: "mandate-link-fixture",
      signal: new AbortController().signal,
      idempotencyKey: Bun.randomUUIDv7(),
    });
    /** The caller that Core and the receiving application make of a mandate. */
    const mandateContext = async (mandateId: string) => {
      const issued = valueOf(
        await mandates.validateIssueAuthority({ mandateId, ownerAppId: "filesv2", targetAppId: "filesv2", operation }),
      );
      const authority = await resolveInvocationAuthority({
        ...invocationAuthorityFromMandate(issued),
        act: { sub: "app:filesv2" },
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1000) + 30,
      });
      if (!authority) throw new Error("The mandate is not current");
      return contextOf(authority.actor, authority.accessSubject);
    };
    const link = async (context: CapabilityExecutionContext) => {
      const result = await fileQueries["content.download"].run({ id }, context);
      if (!result.ok) throw new Error("No download link");
      return linkPath(result.data.data.url);
    };
    const open = async (path: string) => {
      const response = await publicRequest(path);
      const body = await response.text();
      return response.status === 200 ? body : response.status;
    };

    const account = valueOf(await serviceAccounts.createUserDelegated({ name: "Night work", delegatedUserId: person.id })).id;
    const keyAccount = valueOf(await serviceAccounts.createUserDelegated({ name: "Person key", delegatedUserId: person.id })).id;
    const key = valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId: keyAccount, name: "Person key", scopes: null }));
    const mandate = await create({ type: "service_account", id: account });
    const underMandate = await mandateContext(mandate.id);
    expect(await open(await link(await mandateContext((await create({ type: "user", id: person.id })).id)))).toBe("abc");
    expect(await open(await link(await capabilityContext(key.token)))).toBe("abc");
    expect(await open(await link(underMandate))).toBe("abc");

    // An empty list of scopes without such a mandate still allows nothing: of a key, of an OAuth sign-in, and of another account.
    const { actor } = underMandate;
    if (actor.kind !== "service_account") throw new Error("Missing account");
    const { unscoped, delegation, ...empty } = actor;
    expect(unscoped).toBe(true);
    const keyLink = await link(await capabilityContext(key.token));
    await sql`UPDATE auth.service_account_credentials SET scopes='{}' WHERE id=${key.credential.id}::uuid`;
    expect(await open(keyLink)).toBe(403);
    for (const limited of [
      { ...empty, credentialId: key.credential.id },
      { ...empty, oauthClientId: "fixture-client" },
      { ...empty, delegation },
    ])
      await expect(link(contextOf(limited, underMandate.accessSubject))).rejects.toMatchObject({ status: 403 });
    const other = await create({ type: "service_account", id: organizationId }, { kind: "admin", userId: admin.user.id });
    await expect(link(await mandateContext(other.id))).rejects.toMatchObject({ status: 403 });

    // Each of the three stops a link that exists, and a link from before a lock stays closed after the unlock.
    const paused = await link(underMandate);
    valueOf(
      await mandates.pause({
        mandateId: mandate.id,
        expectedRevision: mandate.revision,
        authority: { kind: "interactive", userId: person.id },
      }),
    );
    expect(await open(paused)).toBe(403);
    const second = await create({ type: "service_account", id: account });
    const disabled = await link(await mandateContext(second.id));
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account}::uuid`;
    expect(await open(disabled)).toBe(403);
    await sql`UPDATE auth.service_accounts SET status='active' WHERE id=${account}::uuid`;
    const locked = await link(await mandateContext((await create({ type: "service_account", id: account })).id));
    await sql`UPDATE auth.users SET status='locked' WHERE id=${person.id}::uuid`;
    expect(await open(locked)).toBe(403);
    await sql`UPDATE auth.users SET status='active' WHERE id=${person.id}::uuid`;
    expect(await open(locked)).toBe(403);
    expect(await open(await link(await mandateContext((await create({ type: "service_account", id: account })).id)))).toBe("abc");
  }, 60_000);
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
      const beforeCopy = await client.root("cloud").list(directory);
      const deniedCopy = await data<EntriesResult>(await request(writeToken.token, `${base}/copy`, "POST", copyInput));
      expect(deniedCopy.results).toEqual([{ path: "note.txt", ok: false, error: "forbidden" }]);
      expect(deniedCopy.entries).toEqual([]);
      expect((await client.root("cloud").list(directory)).items.map((item) => item.path).sort()).toEqual(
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
      expect(await (await client.root("cloud").contentRaw(`${directory}/${sibling}`)).text()).toBe("abc");
      await client.root("cloud").remove(`${directory}/${sibling}`);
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
      await expect(service.editorFileInfo(editorToken, editorRef, "machine-editor-fixture")).rejects.toMatchObject({
        code: "key_ended",
        status: 403,
      });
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
      expect(fileShare.createdByServiceAccount).toBe(true);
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
      const personalAccountId = await personalAccount();
      const personalKey = await serviceAccountCredentials.createApiToken({
        serviceAccountId: personalAccountId,
        name: `Personal ${kind} fixture`,
        scopes: null,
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
      expect(retained?.owner).toEqual({ id: account.id, name: account.name });
      expect(
        (await service.listShares(call(), { admin: true })).items.find((item) => item.id === liveShare.id)?.createdByServiceAccount,
      ).toBe(true);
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
      const [readOnly, writeOnly] = await Promise.all([sign("read"), sign("write")]);
      const restricted = [readOnly, writeOnly];
      const storageInput = { ownerId: owner.id, area: "cloud" };
      const grantsInput = { principal: { type: "user", userId: admin.user.id }, path: "", permission: "admin" };
      await data(await request(readOnly, "/admin/machine-storage"));
      expect((await request(writeOnly, "/admin/machine-storage")).status).toBe(403);
      for (const bearer of restricted) {
        expect((await request(bearer, "/admin/machine-storage", "POST", storageInput)).status).toBe(403);
      }
      const [absent] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM filesv2.machine_storage WHERE owner_id=${owner.id}::uuid`;
      expect(absent!.count).toBe(0);
      await expect(client.root("cloud").stat(`${prefix}/users/machine-${owner.id}`)).rejects.toMatchObject({ status: 404 });
      const storage = await data<{ id: string; baseId: string }>(
        await request(administrative, "/admin/machine-storage", "POST", storageInput),
      );
      expect((await client.root("cloud").stat(`${prefix}/users/machine-${owner.id}`)).directory).toBe(true);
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
          serviceAccountId: await personalAccount(),
          name: "Personal share cleanup",
          scopes: null,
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
      const emptyLink = await data<{ url: string }>(await request(bearer, `${base}/download`, "POST", { path: "oauth.odt" }));
      const emptyToken = new URL(emptyLink.url).pathname.split("/").at(-1)!;
      await sql`UPDATE filesv2.transfer_tickets SET scopes='{}' WHERE digest=${new Bun.CryptoHasher("sha256").update(emptyToken).digest("hex")}`;
      expect((await publicRequest(`/transfer/${emptyToken}`)).status).toBe(403);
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
});
