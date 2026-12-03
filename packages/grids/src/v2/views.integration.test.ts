import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { resolveView, viewScreen } from "../frontend/v2/views/page";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess } from "./access";
import { createBase, deleteBase } from "./bases";
import { createRecord } from "./records";
import { addTable, changeFields } from "./tables";
import { createView, deleteView, displayTab, listViews, setDisplay, updateView } from "./views";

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
const status = (result: { ok: true } | { ok: false; error: { status: number } }) => (result.ok ? 200 : result.error.status);

describe("Grids v2 views and display", () => {
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  const created: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_views");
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
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
  });

  /** A base with the table "Teile" and three records; Ben reads it. */
  const workshop = async () => {
    const base = must(await createBase({ name: "Werkstatt" }, anna.caller));
    created.push(base.id);
    let version = must(
      await addTable(base.id, { version: base.schemaVersion, name: "Teile", recordName: "Teil" }, anna.caller),
    ).schemaVersion;
    version = must(
      await changeFields(
        base.id,
        "teile",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text" },
            { id: "bestand", name: "Bestand", type: "integer" },
            { id: "lagerort", name: "Lagerort", type: "select", options: ["Regal A", "Regal B"] },
            { id: "lieferung", name: "Lieferung", type: "date" },
          ],
        },
        anna.caller,
      ),
    ).schemaVersion;
    for (const [name, bestand, lagerort] of [
      ["Kette", 14, "Regal A"],
      ["Schlauch", 42, "Regal B"],
      ["Bremsbelag", 0, "Regal B"],
    ] as const)
      must(await createRecord(base.id, "teile", { name, bestand, lagerort, lieferung: "2026-12-03" }, anna.caller));
    must(
      await grantBaseAccess({ baseId: base.id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
    );
    return { id: base.id, version };
  };

  baseTest("views are saved for everyone with Read; Write changes them, Manage the display", async () => {
    const { id } = await workshop();
    const empty = must(await listViews(id, "teile", anna.caller));
    expect(empty.views).toEqual([]);
    expect(empty.display.title).toBe("name");

    const katalog = must(
      await createView(
        id,
        "teile",
        { name: " Katalog ", kind: "tiles", config: { query: "lagerort=Regal%20B&sort=name.asc&view=9" } },
        anna.caller,
      ),
    );
    expect(katalog).toMatchObject({ name: "Katalog", kind: "tiles", config: { query: "lagerort=Regal+B&sort=name.asc" } });
    expect(status(await createView(id, "teile", { name: "Katalog", kind: "table", config: {} }, anna.caller))).toBe(409);
    expect(status(await createView(id, "teile", { name: "Falsch", kind: "table", config: { query: "gibts=nicht" } }, anna.caller))).toBe(
      400,
    );
    expect(
      status(await createView(id, "teile", { name: "Spalten", kind: "table", config: { columns: ["name", "name"] } }, anna.caller)),
    ).toBe(400);

    // Ben reads the views, but changes neither views nor the display
    expect(must(await listViews(id, "teile", ben.caller)).views.map((view) => view.name)).toEqual(["Katalog"]);
    expect(status(await createView(id, "teile", { name: "Bens", kind: "table", config: {} }, ben.caller))).toBe(403);
    expect(status(await updateView(id, "teile", katalog.id, { name: "Meins" }, ben.caller))).toBe(403);
    expect(status(await deleteView(id, "teile", katalog.id, ben.caller))).toBe(403);
    const display = { ...empty.display, facts: ["bestand"], calendar: { start: "lieferung", end: null, color: "lagerort" } };
    expect(status(await setDisplay(id, "teile", display, ben.caller))).toBe(403);
    // someone without a grant does not see the base at all
    const stranger = person(testUuid(), "Cleo");
    expect(status(await listViews(id, "teile", stranger.caller))).toBe(404);

    must(await setDisplay(id, "teile", display, anna.caller));
    expect(status(await setDisplay(id, "teile", { ...display, title: "bestand" }, anna.caller))).toBe(400);
    const renamed = must(await updateView(id, "teile", katalog.id, { name: "Lager B", kind: "calendar" }, anna.caller));
    expect(renamed).toMatchObject({
      id: katalog.id,
      name: "Lager B",
      kind: "calendar",
      config: { query: "lagerort=Regal+B&sort=name.asc" },
    });
    const read = must(await listViews(id, "teile", ben.caller));
    expect(read.views).toEqual([renamed]);
    expect(read.display).toEqual(display);

    // the tab "Darstellung" reads the display, the views and the newest record in one opening of the base
    const tab = must(await displayTab(id, "teile", ben.caller));
    expect([tab.views.length, tab.display, tab.sample?.row.name]).toEqual([1, display, "Bremsbelag"]);

    must(await deleteView(id, "teile", katalog.id, anna.caller));
    expect(status(await deleteView(id, "teile", katalog.id, anna.caller))).toBe(404);
    expect(status(await updateView(id, "teile", "x1", { name: "?" }, anna.caller))).toBe(404);
  });

  baseTest("a field a schema change removes leaves the views and the display that named it", async () => {
    const { id, version } = await workshop();
    must(
      await createView(
        id,
        "teile",
        { name: "Regal B", kind: "tiles", config: { query: "lagerort=Regal%20B", columns: ["name", "lagerort"] } },
        anna.caller,
      ),
    );
    const before = must(await listViews(id, "teile", anna.caller));
    must(
      await setDisplay(
        id,
        "teile",
        { ...before.display, tiles: { picture: null, fields: ["bestand", "lagerort"], choice: "lagerort" } },
        anna.caller,
      ),
    );
    must(
      await changeFields(
        id,
        "teile",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text" },
            { id: "bestand", name: "Bestand", type: "integer" },
            { id: "lieferung", name: "Lieferung", type: "date" },
          ],
        },
        anna.caller,
      ),
    );
    const after = must(await listViews(id, "teile", anna.caller));
    expect(after.views[0]?.config).toEqual({ columns: ["name"] });
    expect(after.display.tiles).toEqual({ picture: null, fields: ["bestand"], choice: null });
    expect(after.display.calendar.color).toBeNull();
  });

  baseTest("a page of tiles or a week costs one permission check, the base's directory row and the names it shows", async () => {
    const { id } = await workshop();
    const tiles = must(await createView(id, "teile", { name: "Katalog", kind: "tiles", config: { query: "sort=name.asc" } }, anna.caller));
    const week = must(await createView(id, "teile", { name: "Woche", kind: "calendar", config: {} }, anna.caller));
    must(
      await setDisplay(
        id,
        "teile",
        { ...must(await listViews(id, "teile", anna.caller)).display, calendar: { start: "lieferung", end: null, color: "lagerort" } },
        anna.caller,
      ),
    );
    const opened: { kind?: string; records?: number } = {};
    const pages = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("actor", anna.caller.actor);
        c.set("accessSubject", anna.caller.accessSubject);
        await next();
      })
      .get("/:baseId/:tableId", async (c) => {
        const view = await resolveView(c);
        if (!view || view instanceof Response) return c.text("none", 404);
        opened.kind = view.kind;
        await viewScreen(c, view);
        return c.text("ok");
      });
    const meter = await meterSql();
    try {
      const tilesStatements = await meter.during(async () => pages.request(`/${id}/teile?view=${tiles.id}`));
      expect(opened.kind).toBe("tiles");
      const weekStatements = await meter.during(async () => pages.request(`/${id}/teile?view=${week.id}&woche=2026-12-01`));
      expect(opened.kind).toBe("calendar");
      // DATA-13: the base's directory row and its Read, the names of the base home's last writers; no statement per record
      expect({ tiles: tilesStatements.length, week: weekStatements.length }).toEqual({ tiles: 3, week: 3 });
    } finally {
      await meter.close();
    }
  });
});
