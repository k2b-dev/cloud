import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { coreSettings, settingsService } from "@k2b/cloud/services";
import { Hono } from "hono";
import { launchHookMs, pageErrors } from "../../../../../../../../packages/ui/test/browser";
import {
  columnMounted,
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  startPageSwapApp,
} from "../../../../../../../../scripts/fixtures/page-swap-app";
import { user } from "../people/directory-shell.test-fixture";

// A settings form in the real admin shell: leaving it is a page swap, which the browser's own dialog never sees.
setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../../../..");
installSsrTransform(appRoot);
const { cliPage, pdfPage } = await import("../base/page");
const pdf = "/admin/base/pdf";
const cli = "/admin/base/cli";
const url = "http://gotenberg:3000";
let stored = url;
const entry = (key: string, group: string, label: string, kind: "url" | "enum", value: string) => ({
  key,
  group,
  label,
  description: "",
  kind,
  value,
  default: "",
  resetValue: "",
  valueSource: "custom" as const,
  resetValueSource: "default" as const,
  isCustom: true,
  unreadable: false,
  updatedAt: "2026-12-01T08:00:00.000Z",
  updatedBy: null,
  ...(kind === "enum" ? { options: [{ value, label: value }] } : {}),
});
const spies = [
  spyOn(coreSettings, "get").mockResolvedValue(""),
  spyOn(settingsService.entry, "list").mockImplementation(async (config) => {
    const items = [
      entry("gotenberg.url", "gotenberg", "Gotenberg address", "url", stored),
      entry("cli.plugins.access", "cli", "Who may install cld plugins", "enum", "full_users"),
    ].filter((item) => item.group === config?.filter?.group);
    return { items, page: 1, perPage: items.length, total: items.length, totalPages: 1, hasNext: false };
  }),
];
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src/pages/admin/base")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: { id: "core", name: "Cloud", icon: "ti ti-cloud", description: "Cloud", routes: ["/admin", "/me"] },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        c.set("actor", { kind: "user", user });
        c.set("user", user);
        await next();
      })
      .get(pdf, ...pdfPage)
      .get(cli, ...cliPage),
    failurePath: "/admin/failed",
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});

const open = async (path: string) => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en", reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  await page.context().addCookies([{ name: "cloud.locale", value: "en", url: app.origin }]);
  const errors = pageErrors(page);
  /** Documents the browser loaded: a page swap adds none. */
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
  });
  await page.goto(app.origin + path);
  await columnMounted(page);
  return { page, errors, documents };
};

test("a settings draft asks before a link or Back replaces its page", async () => {
  stored = url;
  const { page, errors, documents } = await open(cli);
  try {
    const field = page.getByRole("textbox", { name: /^Gotenberg address/ });
    const question = page.getByRole("alertdialog", { name: "Leave without saving?" });
    await page.locator(`[data-nav-root] a[href="${pdf}"]`).first().click();
    await field.fill("http://pdf:3000");
    await page.locator(`[data-nav-root] a[href="${cli}"]`).first().click();
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await question.waitFor({ state: "detached" });
    await page.evaluate(() => history.back());
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await question.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe(pdf);
    expect(await field.inputValue()).toBe("http://pdf:3000");
    await page.evaluate(() => history.back());
    await question.getByRole("button", { name: "Leave", exact: true }).click();
    await field.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe(cli);
    expect(documents).toEqual([cli]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("checking the state after a save with an unclear outcome shows what is stored, saved or not", async () => {
  for (const arrived of [true, false]) {
    stored = url;
    const { page, errors, documents } = await open(pdf);
    try {
      await page.route("**/api/admin/core/settings", async (route) => {
        if (arrived) stored = route.request().postDataJSON().updates["gotenberg.url"];
        await route.abort("connectionreset");
      });
      const field = page.getByRole("textbox", { name: /^Gotenberg address/ });
      await field.fill("http://pdf:3000");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("button", { name: "Check current state" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Leave", exact: true }).click();
      await page.getByRole("button", { name: "Check current state" }).waitFor({ state: "detached" });
      await columnMounted(page);
      expect(await field.inputValue()).toBe(arrived ? "http://pdf:3000" : url);
      // The form is ready for the next change.
      await field.fill("http://other:3000");
      expect(await page.getByRole("button", { name: "Save", exact: true }).isDisabled()).toBe(false);
      expect(documents).toEqual([pdf]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
});
