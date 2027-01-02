import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CapabilityInvocationResult } from "@k2b/cloud/contracts";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestAppSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { installFirstPartyModules } from "../../../cli/test/fixtures/first-party";

const infra = testInfra.database && testInfra.valkey && testInfra.nats;
const database = infra ? await useMigratedDatabase("contacts_accounts") : null;
await import("../../../../../scripts/fixtures/authorization-preload");
const { contactsCapabilities } = await import("./capabilities");
const { contactsLiveChannels } = await import("./service/live-channels");
const { receiptActor } = await import("./service/receipts");
const {
  account,
  accountsAt,
  action,
  api,
  authorityOf,
  book,
  codeContext,
  contextOf,
  createBookAccount,
  ofObject,
  ofOrganization,
  ofPerson,
  person,
  router,
  share,
  store,
} = await import("./service-accounts.test-fixture");
type Person = Awaited<ReturnType<typeof person>>;
type Book = Awaited<ReturnType<typeof book>>;
type Caller = { headers: Record<string, string> };
type Level = "read" | "write" | "admin";

setDefaultTimeout(60_000);
if (database) {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  // After the hooks of the fixtures, which still delete rows.
  afterAll(() => database.drop());
}

const LEVELS = ["read", "write", "admin"] as const;
const isLevel = (value: string): value is Level => value === "read" || value === "write" || value === "admin";

suiteFor(
  "database",
  "valkey",
  "nats",
)("service accounts in Contacts", () => {
  let anna: Person;
  beforeAll(async () => {
    await initializeTestPlatform("contacts");
    anna = await person("Anna Muster", true);
  });
  useRegisteredTestApp("contacts");

  const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;
  /** The level that somebody has at a book, or the status of the refusal. */
  const shown = async (caller: Caller, at: Book) => {
    const response = await api(caller, "GET", "/directory/navigation");
    if (!response.ok) return response.status;
    const { books } = (await response.json()) as { books: { id: string; permission: string }[] };
    return books.find(({ id }) => id === at.shortId)?.permission ?? (await api(caller, "GET", `/books/${at.shortId}`)).status;
  };
  type Entry = {
    id: string;
    principal: { type: string; userId?: string; serviceAccountId?: string };
    permission: string;
    displayName?: string;
    atRest?: true;
    serviceAccountOwnerName?: string;
  };
  const accessOf = async (caller: Caller, at: Book) => {
    const response = await api(caller, "GET", `/books/${at.shortId}/access`);
    expect(response.status).toBe(200);
    return (await response.json()) as Entry[];
  };
  const toAccount = (serviceAccountId: string, permission: string) => ({
    principal: { type: "service_account", serviceAccountId },
    permission,
  });

  describe("what each sort of account gets", () => {
    const books: Record<string, Book> = {};
    beforeAll(async () => {
      for (const name of ["none", ...LEVELS, "public"])
        books[name] = await book(`Matrix ${name} ${crypto.randomUUID()}`, { manager: anna });
      await share(books.public!, { type: "public" }, "write");
    });
    const liveOf = async (at: Book, caller: Caller) => {
      const { actor, accessSubject } = await authorityOf(caller);
      const scopes = actor.kind === "service_account" ? actor.scopes : [];
      const viewer = { id: "viewer", actor, accessSubject, scopes };
      const one = (await contactsLiveChannels.book.authorize(at.id, [viewer])).size;
      const all = (await contactsLiveChannels.all.keys({}, viewer)).includes(at.id) ? 1 : 0;
      return one === all ? one : `${one} and ${all}`;
    };
    /** One answer for each thing that Contacts offers: what somebody sees, or the status of the refusal. */
    const answers = async (at: Book, caller: Caller) => {
      const q = encodeURIComponent(at.name);
      const base = `/books/${at.shortId}`;
      const contact = `${base}/contacts/${at.contact.shortId}`;
      const get = async <T>(path: string, show: (body: T) => unknown) => {
        const response = await api(caller, "GET", path);
        return response.ok ? show((await response.json()) as T) : response.status;
      };
      const status = async (method: string, path: string, body?: unknown) => (await api(caller, method, path, body)).status;
      return {
        level: await get<{ books: { id: string; permission: string }[] }>(
          "/directory/navigation",
          ({ books }) => books.find(({ id }) => id === at.shortId)?.permission ?? "-",
        ),
        list: await get<{ data: { id: string }[] }>(`/books?q=${q}`, ({ data }) => data.length),
        book: await status("GET", base),
        search: await get<{ data: unknown[]; pagination: { total: number } }>(
          `/search?q=${q}`,
          ({ data, pagination }) => `${data.length} of ${pagination.total}`,
        ),
        directory: await get<{ items: unknown[] }>(`/directory?search=${q}`, ({ items }) => items.length),
        hits: await get<{ books: Record<string, number> }>("/directory/counts", ({ books }) => books[at.shortId] ?? 0),
        starred: await get<{ items: unknown[] }>(`/directory?favorites=true&search=${q}`, ({ items }) => items.length),
        favorite: await status("GET", `/favorites/${at.shortId}/${at.contact.shortId}`),
        notes: await get<unknown[]>(`${contact}/notes`, (notes) => notes.length),
        live: await liveOf(at, caller),
        change: await status("PATCH", contact, { jobTitle: "Curator" }),
        writeNote: await status("POST", `${contact}/notes`, { content: "Called back" }),
        export: await status("GET", `${base}/export.vcf`),
        access: await status("GET", `${base}/access`),
      };
    };
    const table = async (callerAt: (at: Book, level: Level | null) => Promise<Caller | null>) => {
      const rows: Record<string, string> = {};
      for (const [name, at] of Object.entries(books)) {
        const caller = await callerAt(at, isLevel(name) ? name : null);
        // The notes that the rows before wrote do not count.
        await sql`DELETE FROM contacts.contact_notes WHERE contact_id = ${at.contact.id}::uuid AND content = 'Called back'`;
        if (caller) rows[name] = Object.values(await answers(at, caller)).join(" | ");
      }
      return rows;
    };
    /** What a person sees who does not have the contact among their favorites, in the order of `answers()`. */
    const asPerson = {
      none: "- | 0 | 403 | 0 of 0 | 0 | 0 | 0 | 403 | 403 | 0 | 403 | 403 | 403 | 403",
      read: "read | 1 | 200 | 1 of 1 | 1 | 1 | 0 | 200 | 1 | 1 | 403 | 403 | 403 | 403",
      write: "write | 1 | 200 | 1 of 1 | 1 | 1 | 0 | 200 | 1 | 1 | 200 | 200 | 403 | 403",
      admin: "admin | 1 | 200 | 1 of 1 | 1 | 1 | 0 | 200 | 1 | 1 | 200 | 200 | 200 | 200",
      // A person changes what is public with "Edit".
      public: "write | 1 | 200 | 1 of 1 | 1 | 1 | 0 | 200 | 1 | 1 | 200 | 200 | 403 | 403",
    };
    /** Favorites belong to people, and so do notes. */
    const asAccount = (publicly: "read" | "write", { admin }: { admin: boolean }) => {
      const without = (row: string) => {
        const cells = row.split(" | ");
        cells[7] = "403";
        cells[11] = "403";
        return cells.join(" | ");
      };
      const rows = { ...asPerson, public: asPerson[publicly] };
      return Object.fromEntries(
        Object.entries(rows)
          .filter(([level]) => admin || level !== "admin")
          .map(([level, row]) => [level, without(row)]),
      );
    };

    test("a person in the browser and with a personal key", async () => {
      const ben = await person("Ben Beispiel");
      const key = await account(await ofPerson(ben, "owner"), "Ben's laptop");
      for (const level of LEVELS) await share(books[level]!, { type: "user", userId: ben.user.id }, level);
      expect(await table(async () => ben)).toEqual(asPerson);
      expect(await table(async () => key)).toEqual(asPerson);
    });
    test("an account of a person with rights of its own, which has none of their favorites", async () => {
      const own = await account(await ofPerson(anna, "own"), "Wall screen");
      for (const level of ["read", "write"] as const)
        await share(books[level]!, { type: "service_account", serviceAccountId: own.id }, level);
      expect(await table(async (_, level) => (level === "admin" ? null : own))).toEqual(asAccount("read", { admin: false }));
    });
    test("an account of the organization", async () => {
      const robot = await account(ofOrganization(anna.user), `Release bot ${crypto.randomUUID()}`);
      for (const level of LEVELS) await share(books[level]!, { type: "service_account", serviceAccountId: robot.id }, level);
      expect(await table(async () => robot)).toEqual(asAccount("write", { admin: true }));
    });
    test("an account of the book and one of another object", async () => {
      const here = async (at: Book, level: Level | null) => {
        const made = await account(ofObject(anna.user, "contacts", "book", at.shortId), "Website form");
        if (level) await store(at, made, level);
        return made;
      };
      expect(await table(here)).toEqual(asAccount("read", { admin: true }));
      const elsewhere = await account(ofObject(anna.user, "notebooks", "notebook", crypto.randomUUID()), "Notes");
      const neighbour = await account(ofObject(anna.user, "contacts", "book", (await book("Another place")).shortId), "Next door");
      for (const { id, headers } of [elsewhere, neighbour]) {
        for (const level of ["read", "write"] as const)
          await share(books[level]!, { type: "service_account", serviceAccountId: id }, level);
        expect(await table(async (_, level) => (level === "admin" ? null : { headers }))).toEqual(asAccount("read", { admin: false }));
      }
    });
    test("the account with which an application signs in gets only what is public, also with entries that name it", async () => {
      const signIn = await serviceAccounts.getOrCreateResourceBound({
        name: "Contacts",
        appId: "contacts",
        resourceType: "cloud.app",
        resourceId: "contacts",
      });
      if (!signIn.ok) throw new Error(signIn.error.message);
      const { id } = signIn.data;
      const key = await serviceAccountCredentials.createApiToken({
        serviceAccountId: id,
        name: "Contacts",
        scopes: ["read", "write", "admin"],
      });
      if (!key.ok) throw new Error(key.error.message);
      // The database itself refuses an entry with "Manage" for this account.
      for (const level of ["read", "write"] as const) await store(books[level]!, { id }, level);
      const { none, public: publicly } = asAccount("write", { admin: false });
      const headers = { authorization: `Bearer ${key.data.token}` };
      expect(await table(async (_, level) => (level === "admin" ? null : { headers }))).toEqual({
        none: none!,
        read: none!,
        write: none!,
        public: publicly!,
      });
      const refused = await api(anna, "POST", `/books/${books.none!.shortId}/access`, toAccount(id, "read"));
      expect({ status: refused.status, code: await codeOf(refused) }).toEqual({ status: 403, code: "ACCOUNT_ONLY_SIGNS_APP_IN" });
    });
    test("Code", async () => {
      const code = await codeContext(`contacts.book:${books.none!.shortId}`);
      for (const level of ["read", "write"] as const)
        await share(books[level]!, { type: "service_account", serviceAccountId: code.id }, level);
      const { queries, actions } = contactsCapabilities;
      const show = <T>(result: CapabilityInvocationResult<T>, value: (data: T) => unknown) =>
        result.ok ? value(result.data.data) : result.error.status;
      const rows: Record<string, string> = {};
      for (const [name, at] of Object.entries(books)) {
        if (name === "admin") continue;
        const context: CapabilityExecutionContext = { ...code.context(), target: { type: "contacts.book", id: at.shortId } };
        const listed = await queries["book.list"].run({ query: at.name, minimumPermission: "read", limit: 100 }, context);
        const found = await queries["contact.search"].run({ query: at.name, tags: [], limit: 20 }, context);
        rows[name] = [
          show(listed, (items) => items.find(({ id }) => id === at.shortId)?.permission ?? "-"),
          show(await queries["book.read"].run({ id: at.shortId }, context), () => 200),
          show(found, (items) => items.length),
          show(await queries["contact.read"].run({ id: at.contact.shortId }, context), () => 200),
          show(await actions["contact.create"].run(actions["contact.create"].input.parse({ firstName: "Import" }), context), () => 200),
          show(
            await actions["note.create"].run(
              actions["note.create"].input.parse({ contactId: at.contact.shortId, content: "Imported" }),
              context,
            ),
            () => 200,
          ),
        ].join(" | ");
      }
      expect(rows).toEqual({
        none: "- | 403 | 0 | 403 | 403 | 403",
        read: "read | 200 | 1 | 200 | 403 | 403",
        write: "write | 200 | 1 | 200 | 200 | 403",
        public: "read | 200 | 1 | 200 | 403 | 403",
      });
    });
  });

  /** Somebody who manages a book, one who edits it, and one who has nothing to do with it. */
  const staff = async (name: string) => {
    const [manager, editor, stranger] = [await person("Mia Muster"), await person("Ben Beispiel"), await person("Pia Probe")];
    const at = await book(`${name} ${crypto.randomUUID()}`, { manager });
    await share(at, { type: "user", userId: editor.user.id }, "write");
    return { at, manager, editor, stranger };
  };

  describe("the service accounts of a book", () => {
    test("each account has its own level, and only somebody who manages the book sees them", async () => {
      const { at, manager, editor, stranger } = await staff("Customers");
      const other = await book(`Suppliers ${crypto.randomUUID()}`, { manager });
      const made = {
        read: await createBookAccount(manager, at.shortId, "Phone system", "read"),
        write: await createBookAccount(manager, at.shortId, "Website form", "write"),
        admin: await createBookAccount(manager, at.shortId, "Backup", "admin"),
      };
      for (const [level, caller] of Object.entries(made)) {
        expect(await shown(caller, at)).toBe(level);
        expect(await shown(caller, other)).toBe(403);
      }
      const listed = await api(manager, "GET", accountsAt(at.shortId));
      const { items } = (await listed.json()) as { items: { name: string; level: string }[] };
      expect(items.map(({ name, level }) => `${name}: ${level}`).sort()).toEqual([
        "Backup: admin",
        "Phone system: read",
        "Website form: write",
      ]);
      for (const [caller, status] of [
        [editor, 403],
        // The routes do not say whether a book exists that somebody cannot see.
        [stranger, 404],
        [made.write, 403],
        [made.admin, 403],
        [{ headers: {} }, 401],
      ] as const)
        for (const [method, path, body] of [
          ["POST", "", { name: "Mine", level: "read", key: null }],
          ["PATCH", `/${made.read.id}`, { level: "admin" }],
          ["DELETE", `/${made.read.id}`, undefined],
        ] as const)
          expect((await api(caller, method, `${accountsAt(at.shortId)}${path}`, body)).status).toBe(status);
      // A key keeps working after the phone is removed, so it needs the web.
      const phone = { headers: { cookie: `pwa_session=${(await createTestAppSession(manager.user.id)).token}` } };
      expect((await api(phone, "POST", accountsAt(at.shortId), { name: "Mine", level: "read", key: null })).status).toBe(403);
      expect((await api(phone, "DELETE", `${accountsAt(at.shortId)}/${made.read.id}`)).status).toBe(403);
      expect(await shown(made.read, at)).toBe("read");

      expect((await api(manager, "PATCH", `${accountsAt(at.shortId)}/${made.read.id}`, { level: "write" })).status).toBe(200);
      expect(await shown(made.read, at)).toBe("write");
      expect((await api(manager, "DELETE", `${accountsAt(at.shortId)}/${made.read.id}`)).status).toBe(200);
      expect(await shown(made.read, at)).toBe(401);
      expect((await accessOf(manager, at)).map(({ principal }) => principal.serviceAccountId)).not.toContain(made.read.id);
    });

    test("an account with two entries from before shows the higher one, and a change or the end applies to both", async () => {
      const { at, manager } = await staff("Press");
      const made = await createBookAccount(manager, at.shortId, "Import", "write");
      await store(at, made, "admin");
      const path = `${accountsAt(at.shortId)}/${made.id}`;
      const levels = async () => {
        const { items } = (await (await api(manager, "GET", accountsAt(at.shortId))).json()) as { items: { level: string }[] };
        return items.map(({ level }) => level);
      };
      expect(await levels()).toEqual(["admin"]);
      expect((await api(manager, "PATCH", path, { level: "read" })).status).toBe(200);
      expect(await levels()).toEqual(["read"]);
      expect(await shown(made, at)).toBe("read");
      await store(at, made, "admin");
      expect((await api(manager, "DELETE", path)).status).toBe(200);
      expect((await accessOf(manager, at)).filter(({ principal }) => principal.type === "service_account")).toEqual([]);
    });

    test("the settings leave them out of the access list, which shows accounts from elsewhere by name", async () => {
      const { at, manager } = await staff("Partners");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const own = await createBookAccount(manager, at.shortId, "Phone system", "read");
      const robotName = `Release bot ${crypto.randomUUID()}`;
      const robot = await account(ofOrganization(anna.user), robotName);
      const screen = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [robot, screen])
        expect((await api(manager, "POST", `/books/${at.shortId}/access`, toAccount(id, "read"))).status).toBe(200);
      for (const caller of [manager, second]) {
        const settings = (await (await api(caller, "GET", `/books/${at.shortId}/settings-context`)).json()) as { accessEntries: Entry[] };
        expect(settings).not.toHaveProperty("apiKeys");
        const names = settings.accessEntries.flatMap((entry) => (entry.principal.type === "service_account" ? [entry.displayName] : []));
        expect(names.sort()).toEqual([robotName, "Wall screen"]);
        expect((await accessOf(caller, at)).map(({ principal }) => principal.serviceAccountId)).toContain(own.id);
      }
    });

    test("an account of a book manages only its own book, and the own account of a person manages none", async () => {
      const { at, manager } = await staff("Guests");
      const other = await book(`Archive ${crypto.randomUUID()}`, { manager });
      const neighbour = await createBookAccount(manager, other.shortId, "Backup", "admin");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [neighbour, own]) {
        expect((await api(manager, "POST", `/books/${at.shortId}/access`, toAccount(id, "admin"))).ok).toBe(false);
        expect((await api(manager, "POST", `/books/${at.shortId}/access`, toAccount(id, "write"))).status).toBe(200);
        const entry = (await accessOf(manager, at)).find(({ principal }) => principal.serviceAccountId === id)!;
        expect((await api(manager, "PATCH", `/books/${at.shortId}/access/${entry.id}`, { permission: "admin" })).ok).toBe(false);
      }
      expect(await shown(neighbour, at)).toBe("write");
      expect(await shown(own, at)).toBe("write");
      expect(await shown(neighbour, other)).toBe("admin");
    });

    test("no account creates a book, except one that acts for a person", async () => {
      const { at, manager } = await staff("Members");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      const robotName = `Release bot ${crypto.randomUUID()}`;
      const robot = await account(ofOrganization(anna.user), robotName);
      const display = await createBookAccount(manager, at.shortId, "Backup", "admin");
      const name = `Mine ${crypto.randomUUID()}`;
      for (const caller of [own, robot, display]) expect((await api(caller, "POST", "/books", { name })).status).toBe(403);
      expect(await sql`SELECT 1 FROM contacts.books WHERE name = ${name}`).toHaveLength(0);
      const key = await account(await ofPerson(manager, "owner"), "Mia's laptop");
      expect((await api(key, "POST", "/books", { name })).status).toBe(200);
      const [made] = await sql<{ managers: number }[]>`SELECT count(*)::int AS managers FROM contacts.books b
        JOIN contacts.book_access ba ON ba.book_id = b.id JOIN auth.access a ON a.id = ba.access_id
        WHERE b.name = ${name} AND a.permission = 'admin' AND a.user_id = ${manager.user.id}::uuid`;
      expect(made!.managers).toBe(1);
    });

    test("the old routes for API keys name the commands that took their place, in German and English", async () => {
      const { at, manager } = await staff("Speakers");
      for (const [method, path] of [
        ["GET", ""],
        ["POST", ""],
        ["DELETE", `/${crypto.randomUUID()}`],
      ] as const)
        for (const [language, word] of [
          ["en", "service accounts"],
          ["de", "Dienstkonten"],
        ] as const) {
          const headers = { ...manager.headers, "accept-language": language };
          const response = await api({ headers }, method, `/books/${at.shortId}/api-keys${path}`, method === "POST" ? {} : undefined);
          expect(response.status).toBe(410);
          const { code, message } = (await response.json()) as { code: string; message: string };
          expect(code).toBe("API_KEYS_MOVED");
          for (const part of [
            word,
            "cld plugins install service-accounts",
            `cld service-accounts ls contacts.book ${at.shortId}`,
            "--profile",
          ])
            expect(message).toContain(part);
        }
    });

    test("a sign-in does no more than its scopes allow", async () => {
      const { at } = await staff("Donors");
      await withAdminOAuth(async ({ userId, oauthHeaders }) => {
        await share(at, { type: "user", userId }, "admin");
        for (const [scope, level] of [
          ["read", "read"],
          ["read write", "write"],
        ] as const) {
          const caller = { headers: await oauthHeaders(scope) };
          expect(await shown(caller, at)).toBe(level);
          expect((await api(caller, "DELETE", `/books/${at.shortId}`)).status).toBe(403);
          expect((await api(caller, "GET", accountsAt(at.shortId))).status).toBe(403);
        }
        expect((await api({ headers: await oauthHeaders("read write admin") }, "DELETE", `/books/${at.shortId}`)).status).toBe(200);
      });
    });
  });

  describe("sharing with the account of a person", () => {
    /** A book that Mia and Ben manage, with the own account of Mia, which is not shared yet. */
    const managedByTwo = async (name: string) => {
      const { at, manager: mia } = await staff(name);
      const ben = await person("Ben Beispiel");
      await share(at, { type: "user", userId: ben.user.id }, "admin");
      const own = await account(await ofPerson(mia, "own"), "Backup script");
      const entryOf = async (id: string) =>
        (await accessOf(ben, at)).find(({ principal }) => (principal.serviceAccountId ?? principal.userId) === id);
      const change = async (accessId: string | undefined, permission: string) =>
        (await api(ben, "PATCH", `/books/${at.shortId}/access/${accessId}`, { permission })).status;
      /** From now on Mia manages the book only through a group. */
      const manageThroughGroup = async () => {
        const [team] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
          VALUES (${`contacts-${crypto.randomUUID()}`}, ${`Team ${name}`}, 'local') RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${mia.user.id}::uuid, ${team!.id}::uuid)`;
        await share(at, { type: "group", groupId: team!.id }, "admin");
      };
      return { at, mia, ben, own, entryOf, change, manageThroughGroup };
    };

    test("only the person who owns an account adds it; for another manager of the book it does not exist, also while it is paused", async () => {
      const { at, mia, ben, own, entryOf, change, manageThroughGroup } = await managedByTwo("Together");
      const allRights = await account(await ofPerson(mia, "owner"), "Mia's laptop");
      const add = async (caller: Caller, id: string, permission = "read") => {
        const response = await api(caller, "POST", `/books/${at.shortId}/access`, toAccount(id, permission));
        return { status: response.status, body: await response.json() };
      };

      const unknown = await add(ben, crypto.randomUUID());
      expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
      for (const { id } of [own, allRights]) for (const level of LEVELS) expect(await add(ben, id, level)).toEqual(unknown);
      expect(await entryOf(own.id)).toBeUndefined();
      expect(await add(mia, allRights.id)).toMatchObject({ status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });

      expect(await add(mia, own.id)).toMatchObject({ status: 200, body: { serviceAccountOwnerName: mia.user.displayName } });
      const added = await entryOf(own.id);
      const shownToBen = { displayName: "Backup script", permission: "read", serviceAccountOwnerName: mia.user.displayName };
      expect(added).toMatchObject(shownToBen);
      const settings = (await (await api(ben, "GET", `/books/${at.shortId}/settings-context`)).json()) as { accessEntries: Entry[] };
      expect(settings.accessEntries.find(({ id }) => id === added!.id)).toMatchObject(shownToBen);
      // The list of members names the account, but not its owner.
      const members = await (await api(ben, "GET", `/books/${at.shortId}/access/members`)).text();
      expect(members).toContain("Backup script");
      expect(members).not.toContain("serviceAccountOwnerName");

      // While Mia does not manage the book, the entry is paused, and Ben cannot make it count again.
      expect(await change((await entryOf(mia.user.id))?.id, "write")).toBe(200);
      expect(await add(ben, own.id)).toEqual(unknown);
      expect(await entryOf(own.id)).toMatchObject({ id: added!.id, atRest: true });
      await manageThroughGroup();
      expect(await add(ben, own.id, "write")).toEqual(unknown);
      expect(await add(mia, own.id, "write")).toMatchObject({ status: 200, body: { id: added!.id, permission: "write" } });
      expect(await entryOf(own.id)).not.toHaveProperty("atRest");

      // Ben can still lower and remove the entry. Then he cannot add it back.
      expect(await change(added!.id, "read")).toBe(200);
      expect((await api(ben, "DELETE", `/books/${at.shortId}/access/${added!.id}`)).status).toBe(200);
      expect(await add(ben, own.id)).toEqual(unknown);
      expect(await entryOf(own.id)).toBeUndefined();
    });

    test("cld adds the account for its person, and somebody else reads the same refusal as for an unknown ID", async () => {
      const { at, mia, ben, own, entryOf, change, manageThroughGroup } = await managedByTwo("Terminal");
      const home = await mkdtemp(join(tmpdir(), "cld-contacts-own-"));
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => router.fetch(request) });
      try {
        await installFirstPartyModules(home, ["contacts"]);
        const entry = new URL("../../../cli/src/index.ts", import.meta.url).pathname;
        /** `cld contacts access …` with a personal API key of this person. */
        const cldOf = async (owner: Person) => {
          const key = await account(await ofPerson(owner, "owner"), "cld");
          const signIn = ["--server", `http://127.0.0.1:${server.port}`, "--token", key.headers.authorization.replace("Bearer ", "")];
          return async (...args: string[]) => {
            const child = Bun.spawn({
              cmd: [process.execPath, "run", entry, ...signIn, "contacts", "access", ...args],
              cwd: home,
              env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            });
            const [code, out, err] = await Promise.all([
              child.exited,
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ]);
            return { code, out, err };
          };
        };
        const [asMia, asBen] = [await cldOf(mia), await cldOf(ben)];
        const grant = (by: typeof asMia, id: string) => by("grant", at.shortId, "--service-account", id, "--permission", "write");

        const [foreign, unknown] = await Promise.all([grant(asBen, own.id), grant(asBen, crypto.randomUUID())]);
        expect(foreign).toEqual(unknown);
        expect(foreign.code).not.toBe(0);
        expect(foreign.err).toContain("Only the person who owns an account can add it");

        expect(await grant(asMia, own.id)).toMatchObject({ code: 0, err: "" });
        const list = (await asBen("list", at.shortId)).out;
        expect(list).toContain("OWNER");
        expect(list.split("\n").find((line) => line.includes("Backup script"))).toContain(mia.user.displayName);

        expect(await change((await entryOf(mia.user.id))?.id, "write")).toBe(200);
        expect(await grant(asBen, own.id)).toEqual(unknown);
        const paused = await entryOf(own.id);
        expect(paused).toMatchObject({ atRest: true });
        await manageThroughGroup();
        const set = (by: typeof asMia) => by("set", at.shortId, "--access-id", paused!.id, "--permission", "read");
        expect(await set(asBen)).toMatchObject({ code: 0, out: expect.stringContaining("still paused") });
        expect(await set(asMia)).toMatchObject({ code: 0, out: expect.stringContaining("Granted read") });
        expect(await entryOf(own.id)).not.toHaveProperty("atRest");
      } finally {
        await server.stop(true);
        await rm(home, { recursive: true, force: true });
      }
    }, 120_000);

    test("its entry counts while the person manages the book, and is renewed when it is added again", async () => {
      const { at, manager, editor } = await staff("Library");
      const second = await person("Tom Test");
      await share(at, { type: "user", userId: second.user.id }, "admin");
      const screen = await account(await ofPerson(manager, "own"), "Wall screen");
      const add = (caller: Caller) => api(caller, "POST", `/books/${at.shortId}/access`, toAccount(screen.id, "write"));
      const entry = async (id: string) => {
        const found = (await accessOf(second, at)).filter(({ principal }) => (principal.serviceAccountId ?? principal.userId) === id);
        expect(found.length).toBeLessThan(2);
        return found[0];
      };

      // Nobody else adds the account of somebody who only edits the book.
      const theirs = await account(await ofPerson(editor, "own"), "Tablet");
      const refused = await api(second, "POST", `/books/${at.shortId}/access`, toAccount(theirs.id, "read"));
      expect(await codeOf(refused)).toBe("ACCOUNT_NOT_AVAILABLE");
      expect(await shown(theirs, at)).toBe(403);

      expect((await add(manager)).status).toBe(200);
      expect(await shown(screen, at)).toBe("write");
      const first = (await entry(screen.id))!;
      expect(first.atRest).toBeUndefined();
      expect((await add(manager)).status).toBe(409);

      const change = async (permission: string) =>
        (await api(second, "PATCH", `/books/${at.shortId}/access/${(await entry(manager.user.id))!.id}`, { permission })).status;
      expect(await change("write")).toBe(200);
      expect(await shown(screen, at)).toBe(403);
      expect(await entry(screen.id)).toMatchObject({ id: first.id, permission: "write", atRest: true });
      // The settings mark it too.
      const settings = (await (await api(second, "GET", `/books/${at.shortId}/settings-context`)).json()) as { accessEntries: Entry[] };
      expect(settings.accessEntries.find(({ id }) => id === first.id)?.atRest).toBe(true);
      expect(await change("admin")).toBe(200);
      expect(await shown(screen, at)).toBe("write");

      // The person manages the book again through a group, while their own entry stays at "Edit".
      expect(await change("write")).toBe(200);
      const [team] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
        VALUES (${`contacts-${crypto.randomUUID()}`}, 'Library team', 'local') RETURNING id`;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${manager.user.id}::uuid, ${team!.id}::uuid)`;
      const group = await share(at, { type: "group", groupId: team!.id }, "admin");
      expect(await shown(screen, at)).toBe(403);
      expect((await add(manager)).status).toBe(200);
      expect((await entry(screen.id))!.id).toBe(first.id);
      expect(await shown(screen, at)).toBe("write");

      // Without the entry on which it rests, the one of the account is gone too.
      expect((await api(second, "DELETE", `/books/${at.shortId}/access/${group}`)).status).toBe(200);
      expect(await entry(screen.id)).toBeUndefined();
      expect(await shown(screen, at)).toBe(403);
    });
  });

  describe("repeated requests", () => {
    const contactsOf = async (at: Book) =>
      (await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM contacts.contacts WHERE book_id = ${at.id}::uuid`)[0]!.count - 1;
    const notesOf = async (at: Book) =>
      (
        await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM contacts.contact_notes WHERE contact_id = ${at.contact.id}::uuid`
      )[0]!.count - 1;
    type Send = (
      caller: Caller,
      id: "contact.create" | "note.create",
      at: Book,
      input: unknown,
      key: string,
    ) => Promise<string | undefined>;
    /** Cloud keeps its own answer for 24 hours and repeats it without asking Contacts. */
    const throughCloud: Send = async (caller, id, at, input, key) => {
      const response = await action(caller, id, at.shortId, input, key);
      return response.ok ? "ok" : codeOf(response);
    };
    /** What Contacts answers once Cloud no longer has the answer. Only this reaches the receipts of a repeated request. */
    const inContacts: Send = async (caller, id, at, input, idempotencyKey) => {
      const target = { type: "contacts.book", id: at.shortId };
      const context = { ...contextOf(await authorityOf(caller)), target, idempotencyKey };
      const { "contact.create": contact, "note.create": note } = contactsCapabilities.actions;
      const result =
        id === "contact.create" ? await contact.run(contact.input.parse(input), context) : await note.run(note.input.parse(input), context);
      return result.ok ? "ok" : result.error.code;
    };

    test.each([
      ["with the answer of Cloud", throughCloud],
      ["with the receipts of Contacts", inContacts],
    ] as const)("a contact and a note that a person sends in the browser and with their own programs exist once, %s", async (_, send) => {
      const { at, manager, editor } = await staff("Newsletter");
      const programs = [
        await account(await ofPerson(manager, "owner"), "Mia's laptop"),
        await account(await ofPerson(manager, "owner"), "Mia's desktop"),
      ];
      const key = crypto.randomUUID();
      const note = { contactId: at.contact.shortId, content: "Wants a call" };
      for (const caller of [manager, ...programs, manager]) {
        expect(await send(caller, "contact.create", at, { firstName: "Grace" }, key)).toBe("ok");
        expect(await send(caller, "note.create", at, note, key)).toBe("ok");
      }
      expect([await contactsOf(at), await notesOf(at)]).toEqual([1, 1]);
      // The same key for something else is a mistake of the program.
      expect(await send(programs[0]!, "contact.create", at, { firstName: "Heinz" }, key)).toBe("IDEMPOTENCY_CONFLICT");
      expect(await send(programs[0]!, "note.create", at, { ...note, content: "Wants a letter" }, key)).toBe("IDEMPOTENCY_CONFLICT");
      // Somebody else can use the same key, and so can an account with rights of its own.
      const own = await account(await ofPerson(manager, "own"), "Import");
      await share(at, { type: "service_account", serviceAccountId: own.id }, "write");
      for (const caller of [editor, own])
        for (let time = 0; time < 2; time++) expect(await send(caller, "contact.create", at, { firstName: "Grace" }, key)).toBe("ok");
      expect(await contactsOf(at)).toBe(3);
    });

    test("what the browser and a program send at the same moment exists once", async () => {
      const { at, manager } = await staff("Trade fair");
      const program = await account(await ofPerson(manager, "owner"), "Mia's laptop");
      const idempotencyKey = crypto.randomUUID();
      const create = contactsCapabilities.actions["contact.create"];
      const sent = await Promise.all(
        [manager, program, manager, program].map(async (caller) => {
          const target = { type: "contacts.book", id: at.shortId };
          const context = { ...contextOf(await authorityOf(caller)), target, idempotencyKey };
          return create.run(create.input.parse({ firstName: "Grace" }), context);
        }),
      );
      expect(sent.map(({ ok }) => ok)).toEqual([true, true, true, true]);
      expect(await contactsOf(at)).toBe(1);
    });

    test("a receipt from before the update still counts, in the browser and with every program of the person, also after its program is deleted", async () => {
      const { at, manager } = await staff("Alumni");
      const program = await account(await ofPerson(manager, "owner"), "Mia's laptop");
      const other = await account(await ofPerson(manager, "owner"), "Mia's desktop");
      const key = crypto.randomUUID();
      const note = { contactId: at.contact.shortId, content: "Wants a call" };
      expect(await inContacts(program, "contact.create", at, { firstName: "Grace" }, key)).toBe("ok");
      expect(await inContacts(program, "note.create", at, note, key)).toBe("ok");
      // The release before wrote the program into the name of the receipt.
      const today = receiptActor({ type: "user", userId: manager.user.id });
      const changed = await sql`UPDATE contacts.capability_action_results SET actor_key = ${`user:${manager.user.id}:${program.id}`}
        WHERE actor_key = ${today} RETURNING 1`;
      expect(changed).toHaveLength(2);
      const repeat = async (callers: Caller[]) => {
        for (const caller of callers) {
          expect(await inContacts(caller, "contact.create", at, { firstName: "Grace" }, key)).toBe("ok");
          expect(await inContacts(caller, "note.create", at, note, key)).toBe("ok");
        }
        expect([await contactsOf(at), await notesOf(at)]).toEqual([1, 1]);
      };
      await repeat([program, other, manager]);
      expect(await sql`DELETE FROM auth.service_accounts WHERE id = ${program.id}::uuid RETURNING 1`).toHaveLength(1);
      await repeat([other, manager]);
    });

    test.each([
      ["the browser and a program", "direct", "laptop"],
      ["two programs", "laptop", "desktop"],
    ] as const)("a key that %s used before the update gives neither result and creates nothing", async (_, first, second) => {
      const { at, manager } = await staff("Alumni");
      const laptop = await account(await ofPerson(manager, "owner"), "Mia's laptop");
      const desktop = await account(await ofPerson(manager, "owner"), "Mia's desktop");
      const key = crypto.randomUUID();
      const note = { contactId: at.contact.shortId, content: "Wants a call" };
      expect(await inContacts(manager, "contact.create", at, { firstName: "Grace" }, key)).toBe("ok");
      expect(await inContacts(manager, "note.create", at, note, key)).toBe("ok");
      // The release before kept one receipt for each sender.
      const senders = { direct: "direct", laptop: laptop.id, desktop: desktop.id };
      const nameOf = (sender: keyof typeof senders) => `user:${manager.user.id}:${senders[sender]}`;
      await sql`UPDATE contacts.capability_action_results SET actor_key = ${nameOf(first)}
        WHERE actor_key = ${receiptActor({ type: "user", userId: manager.user.id })}`;
      const copied = await sql`
        INSERT INTO contacts.capability_action_results (actor_key, action_id, idempotency_key_hash, request_hash, contact_id, result_label)
        SELECT ${nameOf(second)}, action_id, idempotency_key_hash, request_hash, contact_id, result_label
        FROM contacts.capability_action_results WHERE actor_key = ${nameOf(first)} RETURNING 1`;
      expect(copied).toHaveLength(2);
      for (const caller of [manager, laptop, desktop]) {
        expect(await inContacts(caller, "contact.create", at, { firstName: "Grace" }, key)).toBe("IDEMPOTENCY_CONFLICT");
        expect(await inContacts(caller, "note.create", at, note, key)).toBe("IDEMPOTENCY_CONFLICT");
      }
      expect([await contactsOf(at), await notesOf(at)]).toEqual([1, 1]);
    });
  });

  describe("who wrote a note", () => {
    test("names the program beside the person in the reader's language, also after the program is deleted", async () => {
      const { at, manager, editor } = await staff("Volunteers");
      const program = await account(await ofPerson(manager, "owner"), "Backup script");
      const notes = `/books/${at.shortId}/contacts/${at.contact.shortId}/notes`;
      const names = async (language: string) => {
        const headers = { ...editor.headers, "accept-language": language };
        const list = (await (await api({ headers }, "GET", notes)).json()) as { content: string; authorDisplayName: string }[];
        return list.map(({ content, authorDisplayName }) => `${content}: ${authorDisplayName}`);
      };
      const german = { headers: { ...program.headers, "accept-language": "de" } };
      const written = (await (await api(german, "POST", notes, { content: "Called" })).json()) as { id: string; authorDisplayName: string };
      expect(written.authorDisplayName).toBe("Mia Muster über Backup script");
      const single = async (locale: string) => {
        const read = contactsCapabilities.queries["note.read"];
        const found = await read.run(read.input.parse({ id: written.id }), { ...contextOf(await authorityOf(editor)), locale });
        return found.ok && found.data.data.authorDisplayName;
      };
      const expected = {
        en: ["Called: Mia Muster via Backup script", "Met at the fair: Mia Muster"],
        de: ["Called: Mia Muster über Backup script", "Met at the fair: Mia Muster"],
      };
      expect({ en: await names("en"), de: await names("de") }).toEqual(expected);
      expect([await single("en"), await single("de")]).toEqual(["Mia Muster via Backup script", "Mia Muster über Backup script"]);
      expect(await sql`DELETE FROM auth.service_accounts WHERE id = ${program.id}::uuid RETURNING 1`).toHaveLength(1);
      expect({ en: await names("en"), de: await names("de") }).toEqual(expected);
    });
  });

  describe("deleting a book", () => {
    /** What the database still has of a book: its row, its accounts and the entries of access that it had. */
    const traces = async (at: Book) => {
      const rows = await sql<{ id: string }[]>`SELECT access_id AS id FROM contacts.book_access WHERE book_id = ${at.id}::uuid`;
      expect(rows.length).toBeGreaterThan(0);
      return async () => {
        const [row] = await sql<{ books: number; accounts: number; access: number }[]>`SELECT
          (SELECT count(*)::int FROM contacts.books WHERE id = ${at.id}::uuid) AS books,
          (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_type = 'contacts.book' AND owned_by_id = ${at.shortId}) AS accounts,
          (SELECT count(*)::int FROM auth.access WHERE id IN ${sql(rows.map(({ id }) => id))}) AS access`;
        return { ...row! };
      };
    };
    const nothing = { books: 0, accounts: 0, access: 0 };

    test("ends its service accounts everywhere and removes all access stored for it", async () => {
      const { at, manager } = await staff("Summer party");
      const other = await book(`Winter party ${crypto.randomUUID()}`, { manager });
      const ended = await createBookAccount(manager, at.shortId, "Guest list", "write");
      const works = await createBookAccount(manager, other.shortId, "Guest list", "write");
      const own = await account(await ofPerson(manager, "own"), "Wall screen");
      for (const { id } of [works, own]) await share(at, { type: "service_account", serviceAccountId: id }, "read");
      await share(at, { type: "public" }, "read");
      await share(other, { type: "service_account", serviceAccountId: ended.id }, "read");
      expect(await shown(ended, other)).toBe("read");
      const left = await traces(at);

      expect((await api(manager, "DELETE", `/books/${at.shortId}`)).status).toBe(200);
      expect(await left()).toEqual(nothing);
      for (const place of [at, other]) expect(await shown(ended, place)).toBe(401);
      expect(await shown(works, other)).toBe("write");
      expect((await api(manager, "GET", accountsAt(at.shortId))).status).toBe(404);
    });

    test("with an ID in other letters is no deletion of this book", async () => {
      const manager = await person("Mia Muster");
      const at = await book("Corner shop", { manager, shortId: "kAfe27" });
      const made = await createBookAccount(manager, at.shortId, "Till", "read");
      for (const other of ["KAFE27", "kafe27"]) expect((await api(manager, "DELETE", `/books/${other}`)).status).toBe(404);
      expect(await shown(made, at)).toBe("read");
      const [stored] = await sql<{ owner: string }[]>`SELECT owned_by_id AS owner FROM auth.service_accounts WHERE id = ${made.id}::uuid`;
      expect(stored?.owner).toBe(at.shortId);
    });

    test.each([
      ["before", [404, 200]],
      ["after", [201, 200]],
    ] as const)("at the same moment as a new account, with the deletion %s it, leaves nothing", async (order, expected) => {
      const { at, manager } = await staff("Pop-up");
      const left = await traces(at);
      const add = () => api(manager, "POST", accountsAt(at.shortId), { name: "Till", level: "read", key: { expiresAt: null } });
      const remove = () => api(manager, "DELETE", `/books/${at.shortId}`);
      const answers = await inLockOrder(
        (holder) => holder`SELECT id FROM contacts.books WHERE id = ${at.id}::uuid FOR UPDATE`,
        order === "before" ? [remove, add] : [add, remove],
      );
      const statuses = answers.map(({ status }) => status);
      expect(order === "before" ? statuses.toReversed() : statuses).toEqual([...expected]);
      expect(await left()).toEqual(nothing);
    });

    test("at the same moment as requests with a key of the book refuses these or lets them finish, and leaves nothing", async () => {
      const { at, manager } = await staff("Street party");
      const made = await createBookAccount(manager, at.shortId, "Website form", "write");
      const left = await traces(at);
      const send = () => api(made, "POST", `/books/${at.shortId}/contacts`, { firstName: "Grace" });
      const answers = await Promise.all([send(), send(), api(manager, "DELETE", `/books/${at.shortId}`), send(), send()]);
      for (const [index, { status }] of answers.entries()) expect(index === 2 ? [200] : [200, 401, 403, 404, 409]).toContain(status);
      expect(await left()).toEqual(nothing);
      expect((await send()).status).toBe(401);
    });

    test("at the same moment as a new note answers that the contact is gone, and keeps nothing of the request", async () => {
      const key = crypto.randomUUID();
      for (const write of [
        async (caller: Caller, at: Book) =>
          api(caller, "POST", `/books/${at.shortId}/contacts/${at.contact.shortId}/notes`, { content: "Wants a call" }),
        async (caller: Caller, at: Book) =>
          action(caller, "note.create", at.shortId, { contactId: at.contact.shortId, content: "Wants a call" }, key),
      ]) {
        const { at, manager } = await staff("Garden party");
        const [removed, written] = await inLockOrder(
          (holder) => holder`SELECT id FROM contacts.contacts WHERE id = ${at.contact.id}::uuid FOR UPDATE`,
          [() => api(manager, "DELETE", `/books/${at.shortId}`), () => write(manager, at)],
        );
        expect([removed?.status, written?.status]).toEqual([200, 404]);
        expect(
          await sql`SELECT 1 FROM contacts.capability_action_results WHERE actor_key = ${receiptActor({ type: "user", userId: manager.user.id })}`,
        ).toHaveLength(0);
      }
    });

    test("at the same moment as a contact moves into it answers that the book is gone, and the contact stays where it was", async () => {
      for (const move of [
        async (caller: Caller, from: Book, to: Book) =>
          api(caller, "POST", `/books/${from.shortId}/contacts/${from.contact.shortId}/move`, { targetBookId: to.shortId }),
        async (caller: Caller, from: Book, to: Book) => {
          const { run, input } = contactsCapabilities.actions["contact.move"];
          const [stored] = await sql<{ at: Date }[]>`SELECT updated_at AS at FROM contacts.contacts WHERE id = ${from.contact.id}::uuid`;
          const moved = await run(input.parse({ contactId: from.contact.shortId, expectedUpdatedAt: stored!.at.toISOString() }), {
            ...contextOf(await authorityOf(caller)),
            target: { type: "contacts.book", id: from.shortId },
            refs: { targetBookId: { type: "contacts.book", id: to.shortId } },
          });
          return { status: moved.ok ? 200 : moved.error.status };
        },
      ]) {
        const { at, manager } = await staff("Flea market");
        const from = await book(`Allotment ${crypto.randomUUID()}`, { manager });
        const [removed, moved] = await inLockOrder(
          (holder) => holder`SELECT id FROM contacts.books WHERE id = ${at.id}::uuid FOR UPDATE`,
          [async () => api(manager, "DELETE", `/books/${at.shortId}`), () => move(manager, from, at)],
        );
        expect([removed?.status, moved?.status]).toEqual([200, 404]);
        expect((await api(manager, "GET", `/favorites/${from.shortId}/${from.contact.shortId}`)).status).toBe(200);
      }
    });

    // The deletion waits for the account, the change of the account for the third request, and that one for the deletion.
    // PostgreSQL looks for such a circle once, a second after a request begins to wait. The change of the account has looked
    // before there is one, so the third request finds it, although it does nothing but wait for the book.
    test.each([
      ["shares it", "POST", "/access"],
      ["changes it", "PATCH", ""],
      ["deletes it too", "DELETE", ""],
    ] as const)("beside two changes that block it is answered with try again when the third one %s", async (_, method, path) => {
      const { at, manager, stranger } = await staff("Crossroads");
      const { id } = await createBookAccount(manager, at.shortId, "Till", "read");
      const left = await traces(at);
      const body = {
        "/access": { principal: { type: "user", userId: stranger.user.id }, permission: "read" },
        "": method === "PATCH" ? { name: "Crossroads two" } : undefined,
      }[path];
      const asked: Promise<Response>[] = [];
      const allWait = async (seconds: number) => {
        const deadline = performance.now() + 10_000;
        for (;;) {
          const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND clock_timestamp() - query_start > ${`${seconds}s`}::interval
            AND (${seconds}::float8 = 0 OR wait_event <> 'advisory')`;
          if (row?.count === asked.length) return;
          if (performance.now() > deadline) throw new Error(`${row?.count} of ${asked.length} requests wait for the book`);
          await Bun.sleep(10);
        }
      };
      const holder = await sql.reserve();
      try {
        // The change of the account has asked its first question and stops here, before it holds the account.
        await holder`SELECT pg_advisory_lock(hashtextextended('auth.service_accounts.change:' || lower(${id}), 0))`;
        asked.push(api(manager, "PATCH", `${accountsAt(at.shortId)}/${id}`, { level: "write" }));
        await allWait(0);
        await holder`BEGIN`;
        await holder`SELECT id FROM contacts.books WHERE id = ${at.id}::uuid FOR UPDATE`;
        for (const [verb, to, sent] of [
          ["DELETE", `/books/${at.shortId}`, undefined],
          [method, `/books/${at.shortId}${path}`, body],
        ] as const) {
          asked.push(api(manager, verb, to, sent));
          await allWait(0);
        }
        // It goes on, holds the account and waits for the book behind the other two.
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
      for (const answer of refused) {
        expect(answer.status).toBe(409);
        expect(await answer.json()).toMatchObject({ code: "CONFLICT", retryable: true });
      }
      // Nothing was saved for them, so a second try works.
      expect([200, 403, 404]).toContain((await api(manager, "DELETE", `/books/${at.shortId}`)).status);
      expect(await left()).toEqual(nothing);
    });
  });
});
