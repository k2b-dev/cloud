import { afterAll, beforeAll, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { compileCapabilityManifest } from "../../capabilities/testing";
import { defineCapabilities } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { toPgTextArray } from "../postgres";
import { applyCapabilityRevisions } from "./capability-revisions";

const suite = databaseSuite();

suite("capability revisions", () => {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const appId = `rev${suffix}`;
  const otherAppId = `other${suffix}`;
  let userId = "";
  const mandateIds: string[] = [];

  const manifest = (revision?: number) =>
    compileCapabilityManifest(
      appId,
      defineCapabilities({
        protocolVersion: 2,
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
      }),
    );

  const mandate = async (name: string, policy: Record<string, unknown>) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy)
      VALUES ('user', ${userId}::uuid, 'pulse', 'pulse.automation', ${`${name}-${suffix}`}, ${JSON.stringify(policy)}::text::jsonb)
      RETURNING id
    `;
    mandateIds.push(row!.id);
    return row!.id;
  };
  const states = async () =>
    Object.fromEntries(
      (
        await sql<{ workload_id: string; state: string }[]>`
          SELECT workload_id, state FROM auth.mandates WHERE id = ANY(${toPgTextArray(mandateIds)}::uuid[])
        `
      ).map((row) => [row.workload_id.replace(`-${suffix}`, ""), row.state]),
    );

  beforeAll(async () => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES (${`revision-${suffix}`}, 'local', 'user', 'Revision Owner', ${`revision-${suffix}@example.test`}, 'Revision', 'Owner')
      RETURNING id
    `;
    userId = user!.id;
  });

  afterAll(async () => {
    await sql`DELETE FROM audit.events WHERE target_type = 'mandate' AND target_id = ANY(${toPgTextArray(mandateIds)}::text[])`;
    await sql`DELETE FROM auth.mandates WHERE id = ANY(${toPgTextArray(mandateIds)}::uuid[])`;
    await sql`DELETE FROM auth.capability_revisions WHERE app_id = ${appId}`;
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("a reused ID pauses the mandates that named it once, and later approvals stay active", async () => {
    const query = `capability.query:thing.find`;
    await mandate("operation", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    await mandate("grant", {
      version: 1,
      apps: [appId],
      operations: ["capability.query:thing.count"],
      actions: "deny",
      grants: [{ appId, capabilityId: "thing.find", kind: "query", fixedInput: {} }],
    });
    await mandate("action", {
      version: 1,
      apps: [appId],
      operations: ["capability.action.run:thing.rename"],
      actions: "require_approval",
    });
    await mandate("other-capability", { version: 1, apps: [appId], operations: ["capability.query:thing.count"], actions: "deny" });
    await mandate("other-app", { version: 1, apps: [otherAppId], operations: [query], actions: "deny" });
    await mandate("wildcard", { version: 1, apps: "*", operations: "*", actions: "require_approval" });

    expect(await applyCapabilityRevisions(appId, manifest())).toEqual({ paused: 0 });
    expect(Object.values(await states()).every((state) => state === "active")).toBe(true);

    expect(await applyCapabilityRevisions(appId, manifest(2))).toEqual({ paused: 3 });
    expect(await states()).toEqual({
      operation: "paused",
      grant: "paused",
      action: "paused",
      "other-capability": "active",
      "other-app": "active",
      wildcard: "active",
    });
    const [audited] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM audit.events
      WHERE action = 'mandate.capability_revision.pause' AND target_id = ANY(${toPgTextArray(mandateIds)}::text[])
    `;
    expect(audited!.count).toBe(3);

    // Approved under the new meaning: a restart applies nothing again.
    await mandate("approved-later", { version: 1, apps: [appId], operations: [query], actions: "deny" });
    expect(await applyCapabilityRevisions(appId, manifest(2))).toEqual({ paused: 0 });
    expect((await states())["approved-later"]).toBe("active");

    expect(await applyCapabilityRevisions(appId, manifest(3))).toEqual({ paused: 1 });
    expect((await states())["approved-later"]).toBe("paused");
  });
});
