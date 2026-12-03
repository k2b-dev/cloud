import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { testUuid } from "../integration-test-utils";
import type { BaseCaller } from "./access";
import { grantBaseAccess } from "./access";
import { createBase, deleteBase } from "./bases";
import { recordView, tableView } from "./record-views";
import { createRecord, updateRecord } from "./records";
import { addTable, changeFields } from "./tables";

// The table and record pages of Grids v2 on rsql: what the server renders for them, with the Postgres statements of a
// page pinned (DATA-13), the titles of references, the names of people and groups, neighbours and the latest writes.

const baseTest = testFor("database", "valkey", "rsql");

const person = (id: string, name: string): { user: User; caller: BaseCaller } => {
  const user: User = {
    id,
    uid: `v2-views-${id}`,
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
  return { user, caller: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: id }, locale: "de" } };
};

const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

describe("Grids v2 table and record pages", () => {
  const created: string[] = [];
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  const group = testUuid();
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_record_views");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const { user } of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
    await sql`INSERT INTO auth.groups (id, cn, provider, name) VALUES (${group}::uuid, ${`v2-views-${group}`}, 'local', 'Werkstatt')`;
  }, 120_000);

  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
  });

  baseTest("a table's page and a record's page: titles, people and groups, neighbours, Verlauf, statements per page", async () => {
    const base = must(await createBase({ name: "Ansichten" }, anna.caller));
    created.push(base.id);
    let version = must(await addTable(base.id, { version: base.schemaVersion, name: "Kunden" }, anna.caller)).schemaVersion;
    version = must(await addTable(base.id, { version, name: "Aufträge" }, anna.caller)).schemaVersion;
    version = must(
      await changeFields(base.id, "kunden", { version, fields: [{ id: "name", name: "Name", type: "text", required: true }] }, anna.caller),
    ).schemaVersion;
    must(
      await changeFields(
        base.id,
        "auftraege",
        {
          version,
          fields: [
            { id: "titel", name: "Titel", type: "text" },
            { id: "kunde", name: "Kunde", type: "reference", table: "Kunden" },
            { id: "zustaendig", name: "Zuständig", type: "person", multiple: true },
            { id: "betrag", name: "Betrag", type: "money", currency: "EUR" },
          ],
        },
        anna.caller,
      ),
    );
    const mia = must(await createRecord(base.id, "kunden", { name: "Mia" }, anna.caller)).record;
    const ids: number[] = [];
    for (const [titel, betrag] of [
      ["Inspektion", 12_000],
      ["Bremsen", 4_500],
      ["Schlauch", 900],
    ] as const)
      ids.push(
        Number(
          must(
            await createRecord(
              base.id,
              "auftraege",
              { titel, kunde: mia.id, betrag, zustaendig: [`account:${anna.user.id}`, `group:${group}`] },
              anna.caller,
            ),
          ).record.id,
        ),
      );
    const second = must(await updateRecord(base.id, "auftraege", String(ids[1]), { revision: 0, values: { betrag: 5_000 } }, anna.caller));
    expect(second.record.revision).toBe(1);

    const table = must(
      await tableView(
        base.id,
        "auftraege",
        () => ({ filters: [{ field: "betrag", min: 1_000 }], sort: { field: "betrag", direction: "desc" } }),
        anna.caller,
      ),
    );
    expect([table.page.matching, table.page.rows.map((row) => row.titel)]).toEqual([2, ["Inspektion", "Bremsen"]]);
    expect(table.page.titles.kunde).toEqual({ [String(mia.id)]: "Mia" });
    expect(table.page.people[`group:${group}`]).toEqual({ id: `group:${group}`, name: "Werkstatt", kind: "group" });
    expect(table.page.people[`account:${anna.user.id}`]?.name).toBe("Anna Test");
    expect(table.tables.map((t) => t.name)).toEqual(["kunden", "auftraege"]);
    expect(table.base.permission).toBe("admin");

    const record = must(await recordView(base.id, "auftraege", String(ids[1]), anna.caller));
    expect(record.titles).toEqual({ kunde: "Mia" });
    expect(record.neighbours).toEqual({ previous: ids[2], next: ids[0] });
    expect(record.history.map((change) => change.op)).toEqual(["update", "insert"]);
    expect(record.changes).toBe(2);
    expect(record.people[`group:${group}`]?.name).toBe("Werkstatt");
    expect(must(await recordView(base.id, "auftraege", null, anna.caller)).record).toBeNull();

    // Without a grant the base does not exist for the caller; a reader sees the pages.
    const hidden = await recordView(base.id, "auftraege", String(ids[0]), ben.caller);
    expect(hidden.ok ? 200 : hidden.error.status).toBe(404);
    must(
      await grantBaseAccess({ baseId: base.id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
    );
    expect(must(await tableView(base.id, "auftraege", () => ({}), ben.caller)).base.permission).toBe("read");
    const missing = await recordView(base.id, "auftraege", "999", anna.caller);
    expect(missing.ok ? 200 : missing.error.status).toBe(404);

    // Postgres per page (DATA-13): the base's directory row, the permission and the names on the base's frame, then the
    // names the page shows. Neither grows with the rows, groups or references of the page.
    const meter = await meterSql();
    try {
      expect(await meter.during(() => tableView(base.id, "auftraege", () => ({ group: "kunde" }), anna.caller))).toHaveLength(4);
      expect(await meter.during(() => recordView(base.id, "auftraege", String(ids[0]), anna.caller))).toHaveLength(4);
    } finally {
      await meter.close();
    }
  });
});
