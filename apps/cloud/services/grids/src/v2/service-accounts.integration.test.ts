import { afterAll, beforeAll, describe, expect } from "bun:test";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import type { RequestAuthority } from "@k2b/cloud/server";
import { type ServiceAccount, serviceAccounts } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { prepareAgents } from "../../../../../../scripts/fixtures/agents";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { compileCapabilities, invokeCompiledCapability } from "../../../../../../scripts/fixtures/code-platform";
import { asCore, bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { gridsLiveChannels } from "../api/live-channels";
import { gridsCapabilities } from "../capabilities";
import { GridsBase } from "../engine/base";
import { frozenClock } from "../engine/engine.test-fixture";
import { applySchema } from "../engine/schema-change";
import { activeTableIdentity } from "../engine/table-lifetimes";
import { testUuid } from "../integration-test-utils";
import { startGridsTestSync } from "../sync-test-utils";
import {
  type BaseCaller,
  grantBaseAccess,
  listBaseAccess,
  lookupManagedV2Bases,
  managedV2Bases,
  revokeBaseAccess,
  updateBaseAccess,
} from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import {
  createBase,
  deleteBase,
  getBase,
  getTrashedBase,
  listBases,
  listTrashedBases,
  openBase,
  purgeBase,
  restoreTrashedBase,
} from "./bases";
import { cancelDestruction, createDestruction } from "./destruction-jobs";
import { v2FileActions } from "./file-capabilities";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { gridsLiveKey } from "./live";
import { people } from "./people";
import { listRecords } from "./record-list";
import { createRecord, getRecord, listTrashedRecords, recordHistory } from "./records";
import { createHold, releaseHold } from "./retention";
import { installRetentionGuards } from "./retention-guard";
import { searchBases } from "./search";
import { deleteSaved, listSaved, runSql, SAVED_MAX, saveSql } from "./sql";
import { cancelTransfer, createTransfer, finishTransferUpload, listTransfers, uploadTransferChunk } from "./transfers";
import { createView, listViews } from "./views";

const accountTest = testFor("s3", "database", "valkey", "rsql", "nats");
type Refusal = { status: number };
type Answer<T> = { ok: true; data: T } | { ok: false; error: Refusal & { message: string } };
const must = <T>(result: Answer<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
/** A refusal is its HTTP status. */
const status = (result: { ok: true } | { ok: false; error: Refusal }): number => (result.ok ? 200 : result.error.status);
const userOf = (name: string): User => ({
  id: testUuid(),
  uid: `accounts-${name}`,
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: name,
  sn: "Test",
  displayName: `${name} Test`,
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});
type Level = "none" | "read" | "write" | "admin";
type SignIn = { scopes: string[]; unscoped?: true };
const EVERYTHING: SignIn = { scopes: [], unscoped: true };

const browserOf = (user: User): BaseCaller =>
  testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } });
const programOf = (account: ServiceAccount, person: User | null, signIn: SignIn = EVERYTHING, credentialId = testUuid()): BaseCaller => {
  const owner = account.access === "owner" ? person : null;
  return testCaller({
    actor: { kind: "service_account", serviceAccount: account, delegatedUser: owner, ...signIn, credentialId },
    accessSubject: owner
      ? { type: "user", userId: owner.id, delegatedByServiceAccountId: account.id }
      : { type: "service_account", serviceAccountId: account.id },
  });
};

describe("Service accounts in Grids", () => {
  const anna = userOf("Anna");
  const ben = userOf("Ben");
  const manager = testIdentity({ actor: { kind: "user", user: anna }, accessSubject: { type: "user", userId: anna.id } });
  const bases: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let stopSync: (() => Promise<void>) | undefined;
  /** A base that nobody but Anna reaches. */
  let shut = "";
  // the query check's program lies in the package's assets, whatever directory the runner starts in
  const previousAppDir = process.env.APP_DIR;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.nats || !testInfra.valkey) return;
    process.env.APP_DIR = resolve(import.meta.dir, "../..");
    database = await useMigratedDatabase("grids_service_accounts");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    await configureTestObjects();
    stopSync = await startGridsTestSync();
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${user.id}::uuid,${user.uid},'local','user',${user.displayName})`;
    installRetentionGuards();
    if (testInfra.s3) shut = (await fixture("Shut")).id;
  }, 120_000);
  afterAll(async () => {
    if (!database) return;
    for (const id of bases) await deleteBase(id, manager).catch(() => undefined);
    await stopSync?.();
    await clearTestObjects(bases);
    clearProcessApplicationId();
    if (previousAppDir === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = previousAppDir;
    await database.drop();
  }, 120_000);

  /** One table with a record, a draft in the trash and a file field. */
  const fixture = async (name: string) => {
    const { id } = must(await createBase({ name }, manager));
    bases.push(id);
    const opened = must(await openBase(id, manager, "admin"));
    const engine = new GridsBase(opened.store, opened.schema, frozenClock());
    const actor = { id: `account:${anna.id}` };
    await applySchema(
      engine,
      actor,
      {
        version: 2,
        tables: [
          {
            name: "entry",
            label: "Entries",
            fields: [
              { name: "body", type: "text" },
              { name: "scan", type: "file" },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: 1, backupName: "accounts" },
    );
    const record = await engine.insert(actor, "entry", { body: "Kept" });
    const gone = await engine.insert(actor, "entry", { body: "Draft" });
    await engine.delete(actor, "entry", gone);
    const trash = (await engine.getTrashed("entry", gone))!;
    const item = {
      table: "entry",
      tableId: await activeTableIdentity(engine.store, "entry"),
      recordId: String(gone),
      revision: Number(trash.record.revision),
      deletionId: trash.deletion.deletionId,
    };
    return { id, engine, record: String(record), removal: () => ({ id: testUuid(), generation: 0, items: [item] }) };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const grant = async (baseId: string, principal: Parameters<typeof grantBaseAccess>[0]["principal"], level: Level) =>
    level === "none" ? null : must(await grantBaseAccess({ baseId, principal, permission: level, caller: manager }));
  const contextOf = (caller: BaseCaller, baseId: string, idempotencyKey = testUuid()): CapabilityExecutionContext => ({
    ...caller,
    authority: "authority" in caller ? caller.authority : (undefined as unknown as RequestAuthority),
    user: caller.actor.kind === "user" ? caller.actor.user : null,
    locale: "en",
    requestId: testUuid(),
    idempotencyKey,
    origin: "app",
    signal: new AbortController().signal,
    target: { type: "grids.base", id: baseId },
  });
  const upload = v2FileActions["file.upload"];
  const scan = upload.input.parse({ table: "entry", field: "scan", file: { name: "scan.pdf", mediaType: "application/pdf", size: 3 } });

  /** What one caller gets for each thing somebody can do in Grids. Every line is a request of its own. */
  const answers = async (open: Fixture, caller: () => BaseCaller) => {
    const names = (rows: { id: string }[]) => [
      ...(rows.some((row) => row.id === open.id) ? ["open"] : []),
      ...(rows.some((row) => row.id === shut) ? ["shut"] : []),
    ];
    const listed = await listBases(caller());
    const found = await searchBases(caller(), { query: "", tags: [], limit: 50 });
    const rows = await listRecords(open.id, "entry", { limit: 20, offset: 0 }, caller());
    const made = await createRecord(open.id, "entry", { body: rows.ok ? "Copy" : "New" }, caller());
    const exported = await createTransfer({ kind: "export", key: testUuid(), baseId: open.id }, caller());
    const transfers = await listTransfers(caller());
    if (exported.ok) must(await cancelTransfer(exported.data.id, caller()));
    const imported = await createTransfer(
      { kind: "import", key: testUuid(), name: "Import", fileName: "base.sqlite", bytes: 512 },
      caller(),
    );
    const part = imported.ok ? status(await uploadTransferChunk(imported.data.id, 0, new Uint8Array(512), caller())) : null;
    if (imported.ok) must(await cancelTransfer(imported.data.id, caller()));
    const prepared = await upload.run(scan, contextOf(caller(), open.id));
    const removal = open.removal();
    const removed = await createDestruction(open.id, removal, caller());
    if (removed.ok) must(await cancelDestruction(open.id, removal.id, caller()));
    const live = {
      list: listed.ok ? names(listed.data) : status(listed),
      search: names(found.map(({ ref }) => ref)),
      managed: names(await managedV2Bases([open.id, shut], caller())),
      managedByName: names(await lookupManagedV2Bases(open.id, caller())),
      base: status(await getBase(open.id, caller())),
      records: status(rows),
      record: status(await getRecord(open.id, "entry", open.record, caller())),
      views: status(await listViews(open.id, "entry", caller())),
      saveView: status(await createView(open.id, "entry", { name: "Mine", kind: "table", config: {} }, caller())),
      query: status(await runSql(open.id, "SELECT body FROM entry", caller())),
      saveQuery: status(await saveSql(open.id, { name: "Mine", sql: "SELECT 1" }, caller())),
      queries: status(await listSaved(open.id, caller())),
      create: status(made),
      copyFromShut: status(await listRecords(shut, "entry", { limit: 20, offset: 0 }, caller())),
      copyIntoShut: status(await createRecord(shut, "entry", { body: "Copy" }, caller())),
      export: status(exported),
      transfers: transfers.ok ? exported.ok && transfers.data.some(({ id }) => id === exported.data.id) : status(transfers),
      import: status(imported),
      importPart: part,
      upload: status(prepared),
      trashedRecords: status(await listTrashedRecords(open.id, "entry", {}, caller())),
      remove: status(removed),
      createBase: await createBase({ name: "Made" }, caller()).then((created) => {
        if (created.ok) bases.push(created.data.id);
        return status(created);
      }),
    };
    must(await deleteBase(open.id, manager));
    const { deletion } = must(await getTrashedBase(open.id, manager));
    const trashed = await getTrashedBase(open.id, caller());
    const trash = await listTrashedBases(caller(), { limit: 100 });
    const inTrash = {
      trashedBase: trashed.ok ? trashed.data.permission : status(trashed),
      trash: trash.ok ? names(trash.data.entries.map(({ base }) => base)) : status(trash),
      restore: status(await restoreTrashedBase(open.id, { deletionId: deletion.deletionId }, caller())),
    };
    // Whoever may restore has done it, so the base goes to the trash once more.
    if (inTrash.restore === 200) must(await deleteBase(open.id, manager));
    const again = must(await getTrashedBase(open.id, manager)).deletion.deletionId;
    return { ...live, ...inTrash, purge: status(await purgeBase(open.id, { deletionId: again }, caller())) };
  };

  type Answers = Awaited<ReturnType<typeof answers>>;
  /** What a person and a program with all their rights got before service accounts could be shared with, and still get. */
  const stranger: Answers = {
    list: [],
    search: [],
    managed: [],
    managedByName: [],
    base: 404,
    records: 404,
    record: 404,
    views: 404,
    saveView: 404,
    query: 404,
    saveQuery: 404,
    queries: 404,
    create: 404,
    copyFromShut: 404,
    copyIntoShut: 404,
    export: 404,
    transfers: false,
    import: 200,
    importPart: 200,
    upload: 404,
    trashedRecords: 404,
    remove: 404,
    createBase: 200,
    trashedBase: 404,
    trash: [],
    restore: 404,
    purge: 404,
  };
  const reader: Answers = {
    ...stranger,
    list: ["open"],
    search: ["open"],
    base: 200,
    records: 200,
    record: 200,
    views: 200,
    saveView: 403,
    query: 200,
    saveQuery: 200,
    queries: 200,
    create: 403,
    export: 200,
    transfers: true,
    upload: 403,
    trashedRecords: 200,
    remove: 403,
    trashedBase: "read",
    trash: ["open"],
    restore: 403,
    purge: 403,
  };
  const writer: Answers = { ...reader, saveView: 200, create: 200, upload: 200, trashedBase: "write" };
  const manages: Answers = {
    ...writer,
    managed: ["open"],
    managedByName: ["open"],
    remove: 200,
    trashedBase: "admin",
    restore: 200,
    purge: 200,
  };
  const asPerson: Record<Level, Answers> = { none: stranger, read: reader, write: writer, admin: manages };

  for (const by of ["the browser", "a program with all their rights"])
    accountTest(
      `a person gets with ${by} what they always got`,
      async () => {
        const program = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Script", delegatedUserId: ben.id })));
        for (const level of ["none", "read", "write", "admin"] as const) {
          const open = await fixture(`Open ${level}`);
          await grant(open.id, { type: "user", userId: ben.id }, level);
          const seen = await answers(open, () => (by === "the browser" ? browserOf(ben) : programOf(program, ben)));
          expect({ level, ...seen }).toEqual({ level, ...asPerson[level] });
        }
      },
      240_000,
    );

  const newAccount = async (made: Promise<Answer<ServiceAccount>>) => must(await made);
  let names = 0;
  /** Every sort of account that has rights of its own. `open` is the base that the test shares with it. */
  const sorts = {
    own: () => newAccount(asCore(() => serviceAccounts.createOwnOfPerson({ name: "Own", userId: anna.id }))),
    base: (open: Fixture) =>
      newAccount(serviceAccounts.createResourceBound({ name: "Scale", appId: "grids", resourceType: "base", resourceId: open.id })),
    "other base": () =>
      newAccount(serviceAccounts.createResourceBound({ name: "Scale", appId: "grids", resourceType: "base", resourceId: shut })),
    organization: () => newAccount(serviceAccounts.createStandalone({ name: `Import ${++names}` })),
    code: async (open: Fixture) => {
      const { id } = await insertCodeAccount(`grids.base:${open.id}`, { title: "Entry form" });
      return (await serviceAccounts.get({ id }))!;
    },
    // Its account belongs to the agent, which is an object of Cloud and no base.
    "shared agent": async () => (await serviceAccounts.get({ id: (await prepareAgents().addTeam()).accountId }))!,
  };
  type Sort = keyof typeof sorts;
  /** An account that may not found a base neither restores one: nothing in the trash is there for it. */
  const cannotFound: Partial<Answers> = {
    import: 403,
    importPart: null,
    createBase: 403,
    trashedBase: 404,
    trash: [],
    restore: 404,
    purge: 404,
  };
  const founds = (sort: Sort) => sort === "organization";
  /** Only an account of the base itself or of the organization may manage it. */
  const mayManage = (sort: Sort) => sort === "base" || sort === "organization";

  for (const sort of Object.keys(sorts) as Sort[])
    accountTest(
      `an account of the sort "${sort}" gets what its access says, like a person, and founds ${founds(sort) ? "bases as well" : "no base"}`,
      async () => {
        for (const level of ["none", "read", "write", "admin"] as const) {
          const open = await fixture(`Open ${level}`);
          const account = await sorts[sort](open);
          const principal = { type: "service_account" as const, serviceAccountId: account.id };
          if (level === "admin" && !mayManage(sort)) {
            expect(await grantBaseAccess({ baseId: open.id, principal, permission: level, caller: manager })).toMatchObject({ ok: false });
            continue;
          }
          const entry = await grant(open.id, principal, level);
          if (entry && !mayManage(sort))
            expect(await updateBaseAccess({ baseId: open.id, accessId: entry.id, permission: "admin", caller: manager })).toMatchObject({
              ok: false,
            });
          expect({ level, ...(await answers(open, () => programOf(account, null))) }).toEqual({
            level,
            ...asPerson[level],
            ...(founds(sort) ? {} : cannotFound),
          });
        }
      },
      240_000,
    );

  /** Whether an event of a base reaches an account: on an open page, and as an event of Cloud. */
  const hears = async (baseId: string, account: ServiceAccount) => {
    const { actor, accessSubject } = programOf(account, null);
    const viewer = { id: "viewer", actor, accessSubject, scopes: ["read"] };
    const live = await gridsLiveChannels.base.authorize(gridsLiveKey.base(baseId), [viewer]);
    const compiled = compileCapabilities("grids", gridsCapabilities);
    const answer = await invokeCompiledCapability({
      compiled,
      kind: "query",
      localId: "base.readable",
      expectedSchemaHash: compiled.queries.get("base.readable")!.manifest.schemaHash,
      input: { id: baseId, principals: [{ type: "service_account", serviceAccountId: account.id }] },
      context: {
        actor: { kind: "app", appId: "core" },
        accessSubject: { type: "none" },
        user: null,
        locale: "en",
        requestId: testUuid(),
        origin: "app",
        signal: new AbortController().signal,
      },
    });
    return { live: live.has("viewer"), event: (must(answer).data as { readable: unknown[] }).readable.length === 1 };
  };

  accountTest(
    "the account with which an app itself signs in gets only what is public",
    async () => {
      const app = "greenhouse";
      const account = must(
        await serviceAccounts.createResourceBound({ name: "Greenhouse", appId: app, resourceType: "cloud.app", resourceId: app }),
      );
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      const named = await fixture("Named");
      expect(await grantBaseAccess({ baseId: named.id, principal, permission: "write", caller: manager })).toMatchObject({
        ok: false,
        error: { code: "ACCOUNT_ONLY_SIGNS_APP_IN", status: 403 },
      });
      // Grids refuses such an entry, so the test writes it directly.
      await sql`WITH entry AS (
          INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'write') RETURNING id
        ) INSERT INTO grids.base_access (base_id, access_id) SELECT ${named.id}::uuid, id FROM entry`;
      expect((await listBaseAccess(named.id)).find((row) => row.principal.type === "service_account")).toMatchObject({ atRest: true });
      const open = await fixture("Public");
      await grant(open.id, { type: "public" }, "read");

      expect([await hears(named.id, account), await hears(open.id, account)]).toEqual([
        { live: false, event: false },
        { live: true, event: true },
      ]);
      expect(must(await listBases(programOf(account, null))).map(({ id }) => id)).toEqual([open.id]);
      expect(await answers(named, () => programOf(account, null))).toEqual({ ...stranger, ...cannotFound });
      // Saved queries belong to those whom an entry of the base names, so nobody has them through a public one.
      const visitor = { ...reader, saveQuery: 404, queries: 404 };
      expect(await answers(open, () => programOf(account, null))).toEqual({ ...visitor, ...cannotFound });
    },
    120_000,
  );

  accountTest(
    "the lower of access and sign-in counts for every account and for the program of a person",
    async () => {
      const program = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Script", delegatedUserId: ben.id })));
      for (const [scopes, level] of [
        [["read"], "read"],
        [["read", "write"], "write"],
        [[], "none"],
      ] as const)
        for (const sort of ["program", "own", "base", "organization", "code"] as const) {
          const open = await fixture(`Open ${sort} ${level}`);
          const account = sort === "program" ? program : await sorts[sort](open);
          const access = sort === "own" || sort === "code" ? "write" : "admin";
          await grant(
            open.id,
            sort === "program" ? { type: "user", userId: ben.id } : { type: "service_account", serviceAccountId: account.id },
            access,
          );
          const seen = await answers(open, () => programOf(account, ben, { scopes: [...scopes] }));
          const { list, search, managed, managedByName, base, records, create, query, remove, restore, purge, trashedRecords } = seen;
          const person = asPerson[level];
          expect({ sort, level, list, search, managed, managedByName, base, records, create, query, remove, trashedRecords }).toEqual({
            sort,
            level,
            list: person.list,
            search: person.search,
            managed: [],
            managedByName: [],
            base: person.base,
            records: person.records,
            create: person.create,
            query: person.query,
            remove: person.remove,
            trashedRecords: person.trashedRecords,
          });
          expect([restore, purge]).not.toContain(200);
          if (level !== "write") expect([seen.createBase, seen.import]).toEqual([403, 403]);
        }
    },
    240_000,
  );

  accountTest(
    "an account of a person rests while the person does not manage the base, and wakes with a new grant",
    async () => {
      const open = await fixture("Shared");
      must(await grantBaseAccess({ baseId: open.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller: manager }));
      const account = await newAccount(asCore(() => serviceAccounts.createOwnOfPerson({ name: "Ben's script", userId: ben.id })));
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      // Anna manages the base too, but for her Ben's account does not exist.
      const hidden = { ok: false, error: { code: "ACCOUNT_NOT_AVAILABLE", status: 403 } };
      expect(await grantBaseAccess({ baseId: open.id, principal, permission: "read", caller: manager })).toMatchObject(hidden);
      expect(await grantBaseAccess({ baseId: open.id, principal, permission: "read", caller: browserOf(ben) })).toMatchObject({
        ok: true,
        data: { serviceAccountOwnerName: "Ben Test" },
      });
      const entry = async () => (await listBaseAccess(open.id)).find((row) => row.principal.type === "service_account")!;
      const bens = async () => (await listBaseAccess(open.id)).find(({ principal: p }) => p.type === "user" && p.userId === ben.id)!;
      const reached = async () => status(await getBase(open.id, programOf(account, null)));
      const first = await entry();
      expect(first).toMatchObject({ permission: "read" });
      expect(first).not.toHaveProperty("atRest");
      expect(await reached()).toBe(200);

      must(await updateBaseAccess({ baseId: open.id, accessId: (await bens()).id, permission: "read", caller: manager }));
      expect(await entry()).toMatchObject({ id: first.id, atRest: true });
      expect(await reached()).toBe(404);
      must(await updateBaseAccess({ baseId: open.id, accessId: (await bens()).id, permission: "admin", caller: manager }));
      expect(await reached()).toBe(200);

      // The entry on which the access rests goes away for good, and Ben manages the base again by another one.
      must(await revokeBaseAccess({ baseId: open.id, accessId: (await bens()).id, caller: manager }));
      expect(await reached()).toBe(404);
      must(await grantBaseAccess({ baseId: open.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller: manager }));
      expect(await reached()).toBe(404);
      expect(await grantBaseAccess({ baseId: open.id, principal, permission: "write", caller: manager })).toMatchObject(hidden);
      const again = must(await grantBaseAccess({ baseId: open.id, principal, permission: "write", caller: browserOf(ben) }));
      expect(again).toMatchObject({ permission: "write" });
      expect(again).not.toHaveProperty("atRest");
      expect((await listBaseAccess(open.id)).filter((row) => row.principal.type === "service_account")).toHaveLength(1);
      expect(status(await createRecord(open.id, "entry", { body: "Awake" }, programOf(account, null)))).toBe(200);
    },
    120_000,
  );

  accountTest(
    "what one program of a person began, the person goes on with in the browser, and the other way round",
    async () => {
      const open = await fixture("Shared work");
      must(await grantBaseAccess({ baseId: open.id, principal: { type: "user", userId: ben.id }, permission: "admin", caller: manager }));
      const script = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Script", delegatedUserId: ben.id })));
      const own = await newAccount(asCore(() => serviceAccounts.createOwnOfPerson({ name: "Alone", userId: ben.id })));
      const browser = () => browserOf(ben);
      const principal = { type: "service_account" as const, serviceAccountId: own.id };
      must(await grantBaseAccess({ baseId: open.id, principal, permission: "write", caller: browser() }));
      const program = () => programOf(script, ben);
      const alone = () => programOf(own, null);
      const body = () => new Response(new Uint8Array([1, 2, 3])).body!;

      for (const [begins, goesOn] of [
        [program, browser],
        [browser, program],
      ]) {
        const key = testUuid();
        const begun = must(await upload.run(scan, contextOf(begins!(), open.id, key)));
        // The same request in the other place is the same upload.
        expect(must(await upload.run(scan, contextOf(goesOn!(), open.id, key))).data.uploadId).toBe(begun.data.uploadId);
        expect(must(await upload.run(scan, contextOf(alone(), open.id, key))).data.uploadId).not.toBe(begun.data.uploadId);
        await expect(upload.stream.status(begun.stream, contextOf(alone(), open.id))).rejects.toMatchObject({ status: 404 });
        await expect(
          upload.stream.write(begun.stream, body(), contextOf(programOf(script, ben, { scopes: ["read"] }), open.id)),
        ).rejects.toMatchObject({ status: 403 });
        const written = await upload.stream.write(begun.stream, body(), contextOf(goesOn!(), open.id));
        const [row] = await sql<{ actor_id: string }[]>`SELECT actor_id FROM grids.file_uploads WHERE id=${begun.data.uploadId}::uuid`;
        expect(row!.actor_id).toBe(begins === program ? `service_account:${script.id}` : `account:${ben.id}`);
        const file = { scan: written.data.file!.ref };
        expect(await createRecord(open.id, "entry", file, alone())).toMatchObject({ ok: false, error: { code: "FILE_UNCLAIMED" } });
        expect(status(await createRecord(open.id, "entry", file, begins!()))).toBe(200);

        // A hold and its release that did not answer are sent again from the other place.
        const hold = { id: testUuid(), scope: { type: "base" as const }, reason: "Fictional review" };
        const release = { reason: "Review complete" };
        expect(status(await createHold(open.id, hold, begins!()))).toBe(200);
        expect(status(await createHold(open.id, hold, goesOn!()))).toBe(200);
        expect(status(await createHold(open.id, hold, manager))).toBe(409);
        expect(status(await releaseHold(open.id, hold.id, release, begins!()))).toBe(200);
        expect(status(await releaseHold(open.id, hold.id, release, goesOn!()))).toBe(200);
        expect(status(await releaseHold(open.id, hold.id, release, manager))).toBe(409);
      }

      // An upload from before this rule carries who began it and their subject in its key. The same request still finds it.
      for (const [begins, goesOn, id] of [
        [program, browser, `service_account:${script.id}`],
        [browser, program, `account:${ben.id}`],
        [alone, alone, `service_account:${own.id}`],
      ] as const) {
        const old = contextOf(begins(), open.id);
        const before = must(await upload.run(scan, old)).data.uploadId;
        const key = createHash("sha256")
          .update(JSON.stringify(["file.upload", old.target, id, old.accessSubject, old.idempotencyKey]))
          .digest("hex");
        await sql`UPDATE grids.file_uploads SET operation_key=${key} WHERE id=${before}::uuid`;
        const again = async (by: () => BaseCaller) =>
          must(await upload.run(scan, contextOf(by(), open.id, old.idempotencyKey))).data.uploadId;
        expect([await again(begins), await again(goesOn)]).toEqual([before, before]);
        // An account with rights of its own never meets the upload of its person, nor the person that of the account.
        expect(await again(begins === alone ? browser : alone)).not.toBe(before);
      }

      const query = must(await saveSql(open.id, { name: "Both", sql: "SELECT 1" }, program()));
      must(await saveSql(open.id, { name: "Alone", sql: "SELECT 2" }, alone()));
      const saved = async (caller: BaseCaller) => must(await listSaved(open.id, caller)).items.map(({ name }) => name);
      expect([await saved(browser()), await saved(program()), await saved(alone())]).toEqual([["Both"], ["Both"], ["Alone"]]);
      expect(status(await deleteSaved(open.id, query.id, alone()))).toBe(404);
      expect(status(await deleteSaved(open.id, query.id, browser()))).toBe(200);
      // The limit of saved queries holds for both places together, also at the same time.
      await sql`INSERT INTO grids.sql_saved (base_id,owner,name,sql)
      SELECT ${open.id}::uuid, ${`account:${ben.id}`}, 'Saved ' || n, 'SELECT 1' FROM generate_series(1,${SAVED_MAX - 1}) n`;
      const last = await Promise.all([browser(), program()].map((by) => saveSql(open.id, { name: "Last", sql: "SELECT 1" }, by)));
      expect(last.map(status).sort()).toEqual([200, 409]);

      const imported = { kind: "import", key: testUuid(), name: "Import", fileName: "base.sqlite", bytes: 512 } as const;
      const begun = must(await createTransfer(imported, program()));
      expect(must(await createTransfer(imported, browser())).id).toBe(begun.id);
      expect(status(await uploadTransferChunk(begun.id, 0, new Uint8Array(512), browser()))).toBe(200);
      // A sign-in that may only read does not finish it.
      expect(status(await finishTransferUpload(begun.id, programOf(script, ben, { scopes: ["read"] })))).toBe(403);
      must(await cancelTransfer(begun.id, browser()));
    },
    120_000,
  );

  accountTest(
    "the list of access says whose account each one is and whose rights it uses, and a history draws only Code apart",
    async () => {
      const open = await fixture("Listed");
      const appAccount = serviceAccounts.getOrCreateResourceBound({
        name: "Grids",
        appId: "grids",
        resourceType: "cloud.app",
        resourceId: "grids",
      });
      const listed = {
        own: [await sorts.own(), "person"],
        base: [await sorts.base(open), "object"],
        "other base": [await sorts["other base"](), "object"],
        organization: [await sorts.organization(), "organization"],
        "stored before": [
          await newAccount(serviceAccounts.createStandalone({ name: `Helper ${testUuid()}`, kind: "standalone" })),
          "organization",
        ],
        code: [await sorts.code(open), "code"],
        app: [await newAccount(appAccount), "object"],
      } as const;
      const seen: Record<string, unknown[]> = {};
      for (const [sort, [account]] of Object.entries(listed)) {
        // Grids refuses an entry for the account of an app, so the test writes it directly.
        if (sort === "app")
          await sql`WITH entry AS (
              INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'read') RETURNING id
            ) INSERT INTO grids.base_access (base_id, access_id) SELECT ${open.id}::uuid, id FROM entry`;
        else await grant(open.id, { type: "service_account", serviceAccountId: account.id }, "read");
      }
      const entries = await listBaseAccess(open.id);
      for (const [sort, [account]] of Object.entries(listed)) {
        const entry = entries.find(({ principal }) => principal.type === "service_account" && principal.serviceAccountId === account.id)!;
        seen[sort] = [entry.serviceAccountOwner, entry.serviceAccountAccess];
      }
      expect(seen).toEqual(Object.fromEntries(Object.entries(listed).map(([sort, [, owner]]) => [sort, [owner, "own"]])));
      const person = entries.find(({ principal }) => principal.type === "user")!;
      expect([person.serviceAccountOwner, person.serviceAccountAccess]).toEqual([undefined, undefined]);

      const program = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Script", delegatedUserId: ben.id })));
      const accounts = { ...Object.fromEntries(Object.entries(listed).map(([sort, [account]]) => [sort, account])), program };
      const drawn = async () => {
        const named = await people([`account:${anna.id}`, ...Object.values(accounts).map(({ id }) => `service_account:${id}`)]);
        const kinds = Object.entries(accounts).map(([sort, { id }]) => [sort, named.get(`service_account:${id}`)?.kind]);
        return { anna: named.get(`account:${anna.id}`)?.kind, ...Object.fromEntries(kinds) };
      };
      const sorted = {
        anna: "user",
        own: "service_account",
        base: "service_account",
        "other base": "service_account",
        organization: "service_account",
        "stored before": "service_account",
        code: "code",
        app: "service_account",
        program: "service_account",
      };
      expect(await drawn()).toEqual(sorted);
      must(await serviceAccounts.delete({ id: listed.organization[0].id }));
      expect(await drawn()).toEqual(sorted);
    },
    120_000,
  );

  accountTest(
    "a deleted account keeps its name at the record it made, and one of the base ends with the base",
    async () => {
      const open = await fixture("Named");
      const account = await sorts.base(open);
      await grant(open.id, { type: "service_account", serviceAccountId: account.id }, "write");
      const made = must(await createRecord(open.id, "entry", { body: "Weighed" }, programOf(account, null)));
      must(await serviceAccounts.delete({ id: account.id }));
      const history = must(await recordHistory(open.id, "entry", String(made.record.id), {}, manager));
      expect(history.entries[0]!.by).toMatchObject({ id: `service_account:${account.id}`, name: "Scale", kind: "service_account" });

      const next = await sorts.base(open);
      must(await deleteBase(open.id, manager));
      expect(await serviceAccounts.get({ id: next.id })).not.toBeNull();
      const { deletion } = must(await getTrashedBase(open.id, manager));
      must(await purgeBase(open.id, { deletionId: deletion.deletionId }, manager));
      expect(await serviceAccounts.get({ id: next.id })).toBeNull();
    },
    120_000,
  );
});
