import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { createAccess, ok, type PermissionLevel, type Principal, type RequestAuthority } from "@k2b/cloud/server";
import { accounts, type NewServiceAccountOwner, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestBrowserSignIn, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../scripts/fixtures/capability-http";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { objectServiceAccountsHttp } from "../../../../../scripts/fixtures/object-service-accounts-http";
import venueApi from "./api";
import { venueCapabilities } from "./capabilities";
import { app } from "./config";
import { newShortId } from "./lib/short-id";

export type Level = Exclude<PermissionLevel, "none">;
type Headers = Record<string, string>;

const http = capabilityHttp("venue", venueCapabilities);
/** Mounted as in the running application, whose outer router answers what the routes throw. */
const router = new Hono().route("/", objectServiceAccountsHttp(app.meta, venueCapabilities)).route("/api/venue", venueApi);

/** A request to the routes of Venue. */
export const api = async (headers: Headers, method: string, path: string, body?: unknown): Promise<Response> =>
  router.request(`/api/venue${path}`, {
    method,
    headers: {
      ...headers,
      "x-forwarded-for": uniqueCallerAddress(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const capability = (headers: Headers, kind: "queries" | "actions", id: string, input: unknown, venueId?: string) =>
  http.request(`/api/capabilities/v1/${kind}/venue/${id}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", ...(kind === "actions" ? { "idempotency-key": crypto.randomUUID() } : {}) },
    body: JSON.stringify({ ...(venueId ? { target: { type: "venue.venue", id: venueId } } : {}), input }),
  });

/** The address of the service accounts of a venue, as the section and `cld service-accounts` call it. */
export const accountsAt = (shortId: string) => `/_cloud/service-accounts/venue/${shortId}`;
/** Creates a service account of the venue with an API key, as the section "Service accounts" does. */
export const createVenueAccount = async (manager: Headers, shortId: string, name: string, level: Level): Promise<Account> => {
  const response = await api(manager, "POST", accountsAt(shortId), { name, level, key: { expiresAt: null } });
  if (response.status !== 201) throw new Error(`The service account was not created: ${await response.text()}`);
  const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
  return { id: account.id, headers: { authorization: `Bearer ${key.token}` } };
};

export const person = async (name: string, admin = false) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`venue-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("The person is missing");
  const session = await createTestSession(user.id);
  return { user, session, headers: { cookie: `session_token=${session}` } };
};
export type Person = Awaited<ReturnType<typeof person>>;

export const venue = async (name: string, values: { public?: boolean; manager?: Person; id?: string; shortId?: string } = {}) => {
  const { id = crypto.randomUUID(), shortId = newShortId() } = values;
  await sql`INSERT INTO venue.venues (id, short_id, slug, name, public_enabled, open_mode, signup_mode)
    VALUES (${id}::uuid, ${shortId}, ${`venue-${crypto.randomUUID()}`}, ${name}, ${values.public ?? false}, 'regular', 'both')`;
  const made = { id, shortId, name };
  if (values.manager) await share(made, { type: "user", userId: values.manager.user.id }, "admin");
  return made;
};
export type TestVenue = Awaited<ReturnType<typeof venue>>;

/** Links an entry as the dialog "Access" does. An account of a person with rights of its own is added by them, and rests on their entry. */
export const share = async (at: TestVenue, principal: Principal, permission: PermissionLevel) => {
  const added = principal.type === "service_account" ? await serviceAccounts.get({ id: principal.serviceAccountId }) : null;
  const created = await createAccess({
    principal,
    permission,
    object: { type: "venue.venue", id: at.shortId },
    resourceAccess: { own: sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${at.id}::uuid`, inherited: null },
    requestedBy: added?.owner?.kind === "person" ? { type: "user", userId: added.owner.userId } : null,
  });
  if (!created.ok) throw new Error(created.error.message);
  await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${at.id}::uuid, ${created.data.id}::uuid)`;
  return created.data.id;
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
      return {
        authority: { actor, accessSubject, credentialKind: "invocation", scopes: actor.scopes },
        actor,
        accessSubject,
        user: null,
        locale: "en",
        requestId: crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
        origin: "app",
        signal: new AbortController().signal,
      };
    },
  };
};
