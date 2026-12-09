import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cloud from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { auth } from "@k2b/cloud/server";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";

// Core's answer when the account behind a still valid session is no administrator any more: the refusal page, never
// the login, which would only bring the person back to the same refusal.
const root = mkdtempSync(join(tmpdir(), "core-source-confirm-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { confirmSourceSwitch, returnSource } = await import("./confirm.page");
const adminSources = await import("@k2b/cloud/services/accounts/admin-sources");
const capabilities = await import("@k2b/cloud/capabilities/server");
const railSnapshot = await import("@k2b/cloud/services/rail-snapshot");
const screen = await import("@k2b/cloud/services/screen-preferences");
const settingsMiddleware = await import("@k2b/cloud/server/middleware/settings");
const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
const adminStatus = await import("@k2b/cloud/ssr/admin-status");
const { defaultRailPreferences } = await import("@k2b/cloud/contracts/rail-preferences");

const admin: User = {
  id: "22222222-2222-4222-8222-222222222222",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const FINGERPRINT = "a".repeat(64);

let refusal: { ok: false; status: 403; code: string; error: string };
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  refusal = { ok: false, status: 403, code: "FORBIDDEN", error: "Only administrators confirm a takeover." };
  spies.push(
    spyOn(cloud, "sql").mockImplementation((async () => [{ app_owned: false }]) as never),
    spyOn(adminSources, "issueSourceSwitchTicket").mockImplementation(async () => refusal),
    spyOn(adminSources, "returnSourceToCore").mockImplementation(async () => refusal),
    spyOn(auth, "getAuthority").mockReturnValue(null as never),
    spyOn(capabilities, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: { manifest: { accountSource: { title: "FreeIPA" } } } as never,
    }),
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
  .post("/admin/sources/:source/confirm", ...confirmSourceSwitch)
  .post("/admin/sources/:source/return", returnSource);
const post = (path: string) => withCoreStylesheet(() => app.request(`https://cloud.example.test${path}`, { method: "POST" }));

test("an account that is no administrator gets the refusal on confirming and on giving back, not the login", async () => {
  for (const path of [`/admin/sources/freeipa/confirm?fp=${FINGERPRINT}`, "/admin/sources/freeipa/return"]) {
    const response = await post(path);
    expect({ path, status: response.status, location: response.headers.get("location") }).toEqual({ path, status: 403, location: null });
  }
});

test("a sign-in that became too old leads through the login, on confirming and on giving back", async () => {
  refusal = { ok: false, status: 403, code: "REAUTHENTICATE", error: "Sign in again." };
  for (const path of [`/admin/sources/freeipa/confirm?fp=${FINGERPRINT}`, "/admin/sources/freeipa/return"]) {
    const response = await post(path);
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("location") ?? "", "https://cloud.example.test").pathname).toBe("/auth/login");
  }
});
