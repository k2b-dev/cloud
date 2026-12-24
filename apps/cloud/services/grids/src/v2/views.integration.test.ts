import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { applySchema } from "../engine/schema-change";
import { tablePageProps } from "../frontend/v2/table/page";
import { resolveView, viewScreen } from "../frontend/v2/views/page";
import { movedValues } from "../frontend/v2/views/view-records";
import { testUuid } from "../integration-test-utils";
import { type BaseCaller, grantBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import { createBase, deleteBase, getBase, openEngine } from "./bases";
import { actorIdOf } from "./people";
import { createRecord, updateRecord } from "./records";
import { retentionSchemaHoldGuard } from "./retention-guard";
import { addTable, changeFields } from "./tables";
import { installSchemaHoldGuard } from "./trash-contracts";
import { createView, deleteView, displayTab, listViews, setDisplay, updateView, VIEWS_MAX } from "./views";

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
  return {
    user,
    get caller() {
      return { ...testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } }), locale: "de" };
    },
  };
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
    // a schema change that removes a field asks holds and retention first, as the running app does (runtime.ts)
    installSchemaHoldGuard(retentionSchemaHoldGuard);
    for (const { user } of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
  }, 120_000);
  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    installSchemaHoldGuard();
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

  baseTest("the base home names the view a table opens with: its first one, and a calendar only with a date", async () => {
    const { id, version } = await workshop();
    const opens = async (table: string) => must(await getBase(id, anna.caller)).tables.find((t) => t.name === table);
    expect(await opens("teile")).not.toHaveProperty("view");
    must(await createView(id, "teile", { name: "Lieferungen", kind: "calendar", config: {} }, anna.caller));
    must(await createView(id, "teile", { name: "Katalog", kind: "tiles", config: {} }, anna.caller));
    expect((await opens("teile"))?.view).toBe("calendar");
    // a table without a date has no day to put a record on, so its calendar opens as a table
    must(await addTable(id, { version, name: "Notizen" }, anna.caller));
    must(await createView(id, "notizen", { name: "Kalender", kind: "calendar", config: {} }, anna.caller));
    expect(await opens("notizen")).not.toHaveProperty("view");
  });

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
    const renamed = must(await updateView(id, "teile", katalog.id, { name: "Lager B" }, anna.caller));
    expect(renamed).toMatchObject({
      id: katalog.id,
      name: "Lager B",
      kind: "tiles",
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
        { ...before.display, tiles: { picture: null, fields: ["bestand", "lagerort"], choice: "lagerort", sum: null } },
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
    expect(after.display.tiles).toEqual({ picture: null, fields: ["bestand"], choice: null, sum: null });
    expect(after.display.calendar.color).toBeNull();
  });

  baseTest("a page of tiles or a week costs one permission check, the base's row, the switcher and the names it shows", async () => {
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
        c.set("credentialKind", anna.caller.actor.kind === "user" ? "session" : "api_key");
        c.set("credentialScopes", anna.caller.actor.kind === "service_account" ? anna.caller.actor.scopes : []);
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
      // DATA-13: the base's directory row and its Read, the bases of the switcher in one statement, the names of the base
      // home's last writers; no statement per record
      expect({ tiles: tilesStatements.length, week: weekStatements.length }).toEqual({ tiles: 4, week: 4 });
    } finally {
      await meter.close();
    }
  });

  baseTest("Write saves, renames and removes views but not the display; a rename keeps the columns; a table keeps 50", async () => {
    const { id } = await workshop();
    const clara = person(testUuid(), "Clara");
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
      VALUES (${clara.user.id}::uuid, ${clara.user.uid}, 'local', 'user', ${clara.user.displayName}, ${clara.user.givenname}, ${clara.user.sn})`;
    must(
      await grantBaseAccess({ baseId: id, principal: { type: "user", userId: clara.user.id }, permission: "write", caller: anna.caller }),
    );
    const mine = must(
      await createView(
        id,
        "teile",
        { name: "Claras", kind: "table", config: { query: "sort=name.asc", columns: ["name", "bestand"] } },
        clara.caller,
      ),
    );
    // a new query or name keeps what the change leaves out, the columns too
    const renamed = must(await updateView(id, "teile", mine.id, { name: "Lager", config: { query: "lagerort=Regal+B" } }, clara.caller));
    expect(renamed.config).toEqual({ query: "lagerort=Regal+B", columns: ["name", "bestand"] });
    expect(must(await updateView(id, "teile", mine.id, { config: { columns: null } }, clara.caller)).config).toEqual({
      query: "lagerort=Regal+B",
    });
    const shown = must(await listViews(id, "teile", clara.caller));
    expect(status(await setDisplay(id, "teile", shown.display, clara.caller))).toBe(403);
    must(await deleteView(id, "teile", mine.id, clara.caller));

    for (let n = 1; n < VIEWS_MAX; n++)
      must(await createView(id, "teile", { name: `Ansicht ${n}`, kind: "table", config: {} }, clara.caller));
    // two requests for the last place at once: the base's insert holds the bound, so one gets it and one is told so
    const both = await Promise.all(
      ["Eins", "Zwei"].map((name) => createView(id, "teile", { name, kind: "table", config: {} }, clara.caller)),
    );
    expect(both.map((result) => (result.ok ? "ok" : `${result.error.status} ${result.error.code}`)).toSorted()).toEqual([
      "409 VIEWS_FULL",
      "ok",
    ]);
    const full = await createView(id, "teile", { name: "Eine zu viel", kind: "table", config: {} }, clara.caller);
    expect(full.ok ? "ok" : [full.error.status, full.error.code]).toEqual([409, "VIEWS_FULL"]);
    expect(must(await listViews(id, "teile", clara.caller)).views).toHaveLength(VIEWS_MAX);
  });

  baseTest("a moved calendar entry writes what the records API takes; a rule or an older revision refuses it", async () => {
    const base = must(await createBase({ name: "Termine" }, anna.caller));
    created.push(base.id);
    const id = base.id;
    let version = must(
      await addTable(id, { version: base.schemaVersion, name: "Termine", recordName: "Termin" }, anna.caller),
    ).schemaVersion;
    version = must(
      await changeFields(
        id,
        "termine",
        {
          version,
          fields: [
            { id: "titel", name: "Titel", type: "text" },
            { id: "beginn", name: "Beginn", type: "date", time: true },
            { id: "ende", name: "Ende", type: "date", time: true },
          ],
        },
        anna.caller,
      ),
    ).schemaVersion;
    // a rule of the table: appointments lie before the weekend
    const engine = must(await openEngine(id));
    await applySchema(
      engine,
      { id: actorIdOf(anna.caller.actor) },
      {
        ...engine.schema,
        tables: engine.schema.tables.map((t) =>
          t.name === "termine"
            ? {
                ...t,
                rules: {
                  ...t.rules,
                  checks: [
                    {
                      name: "werktags",
                      when: { op: "lt", args: [{ ref: "beginn" }, { text: "2026-12-05T00:00:00Z" }] },
                      message: "Termine liegen vor dem Wochenende.",
                    },
                  ],
                },
              }
            : t,
        ),
      },
      { expectVersion: engine.schema.version, backupName: `${id}-werktags` },
    );
    const table = must(await openEngine(id)).schema.tables.find((t) => t.name === "termine")!;
    const display = {
      ...must(await listViews(id, "termine", anna.caller)).display,
      calendar: { start: "beginn", end: "ende", color: null },
    };
    must(await setDisplay(id, "termine", display, anna.caller));
    const made = must(
      await createRecord(id, "termine", { titel: "Inspektion", beginn: "2026-12-01T08:00:00Z", ende: "2026-12-01T09:00:00Z" }, anna.caller),
    ).record;
    const record = String(made.id);
    const revision = Number(made.revision);
    const at = (start: string, end: string) => ({ start: new Date(start), end: new Date(end) });

    // the browser's moments carry milliseconds; the engine refuses them, so the screen writes them to the second
    const raw = await updateRecord(
      id,
      "termine",
      record,
      { revision, values: { beginn: new Date("2026-12-02T10:00:00Z").toISOString() } },
      anna.caller,
    );
    expect(raw.ok ? 200 : raw.error.status).toBe(400);
    const moved = must(
      await updateRecord(
        id,
        "termine",
        record,
        { revision, values: movedValues(table, display, at("2026-12-02T10:00:00.000Z", "2026-12-02T11:30:00.000Z"), "Europe/Berlin") },
        anna.caller,
      ),
    ).record;
    expect([moved.beginn, moved.ende]).toEqual(["2026-12-02T10:00:00Z", "2026-12-02T11:30:00Z"]);

    const weekend = await updateRecord(
      id,
      "termine",
      record,
      {
        revision: Number(moved.revision),
        values: movedValues(table, display, at("2026-12-05T10:00:00.000Z", "2026-12-05T11:00:00.000Z"), "Europe/Berlin"),
      },
      anna.caller,
    );
    expect(weekend.ok ? "ok" : [weekend.error.status, weekend.error.code]).toEqual([400, "CHECK"]);
    const stale = await updateRecord(
      id,
      "termine",
      record,
      { revision, values: movedValues(table, display, at("2026-12-03T10:00:00.000Z", "2026-12-03T11:00:00.000Z"), "Europe/Berlin") },
      anna.caller,
    );
    expect(stale.ok ? "ok" : [stale.error.status, stale.error.code]).toEqual([409, "RECORD_CHANGED"]);
  });

  baseTest("an address that names only the view opens its query; one that holds the state shows it, also emptied", async () => {
    const { id } = await workshop();
    const regal = must(
      await createView(id, "teile", { name: "Regal B", kind: "tiles", config: { query: "lagerort=Regal+B" } }, anna.caller),
    );
    const seen: { filters?: unknown; view?: string } = {};
    const pages = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("actor", anna.caller.actor);
        c.set("accessSubject", anna.caller.accessSubject);
        c.set("credentialKind", anna.caller.actor.kind === "user" ? "session" : "api_key");
        c.set("credentialScopes", anna.caller.actor.kind === "service_account" ? anna.caller.actor.scopes : []);
        await next();
      })
      .get("/:baseId/:tableId", async (c) => {
        const view = await resolveView(c);
        if (!view || view instanceof Response) return c.text("none", 404);
        Object.assign(seen, { filters: view.state.filters, view: view.state.view });
        return c.text("ok");
      });
    await pages.request(`/${id}/teile?view=${regal.id}`);
    expect(seen).toEqual({ filters: { lagerort: ["Regal B"] }, view: regal.id });
    // the filters removed: the address says it holds the state, so a reload shows no filter and still the view
    await pages.request(`/${id}/teile?view=${regal.id}&stand=eigen`);
    expect(seen).toEqual({ filters: {}, view: regal.id });
    await pages.request(`/${id}/teile?view=${regal.id}&stand=eigen&lagerort=Regal+A`);
    expect(seen).toEqual({ filters: { lagerort: ["Regal A"] }, view: regal.id });
  });

  baseTest("a saved table view opens with its filters on the table page, and an address of its own shows its own", async () => {
    const { id } = await workshop();
    const regal = must(
      await createView(id, "teile", { name: "Regal B", kind: "table", config: { query: "lagerort=Regal+B&sort=name.asc" } }, anna.caller),
    );
    // the table page's own data, as its SSR handler reads it: the view it opened, then the first page of records
    const pages = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("actor", anna.caller.actor);
        c.set("accessSubject", anna.caller.accessSubject);
        c.set("credentialKind", anna.caller.actor.kind === "user" ? "session" : "api_key");
        c.set("credentialScopes", anna.caller.actor.kind === "service_account" ? anna.caller.actor.scopes : []);
        await next();
      })
      .get("/:baseId/:tableId", async (c) => {
        const opened = await resolveView(c);
        if (opened instanceof Response) return opened;
        const props = await tablePageProps(c, opened);
        if (props instanceof Response) return props;
        return c.json({
          names: props.page.rows.map((row) => row.name),
          filters: props.state.filters,
          view: props.state.view,
          open: props.views?.open,
          tabs: props.views?.tabs.map((tab) => tab.name),
        });
      });
    const read = async (query: string) => (await pages.request(`/${id}/teile?${query}`)).json();
    expect(await read(`view=${regal.id}`)).toEqual({
      names: ["Bremsbelag", "Schlauch"],
      filters: { lagerort: ["Regal B"] },
      view: regal.id,
      open: regal.id,
      tabs: ["Regal B"],
    });
    // the view's filter removed: the address holds the state, so all records show and the view stays open
    expect(await read(`view=${regal.id}&stand=eigen&sort=name.asc`)).toMatchObject({
      names: ["Bremsbelag", "Kette", "Schlauch"],
      filters: {},
      view: regal.id,
    });
    // a table without saved views reads the address alone
    const plain = await createBase({ name: "Leer" }, anna.caller);
    if (!plain.ok) throw new Error(plain.error.message);
    created.push(plain.data.id);
    const version = must(await addTable(plain.data.id, { version: plain.data.schemaVersion, name: "Teile" }, anna.caller)).schemaVersion;
    must(await changeFields(plain.data.id, "teile", { version, fields: [{ id: "name", name: "Name", type: "text" }] }, anna.caller));
    must(await createRecord(plain.data.id, "teile", { name: "Kette" }, anna.caller));
    const none = await (await pages.request(`/${plain.data.id}/teile?name=Ket`)).json();
    expect(none).toMatchObject({ names: ["Kette"], filters: { name: "Ket" }, open: "" });
    expect(none.tabs).toHaveLength(1);
  });
});
