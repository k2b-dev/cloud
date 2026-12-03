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
import { CHANGED_SHOWN, CHANGES_PAGE_MAX, recordChanges, recordView, tableView } from "./record-views";
import { createRecord, updateRecord } from "./records";
import { addTable, changeFields } from "./tables";

// The table and record pages of Grids v2 on rsql: what the server renders for them, with the Postgres statements of a
// page pinned (DATA-13), the titles of references, the names of people and groups and the latest writes.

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

  baseTest("a table's page and a record's page: titles, people and groups, Verlauf, statements per page", async () => {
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
    expect(record.history.map((change) => [change.op, change.changed])).toEqual([
      ["update", ["betrag"]],
      ["insert", []],
    ]);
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

  baseTest("a large record's whole Verlauf pages through as summaries, its changed columns capped", async () => {
    const base = must(await createBase({ name: "Große Akten" }, anna.caller));
    created.push(base.id);
    const version = must(await addTable(base.id, { version: base.schemaVersion, name: "Akten" }, anna.caller)).schemaVersion;
    const columns = Array.from({ length: CHANGED_SHOWN + 4 }, (_, at) => `feld_${at + 1}`);
    must(
      await changeFields(
        base.id,
        "akten",
        {
          version,
          fields: [{ id: "text", name: "Text", type: "text" }, ...columns.map((id) => ({ id, name: id, type: "text" as const }))],
        },
        anna.caller,
      ),
    );
    // 200 KiB of text per write: each write's stored values before and after are 400 KiB, so seven writes hold far more
    // than the 1 MiB a SQL response may carry; the summaries leave them in the base
    const big = (letter: string) => letter.repeat(200 * 1024);
    const id = String(must(await createRecord(base.id, "akten", { text: big("a") }, anna.caller)).record.id);
    must(
      await grantBaseAccess({
        baseId: base.id,
        principal: { type: "user", userId: ben.user.id },
        permission: "write",
        caller: anna.caller,
      }),
    );
    let revision = 0;
    for (const letter of ["b", "c", "d", "e", "f"])
      revision = Number(
        must(await updateRecord(base.id, "akten", id, { revision, values: { text: big(letter) } }, ben.caller)).record.revision,
      );
    // one write of every column names the first `CHANGED_SHOWN` and counts the others
    const every = Object.fromEntries([["text", big("g")], ...columns.map((name) => [name, "neu"])]);
    must(await updateRecord(base.id, "akten", id, { revision, values: every }, anna.caller));

    const all = must(await recordChanges(base.id, "akten", id, {}, anna.caller));
    expect(all.entries.map((entry) => entry.op)).toEqual(["update", "update", "update", "update", "update", "update", "insert"]);
    expect(all.next).toBeNull();
    const [newest] = all.entries;
    expect([newest?.changed.length, newest?.more]).toEqual([CHANGED_SHOWN, columns.length + 1 - CHANGED_SHOWN]);
    expect(all.entries[1]).toMatchObject({ changed: ["text"], more: 0, by: `account:${ben.user.id}` });
    expect(all.people[`account:${ben.user.id}`]?.name).toBe("Ben Test");
    expect(JSON.stringify(all).length).toBeLessThan(16 * 1024);

    // pages of three by the cursor `before`: every write once, newest first, the last page without a next one
    const paged: number[] = [];
    let before: number | undefined;
    for (let page = 0; page < 5; page++) {
      const next = must(await recordChanges(base.id, "akten", id, { limit: 3, ...(before ? { before } : {}) }, anna.caller));
      paged.push(...next.entries.map((entry) => entry.id));
      if (next.next === null) break;
      before = next.next;
    }
    expect(paged).toEqual(all.entries.map((entry) => entry.id));
    expect((await recordChanges(base.id, "akten", id, { limit: CHANGES_PAGE_MAX + 1 }, anna.caller)).ok).toBe(false);
    // the record's page reads its latest writes as the same summaries
    expect(must(await recordView(base.id, "akten", id, anna.caller)).history).toEqual(all.entries.slice(0, 5));

    // Postgres per page (DATA-13): the base's frame and the names of who wrote, not growing with the page
    const meter = await meterSql();
    try {
      expect(await meter.during(() => recordChanges(base.id, "akten", id, { limit: 1 }, anna.caller))).toHaveLength(4);
      expect(await meter.during(() => recordChanges(base.id, "akten", id, {}, anna.caller))).toHaveLength(4);
    } finally {
      await meter.close();
    }
  });
});
