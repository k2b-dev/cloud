import { afterAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import { TIMEZONE_COOKIE } from "../shared/time";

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
const panelConsent = await import("./panel-consent");
const adminStatus = await import("./admin-status");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");

const reads = {
  rail: spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue({ ...defaultRailPreferences(), managedShortcuts: [] } as never),
  screen: spyOn(screen.screenPreferences, "get").mockResolvedValue({ privacyTimerSeconds: 120 } as never),
  announcements: spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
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
/** How often each page's render function ran: a shell page renders twice (the first stops at `Layout`), a visitor once. */
const renders = { visitor: 0, shell: 0 };
const server = new Hono()
  .use("*", async (c, next) => {
    c.set("runtime" as never, { apps: [] } as never);
    c.set("user" as never, user as never);
    await next();
  })
  .get(
    "/visitor",
    ...ssr(async (c) => () => {
      renders.visitor += 1;
      return createComponent(MinimalLayout, {
        c,
        ui: "v2",
        get children() {
          return "Ein Besuch";
        },
      });
    }),
  )
  .get(
    "/app/test/page",
    ...ssr(async (c) => () => {
      renders.shell += 1;
      return createComponent(Layout, {
        c,
        get children() {
          return "Eine Seite";
        },
      });
    }),
  );

test("a signed-in visit to a page without the shell reads none of the shell's data", async () => {
  reset();
  const response = await server.request("/visitor");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Ein Besuch");
  expect(calls()).toEqual({ rail: 0, screen: 0, announcements: 0, panel: 0, approvals: 0 });
});

test("a page in the shell reads each part of its data once and shows the page", async () => {
  reset();
  const response = await server.request("/app/test/page");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Eine Seite");
  expect(calls()).toEqual({ rail: 1, screen: 1, announcements: 1, panel: 1, approvals: 1 });
});

test("the shell names the last day of an account in UTC, whatever the time zone of the reader", async () => {
  setSystemTime(new Date("2026-12-27T04:00:00Z"));
  // the end of the day, and the end of an older account early on the same day
  try {
    for (const [zone, accountExpires] of [
      ["Pacific/Auckland", "2026-12-27T23:59:59.000Z"],
      ["America/Los_Angeles", "2026-12-27T05:30:00.000Z"],
    ] as const) {
      user.accountExpires = accountExpires;
      const response = await server.request("/app/test/page", {
        headers: { Cookie: `${TIMEZONE_COOKIE}=${encodeURIComponent(zone)}`, "Accept-Language": "en" },
      });
      expect(await response.text(), zone).toContain("Your account expires on Dec 27, 2026.");
    }
  } finally {
    user.accountExpires = null;
    setSystemTime();
  }
});

test("the stopped first render leaves no trace: one timing per phase, no cookie twice, no log line, the page once", async () => {
  const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level));
  try {
    for (const [path, words, name] of [
      ["/app/test/page", "Eine Seite", "shell"],
      ["/visitor", "Ein Besuch", "visitor"],
    ] as const) {
      renders.visitor = 0;
      renders.shell = 0;
      const response = await server.request(path);
      const body = await response.text();
      const timings = (response.headers.get("Server-Timing") ?? "").split(",").map((entry) => entry.trim().split(";")[0]);
      expect(
        timings.filter((phase) => phase === "ssr_render"),
        path,
      ).toEqual(["ssr_render"]);
      expect(new Set(timings).size, path).toBe(timings.length);
      // a cookie the request sets (such as the session generation) is set once, never again by a second render
      const cookies = response.headers.getSetCookie().map((cookie) => cookie.split("=")[0]);
      expect(new Set(cookies).size, path).toBe(cookies.length);
      expect(body.split(words).length - 1, path).toBe(1);
      // the only repeated work is the page's render function, which is pure by the contract of `ssr`
      expect(renders[name], path).toBe(name === "shell" ? 2 : 1);
    }
    for (const log of logs) expect(log.mock.calls).toEqual([]);
  } finally {
    for (const log of logs) log.mockRestore();
  }
});
