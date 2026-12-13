import { withAdminOAuth } from "../../../../scripts/fixtures/admin-oauth";
import { capabilityHttp } from "../../../../scripts/fixtures/capability-http";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../scripts/fixtures/test-short-id";
import "../../../../scripts/fixtures/authorization-preload";
import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { appAccess, sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudRuntime } from "@k2b/cloud/contracts";
import { createLiveEngine, createMemoryLiveTopic } from "@k2b/cloud/events/testing";
import * as cloudPermissions from "@k2b/cloud/server";
import { type AuthContext, auth, userFromActor } from "@k2b/cloud/server";
import { get as getSetting, serviceAccountCredentials } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { contactsCapabilities } from "../capabilities";
import * as contactLive from "../service/live";
import { contactsLiveChannels } from "../service/live-channels";
import "../frontend/_components/ssr-test-plugin";
import api from ".";

const { default: pages } = await import("../frontend");
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);

const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
  .use("*", async (c, next) => {
    c.set("runtime", { apps: [] });
    await next();
  })
  .route("/api/contacts", api)
  .route("/app/contacts", pages);
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
type Subject = { headers: Record<string, string>; ssr: boolean };
type Book = { id: string; shortId: string; contactId: string; suffix: string };
const users: string[] = [];
const books: Book[] = [];
const accounts: string[] = [];
const accessIds: string[] = [];
let server: ReturnType<typeof Bun.serve> | null = null;
let origin = "";

const person = async (name: string, admin = false) => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
    VALUES (${id}::uuid, ${`contacts-permission-${id}`}, 'local', 'user', ${name}, ${admin})`;
  users.push(id);
  return {
    id,
    headers: { cookie: `session_token=${await createTestSession(id)}`, origin, "x-forwarded-for": uniqueCallerAddress() },
    ssr: true,
  };
};

const grant = async (
  bookId: string,
  principal: { userId: string } | { serviceAccountId: string },
  permission: "read" | "write" | "admin" = "read",
) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, service_account_id, permission)
    VALUES (${"userId" in principal ? principal.userId : null}::uuid,
      ${"serviceAccountId" in principal ? principal.serviceAccountId : null}::uuid, ${permission}::auth.permission_level) RETURNING id`;
  if (!row) throw new Error("Missing fixture grant");
  accessIds.push(row.id);
  await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${row.id}::uuid)`;
  return row.id;
};

// Fixtures use SQL and the HTTP API, never internal Contacts service functions.
const book = async (name: string, owner: Awaited<ReturnType<typeof person>>): Promise<Book> => {
  const id = crypto.randomUUID();
  const shortId = testShortId();
  const entry = { id, shortId, contactId: "", suffix: crypto.randomUUID() };
  // A unique name query keeps book.list assertions independent of existing books and pagination.
  await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${id}::uuid, ${shortId}, ${`${name} ${entry.suffix}`})`;
  books.push(entry);
  await grant(id, { userId: owner.id }, "admin");
  const response = await app.request(`/api/contacts/books/${shortId}/contacts`, {
    method: "POST",
    headers: { ...owner.headers, "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Permission fixture", emails: [{ email: `fixture.${entry.suffix}@example.test` }] }),
  });
  expect(response.status).toBe(200);
  entry.contactId = ((await response.json()) as { id: string }).id;
  return entry;
};

const apiToken = async (serviceAccountId: string, scopes: string[]): Promise<Subject> => {
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Book permission reproduction", scopes });
  if (!created.ok) throw new Error(created.error.message);
  return {
    headers: { authorization: `Bearer ${created.data.token}`, origin, "x-forwarded-for": uniqueCallerAddress() },
    // Contacts SSR is a user-role surface; machine credentials are exercised through API, capabilities, and live.
    ssr: false,
  };
};

const account = async (kind: "agent" | "standalone" | "resource_bound", boundBook?: Book) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${`Book permission ${kind} ${crypto.randomUUID()}`}, ${kind}, ${boundBook ? "contacts" : null},
      ${boundBook ? "contact_book" : null}, ${boundBook?.id ?? null}) RETURNING id`;
  accounts.push(row!.id);
  return row!.id;
};

const capabilityContext = async (subject: Subject): Promise<CapabilityExecutionContext> => {
  // Capture the real resolved objects, including credential scopes and resource binding, without JSON round-tripping.
  let captured: CapabilityExecutionContext | undefined;
  const probe = new Hono<AuthContext>().get("/whoami", auth.requireRole("authenticated"), (c) => {
    const actor = c.get("actor");
    captured = {
      authority: auth.getAuthority(c),
      actor,
      accessSubject: c.get("accessSubject"),
      user: userFromActor(actor),
      locale: "en",
      requestId: crypto.randomUUID(),
      origin: "app",
      signal: c.req.raw.signal,
    };
    return c.json({ ok: true });
  });
  expect((await probe.request("/whoami", { headers: subject.headers })).status).toBe(200);
  if (!captured) throw new Error("The platform did not resolve a capability context");
  return captured;
};

/** Subscribe once and close even when the server fails to answer. */
const firstAnswer = async (subject: Subject, target: Book) => {
  const socket = new BunWebSocket(`ws://127.0.0.1:${server?.port}/api/contacts/live`, { headers: subject.headers });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<{ t: string; id?: string; code?: string }>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The Contacts live socket did not answer")), 5_000);
      socket.onopen = () => socket.send(JSON.stringify({ t: "sub", id: "s", channel: "book", scope: { book: target.shortId } }));
      socket.onmessage = (message) => {
        const frame = JSON.parse(String(message.data)) as { t: string; id?: string; code?: string };
        if (frame.t !== "progress") resolve(frame.t === "ready" ? { t: "ready" } : frame);
      };
      socket.onerror = () => reject(new Error("The Contacts live socket failed"));
      socket.onclose = () => reject(new Error("The Contacts live socket closed before answering"));
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
};

const outcome = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

/** Collect every surface before asserting, so an API regression does not hide the capability/live disagreement. */
const observe = async (subject: Subject, target: Book) => {
  const context = await capabilityContext(subject);
  const read = await app.request(`/api/contacts/books/${target.shortId}`, { headers: subject.headers });
  const write = await app.request(`/api/contacts/books/${target.shortId}/contacts`, {
    method: "POST",
    headers: { ...subject.headers, "content-type": "application/json" },
    body: JSON.stringify({ firstName: "HTTP permission probe" }),
  });
  const queries = contactsCapabilities.queries;
  const bookRead = await queries["book.read"].run({ id: target.shortId }, context);
  const contactRead = await queries["contact.read"].run({ id: target.contactId }, context);
  const listed = await queries["book.list"].run({ query: target.suffix, minimumPermission: "read", limit: 100 }, context);
  const suggested = await queries["contact.suggest"].run({ query: target.suffix, limit: 25 }, context);
  const action = contactsCapabilities.actions["contact.create"];
  const created = await action.run(action.input.parse({ firstName: "Capability permission probe" }), {
    ...context,
    target: { type: "contacts.book", id: target.shortId },
    idempotencyKey: crypto.randomUUID(),
  });
  return {
    api: read.status,
    write: write.status,
    capability: {
      book: outcome(bookRead),
      contact: outcome(contactRead),
      write: outcome(created),
      list: listed.ok ? listed.data.data.filter((item) => item.id === target.shortId).map((item) => item.permission) : outcome(listed),
      suggest: suggested.ok ? suggested.data.data.some((item) => item.contactId === target.contactId) : outcome(suggested),
    },
    ssr: subject.ssr ? (await app.request(`/app/contacts/${target.shortId}`, { headers: subject.headers })).status : null,
    live: await firstAnswer(subject, target),
  };
};

const expectAgreement = async (subject: Subject, target: Book, read: boolean, write = false, scoped = true) => {
  expect(await observe(subject, target)).toEqual({
    api: read ? 200 : 403,
    write: write ? 200 : 403,
    capability: {
      book: read ? "ok" : "FORBIDDEN",
      contact: read ? "ok" : "FORBIDDEN",
      write: write ? "ok" : "FORBIDDEN",
      list: scoped ? (read ? [write ? "admin" : "read"] : []) : "FORBIDDEN",
      suggest: scoped ? read : "FORBIDDEN",
    },
    ssr: subject.ssr ? (read ? 200 : 403) : null,
    live: read ? { t: "ready" } : { t: "revoked", id: "s", code: "not_found" },
  });
};

suite("Contacts book grants on every application surface (#1234 option B)", () => {
  useRegisteredTestApp("contacts", appAccess.signedIn());
  let owner: Awaited<ReturnType<typeof person>>;
  let admin: Subject;
  let delegatedAdmin: Subject;
  let reader: Subject;
  let stranger: Subject;
  let adminReader: Subject;
  let agentReader: Subject;
  let agentUnscoped: Subject;
  let agentFull: Subject;
  let agentFullAdmin: Subject;
  let standalone: Subject;
  let bound: Subject;
  let b: Book;
  let c: Book;

  test("issued personal keys cap favorite actions and preserve full-access keys", async () => {
    const target = await book("Personal key control", owner);
    const sessionToken = owner.headers.cookie?.replace("session_token=", "");
    if (!sessionToken) throw new Error("Missing fixture sign-in");
    const keys = await personalApiKeys(owner.id, sessionToken);
    accounts.push(keys.accountId);
    const http = capabilityHttp("contacts", contactsCapabilities);
    const issued = await app.request(`/api/contacts/books/${target.shortId}/api-keys`, {
      method: "POST",
      headers: { ...owner.headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "Write-only resource key", permission: "write" }),
    });
    expect(issued.status).toBe(201);
    const resourceKey = z
      .object({ token: z.string(), credential: z.object({ serviceAccountId: z.string(), scopes: z.array(z.string()) }) })
      .parse(await issued.json());
    accounts.push(resourceKey.credential.serviceAccountId);
    expect(resourceKey.credential.scopes).toEqual(["write"]);
    const query = (headers: Record<string, string>) =>
      http.request("/api/capabilities/v1/queries/contacts/book.read", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ input: { id: target.shortId } }),
      });
    expect((await query({ authorization: `Bearer ${resourceKey.token}` })).status).toBe(200);
    for (const [tier, headers] of [
      ["read", keys.read],
      ["write", keys.write],
      ["full", keys.full],
    ] as const) {
      expect((await app.request(`/api/contacts/books/${target.shortId}`, { headers })).status).toBe(200);
      expect((await query(headers)).status).toBe(200);
      const state = () => sql`SELECT
        (SELECT jsonb_agg(f) FROM contacts.contact_favorites f WHERE user_id = ${owner.id}::uuid) AS favorites,
        (SELECT count(*)::int FROM events.outbox WHERE app_id = 'contacts') AS outbox,
        (SELECT count(*)::int FROM notifications.events) AS notifications,
        (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'contacts.%') AS audits`;
      const before = await state();
      const response = await http.request("/api/capabilities/v1/actions/contacts/favorite.set", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          target: { type: "contacts.book", id: target.shortId },
          input: { contactId: target.contactId, favorite: tier !== "full" },
        }),
      });
      if (tier === "read") {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
        expect(await state()).toEqual(before);
      } else {
        expect({ status: response.status, body: response.ok ? "" : await response.text() }).toEqual({ status: 200, body: "" });
      }
    }
  });

  beforeAll(async () => {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    origin = publicCloudOrigin(await getSetting<string>("app.url"));
    owner = await person("Book owner");
    const administrator = await person("Cloud administrator without a grant", true);
    admin = administrator;
    const readOnlyAdmin = await person("Cloud administrator with a read grant", true);
    adminReader = readOnlyAdmin;
    const readOnlyUser = await person("Book reader");
    reader = readOnlyUser;
    stranger = await person("No grants");
    b = await book("Permission B", owner);
    c = await book("Permission C", owner);
    await grant(b.id, { userId: readOnlyUser.id });
    await grant(b.id, { userId: readOnlyAdmin.id });

    // The same real platform function used by createUserApiToken creates the delegated account;
    // createApiToken lets this fixture explicitly request read+write scopes.
    const delegated = await serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount({ userId: administrator.id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    accounts.push(delegated.data.id);
    delegatedAdmin = await apiToken(delegated.data.id, ["read", "write"]);
    const agent = await account("agent");
    await grant(b.id, { serviceAccountId: agent });
    agentReader = await apiToken(agent, ["read"]);
    // App entry is allowed; no resource read/write scope is granted.
    agentUnscoped = await apiToken(agent, ["openid", "contacts:read"]);
    // The scopes the Accounts dialog names for "Full access".
    const full = await account("agent");
    await grant(b.id, { serviceAccountId: full });
    agentFull = await apiToken(full, ["read", "write", "admin"]);
    const fullAdmin = await account("agent");
    await grant(b.id, { serviceAccountId: fullAdmin }, "admin");
    agentFullAdmin = await apiToken(fullAdmin, ["read", "write", "admin"]);
    const sync = await account("standalone");
    await grant(b.id, { serviceAccountId: sync });
    standalone = await apiToken(sync, ["read"]);
    const key = await account("resource_bound", b);
    await grant(b.id, { serviceAccountId: key });
    await grant(c.id, { serviceAccountId: key });
    bound = await apiToken(key, ["read"]);
  });

  test("resource entry SQL stays bounded across API, SSR and capability reads", async () => {
    const context = await capabilityContext(reader);
    if (!context.user) throw new Error("Missing reader");
    const readerId = context.user.id;
    const meter = await meterSql();
    try {
      for (const [name, budget, run] of [
        [
          "api",
          5,
          async () => {
            expect((await app.request(`/api/contacts/books/${b.shortId}`, { headers: reader.headers })).status).toBe(200);
          },
        ],
        [
          "ssr",
          25,
          async () => {
            expect((await app.request(`/app/contacts/${b.shortId}`, { headers: reader.headers })).status).toBe(200);
          },
        ],
        [
          "book reader",
          4,
          async () => {
            expect((await contactsCapabilities.queries["book.read"].run({ id: b.shortId }, context)).ok).toBeTrue();
          },
        ],
        [
          "contact reader",
          12,
          async () => {
            expect((await contactsCapabilities.queries["contact.read"].run({ id: b.contactId }, context)).ok).toBeTrue();
          },
        ],
      ] as const) {
        const statements = await meter.during(run);
        expect(statements, name).toHaveLength(budget);
      }
      // The shell caches three preference reads after the first page. Compare warm pages.
      expect(
        await meter.during(async () => {
          expect((await app.request(`/app/contacts/${b.shortId}`, { headers: reader.headers })).status).toBe(200);
        }),
      ).toHaveLength(22);
      const additional = await book("Permission SQL fan-out", owner);
      const readGrant = await grant(additional.id, { userId: readerId });
      try {
        expect(
          await meter.during(async () => {
            expect((await app.request(`/app/contacts/${b.shortId}`, { headers: reader.headers })).status).toBe(200);
          }),
        ).toHaveLength(22);
      } finally {
        await sql`DELETE FROM auth.access WHERE id = ${readGrant}::uuid`;
      }
    } finally {
      await meter.close();
    }
  });

  test("book creation requires a write credential before making changes", async () => {
    const delegated = await serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount({ userId: owner.id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    accounts.push(delegated.data.id);
    const state = () => sql`SELECT
      (SELECT count(*)::int FROM contacts.books) AS books,
      (SELECT count(*)::int FROM auth.access) AS grants,
      (SELECT count(*)::int FROM events.outbox WHERE app_id = 'contacts') AS outbox,
      (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'contacts.%') AS audits`;
    for (const id of [await account("standalone"), delegated.data.id]) {
      const token = await apiToken(id, ["openid", "read"]);
      const before = await state();
      const response = await app.request("/api/contacts/books", {
        method: "POST",
        headers: { ...token.headers, "content-type": "application/json" },
        body: JSON.stringify({ name: "Scope creation" }),
      });
      expect(response.status).toBe(403);
      expect(await state()).toEqual(before);
    }
    const token = await apiToken(delegated.data.id, ["openid", "read", "write"]);
    for (const headers of [token.headers, owner.headers]) {
      const response = await app.request("/api/contacts/books", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name: "Scope creation" }),
      });
      expect(response.status).toBe(200);
      const result = z.object({ id: z.string() }).parse(await response.json());
      const [row] = await sql<{ id: string }[]>`SELECT id FROM contacts.books WHERE short_id = ${result.id}`;
      if (!row) throw new Error("Missing created book");
      books.push({ id: row.id, shortId: result.id, contactId: "", suffix: "" });
    }
  });

  test("account and read-authorized mutations reject Read credentials before domain queries", async () => {
    const administrator = await capabilityContext(admin);
    if (!administrator.user) throw new Error("Missing administrator");
    const delegated = await serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount({ userId: administrator.user.id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    const token = await apiToken(delegated.data.id, ["openid", "read"]);
    const meter = await meterSql();
    try {
      for (const [method, path] of [
        ["POST", "/books"],
        ["PUT", "/favorites/Absent/Absent"],
        ["POST", "/books/Absent/contacts/Absent/addresses/Absent/locate"],
        ["POST", "/admin/books/Absent/access"],
        ["PATCH", "/admin/books/Absent/access/Absent"],
        ["DELETE", "/admin/books/Absent/access/Absent"],
      ] as const) {
        const statements = await meter.during(async () => {
          expect((await app.request(`/api/contacts${path}`, { method, headers: token.headers })).status).toBe(403);
        });
        expect(statements.filter((statement) => /\bcontacts\./.test(statement))).toEqual([]);
      }
    } finally {
      await meter.close();
    }
  });

  test("delegated Read credentials retain reads and deny writes without effects", async () => {
    const target = await book("Delegated scope", owner);
    const delegated = await serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount({ userId: owner.id });
    if (!delegated.ok) throw new Error(delegated.error.message);
    accounts.push(delegated.data.id);
    const token = await apiToken(delegated.data.id, ["openid", "read"]);
    const path = `/api/contacts/books/${target.shortId}`;
    expect((await app.request(path, { headers: token.headers })).status).toBe(200);
    for (const scope of ["openid", "contacts:write", "contacts:admin"]) {
      const scoped = await apiToken(delegated.data.id, [scope]);
      for (const url of [path, "/api/contacts/books"]) {
        expect((await app.request(url, { headers: scoped.headers })).status).toBe(403);
      }
    }
    const state = () => sql`SELECT name,
      (SELECT count(*)::int FROM contacts.contacts WHERE book_id = ${target.id}::uuid) AS contacts,
      (SELECT count(*)::int FROM events.outbox WHERE app_id = 'contacts') AS outbox,
      (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed'
        AND (actor_user_id = ${owner.id}::uuid OR actor_uid = ${delegated.data.id})) AS audits
      FROM contacts.books WHERE id = ${target.id}::uuid`;
    for (const [suffix, method, body] of [
      ["/contacts", "POST", { firstName: "Delegated contact" }],
      ["", "PATCH", { name: "Distinct delegated rename" }],
    ] as const) {
      const before = await state();
      const response = await app.request(path + suffix, {
        method,
        headers: { ...token.headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status, method).toBe(403);
      expect(await state()).toEqual(before);
      const control = await app.request(path + suffix, {
        method,
        headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(control.status, method).toBe(200);
      expect(await state()).not.toEqual(before);
      expect((await app.request(path, { headers: token.headers })).status).toBe(200);
    }
  });

  test("the homepage cursor covers an access change during permission resolution", async () => {
    const place = await book("Interleaved snapshot", owner);
    const context = await capabilityContext(reader);
    if (!context.user) throw new Error("Missing reader");
    const grantId = await grant(place.id, { userId: context.user.id });
    const topic = createMemoryLiveTopic();
    const cursors: string[] = [];
    const cursorSpy = spyOn(contactLive, "captureContactLiveCursor").mockImplementation(async () => {
      const cursor = await topic.head();
      cursors.push(cursor);
      return cursor;
    });
    const resolve = cloudPermissions.getEffectivePermissions;
    const permissionSpy = spyOn(cloudPermissions, "getEffectivePermissions").mockImplementation(async (input, db) => {
      const permissions = await resolve(input, db);
      await sql`DELETE FROM auth.access WHERE id = ${grantId}::uuid`;
      topic.publish({ v: 1, k: place.id, a: true });
      return permissions;
    });
    const viewer = { id: `user:${context.user.id}`, actor: context.actor, accessSubject: context.accessSubject, scopes: [] };
    const engine = createLiveEngine({ appId: "contacts", topic: () => topic, channels: contactsLiveChannels });
    const frame = Promise.withResolvers<string>();
    const connection = engine.open(
      {
        send: (data) => frame.resolve(data),
        close: () => frame.reject(new Error("Live connection closed")),
        getBufferedAmount: () => 0,
      },
      viewer,
      async () => viewer,
    );
    const timeout = setTimeout(() => frame.reject(new Error("Missing live resync")), 5_000);
    try {
      const response = await app.request(`/app/contacts?contact=${place.contactId}&contactBook=${place.shortId}`, {
        headers: reader.headers,
      });
      expect(response.status).toBe(200);
      expect(permissionSpy).toHaveBeenCalledTimes(1);
      expect(cursors).toEqual([topic.cursorAt(0)]);
      expect(await response.text()).toContain(topic.cursorAt(0));
      expect(await contactsLiveChannels.all.keys({}, viewer)).not.toContain(place.id);
      connection.message(JSON.stringify({ t: "sub", id: "resumed", channel: "all", scope: {}, after: cursors[0] }));
      expect(await frame.promise).toContain('"t":"resync"');
    } finally {
      clearTimeout(timeout);
      connection.closed();
      engine.stop();
      permissionSpy.mockRestore();
      cursorSpy.mockRestore();
    }
  });

  afterAll(async () => {
    await server?.stop(true);
    if (books.length) {
      const ids = books.map((item) => item.id);
      await sql`DELETE FROM events.outbox WHERE app_id = 'contacts' AND ordering_key IN ${sql(ids)}`;
      // Idempotency records intentionally survive contact deletion, so remove fixture records explicitly.
      await sql`DELETE FROM contacts.capability_action_results WHERE contact_id IN (
        SELECT id FROM contacts.contacts WHERE book_id IN ${sql(ids)}
      )`;
      await sql`DELETE FROM contacts.books WHERE id IN ${sql(ids)}`;
    }
    if (accounts.length) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id IN ${sql(accounts)}`;
      await sql`DELETE FROM auth.access WHERE service_account_id IN ${sql(accounts)}`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN ${sql(accounts)}`;
    }
    if (accessIds.length) await sql`DELETE FROM auth.access WHERE id IN ${sql(accessIds)}`;
    if (users.length) {
      await sql`DELETE FROM auth.access WHERE user_id IN ${sql(users)}`;
      await sql`DELETE FROM auth.users WHERE id IN ${sql(users)}`;
    }
  });

  // Cloud administration belongs at /admin/contacts; it grants nothing inside the Contacts app.
  test.each(["session", "user-delegated key"] as const)("a Cloud admin without a book grant is denied through a %s", async (credential) => {
    await expectAgreement(credential === "session" ? admin : delegatedAdmin, b, false);
  });

  test("a Cloud admin without a book grant cannot open the in-app book settings, access, or API keys", async () => {
    const base = `/api/contacts/books/${b.shortId}`;
    const statuses = {
      admin: {
        settings: (await app.request(`${base}/settings-context`, { headers: admin.headers })).status,
        access: (await app.request(`${base}/access`, { headers: admin.headers })).status,
        updateAccess: (
          await app.request(`${base}/access/${crypto.randomUUID()}`, {
            method: "PATCH",
            headers: { ...admin.headers, "content-type": "application/json" },
            body: JSON.stringify({ permission: "read" }),
          })
        ).status,
        apiKeys: (await app.request(`${base}/api-keys`, { headers: admin.headers })).status,
      },
      owner: {
        settings: (await app.request(`${base}/settings-context`, { headers: owner.headers })).status,
        access: (await app.request(`${base}/access`, { headers: owner.headers })).status,
        apiKeys: (await app.request(`${base}/api-keys`, { headers: owner.headers })).status,
      },
    };
    expect(statuses).toEqual({
      admin: { settings: 403, access: 403, updateAccess: 403, apiKeys: 403 },
      owner: { settings: 200, access: 200, apiKeys: 200 },
    });
  });

  test("user OAuth caps book grants for export, import preview, settings and forwarded lists", () =>
    withAdminOAuth(
      async ({ userId, readHeaders, adminHeaders }) => {
        await grant(b.id, { userId }, "admin");
        const post = (path: string, input: object, headers = readHeaders) => {
          const body = JSON.stringify(input);
          return api.request(`/books/${b.shortId}/${path}`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
            body,
          });
        };
        const exported = await post("contacts/bulk/export.vcf", { contactIds: [b.contactId] });
        expect(exported.status).toBe(200);
        expect(await exported.text()).toContain("BEGIN:VCARD");
        const vcard = { format: "vcard", content: "BEGIN:VCARD\nVERSION:3.0\nFN:Example\nEND:VCARD" };
        expect((await post("import/preview", vcard)).status).toBe(403);
        expect((await api.request(`/books/${b.shortId}/settings-context`, { headers: readHeaders })).status).toBe(403);
        const listed = await capabilityHttp("contacts", contactsCapabilities).request("/api/capabilities/v1/queries/contacts/book.list", {
          method: "POST",
          headers: { ...readHeaders, "content-type": "application/json" },
          body: JSON.stringify({ input: { query: b.suffix, minimumPermission: "read", limit: 100 } }),
        });
        expect(listed.status).toBe(200);
        expect(await listed.json()).toMatchObject({ data: [{ id: b.shortId, permission: "read" }] });
        const preview = await post("import/preview", vcard, adminHeaders);
        expect(preview.status).toBe(200);
        expect(await preview.json()).toMatchObject({ candidates: [expect.anything()] });
      },
      { admin: false },
    ));

  test("a Cloud admin without a grant is denied for tags, notes, favorites, and import but can administer book access", async () => {
    const base = `/api/contacts/books/${b.shortId}`;
    for (const path of [`${base}/tags`, `${base}/contacts/${b.contactId}/notes`, `/api/contacts/favorites/${b.shortId}/${b.contactId}`])
      expect((await app.request(path, { headers: admin.headers })).status).toBe(403);
    const body = JSON.stringify({ format: "vcard", content: "BEGIN:VCARD\nVERSION:3.0\nFN:X\nEND:VCARD" });
    expect(
      (
        await app.request(`${base}/import/preview`, {
          method: "POST",
          headers: {
            ...admin.headers,
            "content-type": "application/json",
            "content-length": String(new TextEncoder().encode(body).length),
          },
          body,
        })
      ).status,
    ).toBe(403);
    const administration = `/api/contacts/admin/books/${b.shortId}/access`;
    expect((await app.request(administration, { headers: admin.headers })).status).toBe(200);
    const grantee = await person("Administration regression grantee");
    const response = await app.request(administration, {
      method: "POST",
      headers: { ...admin.headers, "content-type": "application/json" },
      body: JSON.stringify({ principal: { type: "user", userId: grantee.id }, permission: "read" }),
    });
    expect(response.status).toBe(200);
    // afterAll removes all grants for fixture users, including this HTTP-created one.
  });

  test.each(["reader", "stranger", "admin reader", "owner"] as const)("a %s follows only their book grant", async (kind) => {
    const subject = { reader, stranger, "admin reader": adminReader, owner }[kind];
    await expectAgreement(subject, b, kind !== "stranger", kind === "owner");
  });

  test("a full-access machine key follows the account's grant on each book", async () => {
    await expectAgreement(agentFull, b, true);
    await expectAgreement(agentFull, c, false);
    await expectAgreement(agentFullAdmin, b, true, true);
    await expectAgreement(agentFullAdmin, c, false);
  });

  test.each(["agent read", "agent unscoped", "standalone granted", "standalone ungranted", "bound B", "bound C"] as const)(
    "%s respects grants, scopes, and resource binding",
    async (kind) => {
      const rows = {
        "agent read": { subject: agentReader, target: b, read: true },
        "agent unscoped": { subject: agentUnscoped, target: b, read: false },
        "standalone granted": { subject: standalone, target: b, read: true },
        "standalone ungranted": { subject: standalone, target: c, read: false },
        "bound B": { subject: bound, target: b, read: true },
        "bound C": { subject: bound, target: c, read: false },
      };
      const row = rows[kind];
      await expectAgreement(row.subject, row.target, row.read, false, kind !== "agent unscoped");
    },
  );
});
