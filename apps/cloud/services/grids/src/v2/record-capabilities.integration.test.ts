import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertCapabilityReview } from "@k2b/cloud/capabilities/testing";
import { type CapabilityExecutionContext, ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";
import { applySchema } from "../engine/schema-change";
import { testUuid } from "../integration-test-utils";
import { grantBaseAccess, lookupManagedV2Bases, managedV2Bases, revokeBaseAccess, updateBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import { createBase, deleteBase, getBase, openEngine } from "./bases";
import { v2CapabilityQueries, v2RecordActions, v2RecordQueries } from "./capabilities";
import { deliverChanges } from "./changes";
import { gridsPageContext, tableIdentity } from "./resource-context";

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
    ...testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } }),
    user,
    locale,
    requestId: testUuid(),
    idempotencyKey: testUuid(),
    origin: "app",
    signal: new AbortController().signal,
    target: { type: "grids.base", id: baseId },
  });
  const caller = (user: User) =>
    testCaller({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } });

  const list = v2RecordQueries["records.list"];
  const read = v2RecordQueries["record.read"];
  const nextNumber = v2RecordQueries["record.next-number"];
  const create = v2RecordActions["record.create"];
  const update = v2RecordActions["record.update"];
  const finalize = v2RecordActions["record.finalize"];
  const code = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "OK" : result.error?.code);

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_record_capabilities");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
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

  capabilityTest("Code uses a revocable direct grant; writing the saved value back produces no follow-up event", async () => {
    const base = await createBase({ name: "Code permissions" }, caller(anna));
    if (!base.ok) throw new Error(base.error.message);
    const baseId = base.data.id;
    created.push(baseId);
    const engine = await openEngine(baseId);
    if (!engine.ok) throw new Error(engine.error.message);
    await applySchema(
      engine.data,
      { id: "account:fixture" },
      { version: 1, tables: [{ name: "entries", label: "Entries", fields: [{ name: "title", type: "text" }], rules: {} }] },
      { expectVersion: 1, backupName: "code_fixture" },
    );
    const account = await insertCodeAccount(`grids.base:${baseId}`, { title: "Code permissions" });
    const serviceAccount = ServiceAccountSchema.parse({
      id: account.id,
      name: `code:grids.base:${baseId}`,
      owner: { kind: "organization" },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-04T12:00:00.000Z",
    });
    const context: CapabilityExecutionContext = {
      ...contextOf(anna, baseId),
      ...testCaller({
        actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["read", "write"] },
        accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
      }),
      user: null,
      origin: "app",
    };
    const input = create.input.parse({ table: "entries", values: { title: "Unchanged" } });
    try {
      // Like every unshared base, it is hidden. Read alone reveals it but refuses writes with 403.
      const hidden = await create.run(input, context);
      expect(!hidden.ok && hidden.error.status).toBe(404);
      const grant = await grantBaseAccess({
        baseId,
        principal: { type: "service_account", serviceAccountId: serviceAccount.id },
        permission: "read",
        caller: caller(anna),
      });
      if (!grant.ok) throw new Error(grant.error.message);
      const refused = await create.run(input, context);
      expect(!refused.ok && refused.error.status).toBe(403);
      const edited = await updateBaseAccess({ baseId, accessId: grant.data.id, permission: "write", caller: caller(anna) });
      if (!edited.ok) throw new Error(edited.error.message);
      const made = await create.run(input, context);
      if (!made.ok) throw new Error(made.error.message);
      const record = made.data.data;
      expect(record.revision).toBe(0);
      expect(await deliverChanges(baseId)).toBe(1);
      const saved = () => sql<{ payload: { data: { record: number; revision: number } } }[]>`
        SELECT payload FROM events.outbox WHERE app_id='grids' AND kind='event'
          AND payload->>'type'='grids.record.saved' AND payload->'place'->>'id'=${baseId} ORDER BY seq`;
      let runs = 0;
      // Model the subscriber's write for each saved event; a second delivery must have no work to trigger.
      for (const { payload } of await saved()) {
        runs++;
        const result = await update.run(
          update.input.parse({
            table: "entries",
            record: String(payload.data.record),
            revision: payload.data.revision,
            values: input.values,
          }),
          context,
        );
        if (!result.ok) throw new Error(result.error.message);
        expect(result.data.data.revision).toBe(0);
      }
      expect(await deliverChanges(baseId)).toBe(0);
      expect(await saved()).toHaveLength(1);
      expect(runs).toBe(1);
      expect(await engine.data.audit("entries", record.id)).toHaveLength(1);
      const revoked = await revokeBaseAccess({ baseId, accessId: grant.data.id, caller: caller(anna) });
      if (!revoked.ok) throw new Error(revoked.error.message);
      const deniedAgain = await create.run(input, context);
      expect(!deniedAgain.ok && deniedAgain.error.status).toBe(404);

      // What is public is open to Code only for reading, also when everyone may do more.
      for (const permission of ["write", "admin"]) {
        const [open] = await sql<{ id: string }[]>`INSERT INTO auth.access (permission) VALUES (${permission}) RETURNING id`;
        await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${open!.id}::uuid)`;
        expect(code(await list.run(list.input.parse({ table: "entries" }), context))).toBe("OK");
        const publicWrite = await create.run(input, context);
        expect(!publicWrite.ok && publicWrite.error.status).toBe(403);
        const manager: Parameters<typeof managedV2Bases>[1] = {
          actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["admin"] },
          accessSubject: context.accessSubject,
        };
        expect(await managedV2Bases([baseId], manager)).toEqual([]);
        expect(await lookupManagedV2Bases(baseId, manager)).toEqual([]);
        await sql`DELETE FROM auth.access WHERE id = ${open!.id}::uuid`;
      }
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${serviceAccount.id}::uuid`;
    }
  });

  capabilityTest("the assistant sees the current base catalogue only with read access and never receives cells", async () => {
    const base = await createBase({ name: "Inventar", template: "inventar", examples: true }, { ...caller(anna), locale: "de" });
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const query = v2CapabilityQueries["base.context"];
    const result = await query.run({}, contextOf(anna, base.data.id));
    if (!result.ok) throw new Error(result.error.message);
    const place = query.data.parse(result.data.data);
    expect(place.title).toBe("Inventar");
    expect(place.context).toContain('"table":"ausleihen"');
    expect(place.context).not.toContain("Beispielprojektor");
    const refused = await query.run({}, contextOf(ben, base.data.id));
    expect(!refused.ok && refused.error.status).toBe(404);
  });

  capabilityTest("inventory record filters apply before counts and paging and include reference titles", async () => {
    const base = await createBase({ name: "Inventar", template: "inventar", examples: true }, { ...caller(anna), locale: "de" });
    if (!base.ok) throw new Error(base.error.message);
    created.push(base.data.id);
    const context = contextOf(anna, base.data.id);
    for (const [id, person] of [
      ["1", anna],
      ["2", ben],
      ["3", anna],
    ] as const) {
      const saved = await update.run(
        update.input.parse({ table: "ausleihen", record: id, revision: 0, values: { person: "account:" + person.id } }),
        context,
      );
      if (!saved.ok) throw new Error(saved.error.message);
    }
    const result = await list.run(
      list.input.parse({ table: "ausleihen", filters: [{ field: "person", in: ["account:" + anna.id] }], limit: 1, offset: 1 }),
      context,
    );
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.data).toMatchObject({
      matching: 2,
      total: 3,
      rows: [{ id: 1, person: "account:" + anna.id }],
      titles: { gegenstand: { "1": "Beispielprojektor" } },
    });
    expect(result.data.data.rows).toHaveLength(1);
    const open = await list.run(list.input.parse({ table: "ausleihen", filters: [{ field: "zurueck_am", in: [null] }] }), context);
    expect(open.ok && open.data.data.matching).toBe(2);
    expect(
      list.input.safeParse({ table: "ausleihen", filters: Array.from({ length: 21 }, () => ({ field: "person", in: [null] })) }).success,
    ).toBe(false);
    expect(list.input.safeParse({ table: "ausleihen", filters: [{ field: "person", in: [] }] }).success).toBe(false);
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
    expect(list.input.safeParse({ table: "rechnungen", limit: 201 }).success).toBe(false);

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
    // The panel publishes identifiers, never the cell values. Each reader resolves a live
    // table incarnation under the current viewer's own grant.
    const currentBase = await getBase(base.data.id, caller(anna), { activity: false });
    if (!currentBase.ok) throw new Error(currentBase.error.message);
    const tableId = tableIdentity(currentBase.data, "rechnungen");
    if (!tableId) throw new Error("Missing table identity");
    const panel = gridsPageContext(base.data.id, tableId, Number(id));
    expect(panel.open.map((ref) => ref.type)).toEqual(["grids.base-record", "grids.base-table"]);
    expect(gridsPageContext(base.data.id, tableId).open).toEqual(panel.open.slice(1));
    expect(gridsPageContext(base.data.id, undefined, Number(id)).open).toEqual([]);
    const recordReader = v2CapabilityQueries["base-record.read"];
    const tableReader = v2CapabilityQueries["base-table.read"];
    const tableResult = await tableReader.run({ id: panel.open[1]!.id }, reader);
    expect(tableResult).toMatchObject({ ok: true, data: { data: { base: base.data.id, table: "rechnungen" } } });
    const lookup = await recordReader.run({ id: panel.open[0]!.id }, reader);
    expect(lookup).toMatchObject({ ok: true, data: { data: { base: base.data.id, table: "rechnungen", record: id } } });
    expect(JSON.stringify(lookup)).not.toContain("Werkstatt Mai");
    expect(code(await tableReader.run({ id: panel.open[1]!.id }, outsider))).toBe("NOT_FOUND");
    expect(code(await recordReader.run({ id: panel.open[0]!.id }, outsider))).toBe("NOT_FOUND");
    for (const bad of [
      panel.open[1]!.id,
      panel.open[0]!.id + ":extra",
      panel.open[1]!.id + ":0",
      panel.open[1]!.id + ":9007199254740992",
      panel.open[0]!.id.replace(tableId, testUuid()),
      panel.open[1]!.id + ":9999",
    ])
      expect(code(await recordReader.run({ id: bad }, reader))).toBe("NOT_FOUND");
    expect(code(await list.run(list.input.parse({ table: "rechnungen" }), outsider))).toBe("NOT_FOUND");
    expect(code(await read.run(read.input.parse({ table: "rechnungen", record: id }), outsider))).toBe("NOT_FOUND");
    expect(code(await read.run(read.input.parse({ table: "fehlt", record: id }), writer))).toBe("NOT_FOUND");
  });
});
