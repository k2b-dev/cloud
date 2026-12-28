import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { notifications } from "@k2b/cloud/services";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import { launchHookMs, pageErrors } from "../../../../../../../packages/ui/test/browser";
import {
  columnMounted,
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  startPageSwapApp,
} from "../../../../../../../scripts/fixtures/page-swap-app";
import { axeViolations, user } from "../admin/people/directory-shell.test-fixture";
import { notificationPreferences, pinPageClock, runtimeApps } from "./account-pages.test-fixture";

setDefaultTimeout(90_000);
const appRoot = resolve(import.meta.dir, "../../..");
installSsrTransform(appRoot);
const { default: preferences } = await import("./notifications.page");
const path = "/me/notifications";
const now = Date.parse("2026-12-01T10:00:00Z");
const preferencesFixture = structuredClone(notificationPreferences);
preferencesFixture.availableChannels.push("signal");
Object.assign(preferencesFixture.definitions[1]!, {
  requiredChannels: ["email"],
  selectedChannels: [],
  excludedChannels: ["signal"],
  excludedReason: "This topic never uses Signal.",
});
const spies = [
  spyOn(notifications.user.preferences, "list").mockResolvedValue(preferencesFixture),
  spyOn(notifications.user.quiet, "get").mockResolvedValue({
    doNotDisturbUntil: null,
    quietHours: { timeZone: "Europe/Berlin", periods: [] },
    state: { active: false, reason: null, until: null, nextStart: null },
  }),
];
let app: PageSwapApp;
beforeAll(async () => {
  setSystemTime(now);
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src/pages/me")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: { id: "core", name: "Cloud", icon: "ti ti-cloud", description: "Cloud", routes: ["/admin", "/me"] },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        c.set("runtime", { apps: runtimeApps });
        c.set("actor", { kind: "user", user });
        c.set("user", user);
        await next();
      })
      .get(path, ...preferences),
    failurePath: "/me/failed",
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  setSystemTime();
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});
test("notification topics keep required and excluded channels, undo a refusal and retain changes across filters", async () => {
  const page = await app.browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
  await page.addInitScript(pinPageClock, now);
  const writes: string[] = [];
  const data = structuredClone(preferencesFixture);
  await page.route("**/api/me/notifications/preferences**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: data });
    const item = data.definitions[0]!;
    writes.push(request.method());
    if (writes.length === 1) return route.fulfill({ status: 403, json: {} });
    item.selectedChannels = request.method() === "DELETE" ? item.recommendedChannels : request.postDataJSON().channels;
    item.customized = request.method() !== "DELETE";
    return route.fulfill({ json: item });
  });
  try {
    await page.goto(app.origin + path + "?app=mail");
    await columnMounted(page);

    const input = page.getByRole("searchbox", { name: "Search topics" });
    await input.waitFor();
    expect(await page.getByText("Dir zugewiesen", { exact: true }).count()).toBe(0);
    expect(await page.getByRole("img", { name: "Regel fehlgeschlagen · Email (required)" }).count()).toBe(1);
    expect(await page.getByRole("switch", { name: "Regel fehlgeschlagen · Signal" }).isDisabled()).toBe(true);
    expect(await page.getByText("This topic never uses Signal.").count()).toBe(1);
    await input.fill("not matching");
    expect(new URL(page.url()).searchParams.get("q")).toBe("not matching");
    await page.getByRole("button", { name: "show all topics" }).click();

    await page.getByText("Dir zugewiesen", { exact: true }).waitFor();
    const appFilter = page.getByRole("combobox", { name: "App", exact: true });
    expect(await appFilter.innerText()).toBe("All");
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width !== 1024) expect(await axeViolations(page)).toEqual([]);
      const outline = await describeV2Page(page, "[data-k2-workspace]");
      expect(outline).not.toContain("Problems (");
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    }
    await page.getByRole("button", { name: "Quiet hours and pause" }).click();
    const sheet = page.getByRole("dialog", { name: "Quiet hours and pause" });
    await sheet.getByRole("button", { name: "Set up quiet hours" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("dialog", { name: "Add quiet hours" }).waitFor({ state: "detached" });
    await sheet.getByRole("button", { name: "Close", exact: true }).last().click();
    await sheet.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Quiet hours and pause" }).click();
    await sheet.waitFor();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await appFilter.click();
    await page.getByRole("option", { name: "Mail", exact: true }).click();
    expect(new URL(page.url()).searchParams.get("app")).toBe("mail");
    await page.goBack();
    await page.getByText("Dir zugewiesen", { exact: true }).waitFor();
    await page.goForward();
    await page.getByText("Dir zugewiesen", { exact: true }).waitFor({ state: "detached" });
    const toggle = page.getByRole("switch", { name: "Neue Mail · Signal" });
    await toggle.focus();
    await page.keyboard.press("Space");
    await page.locator('[data-k2-part="Toast"]').getByText("Notification preference could not be saved.").waitFor();
    expect(await toggle.isChecked()).toBe(false);
    const confirmed = page.waitForResponse("**/api/me/notifications/preferences");
    await toggle.focus();
    await page.keyboard.press("Space");
    await confirmed;
    await page.locator('[data-k2-part="Toast"]').getByText("Notification preference saved.").waitFor();
    expect(await toggle.isChecked()).toBe(true);
    expect(data.definitions[0]?.selectedChannels).toEqual(["browser", "signal"]);
    await input.fill("fehl");
    expect(await toggle.count()).toBe(0);
    await input.fill("");
    expect(await toggle.isChecked()).toBe(true);
    const refreshed = page.waitForResponse("**/api/me/notifications/preferences");
    await page.getByRole("button", { name: "Use app default · Neue Mail" }).click();
    await page.getByRole("button", { name: "Use app default · Neue Mail" }).waitFor({ state: "detached" });
    await refreshed;
    expect(await toggle.isChecked()).toBe(false);
    expect(await page.getByRole("switch", { name: "Neue Mail · Email" }).isChecked()).toBe(true);
    expect(writes).toEqual(["PUT", "PUT", "DELETE"]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
