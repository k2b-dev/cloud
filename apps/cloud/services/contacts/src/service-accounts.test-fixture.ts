import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  createAccess,
  ok,
  type PermissionLevel,
  type Principal,
  type RequestAuthority,
  requestCaller,
} from "@k2b/cloud/server";
import { accounts, type NewServiceAccountOwner, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestBrowserSignIn, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../scripts/fixtures/capability-http";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../scripts/fixtures/object-service-accounts-http";
import contactsApi from "./api";
import { contactsCapabilities } from "./capabilities";
import { app } from "./config";
import { newShortId } from "./lib/short-id";

export type Level = Exclude<PermissionLevel, "none">;
export type Headers = Record<string, string>;
export type Caller = { headers: Headers };

const http = capabilityHttp("contacts", contactsCapabilities);
/** Mounted as in the running application, whose outer router answers what the routes throw. */
export const router = new Hono<AuthContext>()
  .route("/", objectServiceAccountsHttp(app.meta, contactsCapabilities))
  .route("/api/contacts", contactsApi);

/** A request to the routes of Contacts. */
export const api = async ({ headers }: Caller, method: string, path: string, body?: unknown): Promise<Response> =>
  router.request(`/api/contacts${path}`, {
    method,
    headers: {
      ...headers,
      "x-forwarded-for": uniqueCallerAddress(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
/** Runs an action of an address book, by default with a new key for repeated requests. */
export const action = ({ headers }: Caller, id: string, bookId: string, input: unknown, key: string = crypto.randomUUID()) =>
  http.request(`/api/capabilities/v1/actions/contacts/${id}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ target: { type: "contacts.book", id: bookId }, input }),
  });

/** What Cloud makes of a sign-in: the authority that live channels and capabilities get. */
export const authorityOf = async ({ headers }: Caller): Promise<RequestAuthority> => {
  let authority: RequestAuthority | undefined;
  const probe = new Hono<AuthContext>().get("/", auth.requireRole("authenticated"), (c) => {
    authority = auth.getAuthority(c);
    return c.text("ok");
  });
  const response = await probe.request("/", { headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() } });
  if (!authority) throw new Error(`The sign-in was refused: ${response.status}`);
  return authority;
};

/** The address of the service accounts of an address book, as the section and `cld service-accounts` call it. */
export const accountsAt = (shortId: string) => `/_cloud/service-accounts/book/${shortId}`;
/** Creates a service account of the address book with an API key, as the section "Service accounts" does. */
export const createBookAccount = async (manager: Caller, shortId: string, name: string, level: Level): Promise<Account> => {
  const response = await api(manager, "POST", accountsAt(shortId), { name, level, key: { expiresAt: null } });
  if (response.status !== 201) throw new Error(`The service account was not created: ${await response.text()}`);
  const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
  return { id: account.id, headers: { authorization: `Bearer ${key.token}` } };
};

export const person = async (name: string, admin = false) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`contacts-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("The person is missing");
  return { user, headers: { cookie: `session_token=${await createTestSession(user.id)}` } };
};
export type Person = Awaited<ReturnType<typeof person>>;

/** An address book with one contact, which has a note and is a favorite of its manager. */
export const book = async (name: string, values: { manager?: Person; id?: string; shortId?: string } = {}) => {
  const { id = crypto.randomUUID(), shortId = newShortId() } = values;
  const contact = { id: crypto.randomUUID(), shortId: newShortId() };
  await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${id}::uuid, ${shortId}, ${name})`;
  await sql`INSERT INTO contacts.contacts (id, short_id, book_id, first_name, last_name)
    VALUES (${contact.id}::uuid, ${contact.shortId}, ${id}::uuid, 'Ada', ${name})`;
  const made = { id, shortId, name, contact };
  if (values.manager) {
    const { user } = values.manager;
    await share(made, { type: "user", userId: user.id }, "admin");
    await sql`INSERT INTO contacts.contact_notes (short_id, contact_id, author_user_id, author_display_name, content)
      VALUES (${newShortId()}, ${contact.id}::uuid, ${user.id}::uuid, ${user.displayName}, 'Met at the fair')`;
    await sql`INSERT INTO contacts.contact_favorites (user_id, book_id, contact_id)
      VALUES (${user.id}::uuid, ${id}, ${contact.id}::uuid)`;
  }
  return made;
};
export type Book = Awaited<ReturnType<typeof book>>;

/** Links an entry as the dialog "Access" does. An account of a person with rights of its own is added by them, and rests on their entry. */
export const share = async (at: Pick<Book, "id" | "shortId">, principal: Principal, permission: PermissionLevel) => {
  const added = principal.type === "service_account" ? await serviceAccounts.get({ id: principal.serviceAccountId }) : null;
  const created = await createAccess({
    principal,
    permission,
    object: { type: "contacts.book", id: at.shortId },
    resourceAccess: { own: sql`SELECT access_id FROM contacts.book_access WHERE book_id = ${at.id}::uuid`, inherited: null },
    requestedBy: added?.owner?.kind === "person" ? { type: "user", userId: added.owner.userId } : null,
  });
  if (!created.ok) throw new Error(created.error.message);
  await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${at.id}::uuid, ${created.data.id}::uuid)`;
  return created.data.id;
};
/** Writes an entry as it stands in the database, past everything that would refuse to give it. */
export const store = async (at: Pick<Book, "id">, { id }: { id: string }, level: Level) => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, ${level}) RETURNING id`;
  await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${at.id}::uuid, ${access!.id}::uuid)`;
};

/** An account with an API key. */
export const account = async (owner: NewServiceAccountOwner, name: string) => {
  const created = await serviceAccountCredentials.createServiceAccountWithKey({ owner, name });
  if (!created.ok) throw new Error(created.error.message);
  return { id: created.data.credential.serviceAccountId, headers: { authorization: `Bearer ${created.data.token}` } };
};
export type Account = Awaited<ReturnType<typeof account>>;

export const ofPerson = async ({ user }: Person, access: "own" | "owner"): Promise<NewServiceAccountOwner> => ({
  type: "person",
  user,
  access,
  browserSignIn: await createTestBrowserSignIn(user.id),
});
export const ofOrganization = (actor: User): NewServiceAccountOwner => ({ type: "organization", actor });
export const ofObject = (actor: User, appId: string, resourceType: string, resourceId: string): NewServiceAccountOwner => ({
  type: "resource",
  appId,
  resourceType,
  resourceId,
  actor,
  accessSubject: { type: "user", userId: actor.id },
  authorize: async () => ok(),
});

/** What an action or a query of Contacts gets from Cloud for this sign-in. */
export const contextOf = (authority: RequestAuthority): CapabilityExecutionContext => ({
  authority,
  actor: authority.actor,
  accessSubject: authority.accessSubject,
  user: requestCaller(authority).person,
  locale: "en",
  requestId: crypto.randomUUID(),
  idempotencyKey: crypto.randomUUID(),
  origin: "app",
  signal: new AbortController().signal,
});

/** Code has no key. It calls capabilities only, with the facts that its mandate brings along. */
export const codeContext = async (owner: string): Promise<{ id: string; context: () => CapabilityExecutionContext }> => {
  const { id } = await insertCodeAccount(owner);
  const serviceAccount = await serviceAccounts.get({ id });
  if (!serviceAccount) throw new Error("The account of the Code is missing");
  return {
    id,
    context: () => {
      const actor: RequestAuthority["actor"] = {
        kind: "service_account",
        serviceAccount,
        delegatedUser: null,
        scopes: ["read", "write", "admin"],
        credentialId: null,
      };
      const accessSubject = { type: "service_account" as const, serviceAccountId: id };
      return contextOf({ actor, accessSubject, credentialKind: "invocation", scopes: actor.scopes });
    },
  };
};
