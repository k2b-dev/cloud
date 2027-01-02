import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { inventory, publishedEntry } from "../../_internal/define-app.test-fixture";
import * as setupLock from "../../_internal/setup-lock";
import { compileCapabilityManifest } from "../../capabilities/testing";
import { defineCapabilities } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../identity/constants";
import { toPgTextArray } from "../postgres";
import { applyCapabilityRevisions } from "./capability-revisions";

const suite = databaseSuite();

const definitions = (revision?: number) =>
  defineCapabilities({
    protocolVersion: 3,
    queries: {
      "thing.find": {
        title: "Find things",
        description: "Finds things by name.",
        input: z.object({ name: z.string().max(100).describe("Name to find.") }).strict(),
        data: z.array(z.object({ id: z.string() }).strict()).max(10),
        openWorld: false,
        ...(revision === undefined ? {} : { revision }),
        run: async () => ok({ data: [] }),
      },
      "thing.count": {
        title: "Count things",
        description: "Counts things.",
        input: z.object({}).strict(),
        data: z.number(),
        openWorld: false,
        run: async () => ok({ data: 0 }),
      },
    },
    actions: {
      "thing.rename": {
        title: "Rename thing",
        description: "Renames one thing.",
        input: z.object({ id: z.string().max(100).describe("Thing ID."), name: z.string().max(100).describe("New name.") }).strict(),
        data: z.object({ id: z.string() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...(revision === undefined ? {} : { revision }),
        run: async (input) => ok({ data: { id: input.id } }),
      },
    },
  });

suite("capability revisions", () => {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  let userId = "";
  const mandateIds: string[] = [];
  const codeIds: string[] = [];
  const appIds: string[] = [];
  const subscriptionIds: string[] = [];

  const app = (name: string) => {
    const appId = `${name}${suffix}`;
    appIds.push(appId);
    return { appId, manifest: (revision?: number) => compileCapabilityManifest(appId, definitions(revision)) };
  };
  const mandate = async (name: string, policy: Record<string, unknown>) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy)
      VALUES ('user', ${userId}::uuid, 'pulse', 'pulse.automation', ${`${name}-${suffix}`}, ${JSON.stringify(policy)}::text::jsonb)
      RETURNING id
    `;
    mandateIds.push(row!.id);
    return row!.id;
  };
  const mandateStates = async () =>
    Object.fromEntries(
      (
        await sql<{ workload_id: string; state: string }[]>`
          SELECT workload_id, state FROM auth.mandates WHERE id = ANY(${toPgTextArray(mandateIds)}::uuid[])
        `
      ).map((row) => [row.workload_id.replace(`-${suffix}`, ""), row.state]),
    );
  const pausedAudits = async (action: string, ids: string[]) =>
    (
      await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM audit.events WHERE action = ${action} AND target_id = ANY(${toPgTextArray(ids)}::text[])
      `
    )[0]!.count;

  beforeAll(async () => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${`revision-${suffix}`}, 'local', 'user', 'Revision Owner', ${`revision-${suffix}@example.test`}, 'Revision', 'Owner')
      RETURNING id
    `;
    userId = user!.id;
  });

  afterAll(async () => {
    await sql`DELETE FROM audit.events WHERE target_id = ANY(${toPgTextArray([...mandateIds, ...codeIds])}::text[])`;
    await sql`DELETE FROM auth.mandates WHERE id = ANY(${toPgTextArray(mandateIds)}::uuid[])`;
    await sql`DELETE FROM events.app_subscriptions WHERE id = ANY(${toPgTextArray(subscriptionIds)}::text[])`;
    await sql`DELETE FROM code.codes WHERE id = ANY(${toPgTextArray(codeIds)}::text[])`;
    await sql`DELETE FROM auth.capability_revisions WHERE app_id = ANY(${toPgTextArray(appIds)}::text[])`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("a reused ID pauses the mandates that named it once, and later approvals stay active", async () => {
    const { appId, manifest } = app("rev");
    const query = "capability.query:thing.find";
    await mandate("operation", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    await mandate("grant", {
      version: 1,
      apps: [appId],
      operations: ["capability.query:thing.count"],
      actions: "deny",
      grants: [{ appId, capabilityId: "thing.find", kind: "query", fixedInput: {} }],
    });
    await mandate("action", { version: 1, apps: [appId], operations: ["capability.action.run:thing.rename"], actions: "require_approval" });
    await mandate("other-capability", { version: 1, apps: [appId], operations: ["capability.query:thing.count"], actions: "deny" });
    await mandate("other-app", { version: 1, apps: [`other${suffix}`], operations: [query], actions: "deny" });
    await mandate("wildcard", { version: 1, apps: "*", operations: "*", actions: "require_approval" });

    expect(await applyCapabilityRevisions(appId, manifest())).toEqual({ mandates: 0, codes: 0, activations: 0, lowered: 0 });
    expect(Object.values(await mandateStates()).every((state) => state === "active")).toBe(true);

    expect(await applyCapabilityRevisions(appId, manifest(2))).toEqual({ mandates: 3, codes: 0, activations: 0, lowered: 0 });
    expect(await mandateStates()).toEqual({
      operation: "paused",
      grant: "paused",
      action: "paused",
      "other-capability": "active",
      "other-app": "active",
      wildcard: "active",
    });
    expect(await pausedAudits("mandate.capability_revision.pause", mandateIds)).toBe(3);

    // Approved under the new meaning: a restart applies nothing again.
    await mandate("approved-later", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    expect(await applyCapabilityRevisions(appId, manifest(2))).toEqual({ mandates: 0, codes: 0, activations: 0, lowered: 0 });
    expect((await mandateStates())["approved-later"]).toBe("active");

    expect(await applyCapabilityRevisions(appId, manifest(3))).toEqual({ mandates: 1, codes: 0, activations: 0, lowered: 0 });
    expect((await mandateStates())["approved-later"]).toBe("paused");
  });

  test("Code whose approved version declares the operation pauses, loses its events and its waiting activation", async () => {
    const { appId, manifest } = app("code");
    const code = async (name: string, operation: string, state: "active" | "manual") => {
      const id = `c_${name}${suffix.slice(0, 8)}`;
      codeIds.push(id);
      await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title) VALUES (${id}, 'person', ${userId}::uuid, ${name})`;
      const manifestJson = JSON.stringify({ permissions: [{ operation, target: null }] });
      const [version] = await sql<{ id: string }[]>`
        INSERT INTO code.versions (code_id, number, source_files, bundle, source_hash, bundle_hash, manifest, source_bytes, bundle_bytes)
        VALUES (${id}, 1, '{}', 'fixture', ${"a".repeat(64)}, ${"b".repeat(64)}, ${manifestJson}::text::jsonb, 0, 7)
        RETURNING id
      `;
      await sql`UPDATE code.codes SET state = ${state === "manual" ? "paused" : "active"},
        pause_reason = ${state === "manual" ? "manual" : null}, active_version_id = ${version!.id}::uuid WHERE id = ${id}`;
      return id;
    };
    const named = await code("named", `${appId}.thing.find`, "active");
    const pages = await code("pages", `${appId}.thing.find`, "manual");
    const other = await code("other", `${appId}.thing.count`, "active");
    // An activation of a newer version, still waiting, for Code that is about to pause.
    const [next] = await sql<{ id: string }[]>`
      INSERT INTO code.versions (code_id, number, source_files, bundle, source_hash, bundle_hash, manifest, source_bytes, bundle_bytes)
      VALUES (${named}, 2, '{}', 'fixture', ${"c".repeat(64)}, ${"d".repeat(64)},
        ${JSON.stringify({ permissions: [{ operation: `${appId}.thing.find`, target: null }] })}::text::jsonb, 0, 7)
      RETURNING id
    `;
    const activationId = crypto.randomUUID();
    await sql`INSERT INTO code.activations (id, code_id, version_id, locale, cloud_admin, state)
      VALUES (${activationId}::uuid, ${named}, ${next!.id}::uuid, 'en', false, 'waiting')`;
    const subscriptions = { [named]: `code-sub-named-${suffix}`, [other]: `code-sub-other-${suffix}` };
    subscriptionIds.push(...Object.values(subscriptions));
    for (const [key, id] of Object.entries(subscriptions))
      await sql`INSERT INTO events.app_subscriptions (id, app_id, event_type, version, state, resource_binding)
        VALUES (${id}, 'core', ${`${appId}.thing.changed`}, 1, 'active', ${JSON.stringify({ consumer: "core.code", key })}::text::jsonb)`;

    expect(await applyCapabilityRevisions(appId, manifest(2))).toEqual({ mandates: 0, codes: 2, activations: 1, lowered: 0 });
    const [activation] = await sql<{ state: string; cancel_requested: boolean }[]>`
      SELECT state, cancel_requested FROM code.activations WHERE id = ${activationId}::uuid`;
    expect(activation).toEqual({ state: "rolling_back", cancel_requested: true });
    const subscriptionStates = await sql<{ id: string; state: string }[]>`
      SELECT id, state FROM events.app_subscriptions WHERE id = ANY(${toPgTextArray(Object.values(subscriptions))}::text[])`;
    expect(Object.fromEntries(subscriptionStates.map((row) => [row.id, row.state]))).toEqual({
      [subscriptions[named]!]: "cancelled",
      [subscriptions[other]!]: "active",
    });
    const states = await sql<{ id: string; state: string; pause_reason: string | null }[]>`
      SELECT id, state, pause_reason FROM code.codes WHERE id = ANY(${toPgTextArray([named, pages, other])}::text[]) ORDER BY id`;
    expect(Object.fromEntries(states.map((row) => [row.id, [row.state, row.pause_reason]]))).toEqual({
      [named]: ["paused", "revoked"],
      [pages]: ["paused", "revoked"],
      [other]: ["active", null],
    });
    expect(await pausedAudits("code.capability_revision.pause", [named, pages, other])).toBe(2);
    expect(await pausedAudits("code.capability_revision.activation_cancel", [named])).toBe(1);
  });

  test("an earlier app version lowers the revision, and the next raise pauses what was approved in between", async () => {
    const { appId, manifest } = app("back");
    const query = "capability.query:thing.find";
    await mandate("before", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    expect(await applyCapabilityRevisions(appId, manifest(2))).toMatchObject({ mandates: 1, lowered: 0 });
    expect(await applyCapabilityRevisions(appId, manifest())).toEqual({ mandates: 0, codes: 0, activations: 0, lowered: 2 });
    expect((await sql`SELECT 1 FROM auth.capability_revisions WHERE app_id = ${appId}`).length).toBe(0);
    await mandate("rolled-back", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    expect(await applyCapabilityRevisions(appId, manifest(2))).toMatchObject({ mandates: 1, lowered: 0 });
    expect((await mandateStates())["rolled-back"]).toBe("paused");
  });

  test("an app start pauses the mandates after its setup and before it writes itself to the registry", async () => {
    const { appId } = app("seam");
    const named = await mandate("seam", { version: 1, apps: [appId], operations: ["capability.query:thing.find"], actions: "deny" });
    const stateAt: string[] = [];
    const state = async () => (await sql<{ state: string }[]>`SELECT state FROM auth.mandates WHERE id = ${named}::uuid`)[0]!.state;
    // Setup runs first, so Core creates its tables before its start reads them; the setup lease needs no NATS here.
    const lease = spyOn(setupLock, "runSetupExclusively").mockImplementation((_appId, setup) => setup());
    try {
      await publishedEntry(
        {
          ...inventory,
          id: appId,
          baseUrl: `http://${appId}:3000`,
          invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
          routes: [`/api/${appId}`, `/app/${appId}`],
        },
        async () => {
          stateAt.push(`started:${await state()}`);
        },
        undefined,
        {
          capabilities: definitions(2),
          lifecycle: {
            setup: async () => {
              stateAt.push(`setup:${await state()}`);
            },
          },
        },
        async () => {
          stateAt.push(`register:${await state()}`);
        },
      );
    } finally {
      lease.mockRestore();
    }
    expect(stateAt).toEqual(["setup:active", "register:paused", "started:paused"]);
  });

  test("a start with every revision applied reads one row set and changes nothing", async () => {
    const { appId, manifest } = app("meter");
    await applyCapabilityRevisions(appId, manifest(2));
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => applyCapabilityRevisions(appId, manifest(2)));
      expect(statements).toHaveLength(1);
      expect(statements[0]).toStartWith("SELECT capability_id, revision FROM auth.capability_revisions");
    } finally {
      await meter.close();
    }
  });
});
