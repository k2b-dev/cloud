import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { registerNotificationDefinitions } from "@k2b/cloud/services/notifications/catalog";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("venue_accounts") : null;
await import("../../../../../scripts/fixtures/authorization-preload");
const { venueCapabilities } = await import("./capabilities");
const { app } = await import("./config");
const { menuImageLocation } = await import("./service/menu-images");
const { accountsAt, account, api, capability, codeContext, createVenueAccount, ofObject, ofOrganization, ofPerson, person, share, venue } =
  await import("./service-accounts.test-fixture");
// After the hooks of the fixtures, which still delete rows.
if (database) afterAll(() => database.drop());
type Person = Awaited<ReturnType<typeof person>>;
type Venue = Awaited<ReturnType<typeof venue>>;
type Caller = { headers: Record<string, string> };

setDefaultTimeout(60_000);

suiteFor(
  "database",
  "valkey",
  "nats",
)("service accounts in Venue", () => {
  let anna: Person;
  beforeAll(async () => {
    await initializeTestPlatform("venue");
    anna = await person("Anna Muster", true);
  });
  useRegisteredTestApp("venue");

  describe("what each sort of account gets", () => {
    type Section = { content: { items?: { image?: string }[] } };
    /** The address of the picture on the menu that everybody may see, and of the one on the draft. */
    const pictures = new Map<string, "cake" | "draft">();
    /** How many sections somebody gets, and which picture each of their items has. */
    const menuOf = (sections: Section[]) =>
      [
        sections.length,
        ...sections.flatMap(({ content }) =>
          (content.items ?? []).map(({ image }) => (image ? (pictures.get(image) ?? image) : "no picture")),
        ),
      ].join(" ");
    /** One answer for each thing that Venue offers: what somebody sees, or the status of the refusal. */
    const answers = async (at: Venue, { headers }: Caller) => {
      const list = await api(headers, "GET", `/venues?q=${encodeURIComponent(at.name)}`);
      const listed = list.ok ? ((await list.json()) as { venues: { id: string; permission: string }[] }).venues : null;
      const dashboard = await api(headers, "GET", `/venues/${at.shortId}/dashboard`);
      const shown = dashboard.ok ? ((await dashboard.json()) as { venue: { permission: string }; sections: Section[] }) : null;
      const settings = await api(headers, "GET", `/venues/${at.shortId}/settings-context`);
      const people = settings.ok ? ((await settings.json()) as { accessEntries: unknown[] }).accessEntries.length > 0 : null;
      const query = async (id: string, input: unknown) => (await capability(headers, "queries", id, input)).status;
      const search = await capability(headers, "queries", "venue.search", { query: at.name, tags: [], limit: 5 });
      const found = search.ok ? ((await search.json()) as { data: unknown[] }).data.length : search.status;
      const read = await capability(headers, "queries", "venue.read", { id: at.shortId });
      const signup = (path: string, startsAt: string, endsAt: string) => api(headers, "POST", path, { startsAt, endsAt });
      return {
        list: listed ? (listed.find((entry) => entry.id === at.shortId)?.permission ?? "-") : list.status,
        venue: shown?.venue.permission ?? dashboard.status,
        menu: shown ? menuOf(shown.sections) : dashboard.status,
        settings: people === null ? settings.status : people ? "with access" : "without access",
        change: (await api(headers, "PATCH", `/venues/${at.shortId}/sections/${menus.get(at.shortId)}`, { title: "Menu" })).status,
        search: found,
        read: read.ok ? levelRead(((await read.json()) as { data: unknown }).data) : read.status,
        status: await query("venue.status", { venueId: at.shortId }),
        shifts: await query("shift.list", { venueId: at.shortId }),
        today: await query("today", {}),
        mine: await query("assignment.mine", { venueId: at.shortId }),
        signup: (await signup(`/venues/${at.shortId}/free-signup`, "2099-01-05T09:00:00Z", "2099-01-05T10:00:00Z")).status,
      };
    };
    /** The level that `venue.read` names, or that the venue only has a public page. */
    const levelRead = (data: unknown) => (data as { permission: string | null }).permission ?? "public";
    const menus = new Map<string, string>();
    const venues: Record<string, Venue> = {};
    beforeAll(async () => {
      for (const level of ["none", "read", "write", "admin", "public page", "public entry"]) {
        // Who may only read gets the sections of the public page, so at one of the two venues to read it is on.
        const made = await venue(`Matrix ${level}`, { public: level === "public page" || level === "read", manager: anna });
        const { path } = await menuImageLocation(made.shortId);
        for (const [position, picture] of (["cake", "draft"] as const).entries()) {
          const image = `https://cloud.example.test${path}${crypto.randomUUID().replaceAll("-", "")}.webp`;
          const content = { items: [{ name: "Cake", price: "3 €", image }] };
          const section = { kind: "menu", title: "Menu", content, enabled: picture === "cake", position };
          const created = await api(anna.headers, "POST", `/venues/${made.shortId}/sections`, section);
          expect(created.status).toBe(201);
          const saved = (await created.json()) as Section & { id: string };
          // Venue stores the address of the picture in the form that Cloud gives it.
          const address = saved.content.items?.[0]?.image;
          expect(address).toEndWith(new URL(image).pathname);
          pictures.set(address!, picture);
          if (section.enabled) menus.set(made.shortId, saved.id);
        }
        venues[level] = made;
      }
      await share(venues["public entry"]!, { type: "public" }, "write");
    });
    const row = async (level: string, caller: Caller) => Object.values(await answers(venues[level]!, caller)).join(" | ");
    const table = async (callerAt: (at: Venue, level: "read" | "write" | "admin" | null) => Promise<Caller | null>) => {
      const rows: Record<string, string> = {};
      for (const level of ["none", "read", "write", "admin", "public page", "public entry"] as const) {
        const caller = await callerAt(venues[level]!, level === "read" || level === "write" || level === "admin" ? level : null);
        if (caller) rows[level] = await row(level, caller);
      }
      return rows;
    };

    /** The answers as `answers()` lists them, without the last three, which are about the shifts of a person. */
    const seen = {
      none: "- | 403 | 403 | 403 | 403 | 0 | 404 | 404 | 404",
      read: "read | read | 1 cake | without access | 403 | 1 | read | 200 | 200",
      write: "write | write | 2 cake draft | without access | 403 | 1 | write | 200 | 200",
      admin: "admin | admin | 2 cake draft | with access | 200 | 1 | admin | 200 | 200",
      // The public page is a setting of the venue: it shows its opening status to every program that may read.
      "public page": "- | 403 | 403 | 403 | 403 | 1 | public | 200 | 404",
    };
    /** As `read`, at a venue whose public page is off. */
    const readsWithoutPage = seen.read.replace("1 cake", "0");
    type Seen = Partial<typeof seen>;
    /** `signup` is what somebody gets who may take a shift. */
    const asPerson = (signup: 201 | 400) => ({
      none: `${seen.none} | 200 | 404 | 403`,
      read: `${seen.read} | 200 | 200 | 403`,
      write: `${seen.write} | 200 | 200 | ${signup}`,
      admin: `${seen.admin} | 200 | 200 | ${signup}`,
      "public page": `${seen["public page"]} | 200 | 404 | 403`,
      // A person changes what is public with "Edit".
      "public entry": `${seen.write} | 200 | 200 | ${signup}`,
    });
    /** An account without a person has no shifts of its own and takes none. */
    const asAccount = ({ publicly, admin = false }: { publicly: "read" | "write"; admin?: boolean }) => {
      const rows: Seen & { "public entry": string } = { ...seen, "public entry": publicly === "read" ? readsWithoutPage : seen.write };
      if (!admin) delete rows.admin;
      return Object.fromEntries(Object.entries(rows).map(([level, row]) => [level, `${row} | 403 | 403 | 403`]));
    };

    test("a person in the browser and with a personal key", async () => {
      const ben = await person("Ben Beispiel");
      const key = await account(await ofPerson(ben, "owner"), "Ben's laptop");
      for (const level of ["read", "write", "admin"] as const) await share(venues[level]!, { type: "user", userId: ben.user.id }, level);
      expect(await table(async () => ben)).toEqual(asPerson(201));
      // The key asks for the shift that the person took above, so it hears that they have it already.
      expect(await table(async () => key)).toEqual(asPerson(400));
    });
    test("an account of a person with rights of its own", async () => {
      const own = await account(await ofPerson(anna, "own"), "Wall screen");
      for (const level of ["read", "write"] as const)
        await share(venues[level]!, { type: "service_account", serviceAccountId: own.id }, level);
      expect(await table(async (_, level) => (level === "admin" ? null : own))).toEqual(asAccount({ publicly: "read" }));
    });
    test("an account of the organization", async () => {
      const robot = await account(ofOrganization(anna.user), `Release bot ${crypto.randomUUID()}`);
      for (const level of ["read", "write", "admin"] as const)
        await share(venues[level]!, { type: "service_account", serviceAccountId: robot.id }, level);
      expect(await table(async () => robot)).toEqual(asAccount({ publicly: "write", admin: true }));
    });
    /** Writes an entry as it stands in the database, past everything that would refuse to give it. */
    const store = async (at: Venue, { id }: { id: string }, level: "read" | "write" | "admin") => {
      const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${id}::uuid, ${level}) RETURNING id`;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${at.id}::uuid, ${access!.id}::uuid)`;
    };
    test("the account with which an application signs in gets only what is public, also with entries that name it", async () => {
      const signIn = await serviceAccounts.getOrCreateResourceBound({
        name: "Venue",
        appId: "venue",
        resourceType: "cloud.app",
        resourceId: "venue",
      });
      if (!signIn.ok) throw new Error(signIn.error.message);
      const { id } = signIn.data;
      const key = await serviceAccountCredentials.createApiToken({
        serviceAccountId: id,
        name: "Venue",
        scopes: ["read", "write", "admin"],
      });
      if (!key.ok) throw new Error(key.error.message);
      // The database itself refuses an entry with "Manage" for this account.
      for (const level of ["read", "write"] as const) await store(venues[level]!, { id }, level);
      const publicly = asAccount({ publicly: "write" });
      const headers = { authorization: `Bearer ${key.data.token}` };
      expect(await table(async (_, level) => (level === "admin" ? null : { headers }))).toEqual({
        ...publicly,
        read: publicly["public page"]!,
        write: publicly.none!,
      });
      const body = { principal: { type: "service_account", serviceAccountId: id }, permission: "read" };
      const refused = await api(anna.headers, "POST", `/venues/${venues.none!.shortId}/access`, body);
      expect({ status: refused.status, code: await codeOf(refused) }).toEqual({ status: 403, code: "ACCOUNT_ONLY_SIGNS_APP_IN" });
    });
    test("an account of the venue and one of another object", async () => {
      const here = async (at: Venue, level: "read" | "write" | "admin" | null) => {
        const made = await account(ofObject(anna.user, "venue", "venue", at.shortId), "Display");
        if (level) await store(at, made, level);
        return made;
      };
      expect(await table(here)).toEqual(asAccount({ publicly: "read", admin: true }));
      const elsewhere = await account(ofObject(anna.user, "notebooks", "notebook", crypto.randomUUID()), "Notes");
      const other = await venue("Another place");
      const neighbour = await account(ofObject(anna.user, "venue", "venue", other.shortId), "Next door");
      for (const level of ["read", "write"] as const)
        for (const { id } of [elsewhere, neighbour]) await share(venues[level]!, { type: "service_account", serviceAccountId: id }, level);
      expect(await table(async (_, level) => (level === "admin" ? null : elsewhere))).toEqual(asAccount({ publicly: "read" }));
      expect(await table(async (_, level) => (level === "admin" ? null : neighbour))).toEqual(asAccount({ publicly: "read" }));
    });
    test("somebody who is not signed in gets the picture of a public page, and never the one of a draft", async () => {
      const page = async (level: string) => {
        const response = await api({}, "GET", `/public/${venues[level]!.shortId}/status`);
        return response.ok ? menuOf(((await response.json()) as { sections: Section[] }).sections) : response.status;
      };
      expect({ "public page": await page("public page"), read: await page("read") }).toEqual({ "public page": "1 cake", read: "1 cake" });
      for (const level of ["none", "write", "admin", "public entry"]) expect(await page(level)).toBe(404);
    });
    test("Code", async () => {
      const code = await codeContext(`venue.venue:${venues.none!.shortId}`);
      for (const level of ["read", "write"] as const)
        await share(venues[level]!, { type: "service_account", serviceAccountId: code.id }, level);
      const rows: Record<string, string> = {};
      for (const level of ["none", "read", "write", "public page", "public entry"]) {
        const at = venues[level]!;
        const { queries } = venueCapabilities;
        const seen = async (result: unknown, show: (data: unknown) => unknown = () => 200) => {
          const answer = (await result) as { ok: boolean; data?: { data: unknown }; error?: { status: number } };
          return answer.ok ? show(answer.data?.data) : answer.error?.status;
        };
        const search = (await queries["venue.search"].run({ query: at.name, tags: [], limit: 5 }, code.context())) as {
          data: { data: unknown[] };
        };
        rows[level] = [
          search.data.data.length,
          await seen(queries["venue.read"].run({ id: at.shortId }, code.context()), levelRead),
          await seen(queries["venue.status"].run({ venueId: at.shortId }, code.context())),
          await seen(queries["shift.list"].run({ venueId: at.shortId, days: 1, limit: 5 }, code.context())),
          await seen(queries.today.run({}, code.context())),
          await seen(queries["assignment.mine"].run({ venueId: at.shortId, days: 1, limit: 5 }, code.context())),
        ].join(" | ");
      }
      expect(rows).toEqual({
        none: "0 | 404 | 404 | 404 | 403 | 403",
        read: "1 | read | 200 | 200 | 403 | 403",
        write: "1 | write | 200 | 200 | 403 | 403",
        "public page": "1 | public | 200 | 404 | 403 | 403",
        "public entry": "1 | read | 200 | 200 | 403 | 403",
      });
    });
  });

  /** Somebody who manages a venue, one who edits it, and one who has nothing to do with it. */
  const staff = async (name: string) => {
    const [manager, editor, stranger] = [await person("Mia Muster"), await person("Ben Beispiel"), await person("Pia Probe")];
    const at = await venue(name, { manager });
    await share(at, { type: "user", userId: editor.user.id }, "write");
    return { at, manager, editor, stranger };
  };
  const shown = async ({ headers }: Caller, at: Venue) => {
    const response = await api(headers, "GET", `/venues/${at.shortId}/dashboard`);
    return response.ok ? ((await response.json()) as { venue: { permission: string } }).venue.permission : response.status;
  };
  const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;
  type Entry = {
    id: string;
    principal: { type: string; serviceAccountId?: string };
    permission: string;
    atRest?: true;
    serviceAccountOwnerName?: string;
  };
  const accessOf = async (caller: Caller, at: Venue) => {
    const response = await api(caller.headers, "GET", `/venues/${at.shortId}/access`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { entries: Entry[] }).entries;
  };
  /** What the database still has of a venue: its row, its accounts and the entries of access that it had. */
  const traces = async (at: Venue) => {
    const entries = (await sql<{ id: string }[]>`SELECT access_id AS id FROM venue.venue_access WHERE venue_id = ${at.id}::uuid`).map(
      ({ id }) => id,
    );
    expect(entries.length).toBeGreaterThan(0);
    return async () => {
      const [row] = await sql<{ venues: number; accounts: number; access: number }[]>`SELECT
        (SELECT count(*)::int FROM venue.venues WHERE id = ${at.id}::uuid) AS venues,
        (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_type = 'venue.venue' AND owned_by_id = ${at.shortId}) AS accounts,
        (SELECT count(*)::int FROM auth.access WHERE id IN ${sql(entries)}) AS access`;
      return { ...row! };
    };
  };
  const nothing = { venues: 0, accounts: 0, access: 0 };
  const venueInput = (name: string) => ({ name, slug: `venue-${crypto.randomUUID()}`, openMode: "regular", signupMode: "both" });

  describe("the service accounts of a venue", () => {
    test("each account has its own level, and only somebody who manages the venue sees them", async () => {
      const { at, manager, editor, stranger } = await staff("Kiosk");
      const other = await venue("Bakery", { manager });
      const made = {
        read: await createVenueAccount(manager.headers, at.shortId, "Lobby screen", "read"),
        write: await createVenueAccount(manager.headers, at.shortId, "Till", "write"),
        admin: await createVenueAccount(manager.headers, at.shortId, "Backup", "admin"),
      };
      for (const [level, caller] of Object.entries(made)) {
        expect(await shown(caller, at)).toBe(level);
        expect(await shown(caller, other)).toBe(403);
      }
      const listed = await api(manager.headers, "GET", accountsAt(at.shortId));
      const { items } = (await listed.json()) as { items: { name: string; level: string }[] };
      expect(items.map(({ name, level }) => `${name}: ${level}`).sort()).toEqual(["Backup: admin", "Lobby screen: read", "Till: write"]);

      for (const [caller, status] of [
        [editor, 403],
        [stranger, 404],
        [made.write, 403],
        [made.admin, 403],
        [{ headers: {} }, 401],
      ] as const)
        for (const [method, path, body] of [
          ["GET", "", undefined],
          ["POST", "", { name: "Mine", level: "read", key: null }],
          ["PATCH", `/${made.read.id}`, { level: "admin" }],
          ["DELETE", `/${made.read.id}`, undefined],
        ] as const)
          expect((await api(caller.headers, method, `${accountsAt(at.shortId)}${path}`, body)).status).toBe(status);

      expect((await api(manager.headers, "PATCH", `${accountsAt(at.shortId)}/${made.read.id}`, { level: "write" })).status).toBe(200);
      expect(await shown(made.read, at)).toBe("write");
      expect((await api(manager.headers, "DELETE", `${accountsAt(at.shortId)}/${made.read.id}`)).status).toBe(200);
      expect(await shown(made.read, at)).toBe(401);
      expect((await accessOf(manager, at)).map(({ principal }) => principal.serviceAccountId)).not.toContain(made.read.id);
    });

    test("an account with two entries from before shows the higher one, and a change or the end applies to both", async () => {
      const { at, manager } = await staff("Tea room");
      const { id, headers } = await createVenueAccount(manager.headers, at.shortId, "Till", "write");
      const second = async () => {
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, 'admin') RETURNING id`;
        await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${at.id}::uuid, ${access!.id}::uuid)`;
      };
      await second();
      const path = `${accountsAt(at.shortId)}/${id}`;
      const levels = async () => {
        const { items } = (await (await api(manager.headers, "GET", accountsAt(at.shortId))).json()) as { items: { level: string }[] };
        return items.map(({ level }) => level);
      };
      expect(await levels()).toEqual(["admin"]);
      expect((await api(manager.headers, "PATCH", path, { level: "read" })).status).toBe(200);
      expect(await levels()).toEqual(["read"]);
      expect(await shown({ headers }, at)).toBe("read");
      await second();
      expect((await api(manager.headers, "DELETE", path)).status).toBe(200);
      expect((await accessOf(manager, at)).filter(({ principal }) => principal.type === "service_account")).toEqual([]);
    });

    test("the settings show them in their own section, and accounts from elsewhere by name among the people", async () => {
      const { at, manager } = await staff("Terrace");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const own = await createVenueAccount(manager.headers, at.shortId, "Lobby screen", "read");
      const robot = await account(ofOrganization(anna.user), `Release bot ${crypto.randomUUID()}`);
      const screen = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [robot, screen]) {
        const body = { principal: { type: "service_account", serviceAccountId: id }, permission: "read" };
        expect((await api(manager.headers, "POST", `/venues/${at.shortId}/access`, body)).status).toBe(201);
      }
      for (const caller of [manager, second]) {
        const settings = await api(caller.headers, "GET", `/venues/${at.shortId}/settings-context`);
        const { accessEntries } = (await settings.json()) as { accessEntries: (Entry & { displayName?: string })[] };
        const names = accessEntries.flatMap((entry) => (entry.principal.type === "service_account" ? [entry.displayName] : []));
        expect(names.map((name) => name?.replace(/^Release bot .*/, "Release bot")).sort()).toEqual(["Release bot", "Wall screen"]);
        expect((await accessOf(caller, at)).map(({ principal }) => principal.serviceAccountId)).toContain(own.id);
      }
    });

    test("the account of a venue manages only this venue, and a person's account with rights of its own manages none", async () => {
      const { at, manager } = await staff("Garden");
      const other = await venue("Cellar", { manager });
      const neighbour = await createVenueAccount(manager.headers, other.shortId, "Backup", "admin");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [neighbour, own]) {
        const principal = { type: "service_account", serviceAccountId: id };
        const refused = await api(manager.headers, "POST", `/venues/${at.shortId}/access`, { principal, permission: "admin" });
        expect(refused.ok).toBe(false);
        const added = await api(manager.headers, "POST", `/venues/${at.shortId}/access`, { principal, permission: "write" });
        expect(added.status).toBe(201);
        const entry = (await accessOf(manager, at)).find((known) => known.principal.serviceAccountId === id);
        const raised = await api(manager.headers, "PATCH", `/venues/${at.shortId}/access/${entry!.id}`, { permission: "admin" });
        expect(raised.ok).toBe(false);
      }
      expect(await shown(neighbour, at)).toBe("write");
      expect(await shown(own, at)).toBe("write");
      expect(await shown(neighbour, other)).toBe("admin");
    });

    test("the list says whose account each one is, and only an account of the organization can be the last manager", async () => {
      const { at, manager } = await staff("Roof");
      const other = await venue("Basement", { manager });
      const signIn = await serviceAccounts.getOrCreateResourceBound({
        name: "Venue",
        appId: "venue",
        resourceType: "cloud.app",
        resourceId: "venue",
      });
      if (!signIn.ok) throw new Error(signIn.error.message);
      const before = await serviceAccounts.createStandalone({ name: `Helper ${crypto.randomUUID()}` });
      if (!before.ok) throw new Error(before.error.message);
      await sql`UPDATE auth.service_accounts SET kind = 'standalone' WHERE id = ${before.data.id}::uuid`;
      const robot = await account(ofOrganization(anna.user), `Release bot ${crypto.randomUUID()}`);
      const listed = {
        "of this venue": [await createVenueAccount(manager.headers, at.shortId, "Backup", "admin"), "object", "resource_bound"],
        "of another venue": [await account(ofObject(anna.user, "venue", "venue", other.shortId), "Next door"), "object", "resource_bound"],
        "of a person": [await account(await ofPerson(manager, "own"), "Wall screen"), "person", undefined],
        "of the organization": [robot, "organization", "agent"],
        "of the organization, stored before": [before.data, "organization", "standalone"],
        Code: [await codeContext(`venue.venue:${at.shortId}`), "code", "code"],
        "of the application": [signIn.data, "object", "resource_bound"],
      } as const;
      for (const [sort, [{ id }]] of Object.entries(listed)) {
        if (sort === "of this venue") continue;
        // Venue refuses an entry for the account of an application, so the test writes it directly.
        if (sort === "of the application") {
          const [access] = await sql<{ id: string }[]>`
            INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, 'write') RETURNING id`;
          await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${at.id}::uuid, ${access!.id}::uuid)`;
        } else await share(at, { type: "service_account", serviceAccountId: id }, "write");
      }
      const entries = (await accessOf(manager, at)) as (Entry & { serviceAccountOwner?: string; serviceAccountKind?: string })[];
      const entryOf = (id: string) => entries.find(({ principal }) => principal.serviceAccountId === id)!;
      const shownAs = Object.entries(listed).map(([sort, [{ id }]]) => [
        sort,
        [entryOf(id).serviceAccountOwner, entryOf(id).serviceAccountKind],
      ]);
      expect(Object.fromEntries(shownAs)).toEqual(
        Object.fromEntries(Object.entries(listed).map(([sort, [, owner, kind]]) => [sort, [owner, kind]])),
      );

      // The account of the venue has "Manage", and ends with the venue. So it does not count as somebody who stays.
      const managing = entries.find(
        ({ principal }) => principal.type === "user" && "userId" in principal && principal.userId === manager.user.id,
      )!;
      const leave = async () => {
        const response = await api(manager.headers, "DELETE", `/venues/${at.shortId}/access/${managing.id}`);
        return response.ok ? response.status : [response.status, await codeOf(response)];
      };
      expect(await leave()).toEqual([409, "LAST_MANAGER"]);
      const raised = await api(manager.headers, "PATCH", `/venues/${at.shortId}/access/${entryOf(robot.id).id}`, { permission: "admin" });
      expect(raised.status).toBe(200);
      expect(await leave()).toBe(200);
      expect(await shown(robot, at)).toBe("admin");
    });

    test("only the person who owns an account adds it; for another manager of the venue it does not exist", async () => {
      const ben = await person("Ben Beispiel");
      const at = await venue("Corner shop", { manager: anna });
      await share(at, { type: "user", userId: ben.user.id }, "admin");
      const own = await account(await ofPerson(anna, "own"), "Wall screen");
      const allRights = await account(await ofPerson(anna, "owner"), "Anna's laptop");
      const add = async (caller: Caller, serviceAccountId: string, permission = "read") => {
        const body = { principal: { type: "service_account", serviceAccountId }, permission };
        const response = await api(caller.headers, "POST", `/venues/${at.shortId}/access`, body);
        return { status: response.status, body: await response.json() };
      };
      const entry = async () => (await accessOf(ben, at)).find(({ principal }) => principal.serviceAccountId === own.id);

      const unknown = await add(ben, crypto.randomUUID());
      expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
      for (const { id } of [own, allRights])
        for (const permission of ["read", "write", "admin"]) expect(await add(ben, id, permission)).toEqual(unknown);
      expect(await entry()).toBeUndefined();

      expect(await add(anna, own.id)).toMatchObject({ status: 201, body: { serviceAccountOwnerName: "Anna Muster" } });
      expect(await entry()).toMatchObject({ permission: "read", serviceAccountOwnerName: "Anna Muster" });

      // While Anna does not manage the venue, the entry is paused, and Ben cannot make it count again.
      const annas = (await accessOf(ben, at)).find(({ principal }) => "userId" in principal && principal.userId === anna.user.id);
      const lowered = await api(ben.headers, "PATCH", `/venues/${at.shortId}/access/${annas?.id}`, { permission: "write" });
      expect(lowered.status).toBe(200);
      expect(await add(ben, own.id)).toEqual(unknown);
      const paused = await entry();
      expect(paused).toMatchObject({ permission: "read", atRest: true });
      expect((await api(ben.headers, "DELETE", `/venues/${at.shortId}/access/${paused?.id}`)).status).toBe(200);
      expect(await entry()).toBeUndefined();
    });

    test("the entry of a person's account counts while the entry of the person on which it rests allows Manage", async () => {
      const { at, manager, editor } = await staff("Library café");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const screen = await account(await ofPerson(manager, "own"), "Wall screen");
      const add = (caller: Caller) =>
        api(caller.headers, "POST", `/venues/${at.shortId}/access`, {
          principal: { type: "service_account", serviceAccountId: screen.id },
          permission: "write",
        });
      const entry = async (is: (principal: { type: string; userId?: string; serviceAccountId?: string }) => boolean) => {
        const found = (await accessOf(second, at)).filter(({ principal }) => is(principal));
        expect(found.length).toBeLessThan(2);
        return found[0];
      };
      const screens = () => entry(({ serviceAccountId }) => serviceAccountId === screen.id);
      const managers = () => entry(({ userId }) => userId === manager.user.id);

      // Nobody else adds the account of somebody who only edits the venue.
      const theirs = await account(await ofPerson(editor, "own"), "Tablet");
      const refused = await api(second.headers, "POST", `/venues/${at.shortId}/access`, {
        principal: { type: "service_account", serviceAccountId: theirs.id },
        permission: "read",
      });
      expect(await codeOf(refused)).toBe("ACCOUNT_NOT_AVAILABLE");
      expect(await shown(theirs, at)).toBe(403);

      expect((await add(manager)).status).toBe(201);
      expect(await shown(screen, at)).toBe("write");
      expect((await screens())?.atRest).toBeUndefined();

      const change = (permission: string) =>
        managers().then((known) => api(second.headers, "PATCH", `/venues/${at.shortId}/access/${known!.id}`, { permission }));
      expect((await change("write")).status).toBe(200);
      expect(await shown(screen, at)).toBe(403);
      expect(await screens()).toMatchObject({ permission: "write", atRest: true });
      const list = await api(screen.headers, "GET", `/venues?q=${encodeURIComponent(at.name)}`);
      expect(await list.json()).toEqual({ venues: [] });

      expect((await change("admin")).status).toBe(200);
      expect(await shown(screen, at)).toBe("write");

      // Without the entry on which it rests, the one of the account is gone too. Adding the account again makes a new one.
      const gone = await managers();
      expect((await api(second.headers, "DELETE", `/venues/${at.shortId}/access/${gone!.id}`)).status).toBe(200);
      expect(await shown(screen, at)).toBe(403);
      expect(await screens()).toBeUndefined();
      await share(at, { type: "user", userId: manager.user.id }, "admin");
      expect(await shown(screen, at)).toBe(403);
      expect((await add(manager)).status).toBe(201);
      expect(await shown(screen, at)).toBe("write");
      expect((await screens())?.atRest).toBeUndefined();
    });

    test("a paused entry stays the same one if the account is added again, and then rests on what the person has now", async () => {
      const { at, manager, editor } = await staff("Boathouse");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const screen = await account(await ofPerson(manager, "own"), "Wall screen");
      const add = async () => {
        const body = { principal: { type: "service_account", serviceAccountId: screen.id }, permission: "write" };
        expect((await api(manager.headers, "POST", `/venues/${at.shortId}/access`, body)).status).toBe(201);
      };
      const entries = () =>
        sql<{ id: string; basis: string }[]>`SELECT a.id, a.basis_id AS basis
        FROM venue.venue_access va JOIN auth.access a ON a.id = va.access_id
        WHERE va.venue_id = ${at.id}::uuid AND a.service_account_id = ${screen.id}::uuid`.then((rows) => rows.map((row) => ({ ...row })));
      const direct = (await accessOf(second, at)).find(({ principal }) => "userId" in principal && principal.userId === manager.user.id)!;

      await add();
      const [entry] = await entries();
      expect(await entries()).toEqual([{ id: entry!.id, basis: direct.id }]);
      // The person manages the venue the whole time, because a group gives them that too. Only their own entry goes to "Edit".
      const [team] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
        VALUES (${`venue-${crypto.randomUUID()}`}, 'Boathouse team', 'local') RETURNING id`;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${manager.user.id}::uuid, ${team!.id}::uuid)`;
      const group = await share(at, { type: "group", groupId: team!.id }, "admin");
      const lowered = await api(second.headers, "PATCH", `/venues/${at.shortId}/access/${direct.id}`, { permission: "write" });
      expect(lowered.status).toBe(200);
      expect(await shown(manager, at)).toBe("admin");
      expect(await shown(screen, at)).toBe(403);
      await add();
      expect(await entries()).toEqual([{ id: entry!.id, basis: group }]);
      expect(await shown(screen, at)).toBe("write");

      expect((await api(second.headers, "DELETE", `/venues/${at.shortId}/access/${group}`)).status).toBe(200);
      expect(await entries()).toEqual([]);
      expect(await shown(screen, at)).toBe(403);
      expect(await shown(editor, at)).toBe("write");
    });

    test("a sign-in does no more than its scopes allow", async () => {
      const { at, manager } = await staff("Harbour");
      await withAdminOAuth(async ({ userId, oauthHeaders }) => {
        await share(at, { type: "user", userId }, "admin");
        const reads = await oauthHeaders("read");
        const edits = await oauthHeaders("read write");
        expect(await shown({ headers: reads }, at)).toBe("read");
        expect(await shown({ headers: edits }, at)).toBe("write");
        for (const headers of [reads, edits]) {
          expect((await api(headers, "DELETE", `/venues/${at.shortId}`)).status).toBe(403);
          expect((await api(headers, "GET", accountsAt(at.shortId))).status).toBe(403);
        }
        expect(await shown(manager, at)).toBe("admin");
        expect((await api(await oauthHeaders("read write admin"), "DELETE", `/venues/${at.shortId}`)).status).toBe(200);
      });
    });
  });

  describe("shifts", () => {
    const [startsAt, endsAt] = ["2099-03-02T09:00:00Z", "2099-03-02T11:00:00Z"];

    test("a shift that a person takes in the browser and with their own program exists once", async () => {
      const { at, manager } = await staff("Bistro");
      const key = await account(await ofPerson(manager, "owner"), "Mia's laptop");
      const taken = await api(manager.headers, "POST", `/venues/${at.shortId}/free-signup`, { startsAt, endsAt });
      expect(taken.status).toBe(201);
      const again = await api(key.headers, "POST", `/venues/${at.shortId}/free-signup`, { startsAt, endsAt });
      expect(again.status).toBe(400);
      const stored = await sql<{ user_id: string }[]>`SELECT user_id FROM venue.shift_assignments WHERE venue_id = ${at.id}::uuid`;
      expect(stored.map(({ user_id }) => user_id)).toEqual([manager.user.id]);
    });

    test("a shift that a person cancels with their own program and once more in the browser is announced once, by their name", async () => {
      await registerNotificationDefinitions(app.meta.id, app.notifications);
      const { at, manager, editor } = await staff("Tavern");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const key = await account(await ofPerson(editor, "owner"), "Ben's laptop");
      const taken = await api(editor.headers, "POST", `/venues/${at.shortId}/free-signup`, { startsAt, endsAt });
      expect(taken.status).toBe(201);
      const { id } = (await taken.json()) as { id: string };
      const cancel = ({ headers }: Caller) => api(headers, "DELETE", `/venues/${at.shortId}/assignments/${id}`);
      expect((await cancel(key)).status).toBe(200);
      expect((await cancel(editor)).status).toBe(404);

      const announced = (to: Person) => sql<{ title: string }[]>`SELECT title FROM notifications.events
        WHERE definition_id = ${app.notifications.shiftCancelled.id} AND recipient_user_id = ${to.user.id}::uuid`;
      for (const recipient of [manager, second]) {
        const titles = (await announced(recipient)).map(({ title }) => title);
        expect(titles).toEqual([expect.stringMatching(/^Ben Beispiel left .+ · Tavern$/)]);
      }
      expect(await announced(editor)).toHaveLength(0);
    });

    test("an account without a person takes no shift, not even for the person who created it, and creates no venue", async () => {
      const { at, manager } = await staff("Canteen");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      const robot = await account(ofOrganization(anna.user), `Release bot ${crypto.randomUUID()}`);
      for (const { id } of [own, robot]) await share(at, { type: "service_account", serviceAccountId: id }, "write");
      const display = await createVenueAccount(manager.headers, at.shortId, "Backup", "admin");
      const [before] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM venue.venues`;
      for (const { headers } of [own, robot, display]) {
        expect((await api(headers, "POST", `/venues/${at.shortId}/free-signup`, { startsAt, endsAt })).status).toBe(403);
        expect((await api(headers, "POST", "/venues", venueInput("Mine"))).status).toBe(403);
      }
      expect(await sql`SELECT 1 FROM venue.shift_assignments WHERE venue_id = ${at.id}::uuid`).toHaveLength(0);
      const [after] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM venue.venues`;
      expect(after!.count).toBe(before!.count);
    });
  });

  describe("deleting a venue", () => {
    test("ends its service accounts everywhere and removes all access stored for it", async () => {
      const { at, manager } = await staff("Summer bar");
      const other = await venue("Winter bar", { manager });
      const ended = await createVenueAccount(manager.headers, at.shortId, "Guest list", "write");
      const works = await createVenueAccount(manager.headers, other.shortId, "Guest list", "write");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [works, own]) await share(at, { type: "service_account", serviceAccountId: id }, "read");
      await share(at, { type: "public" }, "read");
      await share(other, { type: "service_account", serviceAccountId: ended.id }, "read");
      expect(await shown(ended, other)).toBe("read");
      const left = await traces(at);

      expect((await api(manager.headers, "DELETE", `/venues/${at.shortId}`)).status).toBe(200);
      expect(await left()).toEqual(nothing);
      for (const place of [at, other]) expect(await shown(ended, place)).toBe(401);
      expect(await shown(works, other)).toBe("write");
      expect((await api(manager.headers, "GET", accountsAt(at.shortId))).status).toBe(404);
    });

    test("with an ID in other letters is no deletion of this venue", async () => {
      const manager = await person("Mia Muster");
      const at = await venue("Corner shop", { manager, shortId: "kAfe27" });
      const { id, headers } = await createVenueAccount(manager.headers, at.shortId, "Till", "read");
      for (const other of ["KAFE27", "kafe27"]) expect((await api(manager.headers, "DELETE", `/venues/${other}`)).ok).toBe(false);
      expect(await shown({ headers }, at)).toBe("read");
      const [stored] = await sql<{ owner: string }[]>`SELECT owned_by_id AS owner FROM auth.service_accounts WHERE id = ${id}::uuid`;
      expect(stored?.owner).toBe(at.shortId);
    });

    test.each([
      ["before", [404, 200]],
      ["after", [201, 200]],
    ] as const)("at the same moment as a new account, with the deletion %s it, leaves nothing", async (order, [added, deleted]) => {
      const { at, manager } = await staff("Pop-up");
      const left = await traces(at);
      const add = () => api(manager.headers, "POST", accountsAt(at.shortId), { name: "Till", level: "read", key: { expiresAt: null } });
      const remove = () => api(manager.headers, "DELETE", `/venues/${at.shortId}`);
      const answers = await inLockOrder(
        (holder) => holder`SELECT id FROM venue.venues WHERE id = ${at.id}::uuid FOR UPDATE`,
        order === "before" ? [remove, add] : [add, remove],
      );
      const statuses = answers.map(({ status }) => status);
      expect(order === "before" ? statuses.toReversed() : statuses).toEqual([added, deleted]);
      expect(await left()).toEqual(nothing);
    });

    // The deletion waits for the account, the change of the account for the third request, and that one for the deletion.
    // PostgreSQL looks for such a circle once, a second after a request begins to wait. The change of the account has looked
    // before there is one, so the third request finds it, although it does nothing but wait for the venue.
    test.each([
      ["shares it", "POST", "/access"],
      ["changes it", "PATCH", ""],
      ["deletes it too", "DELETE", ""],
    ] as const)("beside two changes that block it is answered with try again when the third one %s", async (_, method, path) => {
      const { at, manager, stranger } = await staff("Crossroads");
      const { id } = await createVenueAccount(manager.headers, at.shortId, "Till", "read");
      const left = await traces(at);
      const body = {
        "/access": { principal: { type: "user", userId: stranger.user.id }, permission: "read" },
        "": method === "PATCH" ? venueInput("Crossroads two") : undefined,
      }[path];
      const asked: Promise<Response>[] = [];
      const allWait = async (seconds: number) => {
        const deadline = performance.now() + 10_000;
        for (;;) {
          const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND clock_timestamp() - query_start > ${`${seconds}s`}::interval
            AND (${seconds}::float8 = 0 OR wait_event <> 'advisory')`;
          if (row?.count === asked.length) return;
          if (performance.now() > deadline) throw new Error(`${row?.count} of ${asked.length} requests wait for the venue`);
          await Bun.sleep(10);
        }
      };
      const holder = await sql.reserve();
      try {
        // The change of the account has asked its first question and stops here, before it holds the account.
        await holder`SELECT pg_advisory_lock(hashtextextended('auth.service_accounts.change:' || lower(${id}), 0))`;
        asked.push(api(manager.headers, "PATCH", `${accountsAt(at.shortId)}/${id}`, { level: "write" }));
        await allWait(0);
        await holder`BEGIN`;
        await holder`SELECT id FROM venue.venues WHERE id = ${at.id}::uuid FOR UPDATE`;
        for (const [verb, to, sent] of [
          ["DELETE", `/venues/${at.shortId}`, undefined],
          [method, `/venues/${at.shortId}${path}`, body],
        ] as const) {
          asked.push(api(manager.headers, verb, to, sent));
          await allWait(0);
        }
        // It goes on, holds the account and waits for the venue behind the other two.
        await holder`SELECT pg_advisory_unlock_all()`;
        await allWait(1.2);
      } finally {
        await holder`ROLLBACK`;
        await holder`SELECT pg_advisory_unlock_all()`;
        holder.release();
      }
      const answers = await Promise.all(asked);
      const changed = answers[0]!;
      expect([200, 404, 409]).toContain(changed.status);
      if (changed.status === 200) expect(await changed.json()).toMatchObject({ id, level: "write" });
      const refused = answers.filter(({ status }) => ![200, 201, 404].includes(status));
      expect(refused.length).toBeGreaterThan(0);
      for (const answer of refused) {
        expect(answer.status).toBe(409);
        expect(await answer.json()).toMatchObject({ code: "CONFLICT", retryable: true });
      }
      // Nothing was saved for them, so a second try works.
      expect([200, 403, 404]).toContain((await api(manager.headers, "DELETE", `/venues/${at.shortId}`)).status);
      expect(await left()).toEqual(nothing);
    });
  });
});
