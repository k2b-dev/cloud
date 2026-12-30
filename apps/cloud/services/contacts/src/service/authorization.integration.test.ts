import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { LIVE_LIMITS, type LiveViewer } from "@k2b/cloud/events";
import { accounts, serviceAccounts } from "@k2b/cloud/services";
import { ok, type Result } from "@k2b/stdlib";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { type ContactPermissions, contactBook } from "../permissions";
import { createBookContext } from "../permissions.test-fixture";
import "../../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "../lib/short-id";
import { type BookCaller, contactsService } from ".";
import { contactsLiveChannels } from "./live-channels";
import * as notes from "./notes";

// Only the application itself can end its objects.
if (testInfra.database) await initializeTestPlatform("contacts");

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);
const timestamp = "2026-01-01T00:00:00.000Z";
const marker = `service-authorization-${crypto.randomUUID()}`;
const userIds: string[] = [];
const bookIds: string[] = [];
const accountIds: string[] = [];
const accessIds: string[] = [];
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

const person = async (name: string, admin = false): Promise<BookCaller> => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
    VALUES (${id}::uuid, ${`${marker}-${name}`}, 'local', 'user', ${name}, ${admin})`;
  userIds.push(id);
  const user = await accounts.users.get({ id });
  if (!user) throw new Error("Missing fixture user");
  return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } };
};

const grant = async (bookId: string, caller: BookCaller, permission: "read" | "write" | "admin") => {
  const subject = caller.accessSubject;
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, service_account_id, permission)
    VALUES (${subject.type === "user" ? subject.userId : null}::uuid,
      ${subject.type === "service_account" ? subject.serviceAccountId : null}::uuid, ${permission}::auth.permission_level) RETURNING id`;
  if (!row) throw new Error("Missing fixture grant");
  accessIds.push(row.id);
  await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${row.id}::uuid)`;
};

const account = async (kind: "agent" | "standalone" | "resource_bound", resourceId: string | null = null): Promise<BookCaller> => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${`${marker}-${kind}-${crypto.randomUUID()}`}, ${kind}, ${resourceId ? "contacts" : null},
      ${resourceId ? "contact_book" : null}, ${resourceId}) RETURNING id`;
  if (!row) throw new Error("Missing fixture account");
  accountIds.push(row.id);
  const serviceAccount = await serviceAccounts.get({ id: row.id });
  if (!serviceAccount) throw new Error("Missing fixture account");
  return {
    actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["read"] },
    accessSubject: { type: "service_account", serviceAccountId: row.id },
  };
};

/** Code as a confirmed call of its version arrives: with more scopes than its shares give it. */
const codeCaller = async (): Promise<BookCaller> => {
  const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
  accountIds.push(id);
  const serviceAccount = await serviceAccounts.get({ id });
  if (!serviceAccount) throw new Error("Missing fixture account");
  return {
    actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["read", "write"] },
    accessSubject: { type: "service_account", serviceAccountId: id },
  };
};

const scoped = (caller: BookCaller, scopes: string[]): BookCaller => {
  if (caller.actor.kind !== "service_account") throw new Error("Expected fixture account");
  return { ...caller, actor: { ...caller.actor, scopes } };
};

type Fixture = {
  bookId: string;
  targetBookId: string;
  contactId: string;
  otherContactId: string;
  tagId: string;
  noteId: string;
  granteeUserId: string;
};
type Operation = {
  name: string;
  level: "read" | "write" | "admin";
  run: (caller: BookCaller & { permissions: ContactPermissions }, fixture: Fixture) => Promise<Result<unknown>>;
};
const entry = async (caller: BookCaller, _fixture: Pick<Fixture, "bookId" | "targetBookId">) => ({
  ...caller,
  permissions: createBookContext(caller),
});
const operations: Operation[] = [
  { name: "book.get", level: "read", run: (caller, f) => contactsService.book.get({ ...caller, id: f.bookId }) },
  {
    name: "book.update",
    level: "admin",
    run: (caller, f) => contactsService.book.update({ ...caller, id: f.bookId, data: { description: marker } }),
  },
  { name: "book.remove", level: "admin", run: (caller, f) => contactsService.book.remove({ ...caller, id: f.bookId }) },
  { name: "contact.list", level: "read", run: (caller, f) => contactsService.contact.list({ ...caller, bookId: f.bookId }) },
  {
    name: "contact.findByDisplayName",
    level: "read",
    run: (caller, f) => contactsService.contact.findByDisplayName({ ...caller, bookId: f.bookId, name: "Ada", limit: 10 }),
  },
  { name: "contact.get", level: "read", run: (caller, f) => contactsService.contact.get({ ...caller, bookId: f.bookId, id: f.contactId }) },
  {
    name: "contact.getMany",
    level: "read",
    run: (caller, f) => contactsService.contact.getMany({ ...caller, bookId: f.bookId, ids: [f.contactId] }),
  },
  {
    name: "contact.tree",
    level: "read",
    run: (caller, f) => contactsService.contact.tree({ ...caller, bookId: f.bookId, id: f.contactId }),
  },
  {
    name: "contact.create",
    level: "write",
    run: (caller, f) => contactsService.contact.create({ ...caller, bookId: f.bookId, data: { firstName: marker } }),
  },
  {
    name: "contact.createIdempotent",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.createIdempotent({
        ...caller,
        bookId: f.bookId,
        data: { firstName: marker },
        actorKey: marker,
        actionId: "contacts.contact.create",
        idempotencyKeyHash: crypto.randomUUID(),
        requestHash: marker,
      }),
  },
  {
    name: "contact.update",
    level: "write",
    run: (caller, f) => contactsService.contact.update({ ...caller, bookId: f.bookId, id: f.contactId, data: { firstName: marker } }),
  },
  {
    name: "contact.remove",
    level: "write",
    run: (caller, f) => contactsService.contact.remove({ ...caller, bookId: f.bookId, id: f.contactId }),
  },
  {
    name: "contact.move",
    level: "write",
    run: (caller, f) => contactsService.contact.move({ ...caller, sourceBookId: f.bookId, targetBookId: f.targetBookId, id: f.contactId }),
  },
  { name: "contact.exportPages", level: "admin", run: (caller, f) => contactsService.contact.exportPages({ ...caller, bookId: f.bookId }) },
  {
    name: "contact.bulk.addTags",
    level: "write",
    run: (caller, f) => contactsService.contact.bulk.addTags({ ...caller, bookId: f.bookId, ids: [f.contactId], tagIds: [f.tagId] }),
  },
  {
    name: "contact.bulk.remove",
    level: "write",
    run: (caller, f) => contactsService.contact.bulk.remove({ ...caller, bookId: f.bookId, ids: [f.contactId] }),
  },
  {
    name: "contact.bulk.move",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.bulk.move({ ...caller, sourceBookId: f.bookId, targetBookId: f.targetBookId, ids: [f.contactId] }),
  },
  {
    name: "contact.duplicates.list",
    level: "write",
    run: (caller, f) => contactsService.contact.duplicates.list({ ...caller, bookId: f.bookId }),
  },
  {
    name: "contact.duplicates.merge",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.duplicates.merge({
        ...caller,
        bookId: f.bookId,
        keepId: f.contactId,
        removeId: f.otherContactId,
        keepUpdatedAt: timestamp,
        removeUpdatedAt: timestamp,
      }),
  },
  { name: "tag.list", level: "read", run: (caller, f) => contactsService.tag.list({ ...caller, bookId: f.bookId }) },
  { name: "tag.listPage", level: "read", run: (caller, f) => contactsService.tag.listPage({ ...caller, bookId: f.bookId }) },
  {
    name: "tag.create",
    level: "write",
    run: (caller, f) => contactsService.tag.create({ ...caller, bookId: f.bookId, data: { name: "Created", color: "#123456" } }),
  },
  {
    name: "tag.update",
    level: "write",
    run: (caller, f) => contactsService.tag.update({ ...caller, bookId: f.bookId, id: f.tagId, data: { name: "Updated" } }),
  },
  { name: "tag.remove", level: "write", run: (caller, f) => contactsService.tag.remove({ ...caller, bookId: f.bookId, id: f.tagId }) },
  {
    name: "tag.changeAssignments",
    level: "write",
    run: (caller, f) =>
      contactsService.tag.changeAssignments({
        ...caller,
        bookId: f.bookId,
        contactId: f.contactId,
        addTagIds: [f.tagId],
        removeTagIds: [],
      }),
  },
  {
    name: "contact.notes.list",
    level: "read",
    run: (caller, f) => contactsService.contact.notes.list({ ...caller, bookId: f.bookId, contactId: f.contactId }),
  },
  {
    name: "contact.notes.listPage",
    level: "read",
    run: (caller, f) => contactsService.contact.notes.listPage({ ...caller, bookId: f.bookId, contactId: f.contactId }),
  },
  {
    name: "contact.notes.create",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.notes.create({ ...caller, bookId: f.bookId, contactId: f.contactId, data: { content: "Created" } }),
  },
  {
    name: "contact.notes.createIdempotent",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.notes.createIdempotent({
        ...caller,
        bookId: f.bookId,
        contactId: f.contactId,
        data: { content: "Created" },
        actorKey: marker,
        actionId: "contacts.note.create",
        idempotencyKeyHash: crypto.randomUUID(),
        requestHash: marker,
      }),
  },
  {
    name: "contact.notes.update",
    level: "write",
    run: (caller, f) =>
      contactsService.contact.notes.update({
        ...caller,
        bookId: f.bookId,
        contactId: f.contactId,
        noteId: f.noteId,
        data: { content: "Updated" },
      }),
  },
  {
    name: "contact.notes.remove",
    level: "write",
    run: (caller, f) => contactsService.contact.notes.remove({ ...caller, bookId: f.bookId, contactId: f.contactId, noteId: f.noteId }),
  },
  {
    name: "favorite.has",
    level: "read",
    run: (caller, f) => contactsService.favorite.has({ ...caller, bookId: f.bookId, contactId: f.contactId }),
  },
  {
    name: "favorite.set",
    level: "read",
    run: (caller, f) => contactsService.favorite.set({ ...caller, bookId: f.bookId, contactId: f.contactId, favorite: true }),
  },
  { name: "book.access.list", level: "admin", run: (caller, f) => contactsService.book.access.list({ ...caller, bookId: f.bookId }) },
  {
    name: "book.access.grant",
    level: "admin",
    run: (caller, f) =>
      contactsService.book.access.grant({
        ...caller,
        bookId: f.bookId,
        principal: { type: "user", userId: f.granteeUserId },
        permission: "read",
      }),
  },
  {
    name: "book.access.apiKeys.list",
    level: "admin",
    run: (caller, f) => contactsService.book.access.apiKeys.list({ ...caller, bookId: f.bookId }),
  },
  {
    name: "book.access.apiKeys.create",
    level: "admin",
    run: (caller, f) =>
      contactsService.book.access.apiKeys.create({ ...caller, bookId: f.bookId, data: { name: marker, permission: "read" } }),
  },
  { name: "book.settingsContext", level: "admin", run: (caller, f) => contactsService.book.settingsContext({ ...caller, id: f.bookId }) },
  {
    name: "import.preview",
    level: "admin",
    run: (caller, f) =>
      contactsService.import.preview({ ...caller, bookId: f.bookId, content: "BEGIN:VCARD\nVERSION:3.0\nFN:X\nEND:VCARD" }),
  },
  {
    name: "import.commit",
    level: "admin",
    run: (caller, f) =>
      contactsService.import.commit({
        ...caller,
        bookId: f.bookId,
        candidates: [{ firstName: marker }],
        validateCandidate: () => ok({ firstName: marker }),
      }),
  },
  {
    name: "book.access.apiKeys.revoke",
    level: "admin",
    run: async (caller, f) => {
      const created = await contactsService.book.access.apiKeys.create({
        ...caller,
        bookId: f.bookId,
        data: { name: marker, permission: "read" },
      });
      // Denied callers exercise revoke itself with a valid-looking credential id.
      const credentialId = created.ok ? created.data.credential.id : crypto.randomUUID();
      return contactsService.book.access.apiKeys.revoke({ ...caller, bookId: f.bookId, credentialId });
    },
  },
];
const denialOnly: Operation[] = [
  { name: "tag.get", level: "read", run: (caller, f) => contactsService.tag.get({ ...caller, id: f.tagId, bookId: f.bookId }) },
  {
    name: "contact.notes.get",
    level: "read",
    run: (caller, f) => contactsService.contact.notes.get({ ...caller, id: f.noteId, bookId: f.bookId, contactId: f.contactId }),
  },
  {
    name: "contact.moveContext",
    level: "write",
    run: (caller, f) => contactsService.contact.moveContext({ ...caller, id: f.contactId, bookId: f.bookId, targetBookId: f.targetBookId }),
  },
  {
    name: "contact.locateAddress",
    level: "read",
    run: (caller, f) =>
      contactsService.contact.locateAddress({
        ...caller,
        bookId: f.bookId,
        contactId: f.contactId,
        addressId: f.contactId,
        geocode: async () => {
          throw new Error("Denied geocoder ran");
        },
      }),
  },
  { name: "book.access.members", level: "read", run: (caller, f) => contactsService.book.access.members({ ...caller, bookId: f.bookId }) },
  {
    name: "book.access.update",
    level: "admin",
    run: (caller, f) => contactsService.book.access.update({ ...caller, bookId: f.bookId, accessId: f.tagId, permission: "read" }),
  },
  {
    name: "book.access.remove",
    level: "admin",
    run: (caller, f) => contactsService.book.access.remove({ ...caller, bookId: f.bookId, accessId: f.tagId }),
  },
];
const denied = (result: Result<unknown>, code: "FORBIDDEN" | "NOT_FOUND") => {
  expect(result).toMatchObject({ ok: false, error: { code, message: code === "FORBIDDEN" ? "Access denied" : "Book not found" } });
};

suite("Contacts service authorization (#1234 slice 2)", () => {
  let stranger: BookCaller;
  let cloudAdmin: BookCaller;
  let reader: BookCaller;
  let writer: BookCaller;
  let bookAdmin: BookCaller;
  let sourceWriter: BookCaller;
  let fixture: Fixture;

  const book = async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${id}::uuid, ${newShortId()}, ${marker})`;
    bookIds.push(id);
    await grant(id, reader, "read");
    await grant(id, writer, "write");
    await grant(id, bookAdmin, "admin");
    return id;
  };
  const makeFixture = async (): Promise<Fixture> => {
    const grantee = await person(`grantee-${crypto.randomUUID()}`);
    if (grantee.actor.kind !== "user") throw new Error("Expected grantee user");
    const bookId = await book();
    const targetBookId = await book();
    const contactId = crypto.randomUUID();
    const otherContactId = crypto.randomUUID();
    const tagId = crypto.randomUUID();
    const targetContactId = crypto.randomUUID();
    await sql`INSERT INTO contacts.contacts (id, short_id, book_id, first_name, updated_at) VALUES
      (${contactId}::uuid, ${newShortId()}, ${bookId}::uuid, ${marker}, ${timestamp}::timestamptz),
      (${otherContactId}::uuid, ${newShortId()}, ${bookId}::uuid, ${marker}, ${timestamp}::timestamptz),
      (${targetContactId}::uuid, ${newShortId()}, ${targetBookId}::uuid, ${marker}, ${timestamp}::timestamptz)`;
    await sql`INSERT INTO contacts.contact_emails (contact_id, email, position) VALUES
      (${contactId}::uuid, ${`${marker}@example.test`}, 0),
      (${targetContactId}::uuid, ${`${marker}@example.test`}, 0)`;
    await sql`INSERT INTO contacts.tags (id, short_id, book_id, name, color)
      VALUES (${tagId}::uuid, ${newShortId()}, ${bookId}::uuid, ${marker}, '#123456')`;
    if (writer.actor.kind !== "user") throw new Error("Expected writer user");
    // The domain supplies a fresh created_at for its ten-minute edit window.
    const note = unwrap(
      await notes.create({
        bookId,
        contactId,
        authorUserId: writer.actor.user.id,
        authorDisplayName: writer.actor.user.displayName,
        data: { content: marker },
      }),
    );
    return { bookId, targetBookId, contactId, otherContactId, tagId, noteId: note.id, granteeUserId: grantee.actor.user.id };
  };

  beforeAll(async () => {
    stranger = await person("stranger");
    cloudAdmin = await person("Cloud admin", true);
    reader = await person("reader");
    writer = await person("writer");
    bookAdmin = await person("book admin");
    sourceWriter = await person("source writer");
    fixture = await makeFixture();
    await grant(fixture.bookId, sourceWriter, "write");
  });

  afterAll(async () => {
    await sql`DELETE FROM contacts.capability_action_results WHERE actor_key = ${marker}`;
    if (bookIds.length) {
      const createdAccounts = await sql<{ id: string }[]>`SELECT id FROM auth.service_accounts
        WHERE kind = 'resource_bound' AND app_id = 'contacts' AND resource_type = 'contact_book' AND resource_id IN ${sql(bookIds)}`;
      accountIds.push(...createdAccounts.map((account) => account.id));
      await sql`DELETE FROM events.outbox WHERE app_id = 'contacts' AND ordering_key IN ${sql(bookIds)}`;
      await sql`DELETE FROM contacts.books WHERE id IN ${sql(bookIds)}`;
    }
    if (accessIds.length) await sql`DELETE FROM auth.access WHERE id IN ${sql(accessIds)}`;
    if (accountIds.length) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id IN ${sql(accountIds)}`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN ${sql(accountIds)}`;
    }
    if (userIds.length) await sql`DELETE FROM auth.users WHERE id IN ${sql(userIds)}`;
  });

  test("denials are shared across services and cannot authorize a different requested book", async () => {
    const meter = await meterSql();
    const permissions = createBookContext(stranger);
    try {
      expect(
        await meter.during(async () => {
          for (const operation of [...operations, ...denialOnly])
            denied(await operation.run({ ...stranger, permissions }, fixture), "FORBIDDEN");
        }),
      ).toHaveLength(2);
      expect(
        await meter.during(async () => {
          denied(await contactsService.book.get({ ...stranger, permissions, id: fixture.bookId }), "FORBIDDEN");
        }),
      ).toHaveLength(0);
    } finally {
      await meter.close();
    }
  });

  test("contexts resolve lazily and services reuse their decisions", async () => {
    const meter = await meterSql();
    try {
      for (const resolve of [
        () => createBookContext({ ...reader, bookId: fixture.bookId }),
        () => createBookContext({ ...reader, bookId: fixture.bookId, targetBookId: fixture.targetBookId }),
        () => createBookContext({ ...reader, bookId: fixture.bookId, members: true }),
      ])
        expect(await meter.during(async () => resolve())).toHaveLength(0);
      const permissions = await createBookContext({ ...reader, bookId: fixture.bookId });
      expect(
        await meter.during(async () => {
          expect((await contactsService.book.get({ ...reader, permissions, id: fixture.bookId })).ok).toBeTrue();
        }),
      ).toHaveLength(2);
      expect(
        await meter.during(async () => {
          expect((await contactsService.book.list(reader)).ok).toBeTrue();
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  for (const operation of operations) {
    test(`${operation.name} requires the entry snapshot at the required ${operation.level} level before domain work`, async () => {
      for (const caller of [stranger, cloudAdmin]) {
        denied(await operation.run(await entry(caller, fixture), fixture), "FORBIDDEN");
      }
      if (operation.level !== "read") denied(await operation.run(await entry(reader, fixture), fixture), "FORBIDDEN");
      if (operation.level === "admin") denied(await operation.run(await entry(writer, fixture), fixture), "FORBIDDEN");
      const fresh = await makeFixture();
      const caller = operation.level === "read" ? reader : operation.level === "write" ? writer : bookAdmin;
      expect((await operation.run(await entry(caller, fresh), fresh)).ok).toBeTrue();
    });
  }

  test("the accounts of a book may manage it and end with it", async () => {
    const fresh = await makeFixture();
    const account = await serviceAccounts.createResourceBound({
      name: "Import",
      appId: "contacts",
      resourceType: "contact_book",
      resourceId: fresh.bookId,
    });
    if (!account.ok) throw new Error(account.error.message);
    // Its own account may manage it, because the application names the object.
    const asAdmin = { ...(await entry(bookAdmin, fresh)), bookId: fresh.bookId, permission: "admin" as const };
    const principal = { type: "service_account" as const, serviceAccountId: account.data.id };
    const granted = await contactsService.book.access.grant({ ...asAdmin, principal });
    if (!granted.ok) throw new Error(granted.error.message);
    expect(await contactsService.book.access.update({ ...asAdmin, accessId: granted.data.id })).toMatchObject({ ok: true });
    expect((await contactsService.book.remove({ ...(await entry(bookAdmin, fresh)), id: fresh.bookId })).ok).toBeTrue();
    expect(await serviceAccounts.get({ id: account.data.id })).toBeNull();
  });

  for (const move of [contactsService.contact.move, contactsService.contact.bulk.move]) {
    test("moves require write on both exact books", async () => {
      const fresh = await makeFixture();
      await grant(fresh.bookId, sourceWriter, "write");
      const config = {
        ...sourceWriter,
        sourceBookId: fresh.bookId,
        targetBookId: fresh.targetBookId,
        id: fresh.contactId,
        ids: [fresh.contactId],
      };
      denied(await move({ ...config, ...(await entry(sourceWriter, fresh)) }), "FORBIDDEN");
      await grant(fresh.targetBookId, sourceWriter, "write");
      expect((await move({ ...config, ...(await entry(sourceWriter, fresh)) })).ok).toBeTrue();
    });
  }

  test("authorized nullable reads and export pages preserve their payloads", async () => {
    expect(
      unwrap(
        await contactsService.contact.get({
          permissions: (await entry(reader, fixture)).permissions,
          ...reader,
          bookId: fixture.bookId,
          id: crypto.randomUUID(),
        }),
      ),
    ).toBeNull();
    expect(
      unwrap(
        await contactsService.contact.tree({
          permissions: (await entry(reader, fixture)).permissions,
          ...reader,
          bookId: fixture.bookId,
          id: crypto.randomUUID(),
        }),
      ),
    ).toBeNull();
    const exported = unwrap(
      await contactsService.contact.exportPages({
        permissions: (await entry(bookAdmin, fixture)).permissions,
        ...bookAdmin,
        bookId: fixture.bookId,
      }),
    );
    expect(exported.book.id).toBe(fixture.bookId);
    const pages = exported.pages(new AbortController().signal);
    const ids: string[] = [];
    for await (const page of pages) ids.push(...page.map((contact) => contact.id));
    expect(ids.sort()).toEqual([fixture.contactId, fixture.otherContactId].sort());
  });

  const collectionBooks = async (caller: BookCaller) => {
    const listed = unwrap(await contactsService.book.list({ ...caller, filter: { query: marker } }));
    const page = unwrap(await contactsService.book.listPage({ ...caller, filter: { query: marker } }));
    const ids = unwrap(await contactsService.book.readableIds(caller)).filter((id) => bookIds.includes(id));
    const named = unwrap(await contactsService.book.findReadableByName({ ...caller, name: marker, limit: 100 }));
    const contacts = unwrap(await contactsService.contact.search({ ...caller, filter: { query: marker } }));
    const lookup = unwrap(
      await contactsService.lookup.resolveContactsByEmail({ ...caller, input: { emails: [`${marker}@example.test`], limit: 100 } }),
    );
    return { listed, page, ids, named, contacts, lookup };
  };

  test("collection reads derive user, agent, standalone, resource-bound, and delegated scopes", async () => {
    for (const caller of [stranger, cloudAdmin]) {
      const results = await collectionBooks(caller);
      expect(results.listed.items).toEqual([]);
      expect(results.listed.total).toBe(0);
      expect(results.page.items).toEqual([]);
      expect(results.page.total).toBe(0);
      expect(results.ids).toEqual([]);
      expect(results.named).toEqual([]);
      expect(results.contacts.items).toEqual([]);
      expect(results.contacts.total).toBe(0);
      expect(results.lookup.items).toEqual([]);
    }
    const limited = await person("limited reader");
    await grant(fixture.bookId, limited, "read");
    const agent = await account("agent");
    const standalone = await account("standalone");
    const bound = await account("resource_bound", fixture.bookId);
    for (const caller of [agent, standalone, bound]) {
      await grant(fixture.bookId, caller, "read");
      await grant(fixture.targetBookId, caller, "read");
    }
    const limitedUser = limited.actor.kind === "user" ? limited.actor.user : null;
    if (!limitedUser) throw new Error("Expected fixture user");
    const delegatedAccount = unwrap(
      await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: limitedUser.id }),
    );
    accountIds.push(delegatedAccount.id);
    const delegated: BookCaller = {
      actor: { kind: "service_account", serviceAccount: delegatedAccount, delegatedUser: limitedUser, scopes: ["openid", "read"] },
      accessSubject: { type: "user", userId: limitedUser.id, delegatedByServiceAccountId: delegatedAccount.id },
    };
    for (const caller of [limited, bound, delegated]) {
      const results = await collectionBooks(caller);
      expect(results.listed.items.map((book) => book.id)).toEqual([fixture.bookId]);
      expect(results.listed.total).toBe(1);
      expect(results.page.items.map((book) => book.id)).toEqual([fixture.bookId]);
      expect(results.page.total).toBe(1);
      expect(results.ids).toEqual([fixture.bookId]);
      expect(results.named.map((book) => book.id)).toEqual([fixture.bookId]);
      expect(new Set(results.contacts.items.map((contact) => contact.bookId))).toEqual(new Set([fixture.bookId]));
      expect(results.contacts.total).toBe(2);
      expect(results.lookup.items.map((match) => match.contactId)).toEqual([fixture.contactId]);
    }
    for (const caller of [agent, standalone]) {
      const results = await collectionBooks(caller);
      expect(results.ids.sort()).toEqual([fixture.bookId, fixture.targetBookId].sort());
      expect(results.listed.total).toBe(2);
      expect(results.page.total).toBe(2);
      expect(results.contacts.total).toBe(3);
      expect(new Set(results.lookup.items.map((match) => match.bookId))).toEqual(new Set([fixture.bookId, fixture.targetBookId]));
      const unscoped = scoped(caller, ["openid"]);
      for (const result of [
        await contactsService.book.list(unscoped),
        await contactsService.book.listPage(unscoped),
        await contactsService.book.readableIds(unscoped),
        await contactsService.book.findReadableByName({ ...unscoped, name: marker, limit: 100 }),
        await contactsService.contact.search(unscoped),
        await contactsService.lookup.resolveContactsByEmail({ ...unscoped, input: { emails: [`${marker}@example.test`], limit: 100 } }),
      ])
        denied(result, "FORBIDDEN");
    }
  });
  for (const [name, get, missing] of [
    [
      "tag.get",
      async (caller: BookCaller, id: string) => contactsService.tag.get({ ...(await entry(caller, fixture)), bookId: fixture.bookId, id }),
      "Tag not found",
    ],
    [
      "contact.notes.get",
      async (caller: BookCaller, id: string) =>
        contactsService.contact.notes.get({ ...(await entry(caller, fixture)), bookId: fixture.bookId, contactId: fixture.contactId, id }),
      "Note not found",
    ],
  ] as const) {
    test(`${name} checks the book snapshot before loading its resource`, async () => {
      const id = name === "tag.get" ? fixture.tagId : fixture.noteId;
      expect((await get(reader, id)).ok).toBeTrue();
      const otherReader = await person(`${name} other reader`);
      await grant(fixture.targetBookId, otherReader, "read");
      for (const caller of [otherReader, stranger, cloudAdmin]) denied(await get(caller, id), "FORBIDDEN");
      expect(await get(reader, crypto.randomUUID())).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: missing } });
    });
  }

  test("authorized child reads stay inside the snapshot book and selected contact", async () => {
    const permissions = await createBookContext({ ...reader, bookId: fixture.targetBookId });
    const caller = { ...reader, permissions, bookId: fixture.targetBookId };
    expect(await contactsService.tag.get({ ...caller, id: fixture.tagId })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await contactsService.contact.notes.get({ ...caller, contactId: fixture.contactId, id: fixture.noteId })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    const source = await createBookContext({ ...reader, bookId: fixture.bookId });
    expect(
      await contactsService.contact.notes.get({
        ...reader,
        permissions: source,
        bookId: fixture.bookId,
        contactId: fixture.otherContactId,
        id: fixture.noteId,
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  test("single and bulk contact reads never hydrate contacts outside the snapshot book", async () => {
    const fresh = await makeFixture();
    await sql`INSERT INTO contacts.contact_addresses (contact_id, line1, postal_code, city, country_code)
      VALUES (${fresh.contactId}::uuid, 'Foreign address', '10115', 'Berlin', 'DE')`;
    await sql`INSERT INTO contacts.contact_bank_accounts (contact_id, account_holder_name, iban)
      VALUES (${fresh.contactId}::uuid, 'Foreign account', 'DE89370400440532013000')`;
    const source = { ...reader, permissions: await createBookContext({ ...reader, bookId: fresh.bookId }), bookId: fresh.bookId };
    const control = unwrap(await contactsService.contact.get({ ...source, id: fresh.contactId }));
    expect(control?.addresses).toHaveLength(1);
    expect(control?.bankAccounts).toHaveLength(1);
    const target = {
      ...reader,
      permissions: await createBookContext({ ...reader, bookId: fresh.targetBookId }),
      bookId: fresh.targetBookId,
    };
    await target.permissions.require(contactBook, fresh.targetBookId, "read");
    const meter = await meterSql();
    try {
      const missing = async (caller: typeof source, id: string) => {
        // Only the scoped base SELECT runs; none of the five child loaders run.
        expect(
          await meter.during(async () => {
            expect(await contactsService.contact.get({ ...caller, id })).toEqual(ok(null));
          }),
        ).toHaveLength(1);
        expect(
          await meter.during(async () => {
            expect(await contactsService.contact.getMany({ ...caller, ids: [id] })).toMatchObject({
              ok: false,
              error: { code: "NOT_FOUND" },
            });
          }),
        ).toHaveLength(1);
      };
      await missing(target, fresh.contactId);
      await sql`UPDATE contacts.contacts SET book_id = ${fresh.targetBookId}::uuid WHERE id = ${fresh.contactId}::uuid`;
      await missing(source, fresh.contactId);
      expect(await contactsService.contact.getMany({ ...source, ids: [fresh.otherContactId, fresh.contactId] })).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
    } finally {
      await meter.close();
    }
  });

  for (const mode of ["single", "bulk"] as const) {
    test(`${mode} hydration excludes children moved after the base read`, async () => {
      const fresh = await makeFixture();
      await sql`INSERT INTO contacts.contact_phones (contact_id, phone) VALUES (${fresh.contactId}::uuid, '+4930123456')`;
      await sql`INSERT INTO contacts.contact_websites (contact_id, url) VALUES (${fresh.contactId}::uuid, 'https://example.test')`;
      await sql`INSERT INTO contacts.contact_addresses (contact_id, line1, postal_code, city, country_code)
        VALUES (${fresh.contactId}::uuid, 'Address', '10115', 'Berlin', 'DE')`;
      await sql`INSERT INTO contacts.contact_bank_accounts (contact_id, account_holder_name, iban)
        VALUES (${fresh.contactId}::uuid, 'Account', 'DE89370400440532013000')`;
      const caller = { ...reader, permissions: await createBookContext({ ...reader, bookId: fresh.bookId }), bookId: fresh.bookId };
      const read = async () =>
        mode === "single"
          ? unwrap(await contactsService.contact.get({ ...caller, id: fresh.contactId }))
          : unwrap(await contactsService.contact.getMany({ ...caller, ids: [fresh.contactId] }))[0];
      const control = await read();
      for (const key of ["emails", "phones", "websites", "addresses", "bankAccounts"] as const) expect(control?.[key]).toHaveLength(1);
      const pending = await sql.begin(async (lock) => {
        const [owner] = await lock<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        if (!owner) throw new Error("Missing lock owner");
        await lock`LOCK TABLE contacts.contact_emails, contacts.contact_phones, contacts.contact_websites,
          contacts.contact_addresses, contacts.contact_bank_accounts IN ACCESS EXCLUSIVE MODE`;
        // Settle into a value so a failure cannot become an unhandled rejection while the locks are held.
        const result = read().then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
        const deadline = performance.now() + 5_000;
        while (true) {
          const [state] = await sql<{ blocked: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_locks waiter JOIN pg_locks owner ON owner.relation=waiter.relation
            WHERE owner.pid=${owner.pid} AND owner.granted AND NOT waiter.granted
              AND waiter.mode='AccessShareLock'
          ) AS blocked`;
          if (state?.blocked) break;
          if (performance.now() >= deadline) throw new Error("Contact hydration did not reach the child-table lock");
          await Bun.sleep(5);
        }
        // A blocked child SELECT proves the base SELECT completed; every child table is still locked.
        await sql`UPDATE contacts.contacts SET book_id=${fresh.targetBookId}::uuid WHERE id=${fresh.contactId}::uuid`;
        return { result };
      });
      const outcome = await pending.result;
      if ("error" in outcome) throw outcome.error;
      expect(outcome.value?.id).toBe(fresh.contactId);
      for (const key of ["emails", "phones", "websites", "addresses", "bankAccounts"] as const)
        expect(outcome.value?.[key]).toHaveLength(0);
    });
  }

  test("live admission and mixed viewer batches use one grant statement", async () => {
    const fresh = await makeFixture();
    const agent = await account("agent");
    await grant(fresh.bookId, agent, "read");
    const boundElsewhere = await account("resource_bound", fresh.targetBookId);
    await grant(fresh.bookId, boundElsewhere, "read");
    const candidates = [reader, writer, bookAdmin, stranger, agent, scoped(agent, ["openid"]), boundElsewhere];
    const viewers: LiveViewer[] = Array.from({ length: LIVE_LIMITS.viewersPerCall }, (_, index) => {
      const caller = candidates[index % candidates.length];
      if (!caller) throw new Error("Missing fixture caller");
      return { id: String(index), ...caller, scopes: caller.actor.kind === "service_account" ? caller.actor.scopes : [] };
    });
    const deniedViewer: LiveViewer = { id: "denied", ...stranger, scopes: [] };
    const [book] = await sql<{ short_id: string }[]>`SELECT short_id FROM contacts.books WHERE id = ${fresh.bookId}::uuid`;
    if (!book) throw new Error("Missing fixture book");
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          const keys = await contactsLiveChannels.book.keys({ book: book.short_id });
          expect(keys).toEqual([fresh.bookId]);
          expect(await contactsLiveChannels.book.authorize(fresh.bookId, [deniedViewer])).toEqual(new Set());
        }),
      ).toHaveLength(2);
      for (const batch of [viewers.slice(0, 1), viewers]) {
        expect(
          await meter.during(async () => {
            const allowed = await contactsLiveChannels.book.authorize(fresh.bookId, batch);
            expect(allowed).toEqual(
              new Set(batch.filter((_, index) => [0, 1, 2, 4].includes(index % candidates.length)).map((viewer) => viewer.id)),
            );
          }),
        ).toHaveLength(1);
      }
      expect(
        await meter.during(async () => {
          expect(await contactsLiveChannels.book.authorize(crypto.randomUUID(), [deniedViewer])).toEqual(new Set());
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test.each([
    ["Code", "write"],
    ["Code", "admin"],
    ["The key of a book", "write"],
    ["The key of a book", "admin"],
  ] as const)("%s reads a public book and changes nothing in it, also when everyone has %s", async (who, level) => {
    const fresh = await makeFixture();
    const caller = who === "Code" ? await codeCaller() : scoped(await account("resource_bound", fresh.bookId), ["read", "write"]);
    const helper = scoped(await account("agent"), ["read", "write"]);
    const share = async (bookId: string) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (permission) VALUES (${level}) RETURNING id`;
      if (!row) throw new Error("Missing public grant");
      accessIds.push(row.id);
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${row.id}::uuid)`;
    };
    const live = async (viewer: BookCaller) =>
      (await contactsLiveChannels.book.authorize(fresh.bookId, [{ id: "viewer", ...viewer, scopes: ["read"] }])).size;
    expect(await live(caller)).toBe(0);
    denied(await contactsService.book.get({ ...(await entry(caller, fresh)), id: fresh.bookId }), "FORBIDDEN");
    await share(fresh.bookId);
    await share(fresh.targetBookId);
    expect(await live(caller)).toBe(1);

    for (const operation of [...operations, ...denialOnly])
      if (operation.level !== "read") denied(await operation.run(await entry(caller, fresh), fresh), "FORBIDDEN");
    // A favorite belongs to a person.
    for (const operation of operations.filter(({ name, level }) => level === "read" && !name.startsWith("favorite.")))
      expect((await operation.run(await entry(caller, fresh), fresh)).ok, operation.name).toBeTrue();
    const listed = async (viewer: BookCaller) =>
      unwrap(await contactsService.book.list(viewer)).items.find((book) => book.id === fresh.bookId)?.permission;
    const writable = async (viewer: BookCaller) =>
      unwrap(
        await contactsService.book.listPage({ ...viewer, pagination: { page: 1, perPage: 100 }, filter: { minimumPermission: "write" } }),
      ).items.some((book) => book.id === fresh.bookId);
    expect([await listed(caller), await writable(caller)]).toEqual(["read", false]);
    // For everyone else the public share still gives its own level.
    expect([await listed(helper), await writable(helper)]).toEqual(["write", true]);
    const create = { bookId: fresh.bookId, data: { firstName: marker } };
    expect((await contactsService.contact.create({ ...(await entry(helper, fresh)), ...create })).ok).toBeTrue();

    await grant(fresh.bookId, caller, "write");
    expect([await listed(caller), await writable(caller)]).toEqual(["write", true]);
    expect((await contactsService.contact.create({ ...(await entry(caller, fresh)), ...create })).ok).toBeTrue();
  });

  test("new service reads and writes share identity grants, credential ceilings, and exact bindings", async () => {
    const fresh = await makeFixture();
    const reads = operations.filter((operation) => ["tag.list", "tag.listPage", "contact.notes.listPage"].includes(operation.name));
    const writes = operations.filter((operation) => ["tag.create", "tag.changeAssignments"].includes(operation.name));
    const agent = await account("agent");
    const standalone = await account("standalone");
    const bound = await account("resource_bound", fresh.bookId);
    for (const caller of [agent, standalone, bound]) {
      await grant(fresh.bookId, caller, caller === agent ? "write" : "read");
      await grant(fresh.targetBookId, caller, "read");
    }
    for (const operation of reads) {
      for (const caller of [reader, agent, standalone, bound])
        expect((await operation.run(await entry(caller, fresh), fresh)).ok).toBeTrue();
      denied(await operation.run(await entry(scoped(standalone, ["openid"]), fresh), fresh), "FORBIDDEN");
      denied(
        await operation.run(await entry(bound, { ...fresh, bookId: fresh.targetBookId }), { ...fresh, bookId: fresh.targetBookId }),
        "FORBIDDEN",
      );
    }
    for (const operation of writes) {
      denied(await operation.run(await entry(agent, fresh), fresh), "FORBIDDEN");
      expect((await operation.run(await entry(writer, fresh), fresh)).ok).toBeTrue();
    }
    if (cloudAdmin.actor.kind !== "user") throw new Error("Expected admin user");
    const serviceAccount = unwrap(
      await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: cloudAdmin.actor.user.id }),
    );
    accountIds.push(serviceAccount.id);
    const delegated: BookCaller = {
      actor: { kind: "service_account", serviceAccount, delegatedUser: cloudAdmin.actor.user, scopes: ["openid", "read"] },
      accessSubject: { type: "user", userId: cloudAdmin.actor.user.id, delegatedByServiceAccountId: serviceAccount.id },
    };
    for (const operation of reads) denied(await operation.run(await entry(delegated, fresh), fresh), "FORBIDDEN");
    await grant(fresh.bookId, cloudAdmin, "read");
    for (const operation of reads) expect((await operation.run(await entry(delegated, fresh), fresh)).ok).toBeTrue();
  });

  test("favorite.list and tag.listForBooks intersect requested data with the caller's readable books", async () => {
    const fresh = await makeFixture();
    const limited = await person("favorite reader");
    if (limited.actor.kind !== "user") throw new Error("Expected fixture user");
    await grant(fresh.bookId, limited, "read");
    const [other] = await sql<{ id: string }[]>`SELECT id FROM contacts.contacts WHERE book_id = ${fresh.targetBookId}::uuid`;
    if (!other) throw new Error("Expected target contact");
    await sql`INSERT INTO contacts.contact_favorites (user_id, book_id, contact_id) VALUES
      (${limited.actor.user.id}::uuid, ${fresh.bookId}, ${fresh.contactId}::uuid),
      (${limited.actor.user.id}::uuid, ${fresh.targetBookId}, ${other.id}::uuid)`;
    const otherTagId = crypto.randomUUID();
    await sql`INSERT INTO contacts.tags (id, short_id, book_id, name, color)
      VALUES (${otherTagId}::uuid, ${newShortId()}, ${fresh.targetBookId}::uuid, ${marker}, '#123456')`;
    expect(unwrap(await contactsService.favorite.list(limited)).map((favorite) => favorite.bookId)).toEqual([fresh.bookId]);
    expect(
      unwrap(await contactsService.tag.listForBooks({ ...limited, bookIds: [fresh.bookId, fresh.targetBookId] })).map((tag) => tag.id),
    ).toEqual([fresh.tagId]);
  });

  test("administration collections require a Cloud administrator", async () => {
    if (reader.actor.kind !== "user") throw new Error("Expected reader user");
    const agent = await account("agent");
    const appSession: BookCaller = { ...reader, actor: { ...reader.actor, sessionKind: "app" } };
    for (const caller of [reader, agent, appSession]) {
      denied(await contactsService.book.admin.list({ actor: caller.actor }), "FORBIDDEN");
      denied(await contactsService.book.admin.summary({ actor: caller.actor }), "FORBIDDEN");
    }
    expect((await contactsService.book.admin.list({ actor: cloudAdmin.actor })).ok).toBeTrue();
    expect((await contactsService.book.admin.summary({ actor: cloudAdmin.actor })).ok).toBeTrue();
  });

  test("book.listPage caps displayed permissions and rejects a minimum above the credential ceiling", async () => {
    const agent = await account("agent");
    await grant(fixture.bookId, agent, "write");
    const page = unwrap(await contactsService.book.listPage({ ...agent, filter: { query: marker } }));
    expect(page.items.find((book) => book.id === fixture.bookId)?.permission).toBe("read");
    expect(await contactsService.book.listPage({ ...agent, filter: { minimumPermission: "write" } })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN", message: "The Contacts credential does not grant write access" },
    });
  });
});
