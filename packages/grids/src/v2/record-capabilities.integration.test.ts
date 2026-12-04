import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertCapabilityReview } from "@k2b/cloud/capabilities/testing";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { applySchema } from "../engine/schema-change";
import { testUuid } from "../integration-test-utils";
import { grantBaseAccess } from "./access";
import { createBase, deleteBase, openEngine } from "./bases";
import { v2RecordActions, v2RecordQueries } from "./capabilities";

// The records of a Grids v2 base as capabilities (Assistant, Code, MCP): the base is the target, and every call goes
// through the records services with the caller's own permission, as the records API does.

const capabilityTest = testFor("database", "valkey", "rsql");

const person = (name: string) => {
  const id = testUuid();
  const user: User = {
    id,
    uid: `v2-capabilities-${id}`,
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
  };
  return user;
};

describe("Grids v2 record capabilities", () => {
  const anna = person("Anna");
  const ben = person("Ben");
  const lia = person("Lia");
  const created: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  const contextOf = (user: User, baseId: string, locale = "de"): CapabilityExecutionContext => ({
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    user,
    locale,
    requestId: testUuid(),
    idempotencyKey: testUuid(),
    origin: "app",
    signal: new AbortController().signal,
    target: { type: "grids.v2_base", id: baseId },
  });
  const caller = (user: User) => ({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } });

  const list = v2RecordQueries["v2.records.list"];
  const read = v2RecordQueries["v2.record.read"];
  const nextNumber = v2RecordQueries["v2.record.next-number"];
  const create = v2RecordActions["v2.record.create"];
  const update = v2RecordActions["v2.record.update"];
  const finalize = v2RecordActions["v2.record.finalize"];
  const code = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "OK" : result.error?.code);

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_record_capabilities");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await writeKey("grids.v2_preview", true);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets", "grids.v2_preview"]);
    for (const user of [anna, ben, lia])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
  }, 120_000);

  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, caller(anna)).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
  });

  capabilityTest("create, read, list, change at a revision, finalise at the expected number; each for whom it may", async () => {
    const base = await createBase({ name: "Rechnungen" }, caller(anna));
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const engine = await openEngine(base.data.id);
    if (!engine.ok) throw new Error(engine.error.message);
    await applySchema(
      engine.data,
      { id: "account:fixture" },
      {
        version: 1,
        tables: [
          {
            name: "rechnungen",
            label: "Rechnungen",
            fields: [
              { name: "titel", type: "text", required: true },
              { name: "betrag", type: "integer" },
              { name: "nummer", type: "sequence", prefix: "N-", width: 4 },
            ],
            rules: { finalise: { sequenceField: "nummer" }, search: ["titel"] },
          },
        ],
      },
      { expectVersion: base.data.schemaVersion, backupName: "v2" },
    );
    const granted = await grantBaseAccess({
      baseId: base.data.id,
      principal: { type: "user", userId: ben.id },
      permission: "read",
      caller: caller(anna),
    });
    if (!granted.ok) throw new Error(granted.error.message);
    const writer = contextOf(anna, base.data.id);

    // a write's review names the table by its label; the run writes through the service
    const values = { table: "rechnungen", values: { titel: "Werkstatt Mai", betrag: 120 } };
    const review = await create.review(create.input.parse(values), writer);
    if (!review.ok) throw new Error(review.error.message);
    assertCapabilityReview(review.data);
    expect(JSON.stringify(review.data)).toContain("Datensatz in Rechnungen anlegen");
    const made = await create.run(create.input.parse(values), writer);
    if (!made.ok) throw new Error(made.error.message);
    expect(made.data.data).toEqual({ id: 1, revision: 0, state: "draft" });
    const id = String(made.data.data.id);

    const shown = await read.run(read.input.parse({ table: "rechnungen", record: id }), writer);
    if (!shown.ok) throw new Error(shown.error.message);
    expect(shown.data.data.record).toMatchObject({ titel: "Werkstatt Mai", betrag: 120, revision: 0 });
    expect(shown.data.data.people[`account:${anna.id}`]?.name).toBe("Anna Test");

    const page = await list.run(list.input.parse({ table: "rechnungen", search: "Werkstatt" }), contextOf(ben, base.data.id));
    if (!page.ok) throw new Error(page.error.message);
    expect([page.data.data.matching, page.data.data.rows.map((row) => row.titel)]).toEqual([1, ["Werkstatt Mai"]]);
    expect(list.input.safeParse({ table: "rechnungen", limit: 51 }).success).toBe(false);

    // a change names the revision it was made from; a stale one is refused with the stable code
    const stale = await update.run(update.input.parse({ table: "rechnungen", record: id, revision: 5, values: { betrag: 125 } }), writer);
    expect(code(stale)).toBe("RECORD_CHANGED");
    const changed = await update.run(update.input.parse({ table: "rechnungen", record: id, revision: 0, values: { betrag: 125 } }), writer);
    expect(changed.ok && changed.data.data).toEqual({ id: 1, revision: 1, state: "draft" });

    // finalising: the number previewed, then drawn at that number; the record is locked afterwards
    const next = await nextNumber.run(nextNumber.input.parse({ table: "rechnungen" }), writer);
    expect(next.ok && next.data.data.number).toBe("N-0001");
    const taken = finalize.input.parse({ table: "rechnungen", record: id, revision: 1, expectNumber: "N-0002" });
    expect(code(await finalize.run(taken, writer))).toBe("NUMBER_CHANGED");
    const finalInput = finalize.input.parse({ table: "rechnungen", record: id, revision: 1, expectNumber: "N-0001" });
    const finalReview = await finalize.review(finalInput, writer);
    if (!finalReview.ok) throw new Error(finalReview.error.message);
    assertCapabilityReview(finalReview.data);
    const finalised = await finalize.run(finalInput, writer);
    expect(finalised.ok && finalised.data.data).toEqual({ id: 1, revision: 2, state: "final" });
    const locked = await update.run(update.input.parse({ table: "rechnungen", record: id, revision: 2, values: { betrag: 1 } }), writer);
    expect(code(locked)).toBe("LOCKED");

    // a reader reads but neither writes nor previews the number; someone without access finds no base
    const reader = contextOf(ben, base.data.id);
    expect(code(await create.run(create.input.parse(values), reader))).toBe("FORBIDDEN");
    expect(code(await create.review(create.input.parse(values), reader))).toBe("FORBIDDEN");
    expect(code(await nextNumber.run(nextNumber.input.parse({ table: "rechnungen" }), reader))).toBe("FORBIDDEN");
    const outsider = contextOf(lia, base.data.id);
    expect(code(await list.run(list.input.parse({ table: "rechnungen" }), outsider))).toBe("NOT_FOUND");
    expect(code(await read.run(read.input.parse({ table: "rechnungen", record: id }), outsider))).toBe("NOT_FOUND");
    expect(code(await read.run(read.input.parse({ table: "fehlt", record: id }), writer))).toBe("NOT_FOUND");

    // while v2 is switched off, no base exists for anyone
    await writeKey("grids.v2_preview", false);
    await invalidateSettingsCache(["grids.v2_preview"]);
    try {
      expect(code(await list.run(list.input.parse({ table: "rechnungen" }), writer))).toBe("NOT_FOUND");
      expect(code(await create.review(create.input.parse(values), writer))).toBe("NOT_FOUND");
    } finally {
      await writeKey("grids.v2_preview", true);
      await invalidateSettingsCache(["grids.v2_preview"]);
    }
  });
});
