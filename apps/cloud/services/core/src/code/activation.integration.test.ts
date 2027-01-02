import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as cloudRuntime from "@k2b/cloud";
import { sql, startProcessSync } from "@k2b/cloud";
import { migrateCloudAi } from "@k2b/cloud/ai";
import * as provider from "@k2b/cloud/capabilities/server";
import { migrateCloudCapabilities } from "@k2b/cloud/capabilities/store";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  type CodeCheckedVersionManifest,
  CodeCheckedVersionManifestSchema,
  type User,
} from "@k2b/cloud/contracts";
import { codeVersionCardsContract } from "@k2b/cloud/contracts/code-version-cards";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { auth } from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import { migrateApprovals } from "@k2b/cloud/services/approvals";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
import * as identity from "@k2b/cloud/services/identity/issue-invocation";
import { createTestBrowserSignIn } from "@k2b/cloud/services/session/session.test-fixture";
import { z } from "zod";
import { spyOnRegisteredCapability } from "../../../../../../scripts/fixtures/app-registry";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { codeVersionCardTransport } from "../../test/code-version-cards.transport.test-fixture";
import { createCodeActivationRoutes } from "../api/code-activation";
import { aiCapabilities } from "../capabilities";
import { hideKnownApp } from "../known-apps";
import { migrate as migrateAppApproval } from "../migrate/core/app-approval";
import { migrate as migrateAppEvents } from "../migrate/core/app-events";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migrateActivation } from "../migrate/core/code-activation";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateEvents } from "../migrate/core/events";
import { migrateKnownApps } from "../migrate/core/known-apps";
import { migrate as migratePwa } from "../migrate/core/pwa";
import { migrate as migrateRailPreferences } from "../migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "../migrate/core/rail-shortcuts";
import { migrate as migrateSettings } from "../migrate/core/settings";
import * as access from "./access";
import { type CodeContext, CodeOwnerUnavailableError } from "./access";
import {
  activateCodeVersion,
  approveAndUpdateCode,
  cancelCodeActivation,
  previewCodeActivation,
  processCodeActivation,
  readCodeActivation,
} from "./activation";
import { cleanupCodeActivation, codeActivationCleanupOutbox } from "./activation-maintenance";
import { activationReason } from "./activation-messages";
import { addAuthor, joinObject, LEAVINGS, leave, levelAtObject, share } from "./author-leaves.test-fixture";
import * as authoringChecks from "./authoring-check";
import { chatPageManifest } from "./chat-pages.test-fixture";
import type { Code } from "./contracts";
import { CodeEventPlaceUnavailableError, requireCodeEventAccess } from "./event-access";
import { createCodeResourceContext } from "./permissions";
import * as explanations from "./read-model/explanation";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash, findCode, insertCodeRun, readCode } from "./store";
import { readCodeVersionCards } from "./version-cards";
import { listCodeVersions, recordCodeVersionBaseline, setCodePaused, startCodeVersionApprovals, submitCodeVersion } from "./versions";

const fixed = new Date("2026-10-31T12:00:00.000Z");
const ownerId = "11111111-1111-4111-8111-111111111111",
  adminId = "22222222-2222-4222-8222-222222222222",
  nextOwnerId = "44444444-4444-4444-8444-444444444444";
const person = (id: string, admin = false): User => ({
  id,
  uid: id,
  provider: "local",
  profile: "user",
  roles: admin ? ["admin"] : ["user"],
  givenname: "Test",
  sn: "Code",
  displayName: "Test Code",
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
const context = (id = ownerId, admin = false): CodeContext => ({
  authority: {
    actor: { kind: "user", user: person(id, admin) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
    credentialProof: {
      kind: "session",
      userId: id,
      sid: "33333333-3333-4333-8333-333333333333",
      authEpoch: 0,
      expiresAt: "2026-11-01T12:00:00.000Z",
    },
  },
  locale: "de",
});
const owner = context(),
  administrator = context(adminId, true);
const operation = {
  title: "Fixture",
  description: "Fixture operation.",
  openWorld: false,
  input: z.object({}).strict(),
  data: z.object({}).strict(),
  run: () => ({ ok: true as const, data: { data: {} } }),
};
const action = {
  ...operation,
  review: () => ({
    ok: true as const,
    data: {
      locale: "en",
      slots: {},
      sentence: { action: "Change fixture", running: "Changing fixture", done: "Changed fixture", confirm: "Confirm", decline: "Cancel" },
    },
  }),
};
const catalog = compileCapabilityManifest("example", {
  protocolVersion: 3,
  types: { item: { title: "Item", description: "Fixture item.", reader: "item.read" } },
  queries: { "item.read": { ...operation, input: z.object({ id: z.string().describe("Item ID.") }).strict() } },
  actions: {
    "item.change": { ...action, target: "item", destructive: false, idempotency: "none", policy: { silent: "draft" } },
    "item.add": { ...action, target: "item", destructive: false, idempotency: "none", policy: { silent: "draft" } },
  },
});

/** The real reading, for the tests that do not replace it. */
const { getCapabilityCatalogApp } = provider;
let database: Awaited<ReturnType<typeof useFreshDatabase>>;
suiteFor("database", "nats")("durable Code activation", () => {
  let runtime: Awaited<ReturnType<typeof startProcessSync>>;
  let serverCheck: ReturnType<typeof spyOn<typeof authoringChecks, "verifyCodeSubmission">>;
  let explanation: ReturnType<typeof spyOn<typeof explanations, "storeCodeVersionExplanation">>;
  let settingsSpy: ReturnType<typeof spyOn<typeof codeSettings, "get">>,
    readersSpy: ReturnType<typeof spyOn<typeof provider, "readResourcePrincipals">>,
    catalogSpy: ReturnType<typeof spyOn<typeof provider, "getCapabilityCatalogApp">>,
    registrySpy: ReturnType<typeof spyOn<typeof cloudRuntime, "getApp">>,
    factsSpy: ReturnType<typeof spyOn<typeof provider, "getCapabilityCodeReadFacts">>;
  type RegisteredApp = NonNullable<Awaited<ReturnType<typeof cloudRuntime.getApp>>>;
  const exampleApp: RegisteredApp = {
    id: "example",
    name: "Example",
    icon: "ti ti-code",
    description: "Fixture",
    routes: ["/example"],
    baseUrl: "http://example.test",
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    access: { kind: "signedIn" },
  };
  /** What the registry holds. Every test starts with the application behind the objects and event places of this file. */
  const registeredApps = new Map<string, RegisteredApp>();
  const readRegistry = async (id: string) => registeredApps.get(id) ?? null;
  const exampleCatalog = {
    ok: true as const,
    data: { appId: "example", appName: "Example", appIcon: "ti ti-code", appDescription: "Fixture", manifest: catalog },
  };
  let ordinal = 0;
  let ownerAdministrator = ownerId,
    revoked = false;
  const ownerChecks: string[] = [];
  const everybodyReads: typeof provider.readResourcePrincipals = async (input) => ({ state: "checked", readable: [...input.principals] });
  const deps = {
    readOwner: async (_ref: unknown, ctx: CodeContext) => {
      const id = ctx.authority.actor.kind === "user" ? ctx.authority.actor.user.id : "";
      ownerChecks.push(id);
      return { title: "Owner", admin: id === ownerAdministrator };
    },
    restoreAuthority: async (row: { activating_person: string | null }) =>
      revoked ? null : row.activating_person === adminId ? administrator : context(row.activating_person ?? ownerId),
  };
  const run = (id: string) => processCodeActivation(id, deps);
  async function newCode(kind: "resource" | "app" | "person" = "resource", appId = "example"): Promise<Code> {
    const id = `c_c9${String(++ordinal).padStart(4, "0")}`,
      ownerRef = `owner-${ordinal}`;
    if (kind === "person") {
      await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by)
        VALUES(${id},'person',${ownerId}::uuid,'Weekly report',${ownerId}::uuid)`;
    } else {
      const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind)
        VALUES(${kind === "app" ? `code:app:${appId}` : `code:example.item:${ownerRef}`},'code') RETURNING id`;
      if (kind === "app")
        await sql`INSERT INTO code.codes(id,owner_kind,owner_app_id,title,service_account_id,created_by)
        VALUES(${id},'app',${appId},'Weekly report',${account!.id}::uuid,${ownerId}::uuid)`;
      else
        await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,service_account_id,created_by)
        VALUES(${id},'resource','example.item',${ownerRef},'Weekly report',${account!.id}::uuid,${ownerId}::uuid)`;
    }
    const [share] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${ownerId}::uuid,'write') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${id},${share!.id}::uuid)`;
    return (await findCode(id))!;
  }
  async function version(
    code: Code,
    targets = ["A", "B"],
    baseVersionId: string | null = null,
    op = "item.change",
    eventPlace?: { type: string; id: string } | { type: string; id: string }[],
    pages = false,
    author = owner,
  ) {
    const sourceFiles = { "code.ts": `export const version = '${++ordinal}';` },
      bundle = `bundle:${ordinal}`;
    const manifest: CodeCheckedVersionManifest = {
      version: 1,
      entry: "code.ts",
      hashes: { source: codeSourceHash(sourceFiles, "code.ts"), bundle: codeBundleHash(bundle), sdk: "a".repeat(64) },
      entrypoints: pages
        ? chatPageManifest.entrypoints
        : eventPlace
          ? [eventPlace].flat().map((place, index) => ({
              kind: "event",
              entrypoint: `event:example.changed@1:place:${index}`,
              event: { type: "example.changed", version: 1, place },
              cron: null,
              file: "code.ts",
              line: 1,
            }))
          : [{ kind: "manual", entrypoint: "run", title: "Lieferungen eintragen", cron: null, file: "code.ts", line: 1 }],
      policyRows: ["silent_draft"],
      ai: false,
      // The checker could place the call at A in the run entrypoint, not the one at B.
      permissions: targets.map((id) => ({
        operation: `example.${op}`,
        target: { type: "example.item", id },
        file: "code.ts",
        line: 1,
        ...(id === "A" ? { entrypoints: ["run"] } : {}),
      })),
    };
    return submitCodeVersion(
      { codeId: code.id, sourceFiles, bundle, manifest: CodeCheckedVersionManifestSchema.parse(manifest), baseVersionId },
      createCodeResourceContext(author),
    );
  }
  async function start(code: Code, versionId: string, ctx = owner) {
    return activateCodeVersion({ codeId: code.id, versionId, activationId: crypto.randomUUID() }, createCodeResourceContext(ctx));
  }
  const status = async (code: Code, id: string) =>
    readCodeActivation({ codeId: code.id, activationId: id }, createCodeResourceContext(owner));
  test("a batch of N displayed versions and a targeted invalidation have a fixed SQL budget, without detail refreshes", async () => {
    const code = await newCode();
    const saved: Array<{ codeId: string; versionId: string }> = [];
    let base: string | null = null;
    for (let n = 0; n < 6; n++) {
      const receipt = await version(code, [], base);
      base = receipt.version.id;
      saved.push({ codeId: code.id, versionId: base });
    }
    await sql`UPDATE code.codes SET active_version_id=${base}::uuid,state='active' WHERE id=${code.id}`;
    const meter = await meterSql();
    try {
      for (const versions of [saved.slice(0, 1), saved, saved]) {
        const statements = await meter.during(async () => {
          const result = await readCodeVersionCards(
            { versions, knownPages: versions === saved ? saved.map((v) => v.versionId) : [] },
            owner,
          );
          expect(result.items).toHaveLength(versions.length);
          expect(result.items.every((item) => item.state === "available")).toBe(true);
        });
        // One candidate/grant projection, one admitted-Code read, one version projection.
        expect(statements).toHaveLength(3);
        expect(statements.filter((query) => query.startsWith("SELECT c.id,c.owner_kind"))).toHaveLength(1);
        expect(statements.some((statement) => /UPDATE|code\.calls|code\.runs|rsql/i.test(statement))).toBe(false);
      }
    } finally {
      await meter.close();
    }
  });
  test("version cards batch grants across 1, 10 and 50 distinct Codes", async () => {
    const template = await newCode("person");
    const saved = await version(template, []);
    await sql`UPDATE code.codes SET active_version_id=${saved.version.id}::uuid,state='active' WHERE id=${template.id}`;
    const versions = await sql<{ codeId: string; versionId: string }[]>`WITH accounts AS (
      INSERT INTO auth.service_accounts(name,kind) SELECT 'code:example.item:card-budget-'||lpad(n::text,3,'0'),'code' FROM generate_series(1,50) n RETURNING id,name
    ), inserted AS (
      INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,title,state,service_account_id)
      SELECT replace(split_part(name,':',3),'card-budget-','c_cardbudget'),'resource','example.item',split_part(name,':',3),'Budget','active',id
      FROM accounts RETURNING id
    ) INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by)
      SELECT inserted.id,1,v.source_files,v.bundle,v.source_hash,v.bundle_hash,v.manifest,v.source_bytes,v.bundle_bytes,v.created_by
      FROM inserted CROSS JOIN code.versions v WHERE v.id=${saved.version.id}::uuid RETURNING code_id AS "codeId",id AS "versionId"`;
    await sql`UPDATE code.codes c SET active_version_id=v.id FROM code.versions v WHERE c.id=v.code_id AND c.id LIKE 'c_cardbudget%'`;
    for (const ref of versions) {
      const [grant] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(user_id,permission) VALUES(${ownerId}::uuid,'write') RETURNING id`;
      if (!grant) throw new Error("Missing fixture grant");
      await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${ref.codeId},${grant.id}::uuid)`;
    }
    const meter = await meterSql();
    try {
      const personal = await meter.during(async () => {
        const answer = await readCodeVersionCards({ versions: [{ codeId: template.id, versionId: saved.version.id }] }, owner);
        expect(answer.items[0]?.state).toBe("available");
      });
      expect(personal).toHaveLength(3);
      const denied = await meter.during(async () => {
        const answer = await readCodeVersionCards(
          { versions: [{ codeId: template.id, versionId: saved.version.id }] },
          context(nextOwnerId),
        );
        expect(answer.items[0]?.state).toBe("denied");
      });
      expect(denied).toHaveLength(1);
      for (const count of [1, 10, 50]) {
        const statements = await meter.during(async () => {
          const answer = await readCodeVersionCards({ versions: versions.slice(0, count) }, owner);
          expect(answer.items).toHaveLength(count);
          expect(answer.items.every((item) => item.state === "available")).toBe(true);
        });
        expect(statements).toHaveLength(3);
        expect(statements.filter((query) => query.startsWith("SELECT c.id,c.owner_kind"))).toHaveLength(1);
      }
    } finally {
      await meter.close();
    }
  });
  test("the public transport continues two different owners and reuses the same owner's answer within an invocation", async () => {
    // A resource owns exactly one Code. Multiple versions of each Code reuse its owner answer.
    const codes = [await newCode(), await newCode()];
    const versions: Array<{ codeId: string; versionId: string }> = [];
    for (const code of codes) {
      const saved = await version(code, []);
      versions.push({ codeId: code.id, versionId: saved.version.id });
    }
    for (const [index, code] of codes.entries()) {
      const newer = await version(code, [], versions[index]!.versionId);
      versions.push({ codeId: code.id, versionId: newer.version.id });
    }
    await sql`DELETE FROM code.shares WHERE code_id=ANY(${sql.array(
      codes.map((code) => code.id),
      "text",
    )}::text[])`;
    const unavailable = context();
    if (unavailable.authority.actor.kind !== "user") throw new Error("Expected person fixture");
    unavailable.authority.credentialKind = "invocation";
    unavailable.authority.actor.delegation = {
      kind: "invocation",
      callingAppId: "assistant",
      credentialKind: "session",
      invocationId: nextOwnerId,
    };
    const missingExchange = await readCodeVersionCards({ versions }, unavailable);
    expect(missingExchange.items).toHaveLength(4);
    expect(missingExchange.items.every((item) => item.state === "failed")).toBe(true);
    expect(missingExchange.remaining).toEqual([]);
    unavailable.authority.actor.delegation.parentInvocationId = adminId;
    unavailable.query = async () => {
      throw new Error("A child must never attempt a second hop");
    };
    expect((await readCodeVersionCards({ versions }, unavailable)).items.every((item) => item.state === "failed")).toBe(true);
    const transport = await codeVersionCardTransport(owner.authority);
    try {
      const first = await transport.invoke(
        { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions } },
        codeVersionCardsContract.data,
      );
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error(JSON.stringify(first.error));
      expect(first.data.data.items.length).toBeGreaterThan(0);
      expect(first.data.data.remaining.length).toBeGreaterThan(0);
      expect(first.data.data.items.length + first.data.data.remaining.length).toBe(4);
      const second = await transport.invoke(
        { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions: first.data.data.remaining } },
        codeVersionCardsContract.data,
      );
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error(JSON.stringify(second.error));
      expect([...first.data.data.items, ...second.data.data.items]).toHaveLength(4);
      expect(
        [...first.data.data.items, ...second.data.data.items].every(
          (item) => item.state === "available" && item.snapshot.permission === "editor",
        ),
      ).toBe(true);
      expect(second.data.data.remaining).toEqual([]);
      expect(transport.childOwners).toHaveLength(2);
      expect(new Set(transport.childOwners).size).toBe(2);
      expect(transport.taken.size).toBe(2);
    } finally {
      transport.dispose();
    }
  });

  test("the real public transport fits page-heavy batches below 256 KiB and continues only remaining refs", async () => {
    const code = await newCode();
    const manifest: CodeCheckedVersionManifest = CodeCheckedVersionManifestSchema.parse({
      version: 1,
      entry: "code.ts",
      ai: false,
      policyRows: [],
      permissions: [],
      hashes: { source: "a".repeat(64), bundle: "b".repeat(64), sdk: "c".repeat(64) },
      entrypoints: Array.from({ length: 100 }, (_, n) => ({
        kind: "route",
        entrypoint: `page-${n}`,
        title: `Seite ${n} ${"Übersicht ".repeat(14)}`,
        cron: null,
        file: "code.ts",
        line: n + 1,
        route: { method: "GET", path: `/page-${n}`, public: false, page: true },
      })),
    });
    const versions: Array<{ codeId: string; versionId: string }> = [];
    for (let number = 1; number <= 50; number++) {
      const [saved] = await sql<
        { id: string }[]
      >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes,created_by,created_at)
        VALUES(${code.id},${number},'{}','',${manifest.hashes.source},${manifest.hashes.bundle},${JSON.stringify(manifest)}::text::jsonb,0,0,${ownerId}::uuid,${fixed.toISOString()}::timestamptz) RETURNING id`;
      versions.push({ codeId: code.id, versionId: saved!.id });
    }
    const transport = await codeVersionCardTransport(owner.authority);
    try {
      let remaining = versions;
      const received = new Set<string>();
      for (let calls = 0; remaining.length && calls < versions.length; calls++) {
        const result = await transport.invoke(
          { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions: remaining } },
          codeVersionCardsContract.data,
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(JSON.stringify(result.error));
        expect(result.data.data.remaining.length).toBeLessThan(remaining.length);
        for (const item of result.data.data.items) {
          expect(item.state).toBe("available");
          if (item.state === "available") expect(item.snapshot.pages?.pages).toHaveLength(100);
          expect(received.has(item.versionId)).toBe(false);
          received.add(item.versionId);
        }
        remaining = result.data.data.remaining;
      }
      expect(received.size).toBe(50);
      expect(remaining).toEqual([]);
      expect(transport.responses.length).toBeGreaterThan(1);
      expect(transport.responses[0]!.data.remaining.length).toBeGreaterThan(0);
      expect(transport.responses.every((response) => response.bytes <= CAPABILITY_MAX_RESULT_BYTES)).toBe(true);
      expect(transport.publicResponseBytes.every((bytes) => bytes <= CAPABILITY_MAX_RESULT_BYTES)).toBe(true);
    } finally {
      transport.dispose();
    }
  });

  test("version-card rights matrix: owner, reader, admin view, shared chat and revoked rights", async () => {
    // Grant revocation is independent of an unavailable foreign owner reader.
    const code = await newCode("person");
    const saved = await version(code, [], null, "item.change", undefined, true);
    const versions = [{ codeId: code.id, versionId: saved.version.id }];
    const [grant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(user_id,permission) VALUES(${nextOwnerId}::uuid,'read') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${code.id},${grant!.id}::uuid)`;
    const read = (ctx: CodeContext) => readCodeVersionCards({ versions }, ctx).then((result) => result.items[0]!);
    expect(await read(owner)).toMatchObject({ state: "available", snapshot: { permission: "editor", canManage: true } });
    expect(await read(context(nextOwnerId))).toMatchObject({
      state: "available",
      snapshot: {
        permission: "reader",
        canManage: false,
        review: { message: null, origin: { kind: "cli" } },
        pages: { pages: [{ isRoot: true }, { isRoot: false }] },
      },
    });
    expect(await read(administrator)).toMatchObject({ state: "available", snapshot: { permission: "reader", canManage: false } });
    await sql`DELETE FROM code.shares WHERE access_id=${grant!.id}::uuid`;
    // Seeing a reference in a shared conversation is no Code grant, and neither is a previous successful read.
    expect(await read(context(nextOwnerId))).toEqual({ ...versions[0]!, state: "denied" });
    const guest = context(ownerId);
    if (guest.authority.actor.kind === "user") guest.authority.actor.user = { ...guest.authority.actor.user, profile: "guest" };
    expect(await readCodeVersionCards({ versions, knownPages: [saved.version.id] }, guest)).toMatchObject({
      items: [{ state: "available", snapshot: { pages: { pages: [], homeUrl: null } } }],
    });
  });
  test("HTTP card admission preserves owner, grant, admin and credential decisions", async () => {
    const code = await newCode("person");
    const saved = await version(code, []);
    const versions = [{ codeId: code.id, versionId: saved.version.id }];
    const [grant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(user_id,permission) VALUES(${nextOwnerId}::uuid,'read') RETURNING id`;
    if (!grant) throw new Error("Missing fixture grant");
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${code.id},${grant.id}::uuid)`;
    for (const [subject, permission] of [
      [owner, "editor"],
      [context(nextOwnerId), "reader"],
      [administrator, "reader"],
    ] as const) {
      const transport = await codeVersionCardTransport(subject.authority);
      try {
        const answer = await transport.invoke(
          { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions } },
          codeVersionCardsContract.data,
        );
        expect(answer.ok).toBe(true);
        if (!answer.ok) throw new Error(JSON.stringify(answer.error));
        expect(answer.data.data.items).toMatchObject([
          { state: "available", snapshot: { permission, canManage: permission === "editor" } },
        ]);
        expect(transport.childOwners).toEqual([]);
      } finally {
        transport.dispose();
      }
    }
    await sql`DELETE FROM code.shares WHERE access_id=${grant.id}::uuid`;
    const denied = await codeVersionCardTransport(context(nextOwnerId).authority);
    try {
      const answer = await denied.invoke(
        { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions } },
        codeVersionCardsContract.data,
      );
      expect(answer.ok && answer.data.data.items).toEqual([{ ...versions[0]!, state: "denied" }]);
    } finally {
      denied.dispose();
    }
    const readOnly = {
      ...owner.authority,
      credentialKind: "oauth" as const,
      scopes: ["read"],
      credentialProof: { kind: "oauth" as const, payload: { sub: ownerId, exp: Math.floor(fixed.getTime() / 1000) + 3600 } },
    };
    const transport = await codeVersionCardTransport(readOnly);
    try {
      const answer = await transport.invoke(
        { appId: "core", capabilityId: "code.version.cards", kind: "query", input: { versions } },
        codeVersionCardsContract.data,
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      expect(answer.data.data.items).toMatchObject([{ state: "available", snapshot: { permission: "editor", canManage: false } }]);
    } finally {
      transport.dispose();
    }
  });
  test("HTTP app-owner cards use current app administration without per-Code grant reads", async () => {
    const appId = "card-projection";
    registeredApps.set(appId, {
      id: appId,
      name: "Projection",
      icon: "ti ti-code",
      description: "Fixture",
      routes: ["/projection"],
      baseUrl: "http://projection.test",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      access: { kind: "grants" },
    });
    const [account] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts(name,kind) VALUES(${`code:app:${appId}`},'code') RETURNING id`;
    if (!account) throw new Error("Missing fixture account");
    const id = "c_cardapp1";
    await sql`INSERT INTO code.codes(id,owner_kind,owner_app_id,service_account_id,title) VALUES(${id},'app',${appId},${account.id}::uuid,'Projection')`;
    await sql`INSERT INTO auth.app_access_state(app_id) VALUES(${appId})`;
    const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${ownerId}::uuid,'admin') RETURNING id`;
    if (!grant) throw new Error("Missing fixture grant");
    await sql`INSERT INTO auth.app_access(app_id,access_id) VALUES(${appId},${grant.id}::uuid)`;
    try {
      const code = await findCode(id);
      if (!code) throw new Error("Missing fixture Code");
      const saved = await version(code, []);
      for (const [subject, expected] of [
        [owner, "editor"],
        [administrator, "reader"],
        [context(nextOwnerId), null],
      ] as const) {
        const transport = await codeVersionCardTransport(subject.authority);
        try {
          const answer = await transport.invoke(
            {
              appId: "core",
              capabilityId: "code.version.cards",
              kind: "query",
              input: { versions: [{ codeId: id, versionId: saved.version.id }] },
            },
            codeVersionCardsContract.data,
          );
          if (!answer.ok) throw new Error(JSON.stringify(answer.error));
          expect(answer.data.data.items).toMatchObject(
            expected ? [{ state: "available", snapshot: { permission: expected } }] : [{ state: "denied" }],
          );
          expect(transport.childOwners).toEqual([]);
        } finally {
          transport.dispose();
        }
      }
    } finally {
      registeredApps.delete(appId);
    }
  });
  test("version-card pages require membership for direct and delegated reads, including owners and existing grants", async () => {
    const personalId = `c_c9p${String(++ordinal).padStart(4, "0")}`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by)
      VALUES(${personalId},'person',${ownerId}::uuid,'Personal',${ownerId}::uuid)`;
    for (const code of [await newCode(), (await findCode(personalId))!]) {
      const saved = await version(code, [], null, "item.change", undefined, true);
      await sql`UPDATE code.codes SET active_version_id=${saved.version.id}::uuid,state='active' WHERE id=${code.id}`;
      const versions = [{ codeId: code.id, versionId: saved.version.id }];
      expect(await readCodeVersionCards({ versions }, owner)).toMatchObject({
        items: [{ state: "available", snapshot: { pages: { pages: [{ isRoot: true }, { isRoot: false }] } } }],
      });
      for (const delegated of [false, true]) {
        const guest = context(ownerId);
        if (guest.authority.actor.kind !== "user") throw new Error("Expected person fixture");
        guest.authority.actor.user = { ...guest.authority.actor.user, profile: "guest", roles: ["guest"] };
        if (delegated) {
          guest.authority.credentialKind = "invocation";
          guest.authority.actor.delegation = {
            kind: "invocation",
            callingAppId: "assistant",
            credentialKind: "session",
            invocationId: nextOwnerId,
          };
        }
        for (const knownPages of [[], [saved.version.id]]) {
          expect(await readCodeVersionCards({ versions, knownPages }, guest)).toMatchObject({
            items: [{ state: "available", snapshot: { pages: { pages: [], homeUrl: null } } }],
          });
        }
      }
    }
  });
  test("page handoff preview follows current activity and editor rights through the canonical page selection", async () => {
    const code = await newCode();
    const submitted = await version(code, [], null, "item.change", undefined, true);
    const input = { codeId: code.id, versionId: submitted.version.id };
    expect((await previewCodeActivation(input, createCodeResourceContext(owner, deps.readOwner))).pages).toBeNull();
    await sql`UPDATE code.codes SET state='active',active_version_id=${input.versionId}::uuid WHERE id=${code.id}`;
    const links = (await previewCodeActivation(input, createCodeResourceContext(owner, deps.readOwner))).pages;
    expect(links?.pages.map(({ title, path }) => ({ title, path }))).toEqual([
      { title: "Lieferscheine", path: "/" },
      { title: "Archiv", path: "/archive" },
    ]);
    expect(links?.homeUrl).toBe(`/code/${code.id}/`);
    await sql`UPDATE code.codes SET state='paused' WHERE id=${code.id}`;
    expect((await previewCodeActivation(input, createCodeResourceContext(owner, deps.readOwner))).pages).toBeNull();
    await sql`UPDATE code.codes SET state='active' WHERE id=${code.id}`;
    await sql`UPDATE auth.access SET permission='read' WHERE id IN (SELECT access_id FROM code.shares WHERE code_id=${code.id})`;
    await expect(
      (async () =>
        previewCodeActivation(
          input,
          createCodeResourceContext(owner, async () => null),
        ))(),
    ).rejects.toThrow("Code not found");
  });

  test("page previews require current member/editor rights independently of activation eligibility", async () => {
    for (const kind of ["resource", "app"] as const) {
      const code = await newCode(kind);
      const submitted = await version(code, [], null, "item.change", undefined, true);
      await sql`UPDATE code.codes SET state='active',active_version_id=${submitted.version.id}::uuid WHERE id=${code.id}`;
      const preview = await previewCodeActivation(
        { codeId: code.id, versionId: submitted.version.id },
        createCodeResourceContext(administrator, async () => null),
      );
      expect(preview.allowed).toEqual({ allowed: true });
      expect(preview.pages).toBeNull();
    }
    for (const kind of ["resource", "person"] as const) {
      const code = await newCode(kind);
      const submitted = await version(code, [], null, "item.change", undefined, true);
      await sql`UPDATE code.codes SET state='active',active_version_id=${submitted.version.id}::uuid WHERE id=${code.id}`;
      const guest = context();
      if (guest.authority.actor.kind !== "user") throw new Error("Expected user fixture");
      guest.authority.actor.user.profile = "guest";
      await sql`UPDATE auth.users SET profile='guest' WHERE id=${ownerId}::uuid`;
      try {
        expect(
          (
            await previewCodeActivation(
              { codeId: code.id, versionId: submitted.version.id },
              createCodeResourceContext(guest, deps.readOwner),
            )
          ).pages,
        ).toBeNull();
      } finally {
        await sql`UPDATE auth.users SET profile='user' WHERE id=${ownerId}::uuid`;
      }
    }
  });

  test("lifecycle activation entries have a fixed statement budget", async () => {
    await coreSettings.get("app.timezone");
    const meter = await meterSql();
    try {
      for (const kind of ["person", "resource"] as const) {
        const item = await newCode(kind),
          saved = await version(item);
        const input = { codeId: item.id, versionId: saved.version.id, activationId: crypto.randomUUID() };
        for (const [operation, call] of [
          [
            "preview",
            async () =>
              previewCodeActivation({ codeId: item.id, versionId: saved.version.id }, createCodeResourceContext(owner, deps.readOwner)),
          ],
          ["start", async () => activateCodeVersion(input, createCodeResourceContext(owner, deps.readOwner))],
          [
            "read",
            async () =>
              readCodeActivation({ codeId: item.id, activationId: input.activationId }, createCodeResourceContext(owner, deps.readOwner)),
          ],
          [
            "cancel",
            async () =>
              cancelCodeActivation({ codeId: item.id, activationId: input.activationId }, createCodeResourceContext(owner, deps.readOwner)),
          ],
        ] as const) {
          const statements = await meter.during(call);
          expect(statements).toHaveLength({ preview: 10, start: 17, read: 3, cancel: 9 }[operation]);
          expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
        }
      }
    } finally {
      await meter.close();
    }
  });
  test("lifecycle activation worker entries have a fixed statement budget", async () => {
    const item = await newCode(),
      saved = await version(item);
    const receipt = await start(item, saved.version.id);
    let ownerReads = 0,
      restorations = 0;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () =>
        processCodeActivation(receipt.id, {
          restoreAuthority: async (row) => {
            restorations++;
            return deps.restoreAuthority(row);
          },
          readOwner: async (owner, context) => {
            ownerReads++;
            return deps.readOwner(owner, context);
          },
        }),
      );
      // The switch asks once more for the sign-in and the grants after it took its locks. Only the application is asked once.
      expect(statements).toHaveLength(58);
      expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(2);
      expect(ownerReads).toBe(1);
      expect(restorations).toBe(2);
      expect((await status(item, receipt.id)).state).toBe("active");
    } finally {
      await meter.close();
    }
  });
  test("SQL budget of an open approval card's initial preview and invalidation reload", async () => {
    const code = await newCode();
    const [rule] = await sql<{ value: string }[]>`SELECT value FROM code.policy_rules WHERE row='silent_draft' AND group_id IS NULL`;
    const meter = await meterSql();
    try {
      await sql`UPDATE code.policy_rules SET value='admin' WHERE row='silent_draft' AND group_id IS NULL`;
      const submitted = await version(code);
      await coreSettings.get("app.timezone");
      const generated = explanation.mock.calls.length;
      for (let load = 0; load < 3; load++) {
        const statements = await meter.during(async () => {
          expect(
            await previewCodeActivation(
              { codeId: code.id, versionId: submitted.version.id },
              createCodeResourceContext(owner, deps.readOwner),
            ),
          ).toMatchObject({
            versionId: submitted.version.id,
            readiness: { state: "approval_pending" },
          });
        });
        console.log("SQL BUDGET card preview", statements.length, statements);
        expect(statements).toHaveLength(10);
        expect(explanation.mock.calls).toHaveLength(generated);
      }
    } finally {
      await meter.close();
      await sql`UPDATE code.policy_rules SET value=${rule!.value} WHERE row='silent_draft' AND group_id IS NULL`;
    }
  });
  beforeAll(async () => {
    // These checked fixtures exercise activation; scheduling integration covers the binding runner check.
    serverCheck = spyOn(authoringChecks, "verifyCodeSubmission").mockResolvedValue([]);
    // Submission generates model text. Keep its provider/settings work out of this activation-only fixture.
    explanation = spyOn(explanations, "storeCodeVersionExplanation").mockResolvedValue({ text: "Fictional automation." });
    setSystemTime(fixed);
    database = await useFreshDatabase("core_code_activation");
    // App-owned submissions refresh their owner through the process registry.
    runtime = await startProcessSync({ application: "core" });
    await migrateAuth();
    await migrateEvents();
    await migrateAppEvents();
    readersSpy = spyOn(provider, "readResourcePrincipals").mockImplementation(everybodyReads);
    registrySpy = spyOn(cloudRuntime, "getApp").mockImplementation(readRegistry);
    factsSpy = spyOn(provider, "getCapabilityCodeReadFacts").mockImplementation(async (id) =>
      registeredApps.has(id) ? { inputRefs: {}, typeReaders: {}, publicRoutes: true } : null,
    );
    // These schemas depend only on auth. Keep session-family alterations in
    // order, while independent schemas avoid serial migration round trips.
    await Promise.all([
      (async () => {
        await migrateAppApproval();
        await migratePwa();
      })(),
      migrateSettings(),
      migrateAudit(),
      migrateCode(),
      migrateApprovals(),
      migrateKnownApps(),
    ]);
    // Loading a person by their id reads the state of the app bar.
    await migrateRailPreferences();
    await migrateRailShortcuts();
    await migratePolicy();
    await migrateVersions();
    await migrateActivation();
    // Exercise upgrades before status queries cache the original table result shape.
    await sql`ALTER TABLE code.activations DROP COLUMN cancel_requested`;
    await sql`CREATE INDEX activation_outbox_cleanup ON code.activation_outbox(id) WHERE kind='cleanup'`;
    await migrateActivation();
    expect(await sql`SELECT id FROM code.activations WHERE cancel_requested`).toHaveLength(0);
    expect(
      (await sql<{ index: string | null }[]>`SELECT to_regclass('code.activation_outbox_cleanup')::text AS index`)[0]!.index,
    ).toBeNull();
    for (const id of [ownerId, adminId, nextOwnerId])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,${id},'local','user',${id === adminId})`;
    settingsSpy = spyOn(codeSettings, "get").mockImplementation(async (key) => {
      const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
      if (!definition) throw new Error(`Unexpected setting ${key}`);
      return definition.default;
    });
    catalogSpy = spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue(exampleCatalog);
  });
  beforeAll(async () => {
    await migrateCloudAi();
    await migrateCloudCapabilities();
  });
  beforeEach(() => {
    setSystemTime(fixed);
    registeredApps.clear();
    registeredApps.set(exampleApp.id, exampleApp);
    ownerAdministrator = ownerId;
    revoked = false;
    ownerChecks.length = 0;
  });
  afterAll(async () => {
    serverCheck?.mockRestore();
    explanation?.mockRestore();
    settingsSpy?.mockRestore();
    catalogSpy?.mockRestore();
    readersSpy?.mockRestore();
    registrySpy?.mockRestore();
    factsSpy?.mockRestore();
    setSystemTime();
    await runtime?.stop();
  });

  test("every version-card trigger queues the author and Code without adding client statements to its write", async () => {
    const attachments = await sql<{ table_name: string; trigger_name: string }[]>`
      SELECT t.tgrelid::regclass::text AS table_name,t.tgname AS trigger_name
      FROM pg_trigger t WHERE t.tgfoid='code.version_card_live()'::regprocedure ORDER BY 1,2`;
    expect(attachments).toEqual([
      { table_name: "code.activations", trigger_name: "activation_insert_live" },
      { table_name: "code.activations", trigger_name: "activation_live" },
      { table_name: "code.version_decisions", trigger_name: "decision_live" },
      { table_name: "code.version_revocations", trigger_name: "revocation_live" },
      { table_name: "code.version_withdrawals", trigger_name: "withdrawal_live" },
    ]);
    const code = await newCode();
    const submitted = await version(code, []);
    const versionId = submitted.version.id;
    const activationId = crypto.randomUUID();
    const [submission] = await sql<
      { binding: unknown }[]
    >`SELECT binding FROM code.version_submissions WHERE version_id=${versionId}::uuid`;
    const bound = JSON.stringify(submission!.binding);
    const cases = [
      {
        name: "decision",
        write:
          () => sql`INSERT INTO code.version_decisions(version_id,binding,approved,sole_admin,decided_by,decided_via,auth_epoch,outcome)
          VALUES(${versionId}::uuid,${bound}::text::jsonb,true,true,${ownerId}::uuid,'web',0,'approved')`,
        reset: () => sql`DELETE FROM code.version_decisions WHERE version_id=${versionId}::uuid`,
        disable: () => sql`ALTER TABLE code.version_decisions DISABLE TRIGGER decision_live`,
        enable: () => sql`ALTER TABLE code.version_decisions ENABLE TRIGGER decision_live`,
      },
      {
        name: "withdrawal",
        write: () => sql`INSERT INTO code.version_withdrawals(version_id,withdrawn_by) VALUES(${versionId}::uuid,${ownerId}::uuid)`,
        reset: () => sql`DELETE FROM code.version_withdrawals WHERE version_id=${versionId}::uuid`,
        disable: () => sql`ALTER TABLE code.version_withdrawals DISABLE TRIGGER withdrawal_live`,
        enable: () => sql`ALTER TABLE code.version_withdrawals ENABLE TRIGGER withdrawal_live`,
      },
      {
        name: "revocation",
        write: () => sql`INSERT INTO code.version_revocations(version_id,revoked_by) VALUES(${versionId}::uuid,${ownerId}::uuid)`,
        reset: () => sql`DELETE FROM code.version_revocations WHERE version_id=${versionId}::uuid`,
        disable: () => sql`ALTER TABLE code.version_revocations DISABLE TRIGGER revocation_live`,
        enable: () => sql`ALTER TABLE code.version_revocations ENABLE TRIGGER revocation_live`,
      },
      {
        name: "activation insert",
        write: () => sql`INSERT INTO code.activations(id,code_id,version_id,activating_person,locale,cloud_admin,state)
          VALUES(${activationId}::uuid,${code.id},${versionId}::uuid,${ownerId}::uuid,'de',false,'active')`,
        reset: () => sql`DELETE FROM code.activations WHERE id=${activationId}::uuid`,
        disable: () => sql`ALTER TABLE code.activations DISABLE TRIGGER activation_insert_live`,
        enable: () => sql`ALTER TABLE code.activations ENABLE TRIGGER activation_insert_live`,
      },
      {
        name: "activation update",
        write: () => sql`UPDATE code.activations SET state='active' WHERE id=${activationId}::uuid`,
        reset: () => sql`UPDATE code.activations SET state='pending' WHERE id=${activationId}::uuid`,
        disable: () => sql`ALTER TABLE code.activations DISABLE TRIGGER activation_live`,
        enable: () => sql`ALTER TABLE code.activations ENABLE TRIGGER activation_live`,
      },
    ];
    const meter = await meterSql();
    try {
      for (const entry of cases) {
        if (entry.name === "activation update") await entry.reset();
        await entry.disable();
        let baseline: string[];
        try {
          baseline = await meter.during(async () => {
            await entry.write();
          });
          await entry.reset();
        } finally {
          await entry.enable();
        }
        const before = await sql`SELECT seq FROM events.outbox WHERE app_id='core' AND kind='live'
          AND payload->'d'->>'codeId'=${code.id}`;
        const enabled = await meter.during(async () => {
          await entry.write();
        });
        expect({ path: entry.name, baseline: baseline.length, enabled: enabled.length }).toEqual({
          path: entry.name,
          baseline: 1,
          enabled: 1,
        });
        const after = await sql<{ ordering_key: string; data: unknown }[]>`SELECT ordering_key,payload->'d' AS data
          FROM events.outbox WHERE app_id='core' AND kind='live' AND payload->'d'->>'codeId'=${code.id} ORDER BY seq`;
        expect(after).toHaveLength(before.length + 1);
        expect(after.at(-1)).toMatchObject({ ordering_key: `u:${ownerId}`, data: { codeId: code.id, domains: ["code-versions"] } });
      }
    } finally {
      await meter.close();
    }
  });

  test("activation invalidates the author's card at commit without waiting for chat delivery", async () => {
    const code = await newCode();
    const submitted = await version(code, []);
    const activation = await start(code, submitted.version.id);
    const changes = () => sql`SELECT payload->'d' AS data FROM events.outbox WHERE app_id='core' AND kind='live'
      AND ordering_key=${`u:${ownerId}`} AND payload->'d'->'domains' @> '["code-versions"]'::jsonb ORDER BY seq`;
    const before = await changes();
    await run(activation.id);
    expect((await status(code, activation.id)).state).toBe("active");
    const after = await changes();
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)?.data).toMatchObject({ type: "ai.invalidated", domains: ["code-versions"] });
    await run(activation.id);
    expect(await changes()).toEqual(after);
  });

  test("an admin can replace only the running version reviewed, even if a pause races the worker", async () => {
    createAppEventTestHarness("core", aiCapabilities);
    const dispose = startCodeVersionApprovals();
    const [rule] = await sql<{ value: string }[]>`SELECT value FROM code.policy_rules WHERE row='silent_draft' AND group_id IS NULL`;
    try {
      const code = await newCode();
      const first = await version(code, []);
      await run((await start(code, first.version.id)).id);
      await sql`UPDATE code.policy_rules SET value='admin' WHERE row='silent_draft' AND group_id IS NULL`;
      const next = await version(code, [], first.version.id);
      expect(next.status).toBe("pending");
      const update = (expected: string) =>
        approveAndUpdateCode(next.binding, expected, createCodeResourceContext(administrator, deps.readOwner));
      await expect(update(next.version.id)).rejects.toThrow("running version changed");
      await expect(
        approveAndUpdateCode(next.binding, first.version.id, createCodeResourceContext(owner, deps.readOwner)),
      ).rejects.toThrow();
      expect((await update(first.version.id)).started).toBe(true);
      await expect(update(first.version.id)).rejects.toThrow();
      const queued = await sql<{ id: string }[]>`SELECT id FROM code.activations WHERE version_id=${next.version.id}::uuid`;
      expect(queued).toHaveLength(1);
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${code.id}`;
      await run(queued[0]!.id);
      expect(await status(code, queued[0]!.id)).toMatchObject({ state: "failed", failure: { code: "running_version_changed" } });
      expect(await findCode(code.id)).toMatchObject({ activeVersionId: first.version.id, state: "paused" });
      await sql`UPDATE code.codes SET state='active',pause_reason=NULL WHERE id=${code.id}`;
      const third = await version(code, [], next.version.id);
      expect(
        (await approveAndUpdateCode(third.binding, first.version.id, createCodeResourceContext(administrator, deps.readOwner))).started,
      ).toBe(true);
      const [job] = await sql<{ id: string }[]>`SELECT id FROM code.activations WHERE version_id=${third.version.id}::uuid`;
      await run(job!.id);
      expect(await findCode(code.id)).toMatchObject({ activeVersionId: third.version.id, state: "active" });
      // Paused when the worker starts, and resumed while the application of the event place answers.
      const fourth = await version(code, [], third.version.id, undefined, eventPlace);
      expect(
        (await approveAndUpdateCode(fourth.binding, third.version.id, createCodeResourceContext(administrator, deps.readOwner))).started,
      ).toBe(true);
      const [resumed] = await sql<{ id: string }[]>`SELECT id FROM code.activations WHERE version_id=${fourth.version.id}::uuid`;
      await sql`UPDATE code.codes SET state='paused',pause_reason='manual' WHERE id=${code.id}`;
      await withEventApp(async (app) => {
        app.set(true, async (input) => {
          await sql`UPDATE code.codes SET state='active',pause_reason=NULL WHERE id=${code.id}`;
          return everybodyReads(input);
        });
        await run(resumed!.id);
      });
      expect(await status(code, resumed!.id)).toMatchObject({ state: "active", failure: null });
      expect(await findCode(code.id)).toMatchObject({ activeVersionId: fourth.version.id, state: "active" });
    } finally {
      dispose();
      await sql`UPDATE code.policy_rules SET value=${rule!.value} WHERE row='silent_draft' AND group_id IS NULL`;
    }
  });
  test("legacy mandate keeps its policy, asks for confirmation, and pauses at the next version switch", async () => {
    const code = await newCode();
    const first = await version(code);
    const activation = await start(code, first.version.id);
    await run(activation.id);
    const policy = { version: 1, apps: ["example"], operations: ["capability.query:item.read"], actions: "deny" };
    await sql`UPDATE auth.mandates SET policy=${JSON.stringify(policy)}::text::jsonb
      WHERE workload_id=${first.version.id}`;
    expect((await readCode(code.id, createCodeResourceContext(administrator))).code.needsReconfirmation).toBe(true);
    const [before] = await sql`SELECT id,policy,revision::int,state FROM auth.mandates WHERE workload_id=${first.version.id}`;
    expect(before).toMatchObject({ policy, state: "active" });
    // Submitting alone leaves the old entry and its exact policy in force.
    const next = await version(code, ["A"], first.version.id);
    expect((await sql`SELECT state,policy FROM auth.mandates WHERE id=${before!.id}::uuid`)[0]).toMatchObject({ state: "active", policy });
    const nextActivation = await start(code, next.version.id);
    await run(nextActivation.id);
    expect((await status(code, nextActivation.id)).state).toBe("active");
    expect((await sql`SELECT state,policy,revision::int FROM auth.mandates WHERE id=${before!.id}::uuid`)[0]).toMatchObject({
      state: "paused",
      policy,
      revision: Number(before!.revision) + 1,
    });
    expect((await readCode(code.id, createCodeResourceContext(administrator))).code.needsReconfirmation).toBe(false);
    const [audit] = await sql`SELECT metadata FROM audit.events WHERE action='core.code.activated' AND request_id=${nextActivation.id}`;
    expect(audit?.metadata.pausedLegacyMandateIds).toEqual([before!.id]);
    expect((await sql`SELECT state,policy FROM auth.mandates WHERE workload_id=${next.version.id}`)[0]).toMatchObject({
      state: "active",
      policy: null,
    });
  });

  test.each([true, false])("foreign-place activation checks account readability (allowed=%s)", async (allowed) => {
    const code = await newCode();
    const place = { type: "spaces.space", id: "Spc001" };
    const submitted = await version(code, [], null, "item.change", place);
    await withEventApp(async (app) => {
      app.set(true, async (input) => ({ state: "checked", readable: allowed ? [...input.principals] : [] }));
      const activation = await start(code, submitted.version.id);
      await run(activation.id);
      const result = await status(code, activation.id);
      expect(readersSpy).toHaveBeenCalledWith(
        expect.objectContaining({ ref: place, principals: [{ type: "service_account", serviceAccountId: code.serviceAccountId }] }),
      );
      if (allowed) {
        expect(result.state).toBe("active");
        expect(
          (await sql`SELECT resource_binding FROM events.app_subscriptions WHERE resource_binding->>'key'=${code.id}`)[0]?.resource_binding
            .place,
        ).toEqual(place);
      } else {
        expect(result).toMatchObject({ state: "failed", failure: { code: "FORBIDDEN", target: place } });
        expect(result.failure?.reason).toContain("kann den Ort spaces.space:Spc001 nicht lesen");
        expect(await sql`SELECT id FROM events.app_subscriptions WHERE resource_binding->>'key'=${code.id}`).toHaveLength(0);
        expect((await findCode(code.id))?.activeVersionId).toBeNull();
      }
    });
  });

  test("personal activation creates its owner's version mandate without resource grants", async () => {
    const id = `c_c9p${String(++ordinal).padStart(4, "0")}`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by) VALUES(${id},'person',${ownerId}::uuid,'Personal',${ownerId}::uuid)`;
    const code = (await findCode(id))!,
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    await run(activation.id);
    expect((await status(code, activation.id)).state).toBe("active");
    expect(ownerChecks).toHaveLength(0);
    const [mandate] = await sql<
      { subject_kind: string; subject_user_id: string; policy: unknown }[]
    >`SELECT * FROM auth.mandates WHERE workload_id=${submitted.version.id}`;
    expect(mandate).toMatchObject({ subject_kind: "user", subject_user_id: ownerId });
    expect(mandate!.policy).toBeNull();
    expect(mandate).toMatchObject({ owner_app_id: "runner", state: "active", confirmation_deadline: null });
  });

  test("personal policy-free activation requires the owner's browser, never OAuth, phone or key", async () => {
    const id = `c_c9p${String(++ordinal).padStart(4, "0")}`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by) VALUES(${id},'person',${ownerId}::uuid,'Personal',${ownerId}::uuid)`;
    const code = (await findCode(id))!,
      submitted = await version(code);
    const oauth = context();
    oauth.authority.credentialKind = "oauth";
    oauth.authority.scopes = ["write"];
    oauth.authority.credentialProof = { kind: "oauth", payload: {} };
    await expect(
      (async () =>
        activateCodeVersion(
          { codeId: code.id, versionId: submitted.version.id, activationId: crypto.randomUUID() },
          createCodeResourceContext(oauth),
        ))(),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: "Personal Code activation requires its owner's browser session." });
    expect(
      (await previewCodeActivation({ codeId: code.id, versionId: submitted.version.id }, createCodeResourceContext(oauth))).allowed,
    ).toEqual({
      allowed: false,
      reason: "credential",
    });
    const queued = await start(code, submitted.version.id);
    expect((await cancelCodeActivation({ codeId: code.id, activationId: queued.id }, createCodeResourceContext(oauth))).state).toBe(
      "rolling_back",
    );
    const key = context();
    key.authority.credentialKind = "api_key";
    key.authority.scopes = ["write"];
    const phone = context();
    if (phone.authority.actor.kind === "user") phone.authority.actor.sessionKind = "app";
    for (const invalid of [key, phone]) {
      await expect(
        (async () =>
          activateCodeVersion(
            { codeId: code.id, versionId: submitted.version.id, activationId: crypto.randomUUID() },
            createCodeResourceContext(invalid),
          ))(),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Only a browser session or a personal OAuth credential can activate Code; phone sessions cannot activate.",
      });
    }
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id}`).toHaveLength(0);
  });

  test("explicit reactivation reuses an unchanged mandate but never resumes a separately paused mandate", async () => {
    const code = await newCode(),
      submitted = await version(code, ["A"]),
      first = await start(code, submitted.version.id);
    await run(first.id);
    const again = await start(code, submitted.version.id);
    await run(again.id);
    const firstStatus = await status(code, first.id);
    expect((await status(code, again.id)).mandateId).toBe(firstStatus.mandateId);
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id}`).toHaveLength(1);
    await sql`UPDATE auth.mandates SET state='paused',revision=revision+1 WHERE id=${firstStatus.mandateId}::uuid`;
    const blocked = await start(code, submitted.version.id);
    await run(blocked.id);
    const stopped = await status(code, blocked.id);
    expect(stopped).toMatchObject({ state: "failed", failure: { code: "mandate_inactive" } });
    expect(activationReason(stopped.failure!, "en")).toContain("is paused or has ended");
    expect(activationReason(stopped.failure!, "de")).toContain("ist pausiert oder beendet");
    expect((await sql<{ state: string }[]>`SELECT state FROM auth.mandates WHERE id=${firstStatus.mandateId}::uuid`)[0]!.state).toBe(
      "paused",
    );
  });

  test("phone, service-account, API-key and invocation credentials cannot activate", async () => {
    const code = await newCode(),
      submitted = await version(code);
    const phone: CodeContext = {
      ...owner,
      authority: { ...owner.authority, actor: { kind: "user", user: person(ownerId), sessionKind: "app" } },
    };
    await expect(start(code, submitted.version.id, phone)).rejects.toThrow("phone");
    await expect(
      start(code, submitted.version.id, {
        ...owner,
        authority: {
          ...owner.authority,
          credentialKind: "api_key",
          scopes: ["write"],
          actor: {
            kind: "service_account",
            delegatedUser: person(ownerId),
            scopes: ["write"],
            serviceAccount: {
              id: code.serviceAccountId!,
              name: "CI user",
              owner: { kind: "person", userId: ownerId },
              managedBy: null,
              access: "owner",
              status: "active",
              appId: null,
              resourceType: null,
              resourceId: null,
              createdBy: ownerId,
              createdAt: fixed.toISOString(),
            },
          },
        },
      }),
    ).rejects.toThrow("browser");
    await expect(
      start(code, submitted.version.id, { ...owner, authority: { ...owner.authority, credentialKind: "invocation", scopes: ["write"] } }),
    ).rejects.toThrow("browser");
    await expect(
      start(code, submitted.version.id, { ...owner, authority: { ...owner.authority, credentialKind: "api_key", scopes: ["write"] } }),
    ).rejects.toThrow("browser");
  });

  test("a pending non-admin activation requires a fresh explicit process after administrator promotion", async () => {
    const code = await newCode(),
      submitted = await version(code),
      signIn = await createTestBrowserSignIn(ownerId);
    const signed: CodeContext = {
      ...owner,
      authority: {
        ...owner.authority,
        credentialProof: {
          kind: "session",
          userId: ownerId,
          sid: signIn.sid,
          authEpoch: 0,
          expiresAt: "2099-01-01T00:00:00Z",
        },
      },
    };
    const activation = await start(code, submitted.version.id, signed);
    try {
      await sql`UPDATE auth.users SET admin=TRUE WHERE id=${ownerId}::uuid`;
      await processCodeActivation(activation.id, { readOwner: deps.readOwner });
      expect(await status(code, activation.id)).toMatchObject({ state: "failed", failure: { code: "authority_changed" } });
    } finally {
      await sql`UPDATE auth.users SET admin=FALSE WHERE id=${ownerId}::uuid`;
    }
  });

  test("a cleanup delivery cannot consume a new cleanup request committed before its acknowledgement", async () => {
    const code = await newCode(),
      submitted = await version(code, ["A"]),
      active = await start(code, submitted.version.id);
    await run(active.id);
    const [row] = await sql<
      { id: string; attempts: number; code_id: string; activation_id: null }[]
    >`SELECT * FROM code.activation_outbox WHERE code_id=${code.id} AND kind='cleanup'`;
    expect(row).toBeDefined();
    await codeActivationCleanupOutbox.dispatch(row!, async () => {
      await cleanupCodeActivation(code.id);
      await sql`INSERT INTO code.activation_outbox(code_id,kind) VALUES(${code.id},'cleanup')`;
    });
    expect(await sql`SELECT id FROM code.activation_outbox WHERE code_id=${code.id} AND kind='cleanup'`).toHaveLength(1);
  });

  test("old versions retain their entry until their last queued or running run finishes", async () => {
    const code = await newCode(),
      first = await version(code, ["A"]),
      active = await start(code, first.version.id);
    await run(active.id);
    const [runRow] = await sql<
      { id: string }[]
    >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,payload_bytes,calls_limit,created_at)
      VALUES(${code.id},${first.version.id}::uuid,'manual','run',1024,10,${fixed}) RETURNING id`;
    const next = await version(code, ["B"], first.version.id),
      activation = await start(code, next.version.id);
    await run(activation.id);
    await expect(cleanupCodeActivation(code.id)).rejects.toThrow("draining");
    await sql`UPDATE code.runs SET state='succeeded',ended_at=${fixed} WHERE id=${runRow!.id}::uuid`;
    await cleanupCodeActivation(code.id);
    expect((await sql<{ state: string }[]>`SELECT state FROM auth.mandates WHERE workload_id=${first.version.id}`)[0]!.state).toBe(
      "revoked",
    );
  });

  test("the version list says when each version ran: from its switch-on until the next one, the running one open-ended", async () => {
    const code = await newCode(),
      first = await version(code, ["A"]),
      firstOn = await start(code, first.version.id);
    await run(firstOn.id);
    const next = await version(code, ["B"], first.version.id),
      nextOn = await start(code, next.version.id);
    await run(nextOn.id);
    const never = await version(code, ["C"], next.version.id);
    const switched = await sql<{ version_id: string; updated_at: Date }[]>`SELECT version_id,updated_at FROM code.activations
      WHERE code_id=${code.id} AND state='active'`;
    const at = (id: string) => switched.find((row) => row.version_id === id)!.updated_at.toISOString();
    const listed = (await listCodeVersions({ codeId: code.id, limit: 20 }, createCodeResourceContext(owner))).items;
    const ran = (id: string) => listed.find((item) => item.version.id === id)?.active;
    expect(ran(next.version.id)).toEqual({ from: at(next.version.id), until: null });
    expect(ran(first.version.id)).toEqual({ from: at(first.version.id), until: at(next.version.id) });
    expect(ran(never.version.id)).toBeNull();
  });

  test("activation and preview never ask target apps; the preview asks the owner's reader once, with the person's own rights", async () => {
    const code = await newCode();
    const submitted = await version(code, ["A", "B"]);
    const placeReads: CodeContext[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          throw new Error("No target requests during activation");
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      const preview = await previewCodeActivation(
        { codeId: code.id, versionId: submitted.version.id },
        createCodeResourceContext(owner, async (asked, ctx) => {
          expect(asked).toEqual(code.owner);
          placeReads.push(ctx);
          return { title: "Owner", admin: false };
        }),
      );
      expect(preview).not.toHaveProperty("rows");
      // Only the owner's own reader, once, as the viewing person: no service account and no administrator path.
      expect(placeReads).toHaveLength(1);
      expect(placeReads[0]!.authority).toEqual(owner.authority);
      expect(Object.isFrozen(placeReads[0]!.authority)).toBe(true);
      // The card lists the Code page's targets from registry manifests: the own place first, every target new.
      if (code.owner.kind !== "resource") throw new Error("Expected resource Code");
      const target = (id: string, own: boolean) =>
        expect.objectContaining({ ref: { type: "example.item", id }, typeTitle: "Item", own, href: null });
      expect(preview.targets).toEqual([
        { target: target(code.owner.ref.id, true), operations: [], isNew: false },
        { target: target("A", false), operations: ["example.item.change"], isNew: true },
        { target: target("B", false), operations: ["example.item.change"], isNew: true },
      ]);
      expect(preview.operationLabels).toEqual({ "example.item.change": { title: expect.any(String), app: "Example" } });
      const activation = await start(code, submitted.version.id);
      await run(activation.id);
      expect((await status(code, activation.id)).state).toBe("active");
      expect((await findCode(code.id))!.activeVersionId).toBe(submitted.version.id);
      const [entry] = await sql`SELECT * FROM auth.mandates WHERE workload_id=${submitted.version.id}`;
      expect(entry).toMatchObject({
        owner_app_id: "runner",
        subject_service_account_id: code.serviceAccountId,
        policy: null,
        state: "active",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(ownerChecks.length).toBeGreaterThan(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });
  type OwnerAnswer = () => Promise<{ title: string; admin: boolean } | null>;
  const placeCases: [string, OwnerAnswer, { title: string; typeTitle: string; href: null } | null][] = [
    ["may read", async () => ({ title: "Lager Nord", admin: false }), { title: "Lager Nord", typeTitle: "Item", href: null }],
    ["may not read", async () => null, null],
    [
      "reader unreachable",
      async () => {
        throw new CodeOwnerUnavailableError("Code owner reader unavailable");
      },
      null,
    ],
    ["reader too slow", () => new Promise<never>(() => {}), null],
  ];
  test.each(placeCases)("the card names the own place only for a person who may read it (%s)", async (_case, answer, place) => {
    const code = await newCode(),
      submitted = await version(code);
    // The Code account keeps the title its creator could read; it is never shown in someone else's preview.
    await sql`UPDATE auth.service_accounts SET title='Stored account title' WHERE id=${code.serviceAccountId}::uuid`;
    let reads = 0;
    const preview = await previewCodeActivation(
      { codeId: code.id, versionId: submitted.version.id },
      createCodeResourceContext(owner, () => {
        reads++;
        return answer();
      }),
    );
    expect(reads).toBe(1);
    expect(preview.place).toEqual(place);
    // Without a title the own place stays a target like any other: type and ID, and the card shows no error.
    expect(preview.readiness).toEqual({ state: "ready" });
    expect(preview.targets?.[0]?.target).toMatchObject({ own: true, title: "", typeTitle: "Item" });
    expect(JSON.stringify(preview)).not.toContain("Stored account title");
  });
  test("an owner manager without a Code share is authorized and named by the same single reader answer", async () => {
    const code = await newCode(),
      submitted = await version(code);
    const reads: string[] = [];
    const preview = await previewCodeActivation(
      { codeId: code.id, versionId: submitted.version.id },
      createCodeResourceContext(context(nextOwnerId), async (_owner, ctx) => {
        reads.push(ctx.authority.accessSubject.type === "user" ? ctx.authority.accessSubject.userId : "");
        return { title: "Lager Nord", admin: true };
      }),
    );
    expect(reads).toEqual([nextOwnerId]);
    expect(preview.place).toEqual({ title: "Lager Nord", typeTitle: "Item", href: null });
  });
  test("a request that ends while the owner's reader is asked stops waiting for the place at once", async () => {
    const code = await newCode(),
      submitted = await version(code);
    const ended = new AbortController();
    let reads = 0;
    await expect(
      (async () =>
        previewCodeActivation(
          { codeId: code.id, versionId: submitted.version.id },
          createCodeResourceContext({ ...owner, signal: ended.signal }, () => {
            reads++;
            ended.abort();
            return new Promise<never>(() => {});
          }),
        ))(),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toBe(1);
  });
  test("an owner-only viewer can retry the preview after the owner reader times out", async () => {
    const code = await newCode(),
      submitted = await version(code);
    const viewer = context(nextOwnerId);
    const role = spyOn(auth, "requireRole").mockReturnValue(async (_c, next) => next());
    const authority = spyOn(auth, "getAuthority").mockReturnValue(viewer.authority);
    const reader = spyOn(access, "readCodeOwner")
      .mockImplementationOnce(() => new Promise<never>(() => {}))
      .mockResolvedValueOnce({ title: "Owner", admin: true });
    try {
      const routes = createCodeActivationRoutes();
      const request = () =>
        routes.request("/activation/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ codeId: code.id, versionId: submitted.version.id }),
        });
      const unavailable = await request();
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toEqual({
        code: "code_owner_unavailable",
        message: "Code owner is temporarily unavailable. Try again.",
      });
      const retry = await request();
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ data: { codeId: code.id, place: { title: "Owner" } } });
      expect(reader).toHaveBeenCalledTimes(2);
    } finally {
      role.mockRestore();
      authority.mockRestore();
      reader.mockRestore();
    }
  });
  test("an explicit Code editor cannot bypass the current owner manager check", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    ownerAdministrator = nextOwnerId;
    await run(activation.id);
    expect(await status(code, activation.id)).toMatchObject({ state: "failed", failure: { code: "not_owner_manager", target: null } });
    expect((await findCode(code.id))!.activeVersionId).toBeNull();
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id}`).toHaveLength(0);
  });
  test("owner unavailability retries without changing the active version; revoked authority stops it", async () => {
    const code = await newCode(),
      first = await version(code),
      active = await start(code, first.version.id);
    await run(active.id);
    const next = await version(code, ["C"], first.version.id),
      activation = await start(code, next.version.id);
    expect(await sql`SELECT access_id FROM code.shares WHERE code_id=${code.id}`).toHaveLength(1);
    const unavailable = new CodeOwnerUnavailableError("Owner offline");
    const meter = await meterSql();
    try {
      const waiting = await meter.during(async () => {
        const attempt = processCodeActivation(activation.id, {
          ...deps,
          readOwner: async () => {
            throw unavailable;
          },
        });
        await expect(attempt).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
        await expect(attempt).rejects.toThrow(unavailable.message);
      });
      expect(waiting.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
      expect(await status(code, activation.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry" } });
      expect((await findCode(code.id))!.activeVersionId).toBe(first.version.id);
      expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${next.version.id}`).toHaveLength(0);
      ownerChecks.length = 0;
      const recovered = await meter.during(() => run(activation.id));
      expect(recovered.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(2);
      expect(ownerChecks).toEqual([ownerId]);
      expect(await status(code, activation.id)).toMatchObject({ state: "active", failure: null });
      expect((await findCode(code.id))!.activeVersionId).toBe(next.version.id);
      const later = await version(code, ["D"], next.version.id),
        revokedActivation = await start(code, later.version.id);
      revoked = true;
      await run(revokedActivation.id);
      expect(await status(code, revokedActivation.id)).toMatchObject({ state: "failed", failure: { code: "authority_revoked" } });
      expect((await findCode(code.id))!.activeVersionId).toBe(next.version.id);
    } finally {
      await meter.close();
    }
  });
  /** A person with a real browser sign-in, who manages the object unless `ownerAdministrator` says otherwise. */
  async function signedIn(name: string) {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name)
      VALUES(${`activator-${++ordinal}`},'local','user',${name}) RETURNING id`;
    return { id: row!.id, signed: await newSession(row!.id) };
  }
  async function newSession(id: string): Promise<CodeContext> {
    const { sid } = await createTestBrowserSignIn(id);
    const [family] = await sql<{ epoch: number }[]>`SELECT auth_epoch::int AS epoch FROM auth.session_families WHERE sid=${sid}::uuid`;
    const base = context(id);
    return {
      ...base,
      authority: {
        ...base.authority,
        credentialProof: { kind: "session", userId: id, sid, authEpoch: family!.epoch, expiresAt: "2099-01-01T00:00:00Z" },
      },
    };
  }
  /** Restores the real sign-in from the database. Only the application of the owner is replaced. */
  const work = (id: string) => processCodeActivation(id, { readOwner: deps.readOwner });
  const reasons = async (code: Code, id: string) => {
    const read = async (locale: string) =>
      (await readCodeActivation({ codeId: code.id, activationId: id }, createCodeResourceContext({ ...administrator, locale }))).failure
        ?.reason;
    return { en: await read("en"), de: await read("de") };
  };
  const nothingChanged = async (code: Code, versionId: string) => {
    expect((await findCode(code.id))?.activeVersionId).toBeNull();
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${versionId}`).toHaveLength(0);
    expect(await sql`SELECT id FROM events.app_subscriptions WHERE resource_binding->>'key'=${code.id}`).toHaveLength(0);
  };
  // `undo` makes the person able to activate again. After a sign-out only a new session does, so it returns one.
  const stops: {
    why: string;
    code: string;
    stop: (id: string) => Promise<unknown>;
    undo: (id: string) => Promise<unknown>;
    signInAgain?: true;
    says: RegExp;
  }[] = [
    {
      why: "the person is locked",
      code: "person_inactive",
      stop: (id: string) => sql`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`,
      undo: (id: string) => sql`UPDATE auth.users SET status='active' WHERE id=${id}::uuid`,
      says: /locked, has expired or no longer exists/,
    },
    {
      why: "the person reached the end date",
      code: "person_inactive",
      stop: (id: string) => sql`UPDATE auth.users SET account_expires='2026-10-01T00:00:00Z' WHERE id=${id}::uuid`,
      undo: (id: string) => sql`UPDATE auth.users SET account_expires=NULL WHERE id=${id}::uuid`,
      says: /locked, has expired or no longer exists/,
    },
    {
      why: "the person signed out everywhere",
      code: "authority_revoked",
      // Signing out everywhere moves this number on, and it never goes back.
      stop: (id: string) => sql`UPDATE auth.users SET auth_epoch=auth_epoch+1 WHERE id=${id}::uuid`,
      undo: async () => {},
      signInAgain: true,
      says: /sign-in of the person .* has ended/,
    },
    {
      why: "the person no longer manages the object",
      code: "not_owner_manager",
      stop: async () => {
        ownerAdministrator = ownerId;
      },
      undo: async (id: string) => {
        ownerAdministrator = id;
      },
      says: /does not manage the place/,
    },
  ];
  test.each(stops)(
    "a waiting activation stops when $why, and the same person starts it again",
    async ({ code: failure, stop, undo, signInAgain, says }) => {
      const code = await newCode(),
        submitted = await version(code),
        { id, signed } = await signedIn("Activator");
      await share(code.id, id);
      ownerAdministrator = id;
      const waiting = await start(code, submitted.version.id, signed);
      await stop(id);
      await work(waiting.id);
      expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: failure } });
      await nothingChanged(code, submitted.version.id);
      const told = await reasons(code, waiting.id);
      expect(told.en).toMatch(says);
      expect(told.de).toMatch(/neu starten|Verwalten/);
      await undo(id);
      // The stopped one stays stopped; only a new start goes on.
      await work(waiting.id);
      await nothingChanged(code, submitted.version.id);
      if (signInAgain) {
        const old = await start(code, submitted.version.id, signed);
        await work(old.id);
        expect(await status(code, old.id)).toMatchObject({ state: "failed", failure: { code: failure } });
        await nothingChanged(code, submitted.version.id);
      }
      const again = await start(code, submitted.version.id, signInAgain ? await newSession(id) : signed);
      await work(again.id);
      expect(await status(code, again.id)).toMatchObject({ state: "active", failure: null });
    },
  );
  test("another person starts again what stopped because the first one was deleted, with rights of their own", async () => {
    const code = await newCode(),
      submitted = await version(code),
      first = await signedIn("First"),
      second = await signedIn("Second");
    for (const { id } of [first, second]) await share(code.id, id);
    ownerAdministrator = first.id;
    const waiting = await start(code, submitted.version.id, first.signed);
    await sql`DELETE FROM auth.users WHERE id=${first.id}::uuid`;
    ownerAdministrator = second.id;
    await work(waiting.id);
    expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: "person_inactive" } });
    await nothingChanged(code, submitted.version.id);
    // Taking up the identity of the stopped one is refused: nobody continues with the rights of another person.
    await expect(
      activateCodeVersion(
        { codeId: code.id, versionId: submitted.version.id, activationId: waiting.id },
        createCodeResourceContext(second.signed),
      ),
    ).rejects.toThrow("another request");
    const again = await start(code, submitted.version.id, second.signed);
    await work(again.id);
    expect((await status(code, again.id)).state).toBe("active");
    const [entry] = await sql`SELECT actor_user_id FROM audit.events WHERE action='core.code.activated' AND target_id=${code.id}`;
    expect(entry).toEqual({ actor_user_id: second.id });
  });
  test("a person who is locked while the switch waits for its locks switches nothing on", async () => {
    const code = await newCode(),
      submitted = await version(code),
      { id, signed } = await signedIn("Activator");
    await share(code.id, id);
    ownerAdministrator = id;
    const waiting = await start(code, submitted.version.id, signed);
    // The first check still reads an active person. Then the switch waits for the row and reads it again.
    await inLockOrder((holder) => holder`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`, [() => work(waiting.id)]);
    expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: "person_inactive" } });
    await nothingChanged(code, submitted.version.id);
  });
  /** Moves the clock once the switch waits for what `lock` holds, past the time for which an answer of the owner counts. */
  const waitTooLong = async (lock: Parameters<typeof inLockOrder>[0], attempt: () => Promise<void>, meanwhile = () => {}) => {
    const [outcome] = await inLockOrder(lock, [
      () =>
        attempt().then(
          () => null,
          (error: unknown) => error,
        ),
      async () => {
        setSystemTime(new Date(fixed.getTime() + 5_001));
        meanwhile();
        return null;
      },
    ]);
    return outcome;
  };
  const switchLocks: { what: string; lock: (holder: typeof sql, person: string, versionId: string) => Promise<unknown> }[] = [
    { what: "the person", lock: (holder, id) => holder`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE` },
    {
      what: "the mandate",
      lock: (holder, _id, versionId) => holder`SELECT id FROM auth.mandates WHERE workload_id=${versionId} FOR UPDATE`,
    },
    { what: "its last entry", lock: (holder) => holder`LOCK TABLE audit.events IN SHARE ROW EXCLUSIVE MODE` },
  ];
  for (const { what, lock } of switchLocks)
    test.each(["keeps", "loses"])(`a switch that waited too long for ${what} asks again, and the person %s Manage`, async (how) => {
      const code = await newCode(),
        first = await version(code),
        second = await version(code, ["C"], first.version.id),
        { id, signed } = await signedIn("Activator");
      await share(code.id, id);
      ownerAdministrator = id;
      // Going back to the first version finds its mandate, so the switch waits for that row as well.
      for (const { version: saved } of [first, second]) await work((await start(code, saved.id, signed)).id);
      const waiting = await start(code, first.version.id, signed);
      const stored = async () => ({
        active: (await findCode(code.id))?.activeVersionId,
        mandates: [
          ...(await sql`SELECT id,state,revision::int FROM auth.mandates
            WHERE workload_id IN (${first.version.id},${second.version.id}) ORDER BY id`),
        ],
        entries: [...(await sql`SELECT action FROM audit.events WHERE request_id=${waiting.id} AND action='core.code.activated'`)],
      });
      const before = await stored();
      expect(before).toMatchObject({ active: second.version.id, mandates: [{ state: "active" }, { state: "active" }], entries: [] });
      ownerChecks.length = 0;
      const outcome = await waitTooLong(
        (holder) => lock(holder, id, first.version.id),
        () => work(waiting.id),
        () => {
          if (how === "loses") ownerAdministrator = ownerId;
        },
      );
      // The outbox runs an attempt again after an error, without a person.
      expect(outcome).toBeInstanceOf(Error);
      expect(await status(code, waiting.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry" } });
      expect(await stored()).toEqual(before);
      await work(waiting.id);
      expect(ownerChecks).toEqual([id, id]);
      if (how === "loses") {
        expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: "not_owner_manager" } });
        expect(await stored()).toEqual(before);
      } else {
        expect(await status(code, waiting.id)).toMatchObject({ state: "active", failure: null });
        expect((await findCode(code.id))?.activeVersionId).toBe(first.version.id);
      }
    });
  test("a switch that waited too long for its approved version takes everything back and asks again", async () => {
    const code = await newCode(),
      submitted = await version(code),
      versionId = submitted.version.id;
    // As an approval stores it: the decision, and this version as the one that the next is compared with.
    await sql`INSERT INTO code.version_decisions(version_id,binding,approved,sole_admin,decided_by,decided_via,auth_epoch,outcome)
      VALUES(${versionId}::uuid,${JSON.stringify(submitted.binding)}::text::jsonb,true,false,${adminId}::uuid,'web',0,'approved')`;
    await recordCodeVersionBaseline(code.id, versionId, sql);
    const waiting = await start(code, versionId);
    const outcome = await waitTooLong(
      (holder) => holder`SELECT id FROM code.versions WHERE id=${versionId}::uuid FOR UPDATE`,
      () => run(waiting.id),
    );
    expect(outcome).toBeInstanceOf(Error);
    expect(await status(code, waiting.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry" } });
    await nothingChanged(code, versionId);
    expect(await sql`SELECT id FROM audit.events WHERE request_id=${waiting.id} AND action='core.code.activated'`).toHaveLength(0);
    await run(waiting.id);
    expect(ownerChecks).toEqual([ownerId, ownerId]);
    expect(await status(code, waiting.id)).toMatchObject({ state: "active", failure: null });
  });
  test("a person who is locked while the switch waits too long is refused, not asked again", async () => {
    const code = await newCode(),
      submitted = await version(code),
      { id, signed } = await signedIn("Activator");
    await share(code.id, id);
    ownerAdministrator = id;
    const waiting = await start(code, submitted.version.id, signed);
    const outcome = await waitTooLong(
      (holder) => holder`UPDATE auth.users SET status='locked' WHERE id=${id}::uuid`,
      () => work(waiting.id),
    );
    expect(outcome).toBeNull();
    expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: "person_inactive" } });
    await nothingChanged(code, submitted.version.id);
  });
  test.each([
    { who: "a Cloud administrator", kind: "resource" as const, by: administrator, id: adminId },
    { who: "the owner of personal Code", kind: "person" as const, by: owner, id: ownerId },
  ])("the switch of $who waits just as long and goes on at once", async ({ kind, by, id }) => {
    const code = await newCode(kind),
      submitted = await version(code),
      waiting = await start(code, submitted.version.id, by);
    const outcome = await waitTooLong(
      (holder) => holder`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE`,
      () => run(waiting.id),
    );
    expect(outcome).toBeNull();
    expect(ownerChecks).toEqual([]);
    const [stored] = await sql`SELECT state FROM code.activations WHERE id=${waiting.id}::uuid`;
    expect(stored).toEqual({ state: "active" });
  });
  test("an owner application that needs long for its answer does not hold up the switch", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    await processCodeActivation(activation.id, {
      ...deps,
      readOwner: async (...args) => {
        setSystemTime(new Date(fixed.getTime() + 60_000));
        return deps.readOwner(...args);
      },
    });
    expect((await status(code, activation.id)).state).toBe("active");
  });
  test("two people who activate at the same moment each use only their own rights", async () => {
    const code = await newCode(),
      submitted = await version(code),
      manager = await signedIn("Manager"),
      editor = await signedIn("Editor");
    for (const { id } of [manager, editor]) await share(code.id, id);
    ownerAdministrator = manager.id;
    const [allowed, refused] = await Promise.all([
      start(code, submitted.version.id, manager.signed),
      start(code, submitted.version.id, editor.signed),
    ]);
    // Two workers at once: one Code is switched by one of them, and the outbox gives the other one its turn later.
    for (const attempt of await Promise.allSettled([work(allowed.id), work(refused.id)]))
      if (attempt.status === "rejected") expect(String(attempt.reason)).toContain("activation_busy");
    for (const { id } of [allowed, refused]) await work(id);
    expect((await status(code, allowed.id)).state).toBe("active");
    expect(await status(code, refused.id)).toMatchObject({ state: "failed", failure: { code: "not_owner_manager" } });
    expect((await findCode(code.id))?.activeVersionId).toBe(submitted.version.id);
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id} AND state='active'`).toHaveLength(1);
  });
  test.each([
    { listed: true, where: "in the application list" },
    { listed: false, where: "that was never stored in the application list" },
  ])("an application that restarts makes the activation wait; one that was removed stops it ($where)", async ({ listed }) => {
    const code = await newCode(),
      submitted = await version(code),
      { id, signed } = await signedIn("Activator");
    await share(code.id, id);
    const waiting = await start(code, submitted.version.id, signed);
    await withOwnerApp(async (app) => {
      // The registry does not have the application right now, so nobody can say who manages the object.
      await app.says(code, "yes");
      registeredApps.clear();
      if (listed) await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
      await expect(processCodeActivation(waiting.id)).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
      expect(await status(code, waiting.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry" } });
      expect((await reasons(code, waiting.id)).de).toContain("versucht es von selbst weiter");
      await app.says(code, "yes");
      await processCodeActivation(waiting.id);
      expect((await status(code, waiting.id)).state).toBe("active");
      const next = await start(code, submitted.version.id, signed);
      registeredApps.clear();
      await hideKnownApp("example");
      await processCodeActivation(next.id);
      expect(await status(code, next.id)).toMatchObject({ state: "failed", failure: { code: "not_owner_manager" } });
    });
  });
  /** `no`: it refuses and restarts right after. `silent`: nobody answers. `back`: away for one reading, there for the next. */
  type Answer = "yes" | "no" | "silent" | "back";
  /** Uses the real reading of the owner. Only the registry and the call to the application are replaced. */
  async function withOwnerApp(use: (app: { says: (code: Code, answer: Answer) => Promise<void> }) => Promise<void>) {
    let answer: Answer = "yes",
      ownerApp = "example",
      once: RegisteredApp | null | undefined;
    registrySpy.mockImplementation(async (id) => {
      if (id !== ownerApp || once === undefined) return readRegistry(id);
      const first = once;
      once = undefined;
      return first;
    });
    catalogSpy.mockImplementation(async (id) =>
      (await cloudRuntime.getApp(id)) ? exampleCatalog : { ok: true, data: null, absent: true },
    );
    const reader = spyOn(provider, "invokeCapabilityWithDataSchema").mockImplementation(async (_invocation, schema) =>
      answer === "silent"
        ? { ok: false, error: { code: "APP_UNAVAILABLE", message: "offline", status: 503 } }
        : {
            ok: true,
            data: {
              data: schema.parse({ view: { title: "Owner", permission: answer === "no" ? "read" : "admin" } }),
            },
          },
    );
    const withdraw = () => sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM auth.app_access WHERE app_id=${ownerApp})`;
    try {
      await use({
        says: async (code, next) => {
          answer = next;
          ownerApp = code.owner.kind === "app" ? code.owner.appId : "example";
          const managed = { ...exampleApp, id: ownerApp, access: { kind: "grants" as const } };
          const there = next === "yes" || next === "back" || (next === "silent" && code.owner.kind === "resource");
          if (there) registeredApps.set(ownerApp, managed);
          else registeredApps.delete(ownerApp);
          once = next === "no" ? managed : next === "back" ? null : undefined;
          await withdraw();
          if (next === "no") return;
          await sql`INSERT INTO auth.app_access_state(app_id) VALUES(${ownerApp}) ON CONFLICT DO NOTHING`;
          const [grant] = await sql<
            { id: string }[]
          >`INSERT INTO auth.access(user_id,permission) VALUES(${ownerId}::uuid,'admin') RETURNING id`;
          await sql`INSERT INTO auth.app_access(app_id,access_id) VALUES(${ownerApp},${grant!.id}::uuid)`;
        },
      });
    } finally {
      await withdraw();
      await sql`DELETE FROM core.known_apps WHERE id='example'`;
      reader.mockRestore();
      registrySpy.mockImplementation(readRegistry);
      catalogSpy.mockReset().mockResolvedValue(exampleCatalog);
    }
  }
  const waits = "waiting, then active",
    notManager = "failed not_owner_manager",
    notReadable = "failed FORBIDDEN example.item:place";
  // First a no about the person, then a no about the place, then whoever gave no answer. Rows: the owner. Columns: the place.
  const decisions: Record<Answer, Record<Answer, string>> = {
    yes: { yes: "active", no: notReadable, silent: waits, back: waits },
    no: { yes: notManager, no: notManager, silent: notManager, back: notManager },
    silent: { yes: waits, no: notReadable, silent: waits, back: waits },
    back: { yes: waits, no: notReadable, silent: waits, back: waits },
  };
  test.each(["resource", "app"] as const)(
    "a no of the owner or of an event place counts, and a missing answer waits (Code of a %s)",
    async (kind) => {
      const answers = ["yes", "no", "silent", "back"] as const;
      const seen: Record<string, Record<string, string>> = {};
      await withOwnerApp(async (app) => {
        await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
        try {
          for (const ownerSays of answers) {
            for (const placeSays of answers) {
              registeredApps.set("example", exampleApp);
              // An application owns at most one Code, so every row has an application of its own.
              const ownerApp = `owner-${kind}-${ownerSays}-${placeSays}`;
              registeredApps.set(ownerApp, { ...exampleApp, id: ownerApp });
              await sql`INSERT INTO core.known_apps(id,name) VALUES(${ownerApp},'Owner')`;
              const code = await newCode(kind, ownerApp),
                submitted = await version(code, [], null, undefined, eventPlace),
                activation = await start(code, submitted.version.id);
              readersSpy.mockImplementation(async (input) => {
                if (placeSays === "yes") return everybodyReads(input);
                if (placeSays === "no") return nobodyReads(input);
                if (placeSays === "back") registeredApps.set("example", exampleApp);
                throw new Error("registry entry unavailable");
              });
              if (placeSays === "silent" || placeSays === "back") registeredApps.clear();
              let asked = false;
              const attempt = (ownerAnswer: Answer) =>
                processCodeActivation(activation.id, {
                  restoreAuthority: async (row) => {
                    // The owner is asked right after this, for the first time in this attempt.
                    if (!asked) await app.says(code, ownerAnswer);
                    asked = true;
                    return deps.restoreAuthority(row);
                  },
                });
              const failed = await attempt(ownerSays).then(
                () => false,
                () => true,
              );
              const read = await status(code, activation.id);
              const place = read.failure?.target ? ` ${read.failure.target.type}:${read.failure.target.id}` : "";
              let result = read.state === "failed" ? `failed ${read.failure?.code}${place}` : read.state;
              // Only an attempt that throws comes back.
              expect(failed).toBe(read.state === "waiting");
              if (read.state !== "active") await nothingChanged(code, submitted.version.id);
              if (read.state === "waiting") {
                expect(read.failure).toMatchObject({ code: "activation_retry", target: null });
                readersSpy.mockImplementation(everybodyReads);
                asked = false;
                await attempt("yes");
                result += `, then ${(await status(code, activation.id)).state}`;
              }
              seen[ownerSays] = { ...seen[ownerSays], [placeSays]: result };
            }
          }
        } finally {
          readersSpy.mockImplementation(everybodyReads);
          await sql`DELETE FROM core.known_apps WHERE id LIKE 'owner-%'`;
        }
      });
      expect(seen).toEqual(decisions);
    },
  );
  test("a person who may not use the application of the owner is refused, also when it restarts right after", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    await withOwnerApp(async (app) => {
      await app.says(code, "yes");
      await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
      catalogSpy.mockImplementation(async () => {
        registeredApps.clear();
        return { ok: true, data: null };
      });
      await processCodeActivation(activation.id, { restoreAuthority: deps.restoreAuthority });
      expect(await status(code, activation.id)).toMatchObject({ state: "failed", failure: { code: "not_owner_manager" } });
    });
  });
  const known: { what: string; code: string; stop: (code: Code, versionId: string, activationId: string) => Promise<unknown> }[] = [
    {
      what: "its version needs an approval now",
      code: "code_approval_required",
      stop: () => sql`UPDATE code.policy_rules SET value='admin' WHERE row='silent_draft' AND group_id IS NULL`,
    },
    {
      what: "another version runs than the one to replace",
      code: "running_version_changed",
      stop: (_code, _versionId, id) =>
        sql`UPDATE code.activations SET authority=authority||${JSON.stringify({ replaceVersionId: crypto.randomUUID() })}::text::jsonb
          WHERE id=${id}::uuid`,
    },
    {
      what: "its mandate is paused",
      code: "mandate_inactive",
      stop: (_code, versionId) =>
        sql`UPDATE auth.mandates SET state='paused',revision=revision+1 WHERE workload_type='code.version' AND workload_id=${versionId}`,
    },
  ];
  test.each(known)("an activation stops although the application of the owner does not answer: $what", async ({ code: reason, stop }) => {
    const code = await newCode(),
      submitted = await version(code);
    await run((await start(code, submitted.version.id)).id);
    const activation = await start(code, submitted.version.id);
    const [rule] = await sql<{ value: string }[]>`SELECT value FROM code.policy_rules WHERE row='silent_draft' AND group_id IS NULL`;
    try {
      await stop(code, submitted.version.id, activation.id);
      await withOwnerApp(async (app) => {
        await app.says(code, "silent");
        await processCodeActivation(activation.id, { restoreAuthority: deps.restoreAuthority });
      });
      expect(await status(code, activation.id)).toMatchObject({ state: "failed", failure: { code: reason, target: null } });
    } finally {
      await sql`UPDATE code.policy_rules SET value=${rule!.value} WHERE row='silent_draft' AND group_id IS NULL`;
    }
  });
  /** Whether the application of an event place is there, and what it says about the account of the Code. */
  async function withEventApp<T>(
    use: (app: { set: (registered: boolean, read: typeof everybodyReads) => void }) => Promise<T>,
  ): Promise<T> {
    try {
      return await use({
        set: (registered, read) => {
          if (registered) registeredApps.set(exampleApp.id, exampleApp);
          else registeredApps.clear();
          readersSpy.mockImplementation(read);
        },
      });
    } finally {
      readersSpy.mockImplementation(everybodyReads);
      await sql`DELETE FROM core.known_apps WHERE id='example'`;
    }
  }
  const fails =
    (message: string): typeof everybodyReads =>
    async () => {
      throw new Error(message);
    };
  const eventPlace = { type: "example.item", id: "place" };
  const nobodyReads: typeof everybodyReads = async () => ({ state: "checked", readable: [] });
  const away: { why: string; kind: "resource" | "person"; present: boolean; listed?: false; read: typeof everybodyReads }[] = [
    {
      why: "Core has no sign-in for it yet",
      kind: "resource",
      present: true,
      read: async () => ({ state: "not_configured", reason: "no_credential" }),
    },
    { why: "its application does not answer", kind: "resource", present: true, read: fails("APP_UNAVAILABLE") },
    { why: "its application restarts", kind: "resource", present: false, read: fails("registry entry unavailable") },
    { why: "its application restarts, for personal Code", kind: "person", present: false, read: everybodyReads },
    {
      why: "its application is not running and was never stored in the application list",
      kind: "resource",
      present: false,
      listed: false,
      read: fails("registry entry unavailable"),
    },
  ];
  test.each(away)("an event place that cannot be checked because $why makes the activation wait until it can", async (from) => {
    const code = await newCode(from.kind),
      submitted = await version(code, [], null, undefined, eventPlace),
      waiting = await start(code, submitted.version.id);
    await withEventApp(async (app) => {
      if (from.listed !== false) await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
      app.set(from.present, from.read);
      await expect(run(waiting.id)).rejects.toBeInstanceOf(CodeEventPlaceUnavailableError);
      expect(await status(code, waiting.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry", target: null } });
      await nothingChanged(code, submitted.version.id);
      app.set(true, everybodyReads);
      await run(waiting.id);
      expect(await status(code, waiting.id)).toMatchObject({ state: "active", failure: null });
      expect(await sql`SELECT id FROM events.app_subscriptions WHERE resource_binding->>'key'=${code.id} AND state='active'`).toHaveLength(
        1,
      );
    });
  });
  // The application changes between its answer and the switch. What it said, or that nobody was there to ask, still counts.
  const changing: {
    how: string;
    kind: "resource" | "person";
    refused: boolean;
    admins?: true;
    before: boolean;
    read: typeof everybodyReads;
  }[] = [
    {
      how: "the application said no and then restarts",
      kind: "resource",
      refused: true,
      before: true,
      read: nobodyReads,
    },
    {
      how: "the application is not for the owner of personal Code and then restarts",
      kind: "person",
      refused: true,
      admins: true,
      before: true,
      read: everybodyReads,
    },
    {
      how: "the application was away and is back a moment later",
      kind: "resource",
      refused: false,
      before: false,
      read: fails("registry entry unavailable"),
    },
    {
      how: "the application was away and is back a moment later, for personal Code",
      kind: "person",
      refused: false,
      before: false,
      read: everybodyReads,
    },
  ];
  test.each(changing)("the first answer about an event place decides: $how", async ({ kind, refused, admins, before, read }) => {
    const code = await newCode(kind),
      submitted = await version(code, [], null, undefined, eventPlace),
      waiting = await start(code, submitted.version.id);
    await withEventApp(async (app) => {
      await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
      app.set(before, read);
      if (admins) registeredApps.set(exampleApp.id, { ...exampleApp, access: { kind: "roles", roles: ["admin"] } });
      const attempt = processCodeActivation(waiting.id, {
        ...deps,
        restoreAuthority: async (row) => {
          app.set(!before, read);
          return deps.restoreAuthority(row);
        },
      });
      if (refused) {
        await attempt;
        expect(await status(code, waiting.id)).toMatchObject({ state: "failed", failure: { code: "FORBIDDEN", target: eventPlace } });
      } else {
        await expect(attempt).rejects.toBeInstanceOf(CodeEventPlaceUnavailableError);
        expect(await status(code, waiting.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry", target: null } });
      }
      await nothingChanged(code, submitted.version.id);
    });
  });
  test("a second event place that says no, or whose application was removed, counts although the first one does not answer", async () => {
    const second = { type: "other.item", id: "second" };
    await withEventApp(async (app) => {
      const attempt = async () => {
        const code = await newCode(),
          submitted = await version(code, [], null, undefined, [eventPlace, second]),
          activation = await start(code, submitted.version.id);
        await run(activation.id);
        await nothingChanged(code, submitted.version.id);
        return status(code, activation.id);
      };
      const firstIsAway = (then: typeof everybodyReads): typeof everybodyReads => {
        const offline = fails("APP_UNAVAILABLE");
        return (input) => (input.ref.type === eventPlace.type ? offline(input) : then(input));
      };
      app.set(true, firstIsAway(nobodyReads));
      expect(await attempt()).toMatchObject({ state: "failed", failure: { code: "FORBIDDEN", target: second } });
      try {
        await sql`INSERT INTO core.known_apps(id,name) VALUES('other','Other')`;
        await hideKnownApp("other");
        app.set(true, firstIsAway(fails("registry entry unavailable")));
        expect(await attempt()).toMatchObject({ state: "failed", failure: { code: "event_app_removed", target: null } });
      } finally {
        await sql`DELETE FROM core.known_apps WHERE id='other'`;
      }
    });
  });
  /** Core finds the application, and it is gone or has another entry rule when Core wants to ask it about the person. */
  const interrupted: { how: string; then: RegisteredApp | null }[] = [
    { how: "is away", then: null },
    { how: "is back with another entry rule", then: exampleApp },
  ];
  const interrupt = (id: string, then: RegisteredApp | null) => {
    let found = false;
    registrySpy.mockImplementation(async (asked) => {
      if (asked !== id) return readRegistry(asked);
      if (found) return then;
      found = true;
      return { ...exampleApp, id, access: { kind: "resources", adapters: ["item"] } };
    });
  };
  test.each(interrupted)("an owner application that $how before Core can ask it about the person has not said no", async ({ then }) => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    await withOwnerApp(async (app) => {
      await app.says(code, "yes");
      await sql`INSERT INTO core.known_apps(id,name) VALUES('example','Example')`;
      catalogSpy.mockImplementation(getCapabilityCatalogApp);
      const capability = spyOnRegisteredCapability({
        appId: "example",
        appName: "Example",
        appIcon: exampleApp.icon,
        appDescription: exampleApp.description,
        endpoint: "http://example.test/api/_internal/capabilities/v1",
        manifest: catalog,
      });
      interrupt("example", then);
      const attempt = () => asCore(() => processCodeActivation(activation.id, { restoreAuthority: deps.restoreAuthority }));
      try {
        await expect(attempt()).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
        expect(provider.invokeCapabilityWithDataSchema).not.toHaveBeenCalled();
        expect(await status(code, activation.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry", target: null } });
        await nothingChanged(code, submitted.version.id);
        registeredApps.set("example", exampleApp);
        registrySpy.mockImplementation(readRegistry);
        await attempt();
        expect(await status(code, activation.id)).toMatchObject({ state: "active", failure: null });
      } finally {
        capability.mockRestore();
      }
    });
  });
  test.each(interrupted)(
    "the application of an event place that $how before Core can ask it about the owner of personal Code has not said no",
    async ({ then }) => {
      const second = { type: "other.item", id: "second" };
      const code = await newCode("person"),
        submitted = await version(code, [], null, undefined, [eventPlace, second]),
        activation = await start(code, submitted.version.id);
      await withEventApp(async (app) => {
        app.set(true, fails("APP_UNAVAILABLE"));
        readersSpy.mockClear();
        interrupt("other", then);
        try {
          await expect(asCore(() => run(activation.id))).rejects.toBeInstanceOf(CodeEventPlaceUnavailableError);
        } finally {
          registrySpy.mockImplementation(readRegistry);
        }
        // Only the first place was asked who may read it.
        expect(readersSpy.mock.calls.map(([input]) => input.ref)).toEqual([eventPlace]);
        expect(await status(code, activation.id)).toMatchObject({ state: "waiting", failure: { code: "activation_retry", target: null } });
        await nothingChanged(code, submitted.version.id);
        app.set(true, everybodyReads);
        registeredApps.set("other", { ...exampleApp, id: "other" });
        await run(activation.id);
        expect(await status(code, activation.id)).toMatchObject({ state: "active", failure: null });
        expect(
          await sql`SELECT id FROM events.app_subscriptions WHERE resource_binding->>'key'=${code.id} AND state='active'`,
        ).toHaveLength(2);
      });
    },
  );
  test.each(["resource", "person"] as const)("no further event place is asked once the time is over (Code of a %s)", async (kind) => {
    const code = await newCode(kind),
      submitted = await version(code, [], null, undefined, [eventPlace, { type: "other.item", id: "second" }]);
    await withEventApp(async (app) => {
      const ask = async (read: typeof everybodyReads) => {
        const request = new AbortController();
        app.set(true, async (input) => {
          request.abort();
          return read(input);
        });
        readersSpy.mockClear();
        const person = spyOn(identity, "resolveIssuanceAuthority");
        const error = await requireCodeEventAccess(code, submitted.version.id, request.signal).catch((reason: unknown) => reason);
        expect(readersSpy).toHaveBeenCalledTimes(1);
        // Personal Code loads its owner once for every place that it asks.
        expect(person).toHaveBeenCalledTimes(kind === "person" ? 1 : 0);
        person.mockRestore();
        return error;
      };
      expect(await ask(fails("aborted"))).toBeInstanceOf(CodeEventPlaceUnavailableError);
      // The first place still said yes, and the second one was not asked.
      expect(await ask(everybodyReads)).toBeInstanceOf(CodeEventPlaceUnavailableError);
      expect(await ask(nobodyReads)).toMatchObject({ code: "FORBIDDEN", place: eventPlace });
    });
  });
  test("an event place that can never start the Code stops the activation and says why", async () => {
    await withEventApp(async (app) => {
      const stopped = async (kind: "resource" | "person" = "resource") => {
        const code = await newCode(kind),
          submitted = await version(code, [], null, undefined, eventPlace);
        const activation = await start(code, submitted.version.id);
        await run(activation.id);
        await nothingChanged(code, submitted.version.id);
        const read = await status(code, activation.id);
        expect(read.state).toBe("failed");
        return { failure: read.failure, told: await reasons(code, activation.id) };
      };
      app.set(true, nobodyReads);
      expect((await stopped()).failure).toMatchObject({ code: "FORBIDDEN", target: eventPlace });
      app.set(true, async () => ({ state: "not_configured", reason: "no_readable" }));
      expect((await stopped()).failure).toMatchObject({ code: "BAD_INPUT", target: null });
      await hideKnownApp("example");
      app.set(false, fails("registry entry unavailable"));
      for (const kind of ["resource", "person"] as const) {
        const removed = await stopped(kind);
        expect(removed.failure).toMatchObject({ code: "event_app_removed", target: null });
        expect(removed.told.en).toContain("no longer part of this Cloud");
        expect(removed.told.de).toContain("gehört nicht mehr zu dieser Cloud");
      }
    });
  });
  test.each(LEAVINGS)("an activation by somebody else and an approval outlive the author who %s", async (how) => {
    const [rule] = await sql<{ value: string }[]>`SELECT value FROM code.policy_rules WHERE row='silent_draft' AND group_id IS NULL`;
    try {
      await sql`UPDATE code.policy_rules SET value='admin' WHERE row='silent_draft' AND group_id IS NULL`;
      const code = await newCode(),
        author = await addAuthor();
      await share(code.id, author);
      if (code.owner.kind !== "resource") throw new Error("Expected Code of an object");
      const object = code.owner.ref;
      for (const userId of [author, ownerId]) await joinObject(object, { type: "user", userId });
      const submitted = await version(code, undefined, undefined, undefined, undefined, undefined, context(author)),
        versionId = submitted.version.id;
      await sql`INSERT INTO code.version_decisions(version_id,binding,approved,sole_admin,decided_by,decided_via,auth_epoch,outcome)
        VALUES(${versionId}::uuid,${JSON.stringify(submitted.binding)}::text::jsonb,true,false,${adminId}::uuid,'web',0,'approved')`;
      const waiting = await start(code, versionId);
      await leave(how, author);
      const asked: string[] = [];
      await processCodeActivation(waiting.id, {
        ...deps,
        readOwner: async (_owner, { authority }) => {
          const level = await levelAtObject(object, authority.accessSubject);
          asked.push(level);
          return { title: "Owner", admin: level === "admin" };
        },
      });
      expect(asked).toEqual(["admin"]);
      expect((await status(code, waiting.id)).state).toBe("active");
      // Pausing and going on asks for the approval again.
      const administration = createCodeResourceContext(administrator, deps.readOwner);
      await setCodePaused(code.id, true, administration);
      await setCodePaused(code.id, false, administration);
      expect(await findCode(code.id)).toMatchObject({
        state: "active",
        activeVersionId: versionId,
        serviceAccountId: code.serviceAccountId,
      });
    } finally {
      await sql`UPDATE code.policy_rules SET value=${rule!.value} WHERE row='silent_draft' AND group_id IS NULL`;
    }
  });
  test("cancellation locks and looks up the same authorized Code despite a changed request ID", async () => {
    const code = await newCode(),
      other = await newCode();
    const activation = await start(code, (await version(code)).version.id);
    const input = { codeId: code.id, activationId: activation.id };
    const pending = cancelCodeActivation(input, createCodeResourceContext(owner, deps.readOwner));
    input.codeId = other.id;
    expect((await pending).state).toBe("rolling_back");
  });

  test("enqueue and cancel remain available during an owner check; cancellation prevents the atomic switch", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const worker = processCodeActivation(activation.id, {
      ...deps,
      readOwner: async (...args) => {
        entered.resolve();
        await release.promise;
        return deps.readOwner(...args);
      },
    });
    try {
      await entered.promise;
      expect((await start(code, submitted.version.id)).state).toBe("pending");
      expect((await cancelCodeActivation({ codeId: code.id, activationId: activation.id }, createCodeResourceContext(owner))).state).toBe(
        "rolling_back",
      );
    } finally {
      release.resolve();
      await worker;
    }
    expect((await status(code, activation.id)).state).toBe("cancelled");
    expect((await findCode(code.id))!.activeVersionId).toBeNull();
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id}`).toHaveLength(0);
  });
  test("parallel duplicate deliveries are idempotent and one version has one confirmed entry", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    const attempts = await Promise.allSettled([run(activation.id), run(activation.id)]);
    expect(attempts.some((a) => a.status === "fulfilled")).toBe(true);
    await run(activation.id);
    expect((await status(code, activation.id)).state).toBe("active");
    expect(await sql`SELECT id FROM auth.mandates WHERE workload_id=${submitted.version.id}`).toHaveLength(1);
    expect(
      (
        await activateCodeVersion(
          { codeId: code.id, versionId: submitted.version.id, activationId: activation.id },
          createCodeResourceContext(owner),
        )
      ).id,
    ).toBe(activation.id);
  });
  test("preview retains local activator attribution without any target-manager lookup", async () => {
    const code = await newCode(),
      submitted = await version(code),
      activation = await start(code, submitted.version.id);
    await run(activation.id);
    await sql`UPDATE auth.users SET display_name='Activation owner' WHERE id=${ownerId}::uuid`;
    const [share] = await sql`INSERT INTO auth.access(user_id,permission) VALUES(${nextOwnerId}::uuid,'write') RETURNING id`;
    await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${code.id},${share!.id}::uuid)`;
    const preview = await previewCodeActivation(
      { codeId: code.id, versionId: submitted.version.id },
      createCodeResourceContext(context(nextOwnerId)),
    );
    expect(preview.activated).toMatchObject({ byYou: false, byName: "Activation owner" });
    const hidden = context(nextOwnerId);
    if (hidden.authority.actor.kind === "user") hidden.authority.actor.user.roles = ["guest"];
    expect(
      (await previewCodeActivation({ codeId: code.id, versionId: submitted.version.id }, createCodeResourceContext(hidden))).activated
        ?.byName,
    ).toBeNull();
  });

  test("migration preserves active, draining and ordinary shares, finishes obsolete compensation and runs once", async () => {
    const code = await newCode(),
      obsolete = await version(code),
      obsoleteActivation = await start(code, obsolete.version.id);
    await run(obsoleteActivation.id);
    const prior = await version(code, ["A"], obsolete.version.id),
      first = await start(code, prior.version.id);
    await run(first.id);
    const current = await version(code, ["A"], prior.version.id),
      active = await start(code, current.version.id);
    await run(active.id);
    await insertCodeRun({ codeId: code.id, versionId: prior.version.id, trigger: "manual", entrypoint: "run", input: null });
    const submitted = await version(code, ["A", "B"], current.version.id),
      pending = await start(code, submitted.version.id),
      cancelling = await start(code, submitted.version.id),
      failed = await start(code, submitted.version.id);
    const oldFailure = {
      target: { type: "example.item", id: "old" },
      code: "not_manager",
      reason: "Original reason",
      managerNames: ["Old manager"],
    };
    await sql`UPDATE code.activations SET state='failed',failure=${JSON.stringify(oldFailure)}::text::jsonb WHERE id=${failed.id}::uuid`;
    await sql`UPDATE code.activations SET state='applying' WHERE id=${pending.id}::uuid`;
    await sql`UPDATE code.activations SET state='rolling_back',failure=${JSON.stringify({ target: { type: "example.item", id: "old" }, code: "cancelled", reason: "Cancelled", managerNames: ["Old manager"] })}::text::jsonb WHERE id=${cancelling.id}::uuid`;
    // These are the actual old table contracts, including ownership and version FKs.
    await sql`CREATE TABLE code.target_grants (
      grant_id UUID PRIMARY KEY, code_id TEXT NOT NULL REFERENCES code.codes(id) ON DELETE CASCADE,
      activation_id UUID NOT NULL REFERENCES code.activations(id) ON DELETE CASCADE,
      target JSONB NOT NULL, operations TEXT[] NOT NULL, level TEXT,
      state TEXT NOT NULL CHECK(state IN ('planned','attempting','granted','removed','released')),
      manager_user_ids UUID[] NOT NULL DEFAULT '{}')`;
    await sql`CREATE TABLE code.version_grants (
      version_id UUID NOT NULL REFERENCES code.versions(id) ON DELETE CASCADE,
      grant_id UUID NOT NULL REFERENCES code.target_grants(grant_id) ON DELETE CASCADE,
      PRIMARY KEY(version_id,grant_id))`;
    await sql`CREATE TABLE code.a4_target_shares(access_id UUID REFERENCES auth.access(id) ON DELETE CASCADE, target_id TEXT)`;
    const share = async (permission: "read" | "write", target: string) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id,permission)
        VALUES(${code.serviceAccountId}::uuid,${permission}::auth.permission_level) RETURNING id`;
      await sql`INSERT INTO code.a4_target_shares VALUES(${row!.id}::uuid,${target})`;
      return row!.id;
    };
    const activeShare = await share("write", "active"),
      drainingShare = await share("read", "draining"),
      ordinaryShare = await share("read", "ordinary"),
      abandonedShare = await share("write", "pending"),
      cancelledShare = await share("write", "cancelled"),
      obsoleteShare = await share("read", "obsolete");
    const journal = async (grantId: string, activationId: string, state: "attempting" | "granted") =>
      sql`INSERT INTO code.target_grants(grant_id,code_id,activation_id,target,operations,level,state)
        VALUES(${grantId}::uuid,${code.id},${activationId}::uuid,'{"type":"example.item","id":"fixture"}',ARRAY['example.item.change'],'write',${state})`;
    await journal(obsoleteShare, obsoleteActivation.id, "granted");
    await journal(activeShare, active.id, "granted");
    await journal(drainingShare, first.id, "granted");
    await journal(abandonedShare, pending.id, "attempting");
    await journal(cancelledShare, cancelling.id, "granted");
    // A stale journal without a real share must not create one.
    await journal(crypto.randomUUID(), pending.id, "granted");
    await sql`INSERT INTO code.version_grants VALUES(${obsolete.version.id}::uuid,${obsoleteShare}::uuid),(${current.version.id}::uuid,${activeShare}::uuid),(${prior.version.id}::uuid,${drainingShare}::uuid)`;
    const retained = [activeShare, drainingShare, ordinaryShare].sort();
    const before = await sql`SELECT * FROM auth.access WHERE id=ANY(${sql.array(retained, "uuid")}) ORDER BY id`;
    const junctionBefore =
      await sql`SELECT * FROM code.a4_target_shares WHERE access_id=ANY(${sql.array(retained, "uuid")}) ORDER BY access_id`;
    await migrateActivation();
    for (const attempt of [pending, cancelling])
      expect(await status(code, attempt.id)).toMatchObject({ state: "cancelled", failure: { target: null } });
    expect((await findCode(code.id))?.activeVersionId).toBe(current.version.id);
    expect((await sql`SELECT failure FROM code.activations WHERE id=${failed.id}::uuid`)[0]!.failure).toEqual({
      target: null,
      code: oldFailure.code,
      reason: oldFailure.reason,
    });
    expect(await sql`SELECT * FROM code.a4_target_shares ORDER BY access_id`).toEqual(junctionBefore);
    expect((await sql`SELECT to_regclass('code.target_grants') AS table`)[0]!.table).toBeNull();
    expect(await sql`SELECT * FROM auth.access WHERE service_account_id=${code.serviceAccountId}::uuid ORDER BY id`).toEqual(before);
    expect((await sql`SELECT failure FROM code.activations WHERE id=${cancelling.id}::uuid`)[0]!.failure).toEqual({
      target: null,
      code: "activation_model_changed",
      reason: "Start a new activation after the access-model update.",
    });
    const fresh = await start(code, submitted.version.id);
    await migrateActivation();
    expect((await status(code, fresh.id)).state).toBe("pending");
    await run(fresh.id);
    expect((await status(code, fresh.id)).state).toBe("active");
    expect(await sql`SELECT * FROM auth.access WHERE service_account_id=${code.serviceAccountId}::uuid ORDER BY id`).toEqual(before);
  });
});

// Imported session fixtures clean their rows in file-level hooks before this final drop.
afterAll(async () => {
  await database?.drop();
});
