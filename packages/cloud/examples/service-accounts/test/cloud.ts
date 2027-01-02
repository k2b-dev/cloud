// The example app as Cloud runs it: application entry, the account routes that Cloud adds, the routes of the app itself,
// and Core's lookup from a type to its application. The database, the sessions and the API keys are real.
import { afterAll, beforeAll, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { compileCapabilities } from "../../../src/_internal/capabilities";
import { createObjectServiceAccountRoutes, objectServiceAccountsPath } from "../../../src/api/object-service-accounts";
import { createServiceAccountOfferRoutes, findServiceAccountOffer } from "../../../src/api/service-account-offer";
import type { AppRegistryEntry } from "../../../src/contracts/registry";
import * as connectionState from "../../../src/runtime/connections";
import { withRequestSql } from "../../../src/runtime/request-sql";
import { requireAppAccess } from "../../../src/server/middleware/app-access";
import { prepareIdentitySigner } from "../../../src/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../../src/services/identity/runtime-config";
import { createTestSession } from "../../../src/services/session/session.test-fixture";
import { useTestSettings } from "../../../src/services/settings/settings.test-fixture";
import { capabilities, setupBoards } from "../src/boards";
import { APP_ID, app } from "../src/config";

export type Credential = { cookie: string } | { bearer: string } | null;
export const headersOf = (credential: Credential): Record<string, string> => {
  if (!credential) return {};
  if ("bearer" in credential) return { authorization: `Bearer ${credential.bearer}` };
  return { cookie: credential.cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", origin: ORIGIN };
};
export const ORIGIN = "http://cloud.test";

const registered: AppRegistryEntry = { ...app.meta, baseUrl: "http://notice-boards:3000" };
/** What the registry knows of the app. `note` is a type of the app that offers no service accounts. */
const { manifest } = compileCapabilities(APP_ID, {
  ...capabilities,
  types: { ...capabilities.types, note: { title: "Note", description: "A note without accounts." } },
});

/** Mounts the app's own routes as Cloud does. The process answers as this app, which every account of a board depends on. */
export const mountExample = (routes: Hono<AuthContext>) => {
  const root = new Hono<AuthContext>();
  const lookup = createServiceAccountOfferRoutes((type, authority) =>
    findServiceAccountOffer(type, authority, {
      appOf: async (id) => (id === APP_ID ? registered : null),
      capabilityOf: async (id) =>
        id === APP_ID
          ? {
              appId: APP_ID,
              appName: registered.name,
              appIcon: registered.icon,
              appDescription: registered.description,
              endpoint: "",
              manifest,
            }
          : null,
    }),
  );
  root.route("/api/resources", lookup);
  const entry = requireAppAccess(app.meta, async (c) => c.json({ message: "No entry" }, 403));
  for (const prefix of ["/api/notice-boards/*", "/app/notice-boards", "/app/notice-boards/*"]) root.use(prefix, entry);
  const accounts = createObjectServiceAccountRoutes(APP_ID, capabilities);
  if (!accounts) throw new Error("The example declares no service accounts");
  root.route(objectServiceAccountsPath(app.meta), accounts);
  root.route("/", routes);
  /** In the scope of a request, as every application answers. */
  const fetch = async (request: Request): Promise<Response> => withRequestSql(request, async () => root.fetch(request));
  const send = (credential: Credential, method: string, path: string, body?: unknown) =>
    fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          ...headersOf(credential),
          "x-forwarded-for": uniqueCallerAddress(),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { fetch, send };
};

export type Person = { id: string; session: Credential; token: string };
const people: string[] = [];
export const person = async (name: string): Promise<Person> => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, given_name, sn)
    VALUES (${`notice-boards-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${name.split(" ")[0] ?? name}, ${name.split(" ")[1] ?? name})
    RETURNING id`;
  if (!row) throw new Error("The person is missing");
  people.push(row.id);
  const token = await createTestSession(row.id);
  return { id: row.id, token, session: { cookie: `session_token=${token}` } };
};
/** What a program gets when this person signs in to it and allows only these scopes, such as `cld login` with `read write`. */
export const programOf = async ({ id }: Person, scope: string): Promise<{ bearer: string }> => {
  const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${id}::uuid`;
  const signer = await prepareIdentitySigner("oauth");
  const { issuer } = await getIdentityRuntimeConfig();
  const bearer = await new SignJWT({ token_use: "access", client_id: "cloud-cli", id, auth_epoch: Number(row?.auth_epoch), scope })
    .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience("cloud")
    .setSubject(id)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signer.key);
  return { bearer };
};
/** What the dialog "Access" of an app does. The example has none, so a test shares a board this way. */
export const share = async (
  boardId: string,
  to: Pick<Person, "id"> | { serviceAccountId: string },
  permission: "none" | "read" | "write",
) => {
  const [userId, serviceAccountId] = "id" in to ? [to.id, null] : [null, to.serviceAccountId];
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, service_account_id, permission)
    VALUES (${userId}::uuid, ${serviceAccountId}::uuid, ${permission}) RETURNING id`;
  await sql`INSERT INTO notice_boards.board_access (board_id, access_id) VALUES (${boardId}::uuid, ${access?.id ?? null}::uuid)`;
};

export const useExampleApp = () => {
  // One manager sends the requests of every test, and the limit counts them by person.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const { connections } = connectionState;
  const identity = spyOn(connectionState, "connections").mockImplementation(() => ({ ...connections(), appId: APP_ID }));
  beforeAll(setupBoards);
  afterAll(async () => {
    identity.mockRestore();
    await sql`DROP SCHEMA IF EXISTS notice_boards CASCADE`;
    for (const id of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });
};
