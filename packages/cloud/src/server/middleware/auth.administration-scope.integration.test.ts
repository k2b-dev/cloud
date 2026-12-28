import { afterAll, expect, test } from "bun:test";
import { type Context, Hono } from "hono";
import { upgradeWebSocket, websocket } from "hono/bun";
import { streamSSE } from "hono/streaming";
import { generateKeyPair, SignJWT } from "jose";
import notificationRoutes from "../../../../../apps/cloud/services/gateway-ops/src/observability/notifications/api";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createCoreApiRouter } from "../../api/index";
import type { User } from "../../contracts";
import { sql } from "../../runtime/clients";
import { invocationAuthorityFromRequest } from "../../services/identity/invocation-authority";
import { signInvocationToken, verifyInvocationToken } from "../../services/identity/invocation-token";
import { prepareIdentitySigner } from "../../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../services/identity/runtime-config";
import { type AuthContext, auth } from "./auth";
import { requireInvocation } from "./invocation";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("administration_scope");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const unexpectedNotification = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  notifications: {
    sendNewBrowserSignIn: unexpectedNotification,
    sendMagicLink: unexpectedNotification,
    sendIpaLoginHint: unexpectedNotification,
    sendPasswordReset: unexpectedNotification,
  },
});

const BunWebSocket = WebSocket as unknown as new (url: URL, options: Bun.WebSocketOptions) => WebSocket;
/** What a program gets that only signs people in. */
const SIGN_IN = "openid profile email";
type Headers = Record<string, string>;
const from = (headers: Headers): Headers => ({ ...headers, "x-forwarded-for": uniqueCallerAddress() });
const roles = (c: Context<AuthContext>) => ({ user: c.get("user").roles, actor: rolesOfActor(c) });
const rolesOfActor = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  return (actor.kind === "user" ? actor.user : actor.delegatedUser)?.roles;
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("the administrator role of an OAuth program", () => {
  const routes = new Hono().route("/notifications", notificationRoutes).route("/", api);
  const get = (path: string, headers: Headers) => routes.request(path, { headers: from(headers) });

  test("the send log opens with read, not with a sign-in alone or with write", () =>
    withAdminOAuth(async ({ oauthHeaders, readHeaders, writeHeaders, sessionHeaders }) => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO outgoing_mail.messages(id, app_id, profile_key, lane, to_addresses, recipient_count,
        subject, text_body, html_body, headers, attachments, attachment_refs, message_id_header, status, deadline_at, created_at, actor_type, actor_id, actor_name)
        VALUES (${id}::uuid, 'core', 'sender', 'immediate', ARRAY['reader@example.test'], 1, 'Ordinary mail', 'Readable text', NULL, '{}', '[]', '[]',
          ${crypto.randomUUID()}, 'sent', now(), now(), 'system', NULL, NULL)`;
      for (const path of ["/admin/core/outgoing-mail/messages", `/admin/core/outgoing-mail/messages/${id}/content`]) {
        for (const headers of [await oauthHeaders(SIGN_IN), writeHeaders]) {
          const response = await get(path, headers);
          expect(response.status).toBe(403);
          expect(await response.json()).toEqual({ code: "FORBIDDEN", message: "OAuth scope read or admin is required" });
        }
        for (const headers of [readHeaders, await oauthHeaders("openid read write"), sessionHeaders]) {
          expect((await get(path, headers)).status).toBe(200);
        }
      }
      const content = await get(`/admin/core/outgoing-mail/messages/${id}/content`, readHeaders);
      expect(await content.json()).toMatchObject({ purged: false, text: "Readable text" });
    }));

  test("a person who manages a group needs read for the groups of administration", () =>
    withAdminOAuth(
      async ({ userId, oauthHeaders, readHeaders, sessionHeaders }) => {
        const [group] = await sql<{ id: string }[]>`
          INSERT INTO auth.groups (cn, provider, name) VALUES (${`managed-${crypto.randomUUID()}`}, 'local', 'Managed') RETURNING id`;
        await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id) VALUES (${group!.id}, ${userId})`;
        expect((await get("/admin/core/groups", await oauthHeaders(SIGN_IN))).status).toBe(403);
        for (const headers of [readHeaders, sessionHeaders]) {
          const response = await get("/admin/core/groups", headers);
          expect(response.status).toBe(200);
          expect(await response.text()).toContain(group!.id);
        }
      },
      { admin: false },
    ));

  test("a route that names several roles of administration needs read", () =>
    withAdminOAuth(async ({ oauthHeaders, readHeaders, sessionHeaders }) => {
      const app = new Hono<AuthContext>().get("/", auth.requireRole("admin", "group-manager"), (c) => c.text("opened"));
      expect((await app.request("/", { headers: await oauthHeaders(SIGN_IN) })).status).toBe(403);
      for (const headers of [readHeaders, sessionHeaders]) expect((await app.request("/", { headers })).status).toBe(200);
    }));

  test("a list for everybody shows an administrator's program the rows of others only with read", () =>
    withAdminOAuth(async ({ oauthHeaders, readHeaders, sessionHeaders }) => {
      const [other] = await sql<{ id: string }[]>`
        INSERT INTO notifications.messages (type, recipient, subject, content) VALUES ('email', 'other@example.test', 'Row of others', 'Text') RETURNING id`;
      const signIn = await oauthHeaders(SIGN_IN);
      const own = await get("/notifications?per_page=100", signIn);
      expect(own.status).toBe(200);
      expect(await own.text()).not.toContain(other!.id);
      expect((await get(`/notifications/${other!.id}`, signIn)).status).toBe(403);
      for (const headers of [readHeaders, sessionHeaders]) {
        expect(await (await get("/notifications?per_page=100", headers)).text()).toContain(other!.id);
        expect((await get(`/notifications/${other!.id}`, headers)).status).toBe(200);
      }
    }));

  test("/api/me names the administrator role only when the program may use it", () =>
    withAdminOAuth(async ({ userId, oauthHeaders, readHeaders, adminHeaders, sessionHeaders }) => {
      const me = async (headers: Headers) => (await (await get("/me", headers)).json()) as User;
      const signIn = await me(await oauthHeaders(SIGN_IN));
      expect(signIn.id).toBe(userId);
      expect(signIn.roles).toEqual(["user", "local", "local/user"]);
      for (const headers of [readHeaders, adminHeaders, sessionHeaders]) expect((await me(headers)).roles).toContain("admin");
    }));

  test("write keeps the role for changes only, and the request and its actor name the same person", () =>
    withAdminOAuth(async ({ writeHeaders }) => {
      const app = new Hono<AuthContext>().use(auth.requireRole("authenticated")).all("/", (c) => c.json(roles(c)));
      const answer = async (method: string) => (await (await app.request("/", { method, headers: writeHeaders })).json()) as object;
      const person = ["user", "local", "local/user"];
      expect(await answer("GET")).toEqual({ user: person, actor: person });
      expect(await answer("POST")).toEqual({ user: expect.arrayContaining(["admin"]), actor: expect.arrayContaining(["admin"]) });
    }));

  test("an account that acts for an administrator needs read like the person", () =>
    withAdminOAuth(async ({ userId }) => {
      const [account] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES ('Delegate', 'user_delegated', ${userId}::uuid) RETURNING id`;
      const signer = await prepareIdentitySigner("oauth");
      const { issuer } = await getIdentityRuntimeConfig();
      const token = async (scope: string) => ({
        authorization: `Bearer ${await new SignJWT({ token_use: "access", client_id: "cloud-cli", service_account_id: account!.id, scope })
          .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
          .setIssuer(issuer)
          .setAudience("cloud")
          .setSubject(account!.id)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(signer.key)}`,
      });
      const app = new Hono<AuthContext>()
        .get("/administration", auth.requireRole("admin"), (c) => c.text("opened"))
        .get("/everybody", auth.requireRole("authenticated"), (c) => c.json(roles(c)));
      expect((await app.request("/administration", { headers: await token(SIGN_IN) })).status).toBe(403);
      expect((await app.request("/administration", { headers: await token("read") })).status).toBe(200);
      const person = ["user", "local", "local/user"];
      const everybody = async (scope: string) => (await app.request("/everybody", { headers: await token(scope) })).json();
      expect(await everybody(SIGN_IN)).toEqual({ user: person, actor: person });
      expect(await everybody("read")).toEqual({ user: expect.arrayContaining(["admin"]), actor: expect.arrayContaining(["admin"]) });
    }));

  test("a call through another application keeps the limit of the program", () =>
    withAdminOAuth(async ({ oauthHeaders, sessionHeaders }) => {
      const operation = "capability.query:administration-scope";
      const issuer = "https://cloud.example.test";
      const { privateKey, publicKey } = await generateKeyPair("RS256");
      const signer = { kid: crypto.randomUUID(), key: privateKey, signUntil: new Date("2100-01-01") };
      const target = new Hono<AuthContext>()
        .use(
          requireInvocation(() => ({ targetAppId: "target", operation, schemaHash: null }), {
            getApp: async () => ({ id: "target" }),
            verify: (token, expected, options) =>
              verifyInvocationToken(token, expected, { ...options, issuer, key: async () => publicKey }),
          }),
        )
        .get("/", (c) => c.json(roles(c)));
      const caller = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", async (c) => {
        const authority = invocationAuthorityFromRequest(auth.getAuthority(c));
        const call = { targetAppId: "target", callingAppId: "caller", operation, schemaHash: null, authority, signer, issuer };
        return target.request("/", { headers: { authorization: `Bearer ${(await signInvocationToken(call)).token}` } });
      });
      const call = async (headers: Headers) => {
        const response = await caller.request("/", { headers });
        expect(response.status).toBe(200);
        return response.json();
      };
      const person = ["user", "local", "local/user"];
      const administrator = expect.arrayContaining(["admin"]);
      expect(await call(await oauthHeaders(SIGN_IN))).toEqual({ user: person, actor: person });
      for (const headers of [await oauthHeaders("read"), await oauthHeaders("write"), await oauthHeaders("admin"), sessionHeaders]) {
        expect(await call(headers)).toEqual({ user: administrator, actor: administrator });
      }
    }));

  test("a WebSocket and an event stream of administration open with read only", () =>
    withAdminOAuth(async ({ oauthHeaders, readHeaders }) => {
      const app = new Hono<AuthContext>()
        .use(auth.requireRole("admin"))
        .get("/events", (c) => streamSSE(c, (stream) => stream.writeSSE({ data: "opened" })))
        .get(
          "/socket",
          upgradeWebSocket(() => ({ onOpen: (_event, socket) => socket.send("opened") })),
        );
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch, websocket });
      const firstMessage = (headers: Headers) =>
        new Promise<string>((done) => {
          const socket = new BunWebSocket(new URL("/socket", server.url), { headers });
          socket.onmessage = ({ data }) => {
            done(String(data));
            socket.close();
          };
          socket.onclose = () => done("refused");
        });
      try {
        const events = (headers: Headers) => fetch(new URL("/events", server.url), { headers });
        const signIn = await oauthHeaders(SIGN_IN);
        expect((await events(signIn)).status).toBe(403);
        expect(await (await events(readHeaders)).text()).toContain("opened");
        expect(await firstMessage(signIn)).toBe("refused");
        expect(await firstMessage(readHeaders)).toBe("opened");
      } finally {
        await server.stop(true);
      }
    }));
});
