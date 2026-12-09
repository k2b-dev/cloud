import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppRegistryEntry, User } from "@k2b/cloud/contracts";
import { appRouteOwner } from "@k2b/cloud/contracts/app-routes";
import { auth } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";

// An account source's application sends an administrator to `/admin/people/:id/takeover`: one decision in the Empfang
// frame (cloud-dev/core-besucherseiten-v2) at a share's width, without the Cloud shell.
const root = mkdtempSync(join(tmpdir(), "core-takeover-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler, confirmTakeover } = await import("./takeover.page");
const capabilities = await import("@k2b/cloud/capabilities/server");
// what the platform reads for every signed-in page before it renders; this page shows none of it
const railSnapshot = await import("@k2b/cloud/services/rail-snapshot");
const screen = await import("@k2b/cloud/services/screen-preferences");
const settingsMiddleware = await import("@k2b/cloud/server/middleware/settings");
const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
const adminStatus = await import("@k2b/cloud/ssr/admin-status");
const { defaultRailPreferences } = await import("@k2b/cloud/contracts/rail-preferences");

const person = (id: string, uid: string, displayName: string, roles: User["roles"] = ["user"]): User => ({
  id,
  uid,
  roles,
  provider: "local",
  profile: "user",
  givenname: displayName.split(" ")[0]!,
  sn: displayName.split(" ")[1] ?? "",
  displayName,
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
const eva = person("11111111-1111-4111-8111-111111111111", "eva.schulz", "Eva Schulz");
const rita = person("33333333-3333-4333-8333-333333333333", "root", "Rita Root", ["user", "admin"]);
const admin = person("22222222-2222-4222-8222-222222222222", "admin", "Ada Admin", ["user", "admin"]);
const signIn = { userId: admin.id, sid: "44444444-4444-4444-8444-444444444444", authEpoch: 1 };

const registered = (id: string, routes: string[]): AppRegistryEntry => ({
  id,
  name: id,
  icon: "ti ti-box",
  description: id,
  baseUrl: `http://${id}:3000`,
  routes,
  startedAt: 0,
});
const defaultApps = [
  registered("core", ["/"]),
  registered("freeipa", ["/admin/freeipa", "/api/freeipa"]),
  // another application below FreeIPA's prefix: the gateway sends its paths there
  registered("callbacks", ["/admin/freeipa/callback"]),
  registered("notes", ["/app/notes"]),
];
/** The live app registry the gateway routes by. */
let apps = defaultApps;

let fresh = true;
let issued: Awaited<ReturnType<typeof services.accountSourceTickets.issueForAdministrator>> = { ok: true, data: { ticket: "t-1" } };
const spies: Array<{ mockRestore(): void }> = [];
let issue: ReturnType<typeof spyOn<typeof services.accountSourceTickets, "issueForAdministrator">>;
beforeEach(() => {
  apps = defaultApps;
  fresh = true;
  issued = { ok: true, data: { ticket: "t-1" } };
  issue = spyOn(services.accountSourceTickets, "issueForAdministrator").mockImplementation(async () => issued);
  spies.push(
    issue,
    spyOn(services.appRoutes, "ownerOf").mockImplementation(async (path) => appRouteOwner(apps, path)),
    spyOn(services.accounts.users, "get").mockImplementation(
      async (lookup) => ("id" in lookup ? ([eva, rita].find((user) => user.id === lookup.id) ?? null) : null) as never,
    ),
    spyOn(auth, "browserSignIn").mockImplementation(async () => signIn),
    spyOn(auth, "getAuthority").mockReturnValue(null as never),
    spyOn(services, "requireConfirmedBrowserSignIn").mockImplementation(async (_tx, _signIn, reject) =>
      fresh ? ({} as never) : reject("REAUTHENTICATE"),
    ),
    spyOn(capabilities, "getCapabilityCatalogApp").mockImplementation(async (appId) => ({
      ok: true,
      data:
        appId === "freeipa" || appId === "notes"
          ? ({ manifest: appId === "freeipa" ? { accountSource: { title: "FreeIPA" } } : {} } as never)
          : null,
    })),
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences() as never),
    spyOn(screen.screenPreferences, "get").mockRejectedValue(new Error("not read here")),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
    spyOn(adminStatus, "preloadAdminCodeApprovals").mockResolvedValue(undefined),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const app = new Hono()
  .use((c, next) => {
    c.set("user" as never, admin as never);
    c.set("runtime" as never, { apps: [] } as never);
    return next();
  })
  .get("/admin/people/:id/takeover", ...handler)
  .post("/admin/people/:id/takeover", confirmTakeover);

const address = (account = eva.id, query = "source=freeipa&return=%2Fadmin%2Ffreeipa%2Faccounts%3Fq%3Deva") =>
  `/admin/people/${account}/takeover?${query}`;
const open = (path = address()) => withCoreStylesheet(() => app.request(`https://cloud.example.test${path}`));
const confirm = (path = address()) => app.request(`https://cloud.example.test${path}`, { method: "POST" });

test("the administrator confirms one move in the Empfang column; Cancel returns to the source application", async () => {
  const response = await open();
  expect(response.status).toBe(200);
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const html = await response.text();
  expect(html).toMatch(/<main class="minimal-layout-main ?" data-reception="share"/);
  expect(html).toContain('<h1 id="core-visit-title" class="cv-title">Move Eva Schulz to FreeIPA</h1>');
  // Solid marks where a dynamic text starts; the person reads the lede as one sentence with the username in bold
  expect(html.replaceAll("<!--!$-->", "")).toContain(
    "<b>eva.schulz</b> is signed out everywhere and then signs in with FreeIPA. Username, groups and access stay.",
  );
  expect(html).toContain(`<form id="core-takeover" method="post" action="${address().replaceAll("&", "&amp;")}" hidden`);
  expect(html).toContain('form="core-takeover"');
  expect(html).toContain("Move to FreeIPA");
  expect(html).toContain('<a href="/admin/freeipa/accounts?q=eva"');
  expect(html).not.toContain("k2b-app-shell");
});

test("a sign-in older than ten minutes asks to confirm the identity and comes back to this page", async () => {
  fresh = false;
  const html = await (await open()).text();
  expect(html).toContain("Confirm identity");
  expect(html).toContain("Moving an account needs a sign-in from the last ten minutes.");
  expect(html).not.toContain('form="core-takeover"');
  const login = new URL(html.match(/href="(\/auth\/login\?[^"]+)"/)![1]!.replaceAll("&amp;", "&"), "https://cloud.example.test");
  const back = new URL(login.searchParams.get("redirectTo")!, "https://cloud.example.test");
  expect(`${back.pathname}?${back.searchParams.get("source")}`).toBe(`/admin/people/${eva.id}/takeover?freeipa`);
  expect(back.searchParams.get("reauthenticate")).toBe("1");
});

test.each([
  ["a path of another application", "source=freeipa&return=%2Fapp%2Fnotes"],
  ["a path that leaves the application", "source=freeipa&return=%2Fadmin%2Ffreeipa%2F..%2F..%2Fme"],
  ["another origin", "source=freeipa&return=%2F%2Fevil.example%2Fadmin%2Ffreeipa"],
  ["an application that is no account source", "source=notes&return=%2Fapp%2Fnotes"],
  ["no return path", "source=freeipa"],
  ["a path of an application below the source's prefix", "source=freeipa&return=%2Fadmin%2Ffreeipa%2Fcallback"],
  ["an empty segment before such a path", "source=freeipa&return=%2Fadmin%2Ffreeipa%2F%2Fcallback"],
  ["an empty segment at the start", "source=freeipa&return=%2F%2Fadmin%2Ffreeipa%2Faccounts"],
  ["a trailing empty segment", "source=freeipa&return=%2Fadmin%2Ffreeipa%2F"],
  ["a dot segment", "source=freeipa&return=%2Fadmin%2Ffreeipa%2F.%2Faccounts"],
  ["an encoded dot segment", "source=freeipa&return=%2Fadmin%2Ffreeipa%2F%252e%252e%2Fcallback"],
  ["a backslash", "source=freeipa&return=%2Fadmin%2Ffreeipa%5Ccallback"],
  ["a path the URL parser cannot read", "source=freeipa&return=%2F%5C%5B"],
  ["a fragment", "source=freeipa&return=%2Fadmin%2Ffreeipa%2Faccounts%23x"],
])("the page does not exist for %s", async (_case, query) => {
  expect((await open(address(eva.id, query))).status).toBe(404);
  expect((await confirm(address(eva.id, query))).status).toBe(404);
  expect(issue).not.toHaveBeenCalled();
});

// The gateway drops some declarations and lets the first of duplicate prefixes win; a return path on such a
// declaration has no certain owner, so Core sends no ticket there.
test.each([
  [
    "a prefix reserved for another app",
    [registered("freeipa", ["/app/notes/receive"]), registered("notes", ["/app/notes"])],
    "/app/notes/receive",
  ],
  [
    "a duplicate prefix of another app",
    [registered("freeipa", ["/admin/freeipa"]), registered("aaa-callbacks", ["/admin/freeipa"])],
    "/admin/freeipa/accounts",
  ],
  ["an encoded prefix", [registered("freeipa", ["/receive/%2Fcallback"]), registered("receiver", ["/receive"])], "/receive/%2Fcallback"],
  [
    "a duplicate prefix FreeIPA wins",
    [registered("freeipa", ["/admin/freeipa"]), registered("zzz", ["/admin/freeipa"])],
    "/admin/freeipa/accounts",
  ],
] as const)("the page does not exist for a return path FreeIPA declares through %s", async (_case, declared, back) => {
  apps = [registered("core", ["/"]), ...declared];
  const query = `source=freeipa&return=${encodeURIComponent(back)}`;
  expect((await open(address(eva.id, query))).status).toBe(404);
  expect((await confirm(address(eva.id, query))).status).toBe(404);
  expect(issue).not.toHaveBeenCalled();
});

test("an administrator's account shows why it stays and offers no move", async () => {
  const html = await (await open(address(rita.id))).text();
  expect(html).toContain("Administrators stay in Core");
  expect(html).toContain("Remove administrator authority from Rita Root first, then move the account.");
  expect(html).not.toContain('form="core-takeover"');
  expect(html).toContain('<a href="/admin/freeipa/accounts?q=eva"');
});

test("the confirmation returns to the source application with the ticket", async () => {
  const response = await confirm();
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/admin/freeipa/accounts?q=eva&ticket=t-1");
  expect(issue).toHaveBeenCalledWith({ signIn, account: eva.id, source: "freeipa" });
});

test("a sign-in that became too old leads through the login back to the confirmation", async () => {
  issued = { ok: false, error: { code: "reauthenticate", message: "Sign in again.", status: 403 } };
  const location = (await confirm()).headers.get("Location")!;
  expect(location).toStartWith("/auth/login?redirectTo=");
  expect(decodeURIComponent(location)).toContain(`/admin/people/${eva.id}/takeover?source=freeipa`);
});

test.each([
  ["account_source_not_owner", "not_owner", "FreeIPA does not manage accounts yet", false],
  ["ticket_invalid", "not_core", "This account cannot move", false],
  ["local_linux_identity", "linux_identity", "The Linux identity stays in Core", false],
  ["account_source_unavailable", "unavailable", "The account was not moved", true],
] as const)("a refusal (%s) shows on the page again", async (code, refused, title, movable) => {
  issued = { ok: false, error: { code, message: "refused", status: 409 } };
  const location = (await confirm()).headers.get("Location")!;
  expect(new URL(location, "https://cloud.example.test").searchParams.get("refused")).toBe(refused);
  const html = await (await open(location)).text();
  expect(html).toContain(title);
  expect(html.includes('form="core-takeover"')).toBe(movable);
  // the form posts to the page without the refusal, so a second try starts clean
  if (movable) expect(html).not.toContain("refused=");
});
