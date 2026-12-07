import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { sessionOriginGuard } from "@k2b/cloud/server/middleware/session-origin";
import * as services from "@k2b/cloud/services";
import { Hono } from "hono";
import { prepareNoTransformRouterTest } from "../../../../../../../scripts/fixtures/no-transform";

// The takeover page as Core registers it: the admin guard decides before the page looks up an account or issues a
// ticket, and Cloud's origin guard refuses a cookie-carrying POST from another site before either.
prepareNoTransformRouterTest();
const { createPagesRouter } = await import("../../../create");
const origin = "https://cloud.example.test";
const pages = new Hono<AuthContext>()
  .use(
    "*",
    sessionOriginGuard([], async () => origin),
  )
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/", createPagesRouter());

const person = (id: string, uid: string, roles: User["roles"]): User => ({
  id,
  uid,
  roles,
  provider: "local",
  profile: "user",
  givenname: uid,
  sn: "",
  displayName: uid,
  mail: `${uid}@example.test`,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const existing = "11111111-1111-4111-8111-111111111111";
const missing = "99999999-9999-4999-8999-999999999999";
const member = person("22222222-2222-4222-8222-222222222222", "member", ["user"]);
const admin = person("33333333-3333-4333-8333-333333333333", "admin", ["user", "admin"]);

let signedIn: User | null = null;
const spies: Array<{ mockRestore(): void }> = [];
let lookup: ReturnType<typeof spyOn<typeof services.accounts.users, "get">>;
let issue: ReturnType<typeof spyOn<typeof services.accountSourceTickets, "issueForAdministrator">>;
beforeEach(() => {
  signedIn = null;
  lookup = spyOn(services.accounts.users, "get").mockResolvedValue(null as never);
  issue = spyOn(services.accountSourceTickets, "issueForAdministrator").mockResolvedValue({ ok: true, data: { ticket: "t" } });
  spies.push(
    lookup,
    issue,
    spyOn(auth.session, "getToken").mockImplementation(() => (signedIn ? "session-token" : null)),
    spyOn(auth.session, "appSessionFallback").mockReturnValue(null),
    spyOn(auth.session, "isSharedWorkstation").mockReturnValue(false),
    spyOn(auth.session, "authenticateRequest").mockImplementation(async () =>
      signedIn
        ? ({
            user: signedIn,
            data: { kind: "web", userId: signedIn.id, sid: "s", authEpoch: 1, expiresAt: new Date(Date.now() + 3_600_000), idle: null },
          } as never)
        : null,
    ),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const address = (account: string) => `${origin}/admin/people/${account}/takeover?source=freeipa&return=%2Fadmin%2Ffreeipa%2Faccounts`;
const sameSite = { "Sec-Fetch-Site": "same-origin", Origin: origin, Cookie: "session_token=session-token" };

test.each([
  ["anonymous", null],
  ["a person without the administrator role", member],
] as const)("%s gets no page and no ticket, for an existing and a missing account alike", async (_who, user) => {
  signedIn = user;
  const answers = [];
  for (const account of [existing, missing]) {
    const page = await pages.request(address(account), { headers: user ? sameSite : {} });
    const confirm = await pages.request(address(account), { method: "POST", headers: user ? sameSite : {} });
    // the login returns to the address that was asked for; apart from that, both answers are the same
    const location = (response: Response) => response.headers.get("Location")?.replaceAll(account, "{account}") ?? null;
    answers.push([page.status, confirm.status, location(page), location(confirm)]);
    expect([302, 303, 401, 403]).toContain(page.status);
    expect([302, 303, 401, 403]).toContain(confirm.status);
    expect(confirm.headers.get("Location") ?? "").not.toContain("ticket=");
  }
  // the answer does not tell whether the account exists
  expect(answers[0]).toEqual(answers[1]!);
  expect(lookup).not.toHaveBeenCalled();
  expect(issue).not.toHaveBeenCalled();
});

test("a confirmation that carries the session cookie from another site is refused before the page runs", async () => {
  signedIn = admin;
  const response = await pages.request(address(existing), {
    method: "POST",
    headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://elsewhere.example", Cookie: "session_token=session-token" },
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
  expect(issue).not.toHaveBeenCalled();
});
