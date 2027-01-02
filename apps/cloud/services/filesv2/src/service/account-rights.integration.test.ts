import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { createCoreApiRouter } from "@k2b/cloud/api";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { CreatePersonServiceAccountResponseSchema } from "@k2b/cloud/contracts/person-service-accounts";
import { DEFAULT_LINUX_IDENTITY_CONFIGURATION } from "@k2b/cloud/contracts/posix";
import {
  type AuthContext,
  auth,
  createPermissionContext,
  type Principal,
  type RequestActor,
  type RequestAuthority,
} from "@k2b/cloud/server";
import { accounts, coreSettings, type ServiceAccount, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Filegate, FilegateError } from "@k2b/filegate";
import { Hono } from "hono";
import { prepareAgents } from "../../../../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { activityFilegate } from "../../test/activity-filegate";
import { testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { activityQueries } from "../activity-capabilities";
import api from "../api";
import { wopiApi } from "../api/wopi";
import type { OfficeEditorLaunch } from "../contracts";
import { bindings } from "../data/bases";
import { entryRef } from "../data/references";
import { fileActions } from "../file-capabilities";
import { capabilityCall } from "../files-call";
import { migrate } from "../migrate";
import { publicApi } from "../public";
import { filesService as service } from ".";
import { FilesError } from "./errors";
import { currentLinkActor, readTransferTicket } from "./machine-access";
import { s3ArchiveLease, s3ArchiveTransfer } from "./s3-archive";
import { S3_ROOT } from "./s3-root";
import { templateService } from "./templates";

useTestAppRegistry(["filesv2"]);

type Level = "none" | "read" | "write" | "admin";
type Person = { id: string; name: string; cookie: Record<string, string>; actor: Extract<RequestActor, { kind: "user" }> };
type Program = { account: ServiceAccount; headers: Record<string, string>; keyId: string };
type Storage = { id: string; baseId: string };
/** What one caller gets from the routes that stand for the others: the list, a folder, a file, a new folder and a new share. */
type Reach = { listed: boolean; entries: number; download: number; folder: number; share: number };

const must = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const NOTHING: Reach = { listed: false, entries: 403, download: 403, folder: 403, share: 403 };
const HIDDEN: Reach = { listed: false, entries: 404, download: 404, folder: 404, share: 404 };
const READ: Reach = { listed: true, entries: 200, download: 200, folder: 403, share: 403 };
const WRITE: Reach = { ...READ, folder: 200 };
const ADMIN: Reach = { ...WRITE, share: 200 };

const suite = suiteFor("database", "nats", "valkey");
suite("what each sort of account gets from Files", () => {
  // One person sends far more requests here than a person in a browser.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const prefix = `account-rights-${crypto.randomUUID()}`;
  const noMail = async (): Promise<never> => {
    throw new Error("Unexpected notification");
  };
  const core = createCoreApiRouter({
    notifications: { sendNewBrowserSignIn: noMail, sendMagicLink: noMail, sendIpaLoginHint: noMail, sendPasswordReset: noMail },
  }).api;
  const visitor = new Hono<AuthContext>().route("/share/filesv2", publicApi);
  let gateway: Awaited<ReturnType<typeof activityFilegate>> | undefined;
  let client: Filegate;
  let office: ReturnType<typeof Bun.serve> | undefined;
  let ada: Person;
  let anna: Person;
  let ben: Person;
  let groupId = "";
  let storage: Storage;
  let owner: Program;

  const call = () => testCall(ada.actor);
  const send = (headers: Record<string, string>, path: string, body?: unknown, language = "en") =>
    api.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        "accept-language": language,
        "x-real-ip": uniqueCallerAddress(),
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const read = async <T>(answer: Response | Promise<Response>): Promise<T> => {
    const response = await answer;
    if (response.status !== 200) throw new Error(`${response.status} ${await response.text()}`);
    return response.json() as Promise<T>;
  };
  const follow = (url: string, init: RequestInit = {}, query = "") =>
    visitor.request(new URL(url).pathname + query, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), "x-real-ip": uniqueCallerAddress() },
    });
  const person = async (name: string, admin = false): Promise<Person> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
      VALUES (${`${name.toLowerCase()}-${crypto.randomUUID()}`},'local','user',${name},${admin}) RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing person");
    return { id: user.id, name, cookie: { cookie: `session_token=${await createTestSession(user.id)}` }, actor: { kind: "user", user } };
  };
  /** An account that the person creates in the browser, with its key. */
  const madeBy = async (by: Person, access: "own" | "owner"): Promise<Program> => {
    const response = await core.request("/me/service-accounts", {
      method: "POST",
      headers: { ...by.cookie, "content-type": "application/json", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
      body: JSON.stringify({ access, name: `${by.name} ${access}`, key: {} }),
    });
    expect(response.status).toBe(201);
    const { account, key } = CreatePersonServiceAccountResponseSchema.parse(await response.json());
    return { account: (await serviceAccounts.get({ id: account.id }))!, headers: bearer(key!.token), keyId: key!.id };
  };
  const withKey = async (account: ServiceAccount, scopes: string[] | null = null): Promise<Program> => {
    const key = must(
      await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Test key", scopes })),
    );
    return { account, headers: bearer(key.token), keyId: key.credential.id };
  };
  /** An account of the organization, as Core stored it before, or without a kind, as after the last step of the change. */
  const organization = async (kind: "agent" | "standalone" | null) => {
    const { id } = must(await serviceAccounts.createStandalone({ name: `Program ${crypto.randomUUID()}`, kind: kind ?? "agent" }));
    const account = async () => (await serviceAccounts.get({ id }))!;
    const [all, reading] = [await withKey(await account()), await withKey(await account(), ["read"])];
    // The check that still wants a kind is gone in this database only.
    if (kind === null) await sql`UPDATE auth.service_accounts SET kind=NULL WHERE id=${id}::uuid`;
    return { ...all, account: await account(), reading };
  };
  const ofObject = (appId: string, type: string, id: string) =>
    serviceAccounts.createResourceBound({ name: `${type} account`, appId, resourceType: type, resourceId: id });
  const newStorage = async (ownerId: string): Promise<Storage> => service.createMachineStorage(call(), { ownerId, area: "cloud" });
  const programPrincipal = (id: string) => ({ type: "service_account" as const, serviceAccountId: id });
  const share = (at: Storage, principal: Principal, permission: Exclude<Level, "none">, path = "") =>
    service.grantStorage(call(), at.id, { path, principal, permission });
  const newUpload = (path: string, idempotencyKey: string = crypto.randomUUID(), size = 3) => ({
    path,
    size,
    idempotencyKey,
    onConflict: "error",
  });
  /** Sends a whole file the way a program does. */
  const put = async (headers: Record<string, string>, at: Storage, path: string, idempotencyKey?: string) => {
    const base = `/bases/${at.baseId}/uploads`;
    const upload = await read<{ id: string; url: string }>(send(headers, base, newUpload(path, idempotencyKey)));
    expect((await follow(upload.url, { method: "PUT", body: "abc" }, "?segment=0")).status).toBe(200);
    await read(send(headers, `${base}/${upload.id}/commit`, {}));
    return upload.id;
  };
  const stored = async (at: Storage, ownerId: string) => {
    const { items } = await client.root("cloud").list(`${prefix}/users/machine-${ownerId}`);
    expect(at.id).toBeTruthy();
    return items.map((item) => item.path.split("/").at(-1)!).sort();
  };

  const statusOf = async (run: () => Promise<unknown>) => {
    try {
      await run();
      return 200;
    } catch (error) {
      if (error instanceof FilesError || error instanceof FilegateError) return error.status;
      throw error;
    }
  };
  const reachOf = async (headers: Record<string, string>, baseId = storage.baseId): Promise<Reach> => {
    const listed = await send(headers, "/bases");
    const base = `/bases/${baseId}`;
    return {
      listed: listed.status === 200 && ((await listed.json()) as { items: { id: string }[] }).items.some((item) => item.id === baseId),
      entries: (await send(headers, `${base}/entries`)).status,
      download: (await send(headers, `${base}/download`, { path: "note.txt" })).status,
      folder: (await send(headers, `${base}/directories`, { path: `folder-${crypto.randomUUID()}` })).status,
      share: (await send(headers, `${base}/shares`, { kind: "download", title: "Note", paths: ["note.txt"], expiresIn: "1d" })).status,
    };
  };
  /** The same for an account that cannot sign in over HTTP here: Code has no key, and Core still wants a kind for a key. */
  const reachInside = async (
    serviceAccount: ServiceAccount,
    signIn: { scopes: string[]; unscoped?: true; credentialId?: string },
  ): Promise<Reach> => {
    const asProgram = testCall({
      kind: "service_account",
      serviceAccount,
      delegatedUser: null,
      ...signIn,
    });
    const at = { baseId: storage.baseId };
    return {
      listed: (await service.bases(asProgram)).items.some((item) => item.id === storage.baseId),
      entries: await statusOf(() => service.list(asProgram, { ...at, path: "" })),
      download: await statusOf(() => service.download(asProgram, { ...at, path: "note.txt" })),
      folder: await statusOf(() => service.mkdir(asProgram, { ...at, path: `folder-${crypto.randomUUID()}` })),
      share: await statusOf(() =>
        service.createShare(asProgram, { ...at, kind: "download", title: "Note", paths: ["note.txt"], expiresIn: "1d" }),
      ),
    };
  };
  /** The same measure at every level, each one granted and taken away again by the administrator. */
  const atEachLevel = async (principal: Principal, measure: () => Promise<Reach>, levels: Level[] = ["none", "read", "write", "admin"]) => {
    const found: Partial<Record<Level, Reach>> = {};
    for (const level of levels) {
      const grant = level === "none" ? null : await share(storage, principal, level);
      found[level] = await measure();
      if (grant) await service.revokeStorage(call(), storage.id, grant.id);
    }
    return found;
  };
  /** An entry as only somebody with the database could write it. */
  const forcedEntry = async (accountId: string, table: "storage" | "template", templateId?: string) => {
    const [row] = await sql.begin(async (tx) => {
      // The triggers of Core refuse such an entry. Files must not rely on that.
      await tx`SET LOCAL session_replication_role = replica`;
      const entry = await tx<{ id: string }[]>`INSERT INTO auth.access(service_account_id,permission)
        VALUES (${accountId}::uuid,${table === "storage" ? "admin" : "read"}) RETURNING id`;
      if (table === "storage")
        await tx`INSERT INTO filesv2.storage_access(base_id,path,access_id) VALUES (${storage.id}::uuid,'',${entry[0]!.id}::uuid)`;
      else await tx`INSERT INTO filesv2.template_access(template_id,access_id) VALUES (${templateId!}::uuid,${entry[0]!.id}::uuid)`;
      return entry;
    });
    return row!.id;
  };
  const template = async (principal: Principal) => {
    const created = await templateService.upload(call(), {
      name: `Template ${crypto.randomUUID()}`,
      description: "",
      filename: "letter.md",
      content: Buffer.from("Letter").toString("base64"),
    });
    await templateService.grant(call(), created.id, principal);
    return created.id;
  };
  const identity = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => c.json(auth.getAuthority(c)));
  const capabilityContext = async (headers: Record<string, string>, idempotencyKey: string): Promise<CapabilityExecutionContext> => {
    const authority = await read<RequestAuthority>(identity.request("/", { headers }));
    return {
      authority,
      actor: authority.actor,
      accessSubject: authority.accessSubject,
      user: null,
      locale: "en",
      origin: "http",
      requestId: "account-rights",
      signal: new AbortController().signal,
      idempotencyKey,
    };
  };

  beforeAll(async () => {
    await assertPrivateDatabase();
    await migrate();
    await sql`ALTER TABLE auth.service_accounts DROP CONSTRAINT IF EXISTS service_accounts_facts_check`.simple();
    await sql`ALTER TABLE auth.service_accounts ALTER COLUMN kind DROP NOT NULL`.simple();
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    setSystemTime(clock!.now);
    await coreSettings.set("app.url", "http://account-rights.test");
    gateway = await activityFilegate();
    client = new Filegate({ baseUrl: gateway.url, token: gateway.token, transferBaseUrl: gateway.url });
    await client.root("cloud").mkdir(prefix, { ownership: { dirMode: "0700" } });
    office = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          `<wopi-discovery><net-zone name="external-http"><app name="writer"><action ext="odt" name="edit" urlsrc="https://office.example.test/browser/editor?"/><action ext="odt" name="view" urlsrc="https://office.example.test/browser/editor?"/></app></net-zone></wopi-discovery>`,
        ),
    });
    [ada, anna, ben] = [await person("Ada", true), await person("Anna"), await person("Ben")];
    const area = { root: "cloud", prefix, homes: "users", groups: "groups", archive: "archive", autoCreate: false };
    await service.saveConfiguration(call(), {
      url: gateway.url,
      token: gateway.token,
      activityRetentionDays: 365,
      cloud: { ...area, enabled: true, autoArchive: true },
      freeipa: { ...area, enabled: false, root: "freeipa" },
      collabora: { url: "https://office.example.test", internalUrl: office.url.origin, wopiOrigin: "", documentFormat: "odf" },
    });
    // The folders of people and groups need Linux numbers.
    await coreSettings.set(
      "linux.identity_config",
      JSON.stringify({ ...DEFAULT_LINUX_IDENTITY_CONFIGURATION, enabled: true, rangeStart: 200000, rangeEnd: 300000 }),
    );
    groupId = crypto.randomUUID();
    const personalGroup = crypto.randomUUID();
    await sql`INSERT INTO auth.groups(id,cn,name,provider,gid_number) VALUES
      (${groupId}::uuid,'team-account-rights','team-account-rights','local',210001),
      (${personalGroup}::uuid,${anna.actor.user.uid},${anna.actor.user.uid},'local',210002)`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES (${anna.id}::uuid,${groupId}::uuid)`;
    await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
      VALUES (${anna.id}::uuid,'local',210002,210002,${personalGroup}::uuid,'/home/anna','/bin/bash')`;
    await service.provision(call(), { area: "cloud", kind: "users", identityId: anna.id });
    await service.provision(call(), { area: "cloud", kind: "groups", identityId: groupId });

    owner = await organization("agent");
    storage = await newStorage(owner.account.id);
    const setup = await share(storage, programPrincipal(owner.account.id), "admin");
    await put(owner.headers, storage, "note.txt");
    await service.revokeStorage(call(), storage.id, setup.id);
  }, 120_000);
  afterAll(async () => {
    await client
      ?.root("cloud")
      .remove(prefix, true)
      .catch(() => undefined);
    setSystemTime();
    office?.stop(true);
    await gateway?.stop();
  });

  test("a person, a program with all their rights, and one that only reads get what the person gets", async () => {
    const all = await madeBy(anna, "owner");
    const personal = must(await serviceAccounts.createUserDelegated({ name: "Reading", delegatedUserId: anna.id }));
    const reading = await withKey(personal, ["read"]);
    const forAnna = { type: "user" as const, userId: anna.id };
    const expected = { none: HIDDEN, read: READ, write: WRITE, admin: ADMIN };
    expect(await atEachLevel(forAnna, () => reachOf(anna.cookie))).toEqual(expected);
    expect(await atEachLevel(forAnna, () => reachOf(all.headers))).toEqual(expected);
    // The lower of the access and the sign-in counts.
    const limited = { ...READ, folder: 403, share: 403 };
    expect(await atEachLevel(forAnna, () => reachOf(reading.headers))).toEqual({
      none: { ...HIDDEN, folder: 403, share: 403 },
      read: limited,
      write: limited,
      admin: limited,
    });
    // Administering Cloud gives nobody the files of a storage.
    expect(await reachOf(ada.cookie)).toEqual(HIDDEN);
  }, 60_000);

  for (const kind of ["agent", "standalone", null] as const)
    test(`an account of the organization with the old kind ${kind} keeps every level, and its key without a limit too`, async () => {
      const program = await organization(kind);
      const principal = programPrincipal(program.account.id);
      expect(program.account.kind).toBe(kind);
      const all = () =>
        kind ? reachOf(program.headers) : reachInside(program.account, { scopes: [], unscoped: true, credentialId: program.keyId });
      const reading = () =>
        kind ? reachOf(program.reading.headers) : reachInside(program.account, { scopes: ["read"], credentialId: program.reading.keyId });
      expect(await atEachLevel(principal, all)).toEqual({
        none: HIDDEN,
        read: READ,
        write: WRITE,
        admin: ADMIN,
      });
      expect((await atEachLevel(principal, reading, ["admin"])).admin).toEqual(READ);
      // It can also own a storage, and the page of the administrator shows no kind.
      const own = await newStorage(program.account.id);
      expect(await service.machineStorageById(call(), own.id)).toEqual({
        id: own.id,
        owner: { id: program.account.id, name: program.account.name },
      });
      // The version before still reads this column.
      const [row] = await sql<{ owner_kind: string }[]>`SELECT owner_kind FROM filesv2.machine_storage WHERE base_id=${own.id}::uuid`;
      expect(["agent", "standalone"]).toContain(row!.owner_kind);
      if (kind === null) return;
      const mine = await template(principal);
      expect((await send(program.headers, `/templates/${mine}`)).status).toBe(200);
      expect((await send((await organization(kind)).headers, `/templates/${mine}`)).status).toBe(403);
    }, 60_000);

  test("Code keeps what was shared with it, and never manages", async () => {
    const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
    const code = (await serviceAccounts.get({ id }))!;
    expect(
      await atEachLevel(programPrincipal(id), () => reachInside(code, { scopes: ["read", "write"] }), ["none", "read", "write"]),
    ).toEqual({
      none: HIDDEN,
      read: READ,
      write: WRITE,
    });
    await expect(share(storage, programPrincipal(id), "admin")).rejects.toMatchObject({ code: "grant_refused", status: 400 });
    await expect(newStorage(id)).rejects.toMatchObject({ status: 403 });
  }, 60_000);

  test("a shared agent gets what was shared with its account, also a template, and never manages or owns a storage", async () => {
    const agents = prepareAgents();
    try {
      for (const { accountId } of [await agents.addTeam(), await agents.addPrivateChats()]) {
        const agent = (await serviceAccounts.get({ id: accountId }))!;
        const principal = programPrincipal(accountId);
        expect(await atEachLevel(principal, () => reachInside(agent, { scopes: ["read", "write"] }), ["none", "read", "write"])).toEqual({
          none: HIDDEN,
          read: READ,
          write: WRITE,
        });
        await expect(share(storage, principal, "admin")).rejects.toMatchObject({ code: "grant_refused", status: 400 });
        await expect(newStorage(accountId)).rejects.toMatchObject({ status: 403 });

        const inside = testCall({ kind: "service_account", serviceAccount: agent, delegatedUser: null, scopes: ["read", "write"] });
        const open = (id: string) =>
          statusOf(() =>
            templateService.get({ ...inside, permissions: createPermissionContext(inside.actor.authority, { app: "filesv2" }) }, id),
          );
        const [mine, everyones] = [await template(principal), await template({ type: "authenticated" })];
        expect([await open(mine), await open(everyones)]).toEqual([200, 403]);
        expect((await templateService.list(inside, { q: "" })).items.map(({ id }) => id)).toEqual([mine]);
      }
    } finally {
      await agents.cleanUp();
    }
  }, 60_000);

  test("an account with rights of its own gets nothing, whoever owns it and whatever is stored for it", async () => {
    const home = `cloud:users:${anna.id}`;
    const group = `cloud:groups:${groupId}`;
    const all = await madeBy(anna, "owner");
    for (const baseId of [home, group]) {
      expect((await reachOf(anna.cookie, baseId)).entries, baseId).toBe(200);
      expect((await reachOf(all.headers, baseId)).entries, baseId).toBe(200);
    }
    // Its person manages the storage and the template through an entry of their own.
    const managed = await share(storage, { type: "user", userId: anna.id }, "admin");
    const annas = await template({ type: "user", userId: anna.id });
    const everyones = await template({ type: "authenticated" });
    for (const by of [anna, ada]) {
      const own = await madeBy(by, "own");
      expect(own.account.kind).toBeNull();
      const principal = programPrincipal(own.account.id);
      const refused = { code: "account_owner_does_not_manage", status: 403 };
      await expect(share(storage, principal, "read")).rejects.toMatchObject(refused);
      await expect(templateService.grant(call(), annas, principal)).rejects.toMatchObject(refused);
      await expect(newStorage(own.account.id)).rejects.toMatchObject({ status: 403 });
      for (const [language, words] of [
        ["en", "belongs to a person who does not manage this through a share"],
        ["de", "gehört einer Person"],
      ] as const) {
        const path = `/admin/machine-storage/${storage.id}/grants`;
        const answer = await send(ada.cookie, path, { principal, path: "", permission: "read" }, language);
        expect({ status: answer.status, text: await answer.text() }).toMatchObject({ status: 403, text: expect.stringContaining(words) });
      }
      const entries = [await forcedEntry(own.account.id, "storage"), await forcedEntry(own.account.id, "template", annas)];
      for (const baseId of [storage.baseId, home, group]) expect(await reachOf(own.headers, baseId), baseId).toEqual(NOTHING);
      for (const path of ["/bases", "/recent", "/favorites", "/shares", `/templates/${annas}`, `/templates/${everyones}`])
        expect((await send(own.headers, path)).status, path).toBe(403);
      await expect(currentLinkActor(own.account, null, { scopes: [] })).rejects.toMatchObject({ code: "key_ended", status: 403 });
      for (const id of entries) await sql`DELETE FROM auth.access WHERE id=${id}::uuid`;
    }
    await service.revokeStorage(call(), storage.id, managed.id);
  }, 60_000);

  test("the account of an object and the account with which an app signs in get nothing, not even what everybody signed in gets", async () => {
    const everyones = await template({ type: "authenticated" });
    expect((await send(anna.cookie, `/templates/${everyones}`)).status).toBe(200);
    for (const [appId, type, id] of [
      ["contacts", "book", crypto.randomUUID()],
      ["contacts", "cloud.app", "contacts"],
      ["filesv2", "cloud.app", "filesv2"],
    ] as const) {
      const program = await withKey(must(await ofObject(appId, type, id)), ["read", "write"]);
      const principal = programPrincipal(program.account.id);
      await expect(share(storage, principal, "read")).rejects.toMatchObject({ code: "account_not_shareable", status: 403 });
      const entry = await forcedEntry(program.account.id, "storage");
      expect(await reachOf(program.headers), `${appId} ${type}`).toEqual(NOTHING);
      for (const path of ["/recent", "/favorites", "/shares", `/templates/${everyones}`])
        expect((await send(program.headers, path)).status, `${appId} ${type} ${path}`).toBe(403);
      await sql`DELETE FROM auth.access WHERE id=${entry}::uuid`;
    }
  }, 60_000);

  test("favorites, recent files and templates are the same in the browser and in a program with all rights", async () => {
    const program = await madeBy(anna, "owner");
    const others = await madeBy(ben, "owner");
    const grant = await share(storage, { type: "user", userId: anna.id }, "write");
    const base = `/bases/${storage.baseId}`;
    const paths = async (headers: Record<string, string>, list: "/favorites" | "/recent") => {
      const marked = await read<unknown>(send(headers, list));
      return JSON.stringify(marked).match(/"path":"[^"]*"/g) ?? [];
    };
    for (const [marks, sees, path] of [
      [anna.cookie, program.headers, "note.txt"],
      [program.headers, anna.cookie, "by-program"],
    ] as const) {
      if (path !== "note.txt") await read(send(marks, `${base}/directories`, { path }));
      await read(send(marks, `${base}/favorite`, { path, favorite: true }));
      for (const headers of [marks, sees]) expect(await paths(headers, "/favorites")).toContain(`"path":"${path}"`);
    }
    expect(await paths(others.headers, "/favorites")).toEqual([]);

    await sql`DELETE FROM filesv2.recent WHERE user_id=${anna.id}::uuid`;
    await read(send(program.headers, `${base}/download`, { path: "note.txt" }));
    const [recent] = await waitForRecent();
    expect(recent).toMatchObject({ path: "note.txt" });
    expect(await paths(anna.cookie, "/recent")).toEqual(await paths(program.headers, "/recent"));

    const letter = await template({ type: "user", userId: anna.id });
    for (const headers of [anna.cookie, program.headers]) expect((await send(headers, `/templates/${letter}`)).status).toBe(200);
    expect((await send(others.headers, `/templates/${letter}`)).status).toBe(403);
    await service.revokeStorage(call(), storage.id, grant.id);

    async function waitForRecent() {
      const deadline = AbortSignal.timeout(5000);
      for (;;) {
        const rows = await sql<{ path: string }[]>`SELECT path FROM filesv2.recent WHERE user_id=${anna.id}::uuid`;
        if (rows.length) return rows;
        deadline.throwIfAborted();
        await Bun.sleep(10);
      }
    }
  }, 60_000);

  test("an upload that both sign-ins of a person send with the same request makes one file, in either order and at once", async () => {
    const program = await madeBy(anna, "owner");
    const second = await madeBy(anna, "owner");
    const bens = await madeBy(ben, "owner");
    const own = await newStorage((await organization("agent")).account.id);
    const ownerId = (await service.machineStorageById(call(), own.id)).owner.id;
    for (const userId of [anna.id, ben.id]) await share(own, { type: "user", userId }, "write");
    const uploads = `/bases/${own.baseId}/uploads`;
    const signIns = [anna.cookie, program.headers] as const;

    for (const [index, [first, again]] of ([signIns, [...signIns].reverse()] as const).entries()) {
      const key = crypto.randomUUID();
      const id = await put(first!, own, `order-${index}.txt`, key);
      expect((await read<{ id: string }>(send(again!, uploads, newUpload(`order-${index}.txt`, key)))).id).toBe(id);
      for (const other of [newUpload(`order-${index}.txt`, key, 4), newUpload(`other-${index}.txt`, key)]) {
        const changed = await send(again!, uploads, other);
        expect({ status: changed.status, code: ((await changed.json()) as { code: string }).code }).toEqual({
          status: 409,
          code: "upload_changed",
        });
      }
    }
    const key = crypto.randomUUID();
    const together = await Promise.all(
      signIns.map((headers) => read<{ id: string }>(send(headers, uploads, newUpload("at-once.txt", key)))),
    );
    expect(new Set(together.map((upload) => upload.id)).size).toBe(1);

    // The same through a capability, where Files makes the key out of the request.
    const target = { type: "filesv2.entry", id: await entryRef(own.baseId, { path: "" }) };
    const begin = async (headers: Record<string, string>, request: string, path: string, size = 3) =>
      must(
        await fileActions["content.create"].run(
          { path, size, mediaType: "text/plain", onConflict: "error" },
          { ...(await capabilityContext(headers, request)), target },
        ),
      );
    const create = async (...input: Parameters<typeof begin>) => (await begin(...input)).data.uploadId;
    for (const [index, [first, again]] of ([signIns, [...signIns].reverse(), [program.headers, second.headers]] as const).entries()) {
      const request = `job-${index}-${crypto.randomUUID()}`;
      const id = await create(first!, request, `capability-${index}.txt`);
      expect(await create(again!, request, `capability-${index}.txt`)).toBe(id);
      const changed = { code: "upload_changed", status: 409 };
      await expect(create(again!, request, `capability-${index}.txt`, 4)).rejects.toMatchObject(changed);
      await expect(create(again!, request, `other-${index}.txt`)).rejects.toMatchObject(changed);
      expect(await create(bens.headers, request, `of-ben-${index}.txt`)).not.toBe(id);
    }
    const atOnce = `job-${crypto.randomUUID()}`;
    expect(new Set(await Promise.all(signIns.map((headers) => create(headers, atOnce, "capability-at-once.txt")))).size).toBe(1);

    // A repeated request gets the first result. Nothing compares the content, neither within one sign-in nor across two.
    for (const [index, [first, again]] of ([[program.headers, program.headers], signIns, [...signIns].reverse()] as const).entries()) {
      const request = `job-${crypto.randomUUID()}`;
      const path = `content-${index}.txt`;
      const write = async (headers: Record<string, string>, bytes: string) => {
        const { stream } = await begin(headers, request, path);
        return fileActions["content.create"].stream.write(stream, new Blob([bytes]).stream(), await capabilityContext(headers, request));
      };
      const receipt = await write(first!, "abc");
      expect(await write(again!, "xyz")).toEqual(receipt);
      const { url } = await read<{ url: string }>(send(anna.cookie, `/bases/${own.baseId}/download`, { path }));
      expect(await (await follow(url)).text()).toBe("abc");
    }

    // The same key over HTTP and through a capability makes two uploads.
    const both = crypto.randomUUID();
    const { id: overHttp } = await read<{ id: string }>(send(anna.cookie, uploads, newUpload("both.txt", both)));
    expect(await create(program.headers, both, "both.txt")).not.toBe(overHttp);

    // A program began this upload before the update, under a key of its own.
    const before = `job-${crypto.randomUUID()}`;
    const hex = createHash("sha256")
      .update(JSON.stringify(["filesv2.content.create", `service_account:${program.account.id}`, target, before]))
      .digest("hex");
    const former = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    await read(send(program.headers, uploads, newUpload("before.txt", former)));
    for (const headers of [program.headers, anna.cookie, second.headers]) expect(await create(headers, before, "before.txt")).toBe(former);
    expect(await create(bens.headers, before, "of-ben-before.txt")).not.toBe(former);

    expect((await stored(own, ownerId)).filter((name) => name.startsWith("order-"))).toEqual(["order-0.txt", "order-1.txt"]);
  }, 90_000);

  /** Every link that a program can hold, made with this key and used once while the key works. */
  const linksOf = async (program: Program, at: Storage, name: string) => {
    const base = `/bases/${at.baseId}`;
    const request = crypto.randomUUID();
    const upload = await read<{ id: string; url: string }>(send(program.headers, `${base}/uploads`, newUpload(`${name}.txt`, request)));
    const part = () => follow(upload.url, { method: "PUT", body: "abc" }, "?segment=0");
    const download = await read<{ url: string }>(send(program.headers, `${base}/download`, { path: "report.odt" }));
    const archive = await read<{ url: string; manifest: string }>(send(program.headers, `${base}/archive`, { paths: ["report.odt"] }));
    const editor = await read<OfficeEditorLaunch>(send(program.headers, `${base}/editor`, { path: "report.odt" }));
    const document = new URL(new URL(editor.action).searchParams.get("WOPISrc")!).pathname.split("/").at(-1)!;
    const opened = (suffix = "") => `/files/${document}${suffix}?access_token=${encodeURIComponent(editor.token)}`;
    return {
      upload,
      request,
      follow: {
        "upload part": part,
        "upload state": () => follow(upload.url, {}, "?segments=1"),
        download: () => follow(download.url),
        archive: () => follow(archive.url, { method: "POST", body: new URLSearchParams({ manifest: archive.manifest }) }),
        "document facts": () => Promise.resolve(wopiApi.request(opened())),
        "document content": () => Promise.resolve(wopiApi.request(opened("/contents"))),
        "document save": () =>
          Promise.resolve(wopiApi.request(opened("/contents"), { method: "POST", headers: { "content-length": "3" }, body: "new" })),
      },
    };
  };
  const works = async (links: Awaited<ReturnType<typeof linksOf>>, names?: string[]) => {
    for (const [name, open] of Object.entries(links.follow)) {
      if (names && !names.includes(name)) continue;
      const response = await open();
      expect(response.status, name).toBe(200);
      await response.arrayBuffer();
    }
  };
  /** The holder learns that the key ended, and nothing about the account or the storage. */
  const ended = async (links: Awaited<ReturnType<typeof linksOf>>, secrets: string[]) => {
    for (const [name, open] of Object.entries(links.follow)) {
      const response = await open();
      const text = await response.text();
      expect({ name, status: response.status, code: (JSON.parse(text) as { code: string }).code }).toEqual({
        name,
        status: 403,
        code: "key_ended",
      });
      for (const secret of secrets) expect(text, name).not.toContain(secret);
    }
  };

  const locked = (id: string) => sql`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`;
  const endings: Record<
    string,
    {
      ends: (program: Program, at: Storage) => Promise<unknown>;
      again?: (program: Program, at: Storage) => Promise<unknown>;
      only?: "person";
    }
  > = {
    "the key was removed": {
      ends: async ({ keyId }) => must(await serviceAccountCredentials.revoke({ credentialId: keyId, actor: ada.actor.user })),
    },
    "the key ended": {
      ends: ({ keyId }) => sql`UPDATE auth.service_account_credentials SET expires_at='2000-01-01T00:00:00Z' WHERE id=${keyId}::uuid`,
    },
    "the account was disabled": {
      ends: ({ account }) => sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account.id}::uuid`,
      again: ({ account }) => sql`UPDATE auth.service_accounts SET status='active' WHERE id=${account.id}::uuid`,
    },
    "the account lost the storage": {
      ends: (_, at) => revokeAll(at),
      again: (program, at) => shareAgain(program, at),
    },
    "the person was locked": {
      only: "person",
      ends: ({ account }) => locked((account.owner as { userId: string }).userId),
      again: ({ account }) => sql`UPDATE auth.users SET status='active' WHERE id=${(account.owner as { userId: string }).userId}::uuid`,
    },
    "the person's account expired": {
      only: "person",
      ends: ({ account }) =>
        sql`UPDATE auth.users SET account_expires='2000-01-01T00:00:00Z' WHERE id=${(account.owner as { userId: string }).userId}::uuid`,
      again: ({ account }) =>
        sql`UPDATE auth.users SET account_expires=NULL WHERE id=${(account.owner as { userId: string }).userId}::uuid`,
    },
  };
  const revokeAll = async (at: Storage) => {
    for (const grant of (await service.storageGrants(call(), at.id)).items) await service.revokeStorage(call(), at.id, grant.id);
  };
  const shareAgain = ({ account }: Program, at: Storage) =>
    share(at, account.access === "owner" ? { type: "user", userId: anna.id } : programPrincipal(account.id), "admin");

  for (const sort of ["person", "organization"] as const)
    test(`links of a program of the ${sort} say that the key ended, and the work goes on with a key that works`, async () => {
      const make = () => (sort === "person" ? madeBy(anna, "owner") : organization("agent"));
      const holder = await make();
      const at = await newStorage(sort === "person" ? (await organization("agent")).account.id : holder.account.id);
      const ownerId = (await service.machineStorageById(call(), at.id)).owner.id;
      await shareAgain(holder, at);
      await put(holder.headers, at, "report.odt");
      for (const [index, [name, { ends, again, only }]] of Object.entries(endings).entries()) {
        if (only && only !== sort) continue;
        const program = sort === "person" ? await madeBy(anna, "owner") : await withKey(holder.account);
        const links = await linksOf(program, at, `file-${index}`);
        await works(links);
        await ends(program, at);
        await ended(links, [program.account.id, program.account.name, at.id, ownerId, at.baseId]);
        const german = await visitor.request(new URL(links.upload.url).pathname, {
          headers: { "accept-language": "de", "x-real-ip": uniqueCallerAddress() },
        });
        expect(await german.text(), name).toContain("Schlüssel dahinter funktioniert hier nicht mehr");
        await again?.(program, at);

        // The same request with a key that works finds the half-finished upload, and one file appears.
        const next = sort === "person" ? await madeBy(anna, "owner") : await withKey(holder.account);
        const uploads = `/bases/${at.baseId}/uploads`;
        const resumed = await read<{ id: string; url: string }>(send(next.headers, uploads, newUpload(`file-${index}.txt`, links.request)));
        expect(resumed.id, name).toBe(links.upload.id);
        expect((await follow(resumed.url, { method: "PUT", body: "abc" }, "?segment=0")).status).toBe(200);
        await read(send(next.headers, `${uploads}/${resumed.id}/commit`, {}));
        expect((await stored(at, ownerId)).filter((file) => file.startsWith(`file-${index}`))).toEqual([`file-${index}.txt`]);
        await works(await linksOf(next, at, `next-${index}`));
      }
    }, 120_000);

  test("a key that ends in the middle of an upload into the folder of a person gets no new link, and a new key goes on", async () => {
    const uploads = `/bases/cloud:users:${anna.id}/uploads`;
    const home = async () =>
      (await read<{ items: { path: string }[] }>(send(anna.cookie, `/bases/cloud:users:${anna.id}/entries`))).items.map(
        (item) => item.path,
      );
    for (const [name, end] of Object.entries({ removed: endings["the key was removed"]!, expired: endings["the key ended"]! })) {
      const program = await madeBy(anna, "owner");
      const request = newUpload(`home-${name}.txt`);
      const upload = await read<{ id: string; url: string }>(send(program.headers, uploads, request));
      // The link can be renewed while the key works.
      await read(send(program.headers, `${uploads}/${upload.id}/lease`, {}));
      await end.ends(program, storage);
      // The same request again, a renewed link and the end of the upload: the ended key is refused each time.
      for (const [path, body] of [
        [uploads, request],
        [`${uploads}/${upload.id}/lease`, {}],
        [`${uploads}/${upload.id}/commit`, {}],
      ] as const) {
        const answer = await send(program.headers, path, body);
        // The platform refuses the ended key before Files sees the request, so what it says is not up to Files.
        expect(answer.status).toBe(401);
        expect(await answer.text()).not.toMatch(/"url"|https?:/);
      }
      // The limit: the link from before still takes the bytes until it expires. They become no file.
      expect((await fetch(`${upload.url}?segment=0`, { method: "PUT", body: "abc" })).status).toBe(200);
      expect(await home()).not.toContain(request.path);
      const next = await madeBy(anna, "owner");
      expect((await read<{ id: string }>(send(next.headers, uploads, request))).id).toBe(upload.id);
      await read(send(next.headers, `${uploads}/${upload.id}/commit`, {}));
      expect((await home()).filter((path) => path.startsWith(`home-${name}`))).toEqual([request.path]);
    }
  }, 60_000);

  test("an account that changed its owner loses its links", async () => {
    const program = await organization("agent");
    const at = await newStorage(program.account.id);
    await shareAgain(program, at);
    await put(program.headers, at, "report.odt");
    // Core lets an account change its owner only after its entries of access are gone. The links must not rely on that.
    const change = (kind: string | null, personId: string | null, access: "own" | "owner") =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await tx`UPDATE auth.service_accounts SET kind=${kind}, owned_by_user_id=${personId}::uuid, account_access=${access},
          delegated_user_id=${access === "owner" ? personId : null}::uuid WHERE id=${program.account.id}::uuid`;
      });
    for (const [kind, access] of [
      [null, "own"],
      ["user_delegated", "owner"],
    ] as const) {
      const links = await linksOf(program, at, `owner-${crypto.randomUUID()}`);
      await works(links, ["download", "document facts"]);
      await change(kind, anna.id, access);
      await ended(links, [program.account.id, program.account.name, at.id]);
      await change("agent", null, "own");
    }
  }, 60_000);

  test("the visitor of a public link learns nothing about the account that made it", async () => {
    const program = await organization("agent");
    const at = await newStorage(program.account.id);
    await shareAgain(program, at);
    await put(program.headers, at, "report.odt");
    const made = await read<{ url: string; createdByServiceAccount?: true }>(
      send(program.headers, `/bases/${at.baseId}/shares`, { kind: "download", title: "Report", paths: ["report.odt"], expiresIn: "1d" }),
    );
    expect(made.createdByServiceAccount).toBe(true);
    const token = new URL(made.url).pathname.split("/").at(-1)!;
    const lease = await service.publicShareDownload(token, "report.odt");
    expect((await follow(lease.url)).status).toBe(200);
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${program.account.id}::uuid`;
    const refused = await follow(lease.url);
    expect({ status: refused.status, body: await refused.json() }).toMatchObject({ status: 403, body: { code: "forbidden" } });
    await expect(service.publicShareDownload(token, "report.odt")).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(readTransferTicket("x".repeat(43))).rejects.toMatchObject({ code: "transfer_expired", status: 410 });
  }, 60_000);

  test("an archive from object storage checks the key of the program again", async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO filesv2.bases(area,kind,identity_id,identity_name,root,path)
      VALUES ('cloud','groups',${crypto.randomUUID()}::uuid,'objects',${S3_ROOT},'groups/objects') RETURNING id`;
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory) VALUES
      (${S3_ROOT},'groups','',true),(${S3_ROOT},'groups/objects','groups',true),(${S3_ROOT},'groups/objects/Empty','groups/objects',true)`;
    const binding = (await bindings.byId(row!.id))!;
    const program = await madeBy(anna, "owner");
    const { actor } = capabilityCall(await capabilityContext(program.headers, "archive"));
    const issue = (shareId?: string) => s3ArchiveLease("https://cloud.example.test", actor, binding, ["Empty"], shareId);
    const open = async (lease: Awaited<ReturnType<typeof issue>>) => {
      let asked = 0;
      const request = new Request(lease.url, { method: "POST", body: new URLSearchParams({ manifest: lease.manifest }) });
      const answer = s3ArchiveTransfer(
        request,
        (id) => accounts.users.get({ id }),
        async () => {
          asked++;
        },
      );
      const response = await answer;
      await response.arrayBuffer();
      return asked;
    };
    const [lease, visited] = [await issue(), await issue(crypto.randomUUID())];
    expect(await open(await issue())).toBe(1);
    await locked(anna.id);
    await expect(open(lease)).rejects.toMatchObject({ code: "key_ended", status: 403 });
    await sql`UPDATE auth.users SET status='active' WHERE id=${anna.id}::uuid`;
    expect(await open(lease)).toBe(1);
    must(await serviceAccountCredentials.revoke({ credentialId: program.keyId, actor: ada.actor.user }));
    await expect(open(lease)).rejects.toMatchObject({ code: "key_ended", status: 403 });
    await expect(open(visited)).rejects.toMatchObject({ code: "forbidden", status: 403 });
  }, 60_000);

  test("the history of files stays closed to every program in a capability", async () => {
    const program = await capabilityContext((await madeBy(anna, "owner")).headers, "history");
    for (const [name, query] of Object.entries(activityQueries))
      expect(await query.run({} as never, program as never), name).toMatchObject({ ok: false, error: { status: 403 } });
  });
});
