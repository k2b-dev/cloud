import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Context } from "hono";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createPwaRoutes } from "../../api/pwa";
import { createPwaPhoneRoutes } from "../../api/pwa-phone";
import { PWA_API_PATH, PWA_AUTH_PATH } from "../../contracts/pwa";
import { sql } from "../../runtime/clients";
import { type AuthContext, auth } from "../../server";
import { requestCaller } from "../../server/caller";
import { SIGN_IN_OF_A_PERSON } from "../../server/in-person";
import type { RequestAuthority } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { delegateSessionToAccount } from "../../services/identity";
import { serviceAccounts } from "../../services/service-accounts";
import { createTestSession } from "../../services/session/session.test-fixture";
import { useTestSettings } from "../../services/settings/settings.test-fixture";
import { prepareAgents } from "./agents.test-fixture";
import { chatAccess } from "./chat-access";
import { addChat, passedOn } from "./chat-access.test-fixture";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("chat_sign_in");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database.drop();
  }, 60_000);
}
await import("../../../../../scripts/fixtures/authorization-preload");

type DeviceView = { kind: string; request?: string };
type DeviceDecision = { request: string; decision: "approve" };
// Loaded through computed specifiers, so that the OAuth application does not become a part of this package's typecheck.
const oauth = "../../../../../apps/cloud/services/oauth/src";
const loadOAuth = async () => {
  const [routes, view, action] = await Promise.all([
    import(`${oauth}/oauth`) as Promise<{ default: Hono }>,
    import(`${oauth}/frontend/device-view`) as Promise<{ resolveDeviceView: (c: Context<AuthContext>) => Promise<DeviceView> }>,
    import(`${oauth}/frontend/device-action`) as Promise<{
      completeDeviceDecision: (c: Context<AuthContext>, input: DeviceDecision) => Promise<Response>;
    }>,
  ]);
  return { routes: routes.default, ...view, ...action };
};

const ORIGIN = "https://cloud.example.test";
const CLI = ["cloud", "cloud-cli"];
const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]!)
    .join("; ");

/** A chat of the personal agent, and the own private chat at a shared agent, each asked with a request as it really arrives. */
suiteFor(
  "database",
  "valkey",
  "nats",
)("a chat and the real sign-ins", () => {
  useTestSettings({ "app.url": ORIGIN });
  const agents = prepareAgents();
  let person: string;
  let sessionToken: string;
  let personal: string;
  let privateChat: string;
  let team: string;

  const seen: RequestAuthority[] = [];
  const cloud = new Hono<AuthContext>()
    .route(PWA_API_PATH, createPwaRoutes({ shellAvailable: () => true }))
    .route(PWA_AUTH_PATH, createPwaPhoneRoutes({ shellAvailable: () => true, notify: async () => {} }))
    .get("*", auth.requireRole("authenticated", { oauthAudience: CLI }), (c) => {
      seen.push(auth.getAuthority(c));
      return c.body(null, 204);
    });
  /** The authority that the ordinary sign-in check of an application puts on a request with these headers. */
  const signedIn = async (headers: Record<string, string>, path = "/api/example") => {
    const response = await cloud.request(path, { headers: { "x-forwarded-for": uniqueCallerAddress(), ...headers } });
    expect(response.status).toBe(204);
    const authority = seen.pop();
    if (!authority) throw new Error("The request has no sign-in");
    return authority;
  };
  const levels = async (authority: RequestAuthority) => ({
    personal: await chatAccess(authority, personal),
    private: await chatAccess(authority, privateChat),
    team: await chatAccess(authority, team),
  });
  const full = { level: "manage", reason: null } as const;
  const themselves = { personal: full, private: full, team: { level: "use", reason: null } } as const;
  const forThem = { ...themselves, private: { level: "read", reason: "only_in_person" } } as const;

  beforeAll(async () => {
    person = await agents.addPerson();
    sessionToken = await createTestSession(person);
    const grants = [{ principal: { type: "user", userId: person }, level: "read" }] as const;
    personal = await addChat({ agentId: (await agents.addPersonal(person, { isDefault: true })).id });
    privateChat = await addChat({ agentId: (await agents.addPrivateChats({ grants: [...grants] })).id, privateTo: person });
    team = await addChat({ agentId: (await agents.addTeam({ grants: [...grants] })).id });
  }, 60_000);

  const inTheBrowser = async () => [await signedIn({ cookie: `session_token=${sessionToken}` })];

  const onThePhone = async () => {
    const send = async (path: string, cookie: string, body?: unknown) => {
      const response = await cloud.request(path, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "x-forwarded-for": uniqueCallerAddress(),
          "content-type": "application/json",
          ...(cookie ? { cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect(response.status).toBeLessThan(300);
      return response;
    };
    const browser = `session_token=${sessionToken}`;
    const pairing = (await (await send(`${PWA_API_PATH}/pairings`, browser)).json()) as { id: string; secret: string };
    const claimed = await send(`${PWA_AUTH_PATH}/pairings/claim`, "", { secret: pairing.secret, platform: "ios" });
    const { code } = (await claimed.clone().json()) as { code: string };
    await send(`${PWA_API_PATH}/pairings/${pairing.id}/confirm`, browser, { code });
    const phone = cookies(await send(`${PWA_AUTH_PATH}/pairings/complete`, cookies(claimed)));

    return [await signedIn({ cookie: phone, "sec-fetch-mode": "navigate" }, "/pwa/example")];
  };

  const withCld = async () => {
    const { routes, resolveDeviceView, completeDeviceDecision } = await loadOAuth();
    const form = (values: Record<string, string>) => ({
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
      body: new URLSearchParams(values),
    });
    const started = (await (
      await routes.request("/oauth/device_authorization", form({ client_id: "cloud-cli", scope: "openid offline_access read write" }))
    ).json()) as { device_code: string; user_code: string };
    const browser = { cookie: `session_token=${sessionToken}`, "x-forwarded-for": uniqueCallerAddress() };
    const page = new Hono<AuthContext>()
      .use(auth.requireRole("authenticated"), auth.requireUser())
      .get("/oauth/device", async (c) => c.json(await resolveDeviceView(c)))
      .post("/oauth/device", async (c) => completeDeviceDecision(c, (await c.req.json()) as DeviceDecision));
    const shown = (await (
      await page.request(`/oauth/device?user_code=${encodeURIComponent(started.user_code)}`, { headers: browser })
    ).json()) as DeviceView;
    expect(shown.kind).toBe("confirm");
    await page.request("/oauth/device", {
      method: "POST",
      headers: { ...browser, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ request: shown.request, decision: "approve" }),
    });
    const issued = await routes.request(
      "/oauth/token",
      form({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: started.device_code,
        client_id: "cloud-cli",
      }),
    );
    expect(issued.status).toBe(200);
    const { access_token } = (await issued.json()) as { access_token: string };

    return [await signedIn({ authorization: `Bearer ${access_token}` })];
  };

  const withApiKeys = async () => {
    const keys = await personalApiKeys(person, sessionToken);
    // Also the key that may only read: the limits of a key are checked beside this rule.
    return [await signedIn(keys.full), await signedIn(keys.read), await signedIn(keys.write)];
  };

  const signIns: Record<
    string,
    { title: string; signIn: () => Promise<RequestAuthority[]>; expected: typeof themselves | typeof forThem }
  > = {
    session: { title: "a browser session is the person", signIn: inTheBrowser, expected: themselves },
    mobile: { title: "the mobile app on a paired phone is the person", signIn: onThePhone, expected: themselves },
    oauth: {
      title: "`cld` signs in through OAuth and is a program: it keeps the chats of the personal agent and only reads in a private one",
      signIn: withCld,
      expected: forThem,
    },
    api_key: { title: "the API keys of a person are programs", signIn: withApiKeys, expected: forThem },
  };
  test("every sign-in that Cloud knows is tried here", () => {
    expect(Object.keys(signIns).sort()).toEqual(Object.keys(SIGN_IN_OF_A_PERSON).sort());
  });
  for (const [kind, { title, signIn, expected }] of Object.entries(signIns))
    test(title, async () => {
      for (const authority of await signIn()) {
        expect<unknown>(requestCaller(authority).credential?.kind).toBe(kind);
        expect(await levels(authority)).toEqual(expected);
        // Once an application passes the call on, nobody is there themselves.
        expect(await levels(await passedOn(authority))).toEqual(forThem);
        if (authority.credentialKind !== "session") continue;
        // An account that acts for them under this very session is not the person, here and in another application.
        const account = await serviceAccounts.createUserDelegated({ name: `Example ${kind}`, delegatedUserId: person });
        if (!account.ok) throw new Error(account.error.message);
        const beside = delegateSessionToAccount(authority, account.data);
        expect(await levels(beside)).toEqual(forThem);
        expect(await levels(await passedOn(beside))).toEqual(forThem);
      }
    });

  test("the session of somebody else gets nothing", async () => {
    const stranger = await agents.addPerson();
    const authority = await signedIn({ cookie: `session_token=${await createTestSession(stranger)}` });
    const none = { level: "none", reason: null } as const;
    expect(await levels(authority)).toEqual({ personal: none, private: none, team: none });
    await sql`DELETE FROM auth.session_families WHERE user_id = ${stranger}::uuid`;
  });
});
