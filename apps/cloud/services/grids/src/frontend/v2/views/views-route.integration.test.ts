import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../../../scripts/fixtures/test-infra";
import { testCaller } from "../../../v2/access.test-fixture";
import "../../../../../../../../scripts/fixtures/authorization-preload";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";

const root = mkdtempSync(join(tmpdir(), "grids-views-route-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { v2PageRoutes } = await import("../index");
const { GRIDS_BASE } = await import("../paths");
const { grantBaseAccess } = await import("../../../v2/access");
const { createBase, deleteBase } = await import("../../../v2/bases");
const { createRecord } = await import("../../../v2/records");
const { addTable, changeFields } = await import("../../../v2/tables");
const { createView } = await import("../../../v2/views");

// A table's saved views through the real page route of Grids v2 (its role check, its SSR handler, the shell's Layout):
// the HTML holds the view's records and the island's first state, the links a page writes reload as they were left,
// and a view of another table or a base the person may not read answers 404.

const routeTest = testFor("database", "nats", "valkey", "rsql");
const tag = crypto.randomUUID().slice(0, 8);

describe("Grids v2 views on the page route", () => {
  const users: string[] = [];
  const bases: string[] = [];
  /** Anna owns the base; Cleo has no grant at first. Their sessions are made by Core's authority (the preload). */
  let anna: { id: string; cookie: string } | undefined;
  let cleo: { id: string; cookie: string } | undefined;
  const spies: { mockRestore: () => void }[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.nats || !testInfra.valkey) return;
    database = await useMigratedDatabase("grids_v2_views_route");
    // sessions come from Core's identity authority, which only the Core process may hold: made before Grids binds
    anna = await person("Anna");
    cleo = await person("Cleo");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    spies.push(stubRailSnapshot());
  }, 120_000);
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    if (!database) return;
    for (const id of bases) await deleteBase(id, caller(users[0]!)).catch(() => undefined);
    clearProcessApplicationId();
    await database.drop();
  });

  const person = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, given_name, sn, last_login_local)
      VALUES (${`views-route-${name.toLowerCase()}-${tag}`}, 'local', 'user', ${`${name} ${tag}`}, ${name}, 'Test', now())
      RETURNING id`;
    users.push(row!.id);
    return { id: row!.id, cookie: `session_token=${await createTestSession(row!.id)}` };
  };
  /** The person as the services take a caller, for setting the base up. */
  const caller = (id: string) => {
    const user: User = {
      id,
      uid: `views-route-${id}`,
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Anna",
      sn: "Test",
      displayName: "Anna Test",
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
    return testCaller({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: id } });
  };
  const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  const server = () =>
    new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
      .use("*", async (c, next) => {
        c.set("runtime", { apps: [] });
        await next();
      })
      .route(GRIDS_BASE, v2PageRoutes);

  routeTest(
    "only the table with its visible search field narrows a saved view on the first render",
    async () => {
      if (!anna) throw new Error("the owner is made before the test");
      const owner = caller(anna.id);
      const base = must(await createBase({ name: "Inventar", template: "inventar", examples: false }, owner));
      bases.push(base.id);
      must(await createRecord(base.id, "gegenstaende", { name: "Fahrrad", standort: "Schuppen" }, owner));
      must(await createRecord(base.id, "gegenstaende", { name: "Drehsessel", standort: "Dachboden" }, owner));
      const app = server();
      const headers = { cookie: anna.cookie, "accept-language": "de" };
      const address = `https://cloud.example.test${GRIDS_BASE}/${base.id}/gegenstaende`;
      const list = await app.request(`${address}?art=tabelle&q=Schuppen`, { headers });
      expect(list.status).toBe(200);
      const table = await list.text();
      expect(table).toMatch(/<input[^>]*name="q"/);
      expect(table).toMatch(/<input[^>]*value="Schuppen"/);
      expect(table).toContain("Fahrrad");
      expect(table).not.toContain("Drehsessel");
      expect(table).toContain('data-column="standort"');
      const id = base.tables.find((entry) => entry.name === "gegenstaende")?.id;
      if (!id) throw new Error("Missing inventory table identity");
      const preferences = encodeURIComponent(
        JSON.stringify({
          [`grids-${id}`]: { hidden: ["standort"] },
          another: { hidden: ["otherTableOnly"] },
        }),
      );
      const saved = await app.request(`${address}?art=tabelle&q=Schuppen`, {
        headers: { ...headers, cookie: `${headers.cookie}; k2_table_layouts=${preferences}` },
      });
      expect(saved.status).toBe(200);
      const restored = await saved.text();
      expect(restored).toContain("Fahrrad");
      expect(restored).not.toContain('data-column="standort"');
      expect(restored).not.toMatch(/otherTableOnly|k2_table_layouts/);
      const link = /<a class="gw-kind" href="([^"]*)"[^>]*title="Kacheln"/.exec(table)?.[1];
      if (!link) throw new Error("no switch to tiles");
      const next = new URL(link.replaceAll("&amp;", "&"), address);
      expect(next.searchParams.has("q")).toBe(false);
      next.searchParams.set("q", "Schuppen");
      const tiles = await app.request(next.href, { headers });
      expect(tiles.status).toBe(200);
      const html = await tiles.text();
      expect(html).not.toMatch(/<input[^>]*name="q"/);
      expect(html).toContain("Fahrrad");
      expect(html).toContain("Drehsessel");
    },
    60_000,
  );

  routeTest("every page of a base offers the person's other bases in its switcher", async () => {
    if (!anna) throw new Error("the owner is made before the test");
    const owner = caller(anna.id);
    const base = must(await createBase({ name: "Werkstatt" }, owner));
    const other = must(await createBase({ name: "Fuhrpark Nord" }, owner));
    bases.push(base.id, other.id);
    must(await addTable(base.id, { version: base.schemaVersion, name: "Teile", recordName: "Teil" }, owner));
    const { v2Paths } = await import("../paths");
    const app = server();
    const table = v2Paths.table(base.id, "teile");
    for (const address of [
      `${table}?art=tabelle`,
      `${table}?art=kacheln`,
      v2Paths.record(base.id, "teile", "neu"),
      v2Paths.config(base.id, "teile"),
      v2Paths.config(base.id, "teile", "regeln"),
      v2Paths.config(base.id, "teile", "darstellung"),
    ]) {
      const response = await app.request(`https://cloud.example.test${address}`, {
        headers: { cookie: anna.cookie, "accept-language": "de" },
      });
      expect([address, response.status]).toEqual([address, 200]);
      expect([address, (await response.text()).includes(other.id)]).toEqual([address, true]);
    }
  });

  routeTest("the route renders the saved view's records and state; its links reload as left; others get 404", async () => {
    if (!anna || !cleo) throw new Error("the people are made before the test");
    const owner = caller(anna.id);
    const base = must(await createBase({ name: "Werkstatt" }, owner));
    bases.push(base.id);
    let version = must(await addTable(base.id, { version: base.schemaVersion, name: "Teile", recordName: "Teil" }, owner)).schemaVersion;
    version = must(
      await changeFields(
        base.id,
        "teile",
        {
          version,
          fields: [
            { id: "name", name: "Name", type: "text" },
            { id: "lagerort", name: "Lagerort", type: "select", options: ["Regal A", "Regal B"] },
          ],
        },
        owner,
      ),
    ).schemaVersion;
    must(await addTable(base.id, { version, name: "Kunden" }, owner));
    for (const [name, lagerort] of [
      ["Kette", "Regal A"],
      ["Schlauch", "Regal B"],
      ["Bremsbelag", "Regal B"],
    ] as const)
      must(await createRecord(base.id, "teile", { name, lagerort }, owner));
    const liste = must(
      await createView(base.id, "teile", { name: "Regal B", kind: "table", config: { query: "lagerort=Regal+B&sort=name.asc" } }, owner),
    );
    const katalog = must(
      await createView(base.id, "teile", { name: "Katalog", kind: "tiles", config: { query: "lagerort=Regal+B" } }, owner),
    );
    const kunden = must(await createView(base.id, "kunden", { name: "Alle Kunden", kind: "table", config: {} }, owner));

    const app = server();
    const cookie = anna.cookie;
    const page = (address: string, as = cookie) =>
      app.request(`https://cloud.example.test${GRIDS_BASE}/${base.id}/teile${address}`, {
        headers: { cookie: as, "accept-language": "de" },
      });
    /** The props the page serialized for its islands (`<!--ssr-props:…-->`, seroval's JSON), as one text. */
    const props = (html: string) => [...html.matchAll(/<!--ssr-props:(.*?)-->/gs)].map((match) => match[1]).join("\n");
    /** The filter on "Lagerort" as the first picture states it: its statement with the way to remove it. */
    const filtered = (html: string) => html.includes("Filter Lagerort entfernen");

    // the saved table view: its records, and the island starts with its filter and its key
    const saved = await page(`?view=${liste.id}`);
    expect(saved.status).toBe(200);
    const html = await saved.text();
    expect(html).toContain("Bremsbelag");
    expect(html).toContain("Schlauch");
    expect(html).not.toContain("Kette");
    // the first picture states the view's filter, and the island starts from the same state with the view's key
    expect(filtered(html)).toBe(true);
    expect(props(html)).toContain("Regal B");
    expect(props(html)).toContain(`"${liste.id}"`);

    // the links the table page itself renders, followed as a person reloads them: what they name, then what they open
    const unescape = (href: string) => href.replaceAll("&amp;", "&");
    const visit = async (href: string) => {
      const response = await app.request(`https://cloud.example.test${href}`, { headers: { cookie, "accept-language": "de" } });
      expect(response.status).toBe(200);
      return response.text();
    };
    const query = (href: string) => new URL(href, "https://cloud.example.test").searchParams;
    /** The kind the page shows: the kind switch's current entry (its title). */
    const shownKind = (html: string) => /<a class="gw-kind"[^>]*aria-current="true"[^>]*title="([^"]+)"/.exec(html)?.[1];
    const kindLink = (html: string, title: string) => {
      const href = new RegExp(`<a class="gw-kind" href="([^"]*)"[^>]*title="${title}"`).exec(html)?.[1];
      if (!href) throw new Error(`no kind switch link to ${title}`);
      return unescape(href);
    };

    // the view's last filter removed (the address holds the state), then the kind switch to tiles
    const emptied = await visit(`${GRIDS_BASE}/${base.id}/teile?view=${liste.id}&stand=eigen&sort=name.asc`);
    expect(shownKind(emptied)).toBe("Tabelle");
    const toTiles = kindLink(emptied, "Kacheln");
    expect([query(toTiles).get("view"), query(toTiles).get("stand"), query(toTiles).get("art"), query(toTiles).has("lagerort")]).toEqual([
      liste.id,
      "eigen",
      "kacheln",
      false,
    ]);
    const tiles = await visit(toTiles);
    expect(shownKind(tiles)).toBe("Kacheln");
    for (const name of ["Bremsbelag", "Kette", "Schlauch"]) expect(tiles).toContain(name);
    expect(filtered(tiles)).toBe(false);
    expect(props(tiles)).toContain(`"${liste.id}"`);

    // a tiles view shown as a table, with a filter nothing matches: its empty state's "Filter zurücksetzen"
    const empty = await visit(`${GRIDS_BASE}/${base.id}/teile?view=${katalog.id}&art=tabelle&stand=eigen&name=keins`);
    expect(shownKind(empty)).toBe("Tabelle");
    const resetHref = /<a\b[^>]*href="([^"]*)"[^>]*>(?:(?!<\/a>)[\s\S])*Filter zurücksetzen/.exec(empty)?.[1];
    if (!resetHref) throw new Error("no link Filter zurücksetzen in the empty state");
    const reset = unescape(resetHref);
    expect([query(reset).get("view"), query(reset).get("stand"), query(reset).get("art"), query(reset).has("name")]).toEqual([
      katalog.id,
      "eigen",
      "tabelle",
      false,
    ]);
    const table = await visit(reset);
    expect(shownKind(table)).toBe("Tabelle");
    for (const name of ["Bremsbelag", "Kette", "Schlauch"]) expect(table).toContain(name);
    expect(filtered(table)).toBe(false);
    expect(props(table)).toContain(`"${katalog.id}"`);

    // `art` that is no kind, also one of an object's own names, shows the view as its own kind
    for (const art of ["constructor", "toString", "__proto__", "kachel"]) {
      const odd = await page(`?view=${liste.id}&art=${art}`);
      expect(odd.status).toBe(200);
      expect(shownKind(await odd.text())).toBe("Tabelle");
    }
    // an empty `view=` names no view of this table, as an unknown one
    expect((await page("?view=")).status).toBe(404);

    // a view of another table is no view of this one, and the first view does not stand in for it
    expect((await page(`?view=${kunden.id}`)).status).toBe(404);
    // someone without a grant does not see the base; with Read the same address opens
    expect((await page(`?view=${liste.id}`, cleo.cookie)).status).toBe(404);
    must(await grantBaseAccess({ baseId: base.id, principal: { type: "user", userId: cleo.id }, permission: "read", caller: owner }));
    expect((await page(`?view=${liste.id}`, cleo.cookie)).status).toBe(200);
  });
});
