import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import * as services from "@k2b/cloud/services";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// `/me/security/pair` is a page of its own in the Empfang frame (cloud-dev/core-besucherseiten-v2, motifs 15 and 16):
// one task at a share's width, without the Cloud shell.
const root = mkdtempSync(join(tmpdir(), "core-pair-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./pair.page");
// what the platform reads for every signed-in page before it renders; this page shows none of it
const railSnapshot = await import("@k2b/cloud/services/rail-snapshot");
const screen = await import("@k2b/cloud/services/screen-preferences");
const settingsMiddleware = await import("@k2b/cloud/server/middleware/settings");
const layoutHelp = await import("@k2b/cloud/ssr/help");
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
const admin = person("22222222-2222-4222-8222-222222222222", "admin", "Ada Admin", ["user", "admin"]);

let enabled = true;
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  enabled = true;
  spies.push(
    spyOn(services.appApproval, "config").mockImplementation(async () => ({
      issuer: "https://cloud.example.test",
      appOrigin: "https://login.example.test",
      enabled,
      adminPairing: true,
    })),
    spyOn(services.accounts.users, "get").mockImplementation(
      async (lookup) => ("id" in lookup && lookup.id === eva.id ? eva : null) as never,
    ),
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences() as never),
    spyOn(screen.screenPreferences, "get").mockRejectedValue(new Error("not read here")),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    spyOn(layoutHelp, "preloadLayoutHelp").mockResolvedValue(null),
    spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
    spyOn(adminStatus, "preloadAdminCodeApprovals").mockResolvedValue(undefined),
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const page = async (actor: User, query = "") => {
  const app = new Hono()
    .use((c, next) => {
      c.set("user" as never, actor as never);
      return next();
    })
    .get("/me/security/pair", ...handler);
  const response = await withCoreStylesheet(() => app.request(`https://cloud.example.test/me/security/pair${query}`));
  expect(response.status).toBe(200);
  return response.text();
};

test("pairing one's own device is one task in the Empfang column, a share's width, without the shell", async () => {
  const html = await page(eva);
  expect(html).toMatch(/<main class="minimal-layout-main ?" data-reception="share"/);
  expect(html).toContain('<h1 id="core-visit-title" class="cv-title">Pair a device</h1>');
  expect(html).toContain("<b>Eva Schulz</b> (eva.schulz)");
  expect(html).not.toContain("k2b-app-shell");
});

test("an administrator pairs for the person named in the address, and the page says whose account it is", async () => {
  const html = await page(admin, `?userId=${eva.id}`);
  expect(html).toContain("Pair a device for Eva Schulz");
  expect(html).toContain("For the account <b>Eva Schulz</b> (eva.schulz)");
});

test("without configured app sign-in the page says why and leads back", async () => {
  enabled = false;
  const html = await page(eva);
  expect(html).toContain('<h1 id="core-visit-title" class="cv-title">Pair a device</h1>');
  expect(html).toContain('data-k2-part="Notice"');
  expect(html).toContain('<a href="/me/security"');
});
