import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";

// The shell's data is read only for a page that shows the shell (#4889); the statement count of the same two visits
// against a database stands in shell-preload.integration.test.ts.
const root = mkdtempSync(join(tmpdir(), "cloud-shell-preload-unit-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { defineApp } = await import("../_internal/define-app");
const { default: MinimalLayout } = await import("./MinimalLayout");
const { default: Layout } = await import("./Layout");
const railSnapshot = await import("../services/rail-snapshot");
const screen = await import("../services/screen-preferences");
const settings = await import("../server/middleware/settings");
const help = await import("./help");
const panelConsent = await import("./panel-consent");
const adminStatus = await import("./admin-status");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");

const reads = {
  rail: spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue({ ...defaultRailPreferences(), managedShortcuts: [] } as never),
  screen: spyOn(screen.screenPreferences, "get").mockResolvedValue({ privacyTimerSeconds: 120 } as never),
  announcements: spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  help: spyOn(help, "preloadLayoutHelp").mockResolvedValue(null),
  panel: spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
  approvals: spyOn(adminStatus, "preloadAdminCodeApprovals").mockResolvedValue(undefined),
};
afterAll(() => {
  for (const spy of Object.values(reads)) spy.mockRestore();
});
const calls = () => Object.fromEntries(Object.entries(reads).map(([name, spy]) => [name, spy.mock.calls.length]));
const reset = () => {
  for (const spy of Object.values(reads)) spy.mockClear();
};

const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Reader",
  displayName: "Ada Reader",
  mail: "reader@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const { ssr } = defineApp({
  id: "shell-preload-unit",
  name: "Test",
  icon: "ti ti-test-pipe",
  description: "Shell data",
  baseUrl: "http://test:3000",
  routes: ["/app/test"],
});
const server = new Hono()
  .use("*", async (c, next) => {
    c.set("runtime" as never, { apps: [] } as never);
    c.set("user" as never, user as never);
    await next();
  })
  .get(
    "/visitor",
    ...ssr(
      async (c) => () =>
        createComponent(MinimalLayout, {
          c,
          ui: "v2",
          get children() {
            return "Ein Besuch";
          },
        }),
    ),
  )
  .get(
    "/app/test/page",
    ...ssr(
      async (c) => () =>
        createComponent(Layout, {
          c,
          get children() {
            return "Eine Seite";
          },
        }),
    ),
  );

test("a signed-in visit to a page without the shell reads none of the shell's data", async () => {
  reset();
  const response = await server.request("/visitor");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Ein Besuch");
  expect(calls()).toEqual({ rail: 0, screen: 0, announcements: 0, help: 0, panel: 0, approvals: 0 });
});

test("a page in the shell reads each part of its data once and shows the page", async () => {
  reset();
  const response = await server.request("/app/test/page");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Eine Seite");
  expect(calls()).toEqual({ rail: 1, screen: 1, announcements: 1, help: 1, panel: 1, approvals: 1 });
});
