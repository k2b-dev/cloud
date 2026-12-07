import { beforeAll, expect, spyOn, test } from "bun:test";
import { session } from "@k2b/cloud/services";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { migrate } from "../migrate";
import routes from "./index";

// Each run asks from its own clients and email: the rate limits live in Valkey across runs.
const run = crypto.randomUUID().slice(0, 4);
let client = 0;
const call = (method: string, path: string, body?: unknown) =>
  routes.request(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `2001:db8:${run}:${(client++).toString(16)}::1`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

suiteFor(
  "database",
  "nats",
  "valkey",
)("account request routes", () => {
  beforeAll(async () => {
    await migrate();
  });

  test("anyone may ask, only a signed-in person has own requests, and only administrators decide", async () => {
    const request = { givenName: "Eve", familyName: "Example", email: `eve-${run}@example.test`, acceptedTerms: true };
    // Requests are off by default and this application does not own the source yet: closed, not hidden behind sign-in.
    const asked = await call("POST", "/requests/public", request);
    expect({ status: asked.status, body: await asked.json() }).toEqual({ status: 404, body: { code: "disabled" } });
    expect((await call("POST", "/requests/public", { ...request, acceptedTerms: false })).status).toBe(400);
    expect((await call("POST", "/requests/confirm", { token: "x".repeat(43) })).status).toBe(404);

    for (const [method, path] of [
      ["GET", "/requests/mine"],
      ["POST", "/requests/mine"],
      ["DELETE", "/requests/mine"],
      ["GET", "/requests"],
      ["POST", `/requests/${crypto.randomUUID()}/approve`],
      ["POST", `/requests/${crypto.randomUUID()}/deny`],
      ["PUT", "/admin/settings/freeipa.account_requests"],
      ["PUT", "/admin/settings/freeipa.self_extend"],
      // the own account: only for a signed-in person, and the administrators' list only for them
      ["GET", "/me"],
      ["PATCH", "/me/contact"],
      ["POST", "/me/ssh-keys"],
      ["POST", "/me/ssh-keys/remove"],
      ["POST", "/me/password"],
      ["POST", "/me/extend"],
      ["GET", "/linux-identities"],
    ] as const)
      expect((await call(method, path, method === "GET" ? undefined : {})).status, `${method} ${path}`).toBe(401);
  });

  test("the Cloud app on a phone never changes the FreeIPA password; that stays on the web, as in Core", async () => {
    const user = buildProjectedUser({ id: crypto.randomUUID(), uid: `ipa-${run}`, provider: "ipa", profile: "user" });
    const data = { userId: user.id, sid: "app", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "app" as const, deviceId: "phone" };
    const signIn = spyOn(session, "authenticateRequest").mockImplementation(async (_c, token) => (token === "app" ? { user, data } : null));
    try {
      const response = await routes.request(
        new Request("http://localhost/me/password", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: "pwa_session=app", "x-forwarded-for": `2001:db8:${run}:ffff::1` },
          body: JSON.stringify({ currentPassword: "current password", newPassword: "a long new password" }),
        }),
      );
      expect({ status: response.status, body: await response.json() }).toEqual({
        status: 403,
        body: { code: "FORBIDDEN", message: "Use Cloud on the web for this." },
      });
    } finally {
      signIn.mockRestore();
    }
  });
});
