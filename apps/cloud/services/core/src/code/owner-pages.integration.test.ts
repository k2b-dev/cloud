import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as capabilities from "@k2b/cloud/capabilities/server";
import {
  type CapabilityExecutionContext,
  CODE_LIST_MAX_ITEMS,
  type CodeCheckedVersionManifest,
  capabilityResultSchema,
  codeOwnerPages,
  UserSchema,
} from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { loadCodeOwnerPages } from "@k2b/cloud/ssr/code-page/owner-pages";
import { Hono } from "hono";
import { compileCapabilities, invokeCompiledCapability } from "../../../../../../scripts/fixtures/code-platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import type { CodeContext } from "./access";
import { chatPageManifest } from "./chat-pages.test-fixture";
import { readCodeOwnerPages } from "./owner-pages";
import { codeOwnerCatalogFixture } from "./owner-registration.fixture";
import { deriveStoredCodePages } from "./page-links";

const person = (n: number) =>
  UserSchema.parse({
    id: `c9000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    uid: `owner-pages-${n}`,
    provider: "local",
    profile: n === 4 ? "guest" : "user",
    roles: n === 5 ? ["admin"] : ["user"],
    givenname: "Page",
    sn: "Reader",
    displayName: "Page Reader",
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
  reader = person(2),
  outsider = person(3),
  guest = person(4),
  cloudAdmin = person(5);
const context = (user = manager): CodeContext => ({
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
  signal: AbortSignal.timeout(10_000),
  locale: "de",
});
const route = (path: string, extra: Partial<CodeCheckedVersionManifest["entrypoints"][number]["route"]> = {}) => ({
  kind: "route" as const,
  entrypoint: `GET:${path}`,
  title: `Page ${path}`,
  cron: null,
  file: "code.ts",
  line: 1,
  route: { method: "GET" as const, path, public: false, page: true, ...extra },
});
const compiled = compileCapabilities("core", aiCapabilities);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Code owner page navigation", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const spies: Array<{ mockRestore(): void }> = [];
  const alive = new Set<string>();
  const forbidden = new Set<string>();
  let ordinal = 0,
    ownerReads = 0;
  let unavailable = false;
  beforeAll(async () => {
    setSystemTime(new Date("2026-12-04T10:00:00Z"));
    database = await useMigratedDatabase("code_owner_pages");
    for (const user of [manager, reader, outsider, guest, cloudAdmin])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin)
        VALUES(${user.id}::uuid,${user.uid},'local',${user.profile},${user.roles.includes("admin")})`;
    spies.push(
      spyOn(capabilities, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: codeOwnerCatalogFixture("inventory", "item") }),
    );
    const originalInvoke = capabilities.invokeCapabilityWithDataSchema;
    spies.push(
      spyOn(capabilities, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema, options) => {
        if (invocation.appId === "inventory") {
          ownerReads++;
          if (unavailable) return { ok: false, error: { code: "INTERNAL_ERROR", message: "Owner unavailable", status: 500 } };
          const input = codeOwnerPages.input.shape.owner.pick({ id: true }).parse(invocation.input);
          if (forbidden.has(input.id)) return { ok: false, error: { code: "FORBIDDEN", message: "No owner access", status: 403 } };
          if (!alive.has(input.id)) return { ok: false, error: { code: "NOT_FOUND", message: "Gone", status: 404 } };
          const subject = options?.authority?.accessSubject;
          const admin = subject?.type === "user" && subject.userId === manager.id;
          return {
            ok: true,
            data: capabilityResultSchema(schema).parse({ data: { view: { title: "Owner", permission: admin ? "admin" : "read" } } }),
          };
        }
        return originalInvoke(invocation, schema, options);
      }),
    );
  }, 30_000);
  afterAll(async () => {
    for (const spy of spies.reverse()) spy.mockRestore();
    setSystemTime();
    await database?.drop();
  });
  async function fixture(entries: CodeCheckedVersionManifest["entrypoints"], unchecked = false) {
    const codeId = `c_ownpages${++ordinal}`;
    const owner = { type: "inventory.item", id: `owner-${ordinal}` };
    alive.add(owner.id);
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,created_by)
      VALUES(${`code:${owner.type}:${owner.id}`},'code',${manager.id}::uuid) RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id,created_by,state)
      VALUES(${codeId},'resource',${owner.type},${owner.id},'Owner pages',${account!.id}::uuid,${manager.id}::uuid,'active')`;
    const manifest: CodeCheckedVersionManifest = {
      ...chatPageManifest,
      entrypoints: entries,
      policyRows: entries.some((entry) => entry.route?.public) ? ["public_routes"] : [],
    };
    const [version] = await sql<{ id: string }[]>`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,
      manifest,checked_pages,source_bytes,bundle_bytes,created_by) VALUES(${codeId},1,'{"code.ts":"fixture"}','fixture',
      ${manifest.hashes.source},${manifest.hashes.bundle},${JSON.stringify(unchecked ? {} : manifest)}::text::jsonb,${JSON.stringify(deriveStoredCodePages(codeId, unchecked ? {} : manifest))}::text::jsonb,7,7,${manager.id}::uuid) RETURNING id`;
    await sql`UPDATE code.codes SET active_version_id=${version!.id}::uuid WHERE id=${codeId}`;
    for (const user of [reader, guest])
      await sql`WITH share AS (INSERT INTO auth.access(user_id,permission) VALUES(${user.id}::uuid,'read') RETURNING id)
        INSERT INTO code.shares(code_id,access_id) SELECT ${codeId},id FROM share`;
    return { codeId, owner, versionId: version!.id };
  }
  test("owners with zero, one and several pages share the canonical home-first selection", async () => {
    expect(await readCodeOwnerPages({ owner: { type: "inventory.item", id: "no-code" } }, context())).toEqual({
      pages: [],
      hasMore: false,
    });
    for (const entries of [[], [route("/")], [route("/archive"), route("/"), route("/third")]]) {
      const f = await fixture(entries);
      const result = await readCodeOwnerPages({ owner: f.owner }, context());
      expect(result.pages).toHaveLength(entries.length);
      expect(result.hasMore).toBe(false);
      if (entries.length) expect(result.pages[0]).toMatchObject({ title: "Page /", path: "/", href: `/code/${f.codeId}/` });
      expect(codeOwnerPages.data.parse(result)).toEqual(result);
    }
  });
  test("members of the owner get the pages' titles and paths without Code rights; guests and non-members get none", async () => {
    const f = await fixture([route("/"), route("/orders"), route("/hook", { public: true }), route("/save", { method: "POST" })]);
    // `outsider` has no Code share but may read the owner: exactly the page links, nothing of the Code beyond them.
    const links = {
      pages: [
        { entrypoint: "GET:/", title: "Page /", path: "/", isRoot: true, href: `/code/${f.codeId}/` },
        { entrypoint: "GET:/orders", title: "Page /orders", path: "/orders", isRoot: false, href: `/code/${f.codeId}/orders` },
      ],
      hasMore: false,
    };
    expect(await readCodeOwnerPages({ owner: f.owner }, context(outsider))).toEqual(links);
    expect(await readCodeOwnerPages({ owner: f.owner }, context(reader))).toEqual(links);
    expect(await readCodeOwnerPages({ owner: f.owner }, context(guest))).toEqual({ pages: [], hasMore: false });
    // Membership decides, not the share: without it the reader still reads the owner and keeps the links.
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM code.shares WHERE code_id=${f.codeId})`;
    expect(await readCodeOwnerPages({ owner: f.owner }, context(reader))).toEqual(links);
    expect((await readCodeOwnerPages({ owner: f.owner }, context())).pages).toHaveLength(2);
    // Who may not read the owner gets no page, with or without Code rights.
    const closed = await fixture([route("/")]);
    forbidden.add(closed.owner.id);
    for (const user of [outsider, reader])
      expect(await readCodeOwnerPages({ owner: closed.owner }, context(user))).toEqual({ pages: [], hasMore: false });
    const scoped = context();
    scoped.authority = { ...scoped.authority, credentialKind: "oauth", scopes: ["inventory:read"] };
    await expect(readCodeOwnerPages({ owner: f.owner }, scoped)).rejects.toThrow("Credential does not allow Code access");
  });
  test("public, data, input and shadowed routes never enter member navigation", async () => {
    const f = await fixture([
      route("/"),
      route("/public", { public: true }),
      route("/data", { page: false }),
      route("/input", { method: "POST" }),
      route("/items/:id"),
      route("/items/hidden"),
    ]);
    expect((await readCodeOwnerPages({ owner: f.owner }, context())).pages.map((page) => page.path)).toEqual(["/"]);
  });
  test("Cloud administrators need no Code share but still need a readable owner", async () => {
    const f = await fixture([route("/")]);
    expect((await readCodeOwnerPages({ owner: f.owner }, context(cloudAdmin))).pages).toHaveLength(1);
    forbidden.add(f.owner.id);
    for (const user of [manager, reader, cloudAdmin])
      expect(await readCodeOwnerPages({ owner: f.owner }, context(user))).toEqual({ pages: [], hasMore: false });
  });
  test("an explicit reader gets a visible error when the owner provider is unavailable", async () => {
    const f = await fixture([route("/")]);
    unavailable = true;
    try {
      await expect(readCodeOwnerPages({ owner: f.owner }, context(reader))).rejects.toThrow("Code owner reader unavailable");
    } finally {
      unavailable = false;
    }
  });
  test("deleted owners disappear before cleanup, including Code with an explicit share", async () => {
    const f = await fixture([route("/")]);
    alive.delete(f.owner.id);
    expect(await readCodeOwnerPages({ owner: f.owner }, context(reader))).toEqual({ pages: [], hasMore: false });
    await sql`UPDATE code.codes SET state='deleting' WHERE id=${f.codeId}`;
    alive.add(f.owner.id);
    expect(await readCodeOwnerPages({ owner: f.owner }, context())).toEqual({ pages: [], hasMore: false });
  });
  test("manual pause preserves pages; policy pause, revocation and unchecked versions hide them", async () => {
    const f = await fixture([route("/")]);
    await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${f.codeId}`;
    expect((await readCodeOwnerPages({ owner: f.owner }, context())).pages).toHaveLength(1);
    await sql`UPDATE code.codes SET pause_reason='policy' WHERE id=${f.codeId}`;
    expect((await readCodeOwnerPages({ owner: f.owner }, context())).pages).toEqual([]);
    await sql`UPDATE code.codes SET state='active' WHERE id=${f.codeId}`;
    await sql`INSERT INTO code.version_submissions(code_id,version_id,binding) VALUES(${f.codeId},${f.versionId}::uuid,'{}'::jsonb)`;
    await sql`INSERT INTO code.version_decisions(version_id,binding,approved,outcome,sole_admin,decided_by,decided_via,auth_epoch)
      VALUES(${f.versionId}::uuid,'{}'::jsonb,true,'approved',false,${manager.id}::uuid,'session',0)`;
    await sql`INSERT INTO code.version_revocations(version_id,revoked_by) VALUES(${f.versionId}::uuid,${manager.id}::uuid)`;
    expect((await readCodeOwnerPages({ owner: f.owner }, context())).pages).toEqual([]);
    const invalid = await fixture([route("/")], true);
    expect((await readCodeOwnerPages({ owner: invalid.owner }, context())).pages).toEqual([]);
    const draft = await fixture([route("/")]);
    await sql`UPDATE code.codes SET state='draft',active_version_id=NULL WHERE id=${draft.codeId}`;
    expect(await readCodeOwnerPages({ owner: draft.owner }, context())).toEqual({ pages: [], hasMore: false });
  });
  test("DATA-13: one Core statement plus app-admission checks and one owner read, independent of page count", async () => {
    for (const count of [1, 3, CODE_LIST_MAX_ITEMS + 1]) {
      const f = await fixture(Array.from({ length: count }, (_, n) => route(n === 0 ? "/" : `/page-${n}`)));
      const meter = await meterSql();
      ownerReads = 0;
      try {
        const statements = await meter.during(async () => {
          const result = await readCodeOwnerPages({ owner: f.owner }, context(reader));
          expect(result.pages).toHaveLength(Math.min(count, CODE_LIST_MAX_ITEMS));
          expect(result.hasMore).toBe(count > CODE_LIST_MAX_ITEMS);
        });
        // The catalog fixture bypasses canUseApp's app-admission checks. Production adds those statements,
        // plus the owner provider's own SQL; this pin covers Core's Code and page-derivation read only. Membership of the
        // owner decides, so no Code share or grant is read.
        expect(statements).toHaveLength(1);
        expect(statements[0]).toContain("v.checked_pages");
        expect(statements[0]).not.toContain("v.manifest");
        expect(ownerReads).toBe(1);
      } finally {
        await meter.close();
      }
    }
  });
  test("API/CLI capability and SSR use the service; SSR makes one Core query and exposes failures", async () => {
    const f = await fixture([route("/")]);
    let queries = 0;
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema");
    const previous = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (invocation, schema, options) => {
      if (invocation.appId !== "core") return previous(invocation, schema, options);
      queries++;
      expect(invocation.capabilityId).toBe("code.owner.pages");
      const authority: RequestAuthority = { ...context(reader).authority, credentialKind: "invocation", scopes: ["core:read"] };
      const execution: CapabilityExecutionContext = {
        authority,
        actor: authority.actor,
        accessSubject: authority.accessSubject,
        user: reader,
        locale: "de",
        requestId: "owner-pages-fixture",
        origin: "http",
        signal: AbortSignal.timeout(10_000),
      };
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: invocation.capabilityId,
        input: invocation.input,
        expectedSchemaHash: compiled.queries.get(invocation.capabilityId)!.manifest.schemaHash,
        context: execution,
      });
      return result.ok ? { ok: true, data: capabilityResultSchema(schema).parse(result.data) } : result;
    });
    try {
      const app = new Hono();
      app.get("/", async (c) => c.json(await loadCodeOwnerPages(c, f.owner)));
      expect(await (await app.request("https://cloud.test/")).json()).toEqual(
        await readCodeOwnerPages({ owner: f.owner }, context(reader)),
      );
      expect(queries).toBe(1);
      unavailable = true;
      // The helper refuses an unavailable read instead of presenting it as an authoritative empty list.
      const failed = new Hono();
      failed.get("/", async (c) => {
        await expect(loadCodeOwnerPages(c, f.owner)).rejects.toThrow();
        return c.text("recoverable");
      });
      expect(await (await failed.request("https://cloud.test/")).text()).toBe("recoverable");
    } finally {
      unavailable = false;
      invoke.mockImplementation(previous);
    }
  });
  test("SSR bounds a hung read by the attention budget and propagates request cancellation", async () => {
    let forwarded: AbortSignal | undefined;
    const invoke = spyOn(capabilities, "invokeCapabilityWithDataSchema");
    const previous = invoke.getMockImplementation()!;
    invoke.mockImplementation((_invocation, _schema, options) => {
      forwarded = options?.signal;
      // Even a transport that ignores cancellation must not hold the host's SSR response open.
      return new Promise<never>(() => {});
    });
    const owner = { type: "inventory.item", id: "timeout" };
    const app = new Hono();
    app.get("/", async (c) => {
      await expect(loadCodeOwnerPages(c, owner)).rejects.toMatchObject({ name: "TimeoutError" });
      return c.json({ state: "failed", reload: "/" });
    });
    try {
      expect(await (await app.request("https://cloud.test/")).json()).toEqual({ state: "failed", reload: "/" });
      expect(forwarded?.aborted).toBe(true);
      const aborted = new Hono();
      aborted.get("/", async (c) => {
        const read = loadCodeOwnerPages(c, owner);
        controller.abort(new Error("request-cancelled"));
        await expect(read).rejects.toThrow("request-cancelled");
        return c.text("cancelled");
      });
      const controller = new AbortController();
      expect(await (await aborted.request(new Request("https://cloud.test/", { signal: controller.signal }))).text()).toBe("cancelled");
      expect(forwarded?.aborted).toBe(true);
    } finally {
      invoke.mockImplementation(previous);
    }
  });
});
