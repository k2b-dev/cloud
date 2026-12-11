import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as provider from "@k2b/cloud/capabilities/server";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { CloudResourceReaderViewSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { type AuthContext, resolvePermissionSet } from "@k2b/cloud/server";
import { countPending } from "@k2b/cloud/services/approvals";
import { createTestBrowserSignIn } from "@k2b/cloud/services/session/session.test-fixture";
import { preloadAdminCodeApprovals } from "@k2b/cloud/ssr/admin-status";
import type { CodeAdminCounts } from "@k2b/cloud/ssr/code-admin-counts";
import { Hono } from "hono";
import { z } from "zod";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import type { CodeContext } from "./access";
import * as access from "./access";
import {
  CodeExplanationUnavailableError,
  codeAdminOwnerNames,
  explainCodeVersion,
  listCodeAdminApprovals,
  listCodeAdminCleanup,
  listCodeAdminCodes,
  listCodeAdminDecided,
  readCodeAdminApproval,
  readCodeAdminCode,
  readCodeAdminEffective,
  readCodeAdminPolicy,
  readCodeAdminPolicyHistory,
  readCodeAdminRunners,
  readCodeAdminSummary,
  readCodeAdminVersionSource,
} from "./admin";
import * as authoringChecks from "./authoring-check";
import type { CodeSourceFiles } from "./contracts";
import { resolveCodePermissions } from "./permissions";
import { readCodePolicySnapshot, updateCodePolicy } from "./policy";
import { createCodeReviewComment } from "./review-comments";
import * as runnerJobs from "./runner-jobs";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash, insertCodeRun, listCodeRuns, readCodeRun } from "./store";
import type { CodeCheckedVersionManifest } from "./version-contracts";
import { decideCodeVersion, diffCodeVersion, startCodeVersionApprovals, submitCodeVersion } from "./versions";
import { readCodeWorkload } from "./workload-reader";

const operation = {
  title: "Read item",
  description: "Fixture operation.",
  openWorld: false,
  input: z.object({}).strict(),
  data: z.object({}).strict(),
  run: () => ({ ok: true as const, data: { data: {} } }),
};
const catalog = compileCapabilityManifest("example", {
  protocolVersion: 2,
  types: { item: { title: "Item", description: "A fictional item.", reader: "item.read" } },
  queries: {
    "item.read": {
      ...operation,
      input: z.object({ id: z.string().describe("Fictional item to read.") }).strict(),
      data: z.object({ view: CloudResourceReaderViewSchema }).strict(),
      run: () => ({ ok: true as const, data: { data: { view: { title: "Fixture item", permission: "read" as const } } } }),
    },
  },
  actions: {
    "item.change": {
      ...operation,
      title: "Change item",
      destructive: false,
      idempotency: "none",
      policy: { silent: "shared" },
      review: () => ({
        ok: true as const,
        data: {
          locale: "en",
          slots: {},
          sentence: { action: "Change", running: "Changing", done: "Changed", confirm: "Confirm", decline: "Cancel" },
        },
      }),
    },
  },
});
const fixed = new Date("2026-11-01T12:00:00.000Z");
const authorId = "11111111-1111-4111-8111-111111111111";
const reviewerId = "22222222-2222-4222-8222-222222222222";
const strangerId = "33333333-3333-4333-8333-333333333333";
const groupId = "44444444-4444-4444-8444-444444444444";
const person = (id: string): User => ({
  id,
  uid: id,
  roles: id === strangerId ? ["user"] : ["admin"],
  provider: "local",
  profile: "user",
  givenname: "Code",
  sn: "Test",
  displayName: "Code Test",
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
const context = (id: string): CodeContext => ({
  authority: {
    actor: { kind: "user", user: person(id) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  },
  locale: "de",
});
const author = context(authorId),
  reviewer = context(reviewerId),
  stranger = context(strangerId);
const submission = (codeId: string, source: string, baseVersionId: string | null) => {
  const sourceFiles: CodeSourceFiles = { "code.ts": source };
  const bundle = `bundle:${source}`;
  const manifest: CodeCheckedVersionManifest = {
    version: 1,
    entry: "code.ts",
    hashes: { source: codeSourceHash(sourceFiles, "code.ts"), bundle: codeBundleHash(bundle), sdk: "a".repeat(64) },
    entrypoints: [{ kind: "schedule", entrypoint: "weekly", title: "Lieferungen eintragen", cron: "0 8 * * 1", file: "code.ts", line: 1 }],
    ai: false,
    policyRows: ["silent_shared"],
    permissions: [{ operation: "example.item.change", target: { type: "example.item", id: "item_1" }, file: "code.ts", line: 2 }],
  };
  return { codeId, sourceFiles, bundle, manifest, baseVersionId };
};

let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
databaseSuite()("C22 Administration › Code read model", () => {
  let dispose: (() => void) | undefined;
  let settingsSpy: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let catalogSpy: ReturnType<typeof spyOn<typeof provider, "getCapabilityCatalogApp">>;
  let serverCheck: ReturnType<typeof spyOn<typeof authoringChecks, "verifyCodeSubmission">>;
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useMigratedDatabase("core_code_admin");
    // Flush the schema clone during setup; teardown must only flush this file's small fixture writes.
    await sql`CHECKPOINT`;
    for (const [id, name] of [
      [authorId, "Lea Muster"],
      [reviewerId, "Ben Schulz"],
      [strangerId, "Tom Beispiel"],
    ] as const)
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${id}::uuid,${id},'local','user',${id !== strangerId},${name})`;
    await sql`INSERT INTO auth.groups(id,cn,name,provider) VALUES(${groupId}::uuid,'buchhaltung','Buchhaltung','local')`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${authorId}::uuid,${groupId}::uuid)`;
    settingsSpy = spyOn(codeSettings, "get").mockImplementation(async (key) => {
      const definition = Object.entries(CODE_SETTINGS).find(([name]) => name === key)?.[1];
      if (!definition) throw new Error(`Unexpected setting ${key}`);
      return definition.default;
    });
    serverCheck = spyOn(authoringChecks, "verifyCodeSubmission").mockResolvedValue([]);
    catalogSpy = spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { appId: "example", appName: "Example", appIcon: "ti ti-code", appDescription: "Fixture", manifest: catalog },
    });
    createAppEventTestHarness("core", aiCapabilities);
    dispose = startCodeVersionApprovals();
  }, 180_000);
  afterAll(async () => {
    dispose?.();
    settingsSpy?.mockRestore();
    catalogSpy?.mockRestore();
    serverCheck?.mockRestore();
    setSystemTime();
  });

  test("approvals, all Code, policy, effective rows and operations read through one admin gate", async () => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at) VALUES('c_admin1','person',${authorId}::uuid,'Wochenbericht',${authorId}::uuid,${fixed})`;
    const first = await submitCodeVersion(
      submission("c_admin1", "export const one = 1;\nexample.item.change();", null),
      await resolveCodePermissions(submission("c_admin1", "export const one = 1;\nexample.item.change();", null).codeId, author, "write"),
    );
    expect(first.status).toBe("pending");

    expect(await readCodeAdminSummary(reviewer)).toEqual({ approvals: 1, reports: 0, codes: 1, groups: 0, cleanup: 0 });
    const codeVersions = () =>
      countPending({ approverUserId: reviewerId, roleContext: { kind: "request", authority: reviewer.authority }, kind: "code_version" });
    expect((await codeVersions()).total).toBe(1);
    // The sidebar hint runs with a short lock and statement budget and still counts exactly.
    expect(
      (
        await countPending({
          approverUserId: reviewerId,
          roleContext: { kind: "request", authority: reviewer.authority },
          kind: "code_version",
          timeoutMs: 250,
        })
      ).total,
    ).toBe(1);
    const {
      items: [item],
      nextCursor,
    } = await listCodeAdminApprovals(reviewer);
    expect(nextCursor).toBeNull();
    expect(item).toMatchObject({
      codeId: "c_admin1",
      versionId: first.version.id,
      number: 1,
      title: "Wochenbericht",
      author: { id: authorId, name: "Lea Muster" },
      rows: ["silent_shared"],
      stat: { first: true, added: 2, removed: 0, lines: 2, files: 1 },
    });

    const review = await readCodeAdminApproval(first.version.id, reviewer);
    expect(review).toMatchObject({
      status: "pending",
      canApprove: true,
      own: false,
      soleAdminNotice: null,
      staleComparison: false,
      comparison: null,
      newer: null,
      why: [{ row: "silent_shared", source: "default", groups: [] }],
      permissions: [{ operation: "example.item.change", change: "added", file: "code.ts", line: 2 }],
      titles: { operations: { "example.item.change": "Change item" } },
    });
    expect(review.binding).toEqual(first.binding);
    expect(review.files?.[0]?.lines.map((line) => line.kind)).toEqual(["add", "add"]);
    await expect(
      (async () =>
        diffCodeVersion(
          { codeId: first.version.codeId, versionId: first.version.id },
          await resolveCodePermissions(first.version.codeId, reviewer, "source"),
        ))(),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // Two admins: the author sees their own version but cannot approve it.
    expect(await readCodeAdminApproval(first.version.id, author)).toMatchObject({ own: true, canApprove: false });

    const codes = await listCodeAdminCodes({}, reviewer);
    expect(codes).toMatchObject({ total: 1, owners: 1, nextCursor: null });
    expect(codes.items[0]).toMatchObject({ id: "c_admin1", status: "waiting", ownerName: "Lea Muster", lastRun: null });
    expect((await listCodeAdminCodes({ status: "waiting" }, reviewer)).total).toBe(1);
    expect((await listCodeAdminCodes({ status: "active" }, reviewer)).total).toBe(0);
    expect((await listCodeAdminCodes({ app: "person", q: "lea" }, reviewer)).total).toBe(1);
    expect((await listCodeAdminCodes({ app: "mail" }, reviewer)).total).toBe(0);
    expect((await listCodeAdminCodes({ q: "100%_" }, reviewer)).total).toBe(0);
    expect(await readCodeAdminCode("c_admin1", await resolveCodePermissions("c_admin1", reviewer, "read"))).toMatchObject({
      pendingVersionId: first.version.id,
      runs: [],
      cleanup: [],
      versions: [{ status: "pending" }],
    });

    await decideCodeVersion(first.binding, { outcome: "approved" }, await resolveCodePermissions(first.binding.codeId, reviewer, "read"));
    expect((await codeVersions()).total).toBe(0);
    expect(
      (
        await countPending({
          approverUserId: reviewerId,
          roleContext: { kind: "request", authority: reviewer.authority },
          kind: "code_version",
          timeoutMs: 250,
        })
      ).total,
    ).toBe(0);
    expect((await readCodeAdminSummary(reviewer)).approvals).toBe(0);
    expect((await listCodeAdminCodes({ status: "waiting" }, reviewer)).total).toBe(0);
    expect(await listCodeAdminApprovals(reviewer)).toEqual({ items: [], nextCursor: null });
    expect(await listCodeAdminDecided(reviewer)).toEqual([
      expect.objectContaining({ versionId: first.version.id, approved: true, soleAdmin: false, decidedBy: "Ben Schulz" }),
    ]);
    expect(await readCodeAdminApproval(first.version.id, reviewer)).toMatchObject({
      status: "approved",
      automations: [{ entrypoint: "weekly", title: "Lieferungen eintragen", cron: "0 8 * * 1" }],
      canApprove: false,
      decision: { approved: true, decidedByName: "Ben Schulz" },
    });

    expect(await readCodeAdminPolicyHistory(reviewer)).toEqual([]);
    const current = await readCodePolicySnapshot();
    await updateCodePolicy(
      {
        revision: current.revision,
        definition: { preset: "custom", rules: [...current.definition.rules, { groupId, row: "silent_shared", value: "automatic" }] },
      },
      reviewer,
    );
    expect(await readCodeAdminPolicyHistory(reviewer)).toEqual([
      {
        at: expect.any(String),
        by: "Ben Schulz",
        revision: current.revision + 1,
        preset: { before: current.definition.preset, after: "custom" },
        changes: [{ group: "Buchhaltung", row: "silent_shared", before: null, after: "automatic" }],
      },
    ]);
    const policy = await readCodeAdminPolicy(reviewer);
    expect(policy.groups).toEqual([{ id: groupId, name: "Buchhaltung", rules: 1, members: 1, parents: [] }]);
    expect(policy.policy.revision).toBeGreaterThan(0);
    const effective = await readCodeAdminEffective(authorId, reviewer);
    expect(effective.person).toEqual({ id: authorId, name: "Lea Muster" });
    expect(effective.groups).toEqual([{ id: groupId, name: "Buchhaltung", parents: [] }]);
    expect(effective.rows.find((row) => row.row === "silent_shared")).toEqual({
      row: "silent_shared",
      value: "automatic",
      source: "group",
      groups: ["Buchhaltung"],
    });
    expect(effective.rows.find((row) => row.row === "ask_deletes")).toEqual({
      row: "ask_deletes",
      value: "never",
      source: "veto",
      groups: [],
    });
    expect(await codeAdminOwnerNames(["c_admin1"], reviewer)).toEqual({ c_admin1: "Lea Muster" });
    expect(await listCodeAdminCleanup(reviewer)).toEqual({ items: [], nextCursor: null });
    expect(await readCodeAdminRunners(reviewer)).toMatchObject({ queued: 0, running: 0, instances: 0, freeSlots: 0, runners: [] });
  });

  test("the Code behind a change reads for those who may read it, and for nobody else", async () => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at) VALUES('c_origin','person',${authorId}::uuid,'Wochenbericht',${authorId}::uuid,${fixed})`;
    const version = await submitCodeVersion(
      submission("c_origin", "export const c = 3;\nexample.item.change();", null),
      await resolveCodePermissions(submission("c_origin", "export const c = 3;\nexample.item.change();", null).codeId, author, "write"),
    );
    const runId = await insertCodeRun({
      codeId: "c_origin",
      versionId: version.version.id,
      trigger: "schedule",
      entrypoint: "weekly",
      input: null,
    });
    const next = submission("c_origin", "export const c = 4;\nexample.item.change();", version.version.id);
    next.manifest.entrypoints[0]!.title = "Lieferungen prüfen";
    await submitCodeVersion(next, await resolveCodePermissions(next.codeId, author, "write"));
    // Run labels remain pinned to the run's version after a newer title is submitted.
    const read = await readCodeWorkload(`${version.version.id}~${runId}`, await resolveCodePermissions("c_origin", author, "read"));
    expect(read.view).toEqual({ title: "Wochenbericht", context: "Lieferungen eintragen", permission: "write" });
    expect(
      (await listCodeRuns({ codeId: "c_origin", limit: 10 }, await resolveCodePermissions("c_origin", author, "read"))).items[0],
    ).toMatchObject({
      entrypoint: "weekly",
      title: "Lieferungen eintragen",
    });
    expect((await readCodeRun({ codeId: "c_origin", runId }, await resolveCodePermissions("c_origin", author, "read"))).run).toMatchObject({
      entrypoint: "weekly",
      title: "Lieferungen eintragen",
    });
    // Administration names the run from the version it ran, schedule included, as the Code page names its automation.
    expect((await readCodeAdminCode("c_origin", await resolveCodePermissions("c_origin", reviewer, "read"))).runs[0]).toMatchObject({
      entrypoint: "weekly",
      automation: { entrypoint: "weekly", title: "Lieferungen eintragen", cron: "0 8 * * 1" },
    });
    // A person's Code has no owner page to link to.
    expect(read.links).toEqual([]);
    expect(
      (await readCodeWorkload(version.version.id, await resolveCodePermissions("c_origin", author, "read"))).view.context,
    ).toBeUndefined();
    for (const id of [
      `${version.version.id}~${runId}`,
      "not-a-version",
      `${version.version.id}~nope`,
      "e0000000-0000-4000-8000-000000000009",
    ])
      await expect((async () => readCodeWorkload(id, await resolveCodePermissions("c_origin", stranger, "read")))()).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
  });

  test("a version's check record, explanation and source read through the admin gate, without an open approval", async () => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at) VALUES('c_check1','person',${authorId}::uuid,'Prüfbericht',${authorId}::uuid,${fixed})`;
    const check = spyOn(authoringChecks, "createCodeCheckRequest").mockResolvedValue({
      files: {},
      entry: "code.ts",
      sdk: {},
      limits: {},
    } as Awaited<ReturnType<typeof authoringChecks.createCodeCheckRequest>>);
    const host = spyOn(runnerJobs, "createRunnerCodeTestingHost").mockResolvedValue({
      check: async () => ({ ok: true, bundle: "x", manifest: {}, permissions: [] }),
      execute: async () => ({
        version: 1,
        mode: "test",
        ok: true,
        error: null,
        diagnostics: [],
        cases: [
          {
            name: "weekly",
            file: "test/weekly.json",
            ok: true,
            runs: [{ entrypoint: "weekly", ok: true, error: null, value: null, calls: [], failures: [] }],
          },
        ],
      }),
      limits: { requestBytes: 1_000_000, outputBytes: 1_000_000, cases: 10, runs: 10, calls: 10, wallClockMs: 1000 },
    } as unknown as Awaited<ReturnType<typeof runnerJobs.createRunnerCodeTestingHost>>);
    const fixture = JSON.stringify({ version: 1, name: "weekly", now: 0, seed: 1, mocks: [], runs: [{ entrypoint: "weekly" }] });
    const tested = await submitCodeVersion(
      { ...submission("c_check1", "export const a = 1;\nexample.item.change();", null), tests: { "test/weekly.json": fixture } },
      await resolveCodePermissions(
        { ...submission("c_check1", "export const a = 1;\nexample.item.change();", null), tests: { "test/weekly.json": fixture } }.codeId,
        author,
        "write",
      ),
    );
    check.mockRestore();
    host.mockRestore();
    const detail = await readCodeAdminApproval(tested.version.id, reviewer);
    expect(detail.evidence).toMatchObject({
      version: 1,
      tests: { state: "passed", passed: 1, total: 1, error: null },
      trial: { runs: 1, calls: [] },
    });
    expect(detail.explanation).toBeNull();

    // No tests submitted is its own recorded state, and the fixtures never run.
    const plain = await submitCodeVersion(
      submission("c_check1", "export const b = 2;\nexample.item.change();", tested.version.id),
      await resolveCodePermissions(
        submission("c_check1", "export const b = 2;\nexample.item.change();", tested.version.id).codeId,
        author,
        "write",
      ),
    );
    expect((await readCodeAdminApproval(plain.version.id, reviewer)).evidence?.tests.state).toBe("none");

    const reader = spyOn(provider, "invokeCapabilityWithDataSchema").mockResolvedValue({
      ok: true,
      data: { data: { view: { title: "Fixture item", permission: "read" } }, links: [{ rel: "open", href: "/example/items/item_1" }] },
    });
    // One explanation per version and language: the second read costs nothing, and a failure stores nothing.
    let asked = 0;
    const generate = (async (request: { systemPrompt?: string }) => {
      asked++;
      // P6 m02: the description reads as words for people, never as the code's identifiers (v12 #38).
      expect(request.systemPrompt).toContain("one or two short sentences of everyday words");
      expect(request.systemPrompt).toContain("no IDs, no function, tool, method or API names");
      return { output: { explanation: "Zählt einmal pro Woche." } };
    }) as unknown as Parameters<typeof explainCodeVersion>[2];
    await expect(
      explainCodeVersion(plain.version.id, reviewer, (async () => {
        throw new Error("no model");
      }) as unknown as Parameters<typeof explainCodeVersion>[2]),
    ).rejects.toBeInstanceOf(CodeExplanationUnavailableError);
    expect(await explainCodeVersion(plain.version.id, reviewer, generate)).toEqual({ text: "Zählt einmal pro Woche." });
    expect(await explainCodeVersion(plain.version.id, reviewer, generate)).toEqual({ text: "Zählt einmal pro Woche." });
    expect(asked).toBe(1);
    reader.mockRestore();
    expect((await readCodeAdminApproval(plain.version.id, reviewer)).explanation).toBe(
      "Die Beschreibung nennt Ziele, die du nicht sehen darfst",
    );

    // Source reads with the version bound to its Code; another Code's version is not found.
    expect(await readCodeAdminVersionSource("c_check1", tested.version.id, reviewer)).toMatchObject({
      number: 1,
      files: [
        {
          path: "code.ts",
          lines: [
            { kind: "add", text: "export const a = 1;" },
            { kind: "add", text: "example.item.change();" },
          ],
        },
      ],
    });
    await expect(readCodeAdminVersionSource("c_admin1", tested.version.id, reviewer)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("people without the Cloud-admin role read nothing", async () => {
    for (const read of [
      () => readCodeAdminVersionSource("c_admin1", "e0000000-0000-4000-8000-000000000001", stranger),
      () => explainCodeVersion("e0000000-0000-4000-8000-000000000001", stranger),
      () => readCodeAdminSummary(stranger),
      () => listCodeAdminApprovals(stranger),
      () => listCodeAdminDecided(stranger),
      () => listCodeAdminCodes({}, stranger),
      async () =>
        readCodeAdminCode("c_admin1", {
          ...stranger,
          ownerTitle: null,
          ownerUnavailable: null,
          permissions: await resolvePermissionSet({ accessSubject: stranger.authority.accessSubject }, { code: [], source: [], owner: [] }),
        }),
      () => readCodeAdminPolicy(stranger),
      () => readCodeAdminPolicyHistory(stranger),
      () => readCodeAdminEffective(authorId, stranger),
      () => listCodeAdminCleanup(stranger),
      () => readCodeAdminRunners(stranger),
      () => codeAdminOwnerNames(["c_admin1"], stranger),
    ])
      await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("a Cloud-admin role does not expose a resource owner title outside a managed target", async () => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,created_by)
      VALUES('code:example.item:i_rechn','code',${authorId}::uuid) RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,service_account_id,title,created_by,created_at)
      VALUES('c_place','resource','example.item','i_rechn',${account!.id}::uuid,'Rechnungen',${authorId}::uuid,${fixed})`;
    const owner = spyOn(access, "readCodeOwner").mockResolvedValue({ title: "rechnung@example.test", admin: false });
    try {
      const codes = await listCodeAdminCodes({ app: "example" }, reviewer);
      expect(codes.items).toMatchObject([{ id: "c_place", ownerName: null }]);
      expect(owner).not.toHaveBeenCalled();
      const detail = await readCodeAdminCode("c_place", await resolveCodePermissions("c_place", reviewer, "read"));
      expect(detail.code.ownerName).toBeNull();
      expect(JSON.stringify({ codes, detail })).not.toContain("rechnung@example.test");
      // Detail permission checks may read the owner and refresh its snapshot without exposing the title.
      expect(owner).toHaveBeenCalled();
      expect(await sql<{ title: string | null }[]>`SELECT title FROM auth.service_accounts WHERE id=${account!.id}::uuid`).toEqual([
        { title: "rechnung@example.test" },
      ]);
      owner.mockResolvedValue(null);
      expect((await listCodeAdminCodes({ app: "example" }, reviewer)).items[0]?.ownerName).toBeNull();
      owner.mockRejectedValue(new access.CodeOwnerUnavailableError("down"));
      expect((await readCodeAdminCode("c_place", await resolveCodePermissions("c_place", reviewer, "read"))).code.ownerName).toBeNull();
    } finally {
      owner.mockRestore();
    }
  });
  test("approval rows hide an inaccessible place name and the next version retains my published feedback", async () => {
    await sql`UPDATE code.policy_rules SET value='admin' WHERE group_id=${groupId}::uuid AND row='silent_shared'`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at) VALUES('c_feedback','person',${authorId}::uuid,'Feedback fixture',${authorId}::uuid,${fixed})`;
    const first = await submitCodeVersion(
      submission("c_feedback", "export const one = 1;\nexample.item.change();", null),
      await resolveCodePermissions(submission("c_feedback", "export const one = 1;\nexample.item.change();", null).codeId, author, "write"),
    );
    await createCodeReviewComment(
      { codeId: "c_feedback", versionId: first.version.id, path: "code.ts", line: 2, body: "Use the right destination." },
      reviewer,
    );
    await decideCodeVersion(
      first.binding,
      { outcome: "changes_requested", comment: "Restrict the destination." },
      await resolveCodePermissions(first.binding.codeId, reviewer, "read"),
    );
    const next = await submitCodeVersion(
      submission("c_feedback", "export const two = 2;\nexample.item.change();", first.version.id),
      await resolveCodePermissions(
        submission("c_feedback", "export const two = 2;\nexample.item.change();", first.version.id).codeId,
        author,
        "write",
      ),
    );
    const own = await readCodeAdminApproval(next.version.id, reviewer);
    expect(own.previousChangesRequest).toMatchObject({
      number: 1,
      message: "Restrict the destination.",
      comments: [{ body: "Use the right destination." }],
    });
    expect(own.previousChangesRequest?.comments[0]).not.toHaveProperty("path");
    const [privateAccount] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,created_by)
      VALUES('code:example.item:private-place','code',${authorId}::uuid) RETURNING id`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_type,owner_id,service_account_id,title,created_by,created_at)
      VALUES('c_private1','resource','example.item','private-place',${privateAccount!.id}::uuid,'Private review',${authorId}::uuid,${fixed})`;
    const owner = spyOn(access, "readCodeOwner").mockResolvedValue({ title: "Private place title", admin: true });
    try {
      const privateVersion = await submitCodeVersion(
        submission("c_private1", "export const one = 1;\nexample.item.change();", null),
        await resolveCodePermissions(
          submission("c_private1", "export const one = 1;\nexample.item.change();", null).codeId,
          author,
          "write",
        ),
      );
      owner.mockResolvedValue(null);
      const row = (await listCodeAdminApprovals(reviewer)).items.find((item) => item.codeId === "c_private1");
      expect(row).toMatchObject({
        ownerName: null,
        title: "Private review",
        number: 1,
        author: { name: "Lea Muster", avatarHash: null },
        mainChange: "Diese Version ändert etwas, das andere sehen.",
        reason: { row: "silent_shared", label: "braucht die Freigabe" },
      });
      expect(JSON.stringify(row)).not.toContain("Private place title");
      owner.mockRejectedValue(new access.CodeOwnerUnavailableError("down"));
      expect((await listCodeAdminApprovals(reviewer)).items.find((item) => item.codeId === "c_private1")?.ownerName).toBeNull();
      expect((await readCodeAdminApproval(privateVersion.version.id, reviewer)).ownerName).toBeNull();
    } finally {
      owner.mockRestore();
    }
    // Keep this fixture out of later unfiltered list/count assertions.
    await decideCodeVersion(
      next.binding,
      { outcome: "rejected", comment: "Fixture complete." },
      await resolveCodePermissions(next.binding.codeId, reviewer, "read"),
    );
  });
  test("review SSR uses the common human population for ordinary and emergency authors", async () => {
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at)
      VALUES('c_sole1','person',${authorId}::uuid,'Only admin review',${authorId}::uuid,${fixed})`;
    const pending = await submitCodeVersion(
      submission("c_sole1", "export const one = 1;\nexample.item.change();", null),
      await resolveCodePermissions(submission("c_sole1", "export const one = 1;\nexample.item.change();", null).codeId, author, "write"),
    );
    const review = () => readCodeAdminApproval(pending.version.id, author);
    const allowed = { own: true, canApprove: true, soleAdminNotice: expect.any(String) };
    const denied = { own: true, canApprove: false, soleAdminNotice: null };
    try {
      expect(await review()).toMatchObject(denied);
      // The emergency identity never provides an independent human reviewer.
      await sql`UPDATE auth.users SET uid='admin',emergency_admin=true WHERE id=${reviewerId}::uuid`;
      expect(await review()).toMatchObject(allowed);
      await sql`UPDATE auth.users SET uid='dev-admin',emergency_admin=false WHERE id=${reviewerId}::uuid`;
      await sql`UPDATE auth.users SET uid='admin',emergency_admin=true WHERE id=${authorId}::uuid`;
      expect(await review()).toMatchObject(denied);
      await sql`UPDATE auth.users SET account_expires='2000-01-01' WHERE id=${reviewerId}::uuid`;
      expect(await review()).toMatchObject(allowed);
    } finally {
      await sql`UPDATE auth.users SET uid=id::text,emergency_admin=false,account_expires=NULL WHERE id IN (${authorId}::uuid,${reviewerId}::uuid)`;
    }
  });
  test("Code badge sums the sole author's open request and report, with a shared breakdown and approvals-only bar", async () => {
    await sql`UPDATE approvals.requests SET expires_at=created_at-interval '1 second' WHERE status='pending'`;
    await sql`UPDATE auth.users SET admin=false WHERE id<>${authorId}::uuid`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by,created_at)
      VALUES('c_count1','person',${authorId}::uuid,'Sole admin count',${authorId}::uuid,${fixed})`;
    const pending = await submitCodeVersion(
      submission("c_count1", "export const count = 1;\nexample.item.change();", null),
      await resolveCodePermissions(submission("c_count1", "export const count = 1;\nexample.item.change();", null).codeId, author, "write"),
    );
    await sql`INSERT INTO code.page_reports(code_id,reporter_id,path,text,locale,idempotency_key)
      VALUES('c_count1',${strangerId}::uuid,'/','Check this page','en',gen_random_uuid())`;
    const app = new Hono<AuthContext & { Variables: { adminCodeApprovals?: number; adminCodeCounts?: CodeAdminCounts } }>().get(
      "/admin/code",
      async (c) => {
        if (author.authority.actor.kind !== "user") throw new Error("Expected person");
        c.set("user", author.authority.actor.user);
        c.set("actor", author.authority.actor);
        c.set("accessSubject", author.authority.accessSubject);
        c.set("credentialKind", "session");
        await preloadAdminCodeApprovals(c);
        const summary = await readCodeAdminSummary(author, c.get("adminCodeCounts"));
        const bar = await countPending({ approverUserId: authorId, roleContext: { kind: "request", authority: author.authority } });
        return c.json({ sidebar: c.get("adminCodeApprovals"), bar: bar.total, approvals: summary.approvals, reports: summary.reports });
      },
    );
    expect(await (await app.request("/admin/code")).json()).toEqual({ sidebar: 2, bar: 1, approvals: 1, reports: 1 });
    const signIn = await createTestBrowserSignIn(authorId);
    await decideCodeVersion(
      pending.binding,
      { outcome: "approved" },
      await resolveCodePermissions(
        pending.binding.codeId,
        {
          ...author,
          authority: {
            ...author.authority,
            credentialProof: { kind: "session", userId: authorId, sid: signIn.sid, authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z" },
          },
        },
        "read",
      ),
    );
    expect(await (await app.request("/admin/code")).json()).toEqual({ sidebar: 1, bar: 0, approvals: 0, reports: 1 });
  });
});

// Imported session-fixture cleanup runs at file scope; keep its database until it has finished.
afterAll(async () => {
  await database?.drop();
});
