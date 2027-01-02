import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as capabilities from "@k2b/cloud/capabilities/server";
import { type CapabilityExecutionContext, capabilityResultSchema, codeOwnerAccount, UserSchema } from "@k2b/cloud/contracts";
import { getEffectivePermission, readCodeOwnerAccount as readAccount } from "@k2b/cloud/server";
import { giveOldCodeAccountName } from "../../../../../../scripts/fixtures/code-account";
import { compileCapabilities, invokeCompiledCapability } from "../../../../../../scripts/fixtures/code-platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import { type CodeContext, codeAccountDisplayName } from "./access";
import { readCodeOwnerAccount } from "./owner-account";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";
import { findCode } from "./store";

const person = (n: number) =>
  UserSchema.parse({
    id: `c9100000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    uid: `owner-account-${n}`,
    provider: "local",
    profile: "user",
    roles: n === 3 ? ["admin"] : ["user"],
    givenname: "Account",
    sn: "Reader",
    displayName: "Account Reader",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  });
const manager = person(1),
  outsider = person(2),
  cloudAdmin = person(3);
const context = (user = manager): CodeContext => ({
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
  signal: AbortSignal.timeout(10_000),
  locale: "en",
});
const compiled = compileCapabilities("core", aiCapabilities);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Code owner account lookup", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const spies: Array<{ mockRestore(): void }> = [];
  const alive = new Set<string>();
  const managers = new Set([manager.id]);
  let ordinal = 0,
    ownerReads = 0,
    unavailable = false,
    manage = true;
  beforeAll(async () => {
    setSystemTime(new Date("2026-12-05T12:00:00Z"));
    database = await useMigratedDatabase("code_owner_account");
    for (const user of [manager, outsider, cloudAdmin])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin)
        VALUES(${user.id}::uuid,${user.uid},'local',${user.profile},${user.roles.includes("admin")})`;
    spies.push(
      spyOn(capabilities, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: codeOwnerCatalogFixture("inventory", "item") }),
    );
    const invoke = capabilities.invokeCapabilityWithDataSchema;
    spies.push(
      spyOn(capabilities, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema, options) => {
        if (invocation.appId !== "inventory") return invoke(invocation, schema, options);
        ownerReads++;
        if (unavailable) return { ok: false, error: { code: "APP_UNAVAILABLE", message: "Owner unavailable", status: 503 } };
        const { id } = codeOwnerAccount.input.shape.owner.pick({ id: true }).parse(invocation.input);
        if (!alive.has(id)) return { ok: false, error: { code: "NOT_FOUND", message: "Gone", status: 404 } };
        const authority = options?.authority;
        const subject = authority?.accessSubject;
        const admin =
          manage &&
          subject?.type === "user" &&
          managers.has(subject.userId) &&
          (authority?.credentialKind === "session" || authority?.scopes.includes("inventory:admin"));
        return {
          ok: true,
          data: capabilityResultSchema(schema).parse({ data: { view: { title: "Owner", permission: admin ? "admin" : "read" } } }),
        };
      }),
    );
  }, 30_000);
  afterAll(async () => {
    for (const spy of spies.reverse()) spy.mockRestore();
    setSystemTime();
    await database?.drop();
  });
  async function fixture() {
    const codeId = `c_ownaccount${++ordinal}`;
    const owner = { type: "inventory.item", id: `owner-${ordinal}` };
    alive.add(owner.id);
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,title,handle,created_by)
      VALUES(${`code:${owner.type}:${owner.id}`},'code','Owner',${`code-${String(ordinal).padStart(10, "0")}`},${manager.id}::uuid) RETURNING id`;
    if (!account) throw new Error("Account fixture missing");
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id,created_by,state)
      VALUES(${codeId},'resource',${owner.type},${owner.id},'Owner Code',${account.id}::uuid,${manager.id}::uuid,'draft')`;
    return { codeId, owner, accountId: account.id };
  }
  const query = (localId: "code.owner.account" | "code.resource.read", input: unknown, ctx = context()) => {
    const execution: CapabilityExecutionContext = {
      authority: ctx.authority,
      actor: ctx.authority.actor,
      accessSubject: ctx.authority.accessSubject,
      user: manager,
      locale: ctx.locale ?? "en",
      requestId: "owner-account-fixture",
      origin: "http",
      signal: ctx.signal!,
      query: ctx.query,
    };
    return invokeCompiledCapability({
      compiled,
      kind: "query",
      localId,
      input,
      expectedSchemaHash: compiled.queries.get(localId)!.manifest.schemaHash,
      context: execution,
    });
  };
  const execute = (owner: { type: string; id: string }, ctx = context()) => query("code.owner.account", { owner }, ctx);

  test("draft, active and paused Code resolve the same identity; account status stays separate from grants", async () => {
    const f = await fixture();
    for (const state of ["draft", "active", "paused"] as const) {
      await sql`UPDATE code.codes SET state=${state} WHERE id=${f.codeId}`;
      const result = await readCodeOwnerAccount({ owner: f.owner }, context());
      expect(result.account).toMatchObject({
        principal: { type: "service_account", serviceAccountId: f.accountId },
        status: "active",
        display: {
          displayName: "Code of Owner",
          serviceAccountKind: "code",
          serviceAccountHandle: `code-${String(ordinal).padStart(10, "0")}`,
        },
      });
      expect(codeOwnerAccount.data.parse(result)).toEqual(result);
    }
    await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${f.accountId}::uuid`;
    expect((await readCodeOwnerAccount({ owner: f.owner }, context())).account?.status).toBe("disabled");
  });
  test("Code finds its account by the reference it holds, also with a technical name from before", async () => {
    const f = await fixture();
    const code = await findCode(f.codeId);
    if (!code) throw new Error("Code fixture missing");
    const before = await readCodeOwnerAccount({ owner: f.owner }, context());
    const name = await codeAccountDisplayName(code, context());
    await giveOldCodeAccountName(f.accountId);
    expect(before.account?.principal.serviceAccountId).toBe(f.accountId);
    expect(await readCodeOwnerAccount({ owner: f.owner }, context())).toEqual(before);
    expect(await codeAccountDisplayName(code, context())).toBe(name);
    // Neither the technical name nor the title of the object is what people read.
    expect(name).not.toContain("code-before");
    expect(name).not.toContain("Owner Code");
  });

  test("authorized absence and deleting Code return null; a deleted owner returns NOT_FOUND", async () => {
    const owner = { type: "inventory.item", id: "without-code" };
    alive.add(owner.id);
    expect(await readCodeOwnerAccount({ owner }, context())).toEqual({ account: null });
    const f = await fixture();
    await sql`UPDATE code.codes SET state='deleting' WHERE id=${f.codeId}`;
    expect(await readCodeOwnerAccount({ owner: f.owner }, context())).toEqual({ account: null });
    alive.delete(f.owner.id);
    expect(await execute(f.owner)).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
  });
  test("outsiders, Code shares, installation administration and read-only credentials do not replace owner Manage", async () => {
    const f = await fixture();
    await sql`WITH share AS (INSERT INTO auth.access(user_id,permission) VALUES(${outsider.id}::uuid,'write') RETURNING id)
      INSERT INTO code.shares(code_id,access_id) SELECT ${f.codeId},id FROM share`;
    for (const user of [outsider, cloudAdmin]) {
      expect(await execute(f.owner, context(user))).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
      expect(await execute({ ...f.owner, id: "missing" }, context(user))).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND", status: 404 },
      });
    }
    managers.add(outsider.id);
    try {
      expect(await execute(f.owner, context(outsider))).toMatchObject({
        ok: true,
        data: {
          data: {
            account: { principal: { serviceAccountId: f.accountId } },
          },
        },
      });
    } finally {
      managers.delete(outsider.id);
    }
    const scoped = context();
    scoped.authority = { ...scoped.authority, credentialKind: "oauth", scopes: ["read", "core:read", "inventory:read"] };
    expect(await execute(f.owner, scoped)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    await expect(readCodeOwnerAccount({ owner: f.owner }, scoped)).rejects.toMatchObject({ code: "NOT_FOUND" });
    scoped.authority = { ...scoped.authority, scopes: ["inventory:admin"] };
    expect(await execute(f.owner, scoped)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    const mismatched = context();
    mismatched.authority = { ...mismatched.authority, accessSubject: { type: "user", userId: outsider.id } };
    expect(await execute(f.owner, mismatched)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    manage = false;
    try {
      expect(await execute(f.owner)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    } finally {
      manage = true;
    }
  });
  test("owner outages are visible", async () => {
    const f = await fixture();
    expect(await query("code.resource.read", { id: f.codeId })).toMatchObject({
      ok: true,
      data: { data: { view: { title: "Owner Code" } } },
    });
    unavailable = true;
    try {
      const failure = { ok: false, error: { code: "code_owner_unavailable", status: 503 } };
      expect(await execute(f.owner)).toMatchObject(failure);
      expect(await query("code.resource.read", { id: f.codeId })).toMatchObject(failure);
    } finally {
      unavailable = false;
    }
  });
  test("DATA-13: one Core identity statement and one owner read; refusal performs no identity SQL", async () => {
    const f = await fixture();
    const meter = await meterSql();
    try {
      ownerReads = 0;
      const statements = await meter.during(async () => {
        expect((await readCodeOwnerAccount({ owner: f.owner }, context())).account).not.toBeNull();
      });
      // Catalog and owner reader are fixture adapters. Their production admission/authorization SQL is additional.
      expect(statements).toHaveLength(1);
      expect(ownerReads).toBe(1);
      const refused = await meter.during(async () => {
        await expect(readCodeOwnerAccount({ owner: f.owner }, context(outsider))).rejects.toMatchObject({ code: "NOT_FOUND" });
      });
      expect(refused).toHaveLength(0);
    } finally {
      await meter.close();
    }
  });
  test("target app composes the identity with one live grant read, without granting on lookup", async () => {
    const f = await fixture();
    const account = (await readCodeOwnerAccount({ owner: f.owner }, context())).account!;
    const grants = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,authenticated_only,permission)
      VALUES(NULL,false,'write'),(NULL,true,'write'),(${manager.id}::uuid,false,'write') RETURNING id`;
    const accessIds = grants.map((row) => row.id);
    const publicAccessId = accessIds[0]!;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,name,provider)
      VALUES('code-owner-target','Target group','local') RETURNING id`;
    await sql`INSERT INTO auth.service_account_groups(service_account_id,group_id) VALUES(${f.accountId}::uuid,${group!.id}::uuid)`;
    const [groupGrant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(group_id,permission) VALUES(${group!.id}::uuid,'write') RETURNING id`;
    accessIds.push(groupGrant!.id);
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        // Of the public, signed-in, personal and group grants only the public one counts for Code, and only for reading.
        expect(await getEffectivePermission({ accessIds, subject: account.principal })).toBe("read");
      });
      expect(statements).toHaveLength(1);
      const withoutPublic = accessIds.filter((id) => id !== publicAccessId);
      expect(await getEffectivePermission({ accessIds: withoutPublic, subject: account.principal })).toBe("none");
      const [direct] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(service_account_id,permission) VALUES(${f.accountId}::uuid,'write') RETURNING id`;
      accessIds.push(direct!.id);
      expect(await getEffectivePermission({ accessIds, subject: account.principal })).toBe("write");
      await sql`DELETE FROM auth.access WHERE id=${direct!.id}::uuid`;
      expect(await getEffectivePermission({ accessIds, subject: account.principal })).toBe("read");
    } finally {
      await meter.close();
    }
  });
  test("public server helper makes one Core query, forwards authority and keeps refusal/outage distinct from absence", async () => {
    const f = await fixture();
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema");
    const previous = invoke.getMockImplementation()!;
    let queries = 0;
    invoke.mockImplementation(async (invocation, schema, options) => {
      if (invocation.appId !== "core") return previous(invocation, schema, options);
      queries++;
      expect(invocation.capabilityId).toBe("code.owner.account");
      expect(options?.cookie).toBe("session=fixture");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      const result = await execute(codeOwnerAccount.input.parse(invocation.input).owner);
      return result.ok ? { ok: true, data: capabilityResultSchema(schema).parse(result.data) } : result;
    });
    try {
      const read = await readAccount(f.owner, { cookie: "session=fixture" });
      expect(read?.principal.serviceAccountId).toBe(f.accountId);
      expect(read?.display.serviceAccountOwner).toBe("code");
      // An app from before reads Core's answer with a strict schema, so the answer itself stays as it was.
      expect((await readCodeOwnerAccount({ owner: f.owner }, context())).account?.display).not.toHaveProperty("serviceAccountOwner");
      expect(queries).toBe(1);
      manage = false;
      await expect(readAccount(f.owner, { cookie: "session=fixture" })).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
      manage = true;
      unavailable = true;
      await expect(readAccount(f.owner, { cookie: "session=fixture" })).rejects.toMatchObject({
        code: "code_owner_unavailable",
        status: 503,
      });
    } finally {
      manage = true;
      unavailable = false;
      invoke.mockImplementation(previous);
    }
  });
  test("public helper bounds hung transport and propagates cancellation", async () => {
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema");
    const previous = invoke.getMockImplementation()!;
    let forwarded: AbortSignal | undefined;
    invoke.mockImplementation((_invocation, _schema, options) => {
      forwarded = options?.signal;
      return new Promise<never>(() => {});
    });
    const owner = { type: "inventory.item", id: "hung" };
    try {
      await expect(readAccount(owner, { authorization: "Bearer session-fixture" })).rejects.toMatchObject({ name: "TimeoutError" });
      expect(forwarded?.aborted).toBe(true);
      const controller = new AbortController();
      const pending = readAccount(owner, { authorization: "Bearer session-fixture", signal: controller.signal });
      await Promise.resolve();
      controller.abort(new Error("request-cancelled"));
      await expect(pending).rejects.toThrow("request-cancelled");
      expect(forwarded?.aborted).toBe(true);
    } finally {
      invoke.mockImplementation(previous);
    }
  });
  test("nested callers get an explicit FORBIDDEN before lookup, rather than a misleading NOT_FOUND", async () => {
    const f = await fixture();
    let queries = 0;
    const nested = {
      locale: "en",
      query: async () => {
        queries++;
        throw new Error("A nested caller must not spend its only child Query on the lookup");
      },
    };
    await expect(readAccount(f.owner, nested)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
      message: expect.stringContaining("root person request"),
    });
    await expect(readAccount(f.owner, { ...nested, authorization: "Bearer session-fixture" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    expect(queries).toBe(0);
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema");
    const previous = invoke.getMockImplementation()!;
    invoke.mockImplementation(async () => {
      queries++;
      throw new Error("No Core lookup without a root person transport");
    });
    try {
      for (const other of [
        {},
        { authority: context().authority },
        { app: { appId: "inventory" } },
        { workload: { appId: "inventory" } },
        { mandate: { id: "m", revision: 1, callingAppId: "inventory" } },
      ])
        await expect(readAccount(f.owner, { locale: "en", ...other })).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
      expect(queries).toBe(0);
    } finally {
      invoke.mockImplementation(previous);
    }
  });
});
