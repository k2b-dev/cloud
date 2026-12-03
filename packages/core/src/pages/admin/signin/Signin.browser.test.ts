import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../ui/test/browser";
import { baseAreaBrowserFixture } from "../base/BaseArea.browser-fixture";

// The Sign-in & security area on v2: a registry section saves like every other, and Linux identities save their setup
// only with a reserved range, then backfill the selected accounts one by one after one question.
let browser: Browser;
let fixture: Awaited<ReturnType<typeof baseAreaBrowserFixture>>;
let page: Page;
let errors: string[];

const goto = async (path: string, width = 1440) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture.url}${path}${path.includes("?") ? "&" : "?"}locale=en`);
  await page.waitForSelector('body[data-ready="true"]');
};
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true });

beforeAll(async () => {
  fixture = await baseAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

test("the sign-in and Linux sections keep the v2 rules at every width, with no loader in the first picture", async () => {
  for (const path of ["/admin/signin", "/admin/signin/freeipa", "/admin/signin/linux"])
    for (const width of [1440, 1024, 390]) {
      await goto(path, width);
      expect({ path, width, problems: (await measureV2Layout(page, { root: "main.k2-ui" })).problems }).toEqual({
        path,
        width,
        problems: [],
      });
      expect(await page.locator('main [data-k2-part="Loading"], main [aria-busy="true"]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  expect(errors).toEqual([]);
}, 90_000);

test("the source-owned mapping stays locked while other FreeIPA settings remain editable", async () => {
  await goto("/admin/signin/freeipa?sourceManagedAdmins=true");
  await page.getByText("Managed through the administrator source.", { exact: true }).waitFor();
  const field = page.locator('[data-k2-part="Field"]').filter({ hasText: "Managed through the administrator source." });
  expect(await field.locator('input:not([type="hidden"])').count()).toBeGreaterThan(0);
  for (const input of await field.locator('input:not([type="hidden"])').all()) expect(await input.isDisabled()).toBe(true);
  expect(await field.getByRole("button", { name: "Reset to default", exact: true }).count()).toBe(0);
  expect(await page.getByRole("textbox", { name: /FreeIPA address/ }).isEnabled()).toBe(true);
  expect(errors).toEqual([]);
}, 30_000);

test("a changed Linux setup saves only with the range confirmed as reserved", async () => {
  await goto("/admin/signin/linux");
  await page.getByRole("textbox", { name: /^Login shell/ }).fill("/bin/zsh");
  const save = button("Check and save setup");
  expect(await save.isDisabled()).toBe(true);
  // a changed setup stops selecting until it is saved or discarded
  expect(await page.getByRole("checkbox", { name: "Select eligible accounts on this page" }).count()).toBe(0);
  await page.getByRole("checkbox", { name: "I have reserved this range for Cloud" }).check();
  await save.click();
  await page.getByText("Configuration saved; no accounts were changed.").waitFor();
  expect(fixture.linuxRequests).toContain("PUT reserved=true");
  expect(errors).toEqual([]);
}, 30_000);

test("selected accounts are backfilled after one question, one by one, and can stop after the current one", async () => {
  await goto("/admin/signin/linux");
  await page.getByRole("checkbox", { name: "Select eligible accounts on this page" }).check();
  await button("Backfill 2 selected accounts").click();
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(fixture.linuxRequests.filter((request) => request.startsWith("POST"))).toEqual([]);

  const release = fixture.holdLinux();
  await button("Backfill 2 selected accounts").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Backfill 2 selected accounts", exact: true }).click();
  await button("Stop after current account").click();
  release();
  await page.getByText("Stopped. Completed identities are kept.", { exact: false }).waitFor();
  expect(fixture.linuxRequests.filter((request) => request.startsWith("POST"))).toHaveLength(1);
  // the list is read again: the backfilled account shows its identity
  await page.getByRole("cell", { name: "200001 / 200001" }).waitFor();
  expect(errors).toEqual([]);
}, 30_000);

test("the filter bar keeps the list in the address and loads it in place", async () => {
  await goto("/admin/signin/linux");
  await page
    .getByRole("button", { name: /Show accounts/ })
    .first()
    .click();
  await page.getByRole("option", { name: "Show all accounts" }).click();
  await page.waitForFunction(() => location.search.includes("scope=all"));
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length > 0);
  expect(fixture.linuxRequests.some((request) => request.startsWith("GET") && request.includes("scope=all"))).toBe(true);
  expect(errors).toEqual([]);
}, 30_000);

test("a held Linux filter keeps status, table and pager geometry until it fails", async () => {
  for (const width of [1440, 390]) {
    await goto("/admin/signin/linux?state=pages", width);
    const status = page.locator('[data-k2-part="StatusRow"]');
    const table = page.locator(width < 768 ? ".k2-table-phone" : '[data-k2-part="Table"]');
    const next = page.locator('[data-k2-part="Button"]').filter({ hasText: /^Next page$/ });
    const bar = page.locator('[data-k2-part="Bar"]').filter({ has: next });
    const regions = [status, table, bar];
    await next.waitFor();
    await settled(page);
    const before = await Promise.all(regions.map((region) => region.boundingBox()));
    let release = async () => {};
    let started = () => {};
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await page.route("**/api/admin/core/linux-identities?*", (route) => {
      release = () => route.fulfill({ status: 503, json: { code: "error" } });
      started();
    });
    try {
      await page.evaluate(() => {
        history.replaceState(history.state, "", "?scope=all&locale=en");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await requested;
      await page.locator('table[aria-busy="true"]').waitFor({ state: "attached" });
      await settled(page);
      const during = await Promise.all(regions.map((region) => region.boundingBox()));
      console.info("linux-held-filter", { width, before, during });
      for (let index = 0; index < regions.length; index++)
        for (const key of ["x", "y", "width", "height"] as const)
          expect(Math.abs(during[index]![key] - before[index]![key])).toBeLessThanOrEqual(1);
      expect(await next.getAttribute("aria-disabled")).toBe("true");
      await release();
      release = async () => {};
      await page.locator('[data-k2-part="Failed"]').waitFor();
      expect(await table.count()).toBe(0);
      expect(await bar.count()).toBe(0);
    } finally {
      await release();
      await page.unroute("**/api/admin/core/linux-identities?*");
    }
  }
  expect(errors).toEqual([]);
}, 60_000);

test("a failed Linux filter read replaces the previous source until retry succeeds", async () => {
  await goto("/admin/signin/linux");
  const retained = await page.locator("table tbody tr").first().elementHandle();
  let reads = 0;
  let release = async () => {};
  let started = () => {};
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route("**/api/admin/core/linux-identities?*", (route) => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, json: { code: "error" } });
    release = () => route.continue();
    started();
  });
  try {
    await page
      .getByRole("button", { name: /Show accounts/ })
      .first()
      .click();
    await page.getByRole("option", { name: "Show all accounts" }).click();
    const failed = page.locator('[data-k2-part="Failed"]');
    await failed.waitFor();
    expect(await page.locator("table").count()).toBe(0);
    expect(await retained!.evaluate((element) => element.isConnected)).toBe(false);
    await failed.getByRole("button").click();
    await requested;
    await page.locator('table[aria-busy="true"]').waitFor();
    expect(await page.locator("table tbody tr:not([data-loading])").count()).toBe(0);
    await release();
    release = async () => {};
    await failed.waitFor({ state: "detached" });
    await page.locator("table tbody tr").first().waitFor();
    expect(reads).toBe(2);
  } finally {
    await release();
  }
  expect(errors).toEqual([]);
}, 30_000);

test("changing an empty Linux inventory filter retains the empty state while its read is pending", async () => {
  await goto("/admin/signin/linux?state=empty");
  expect(fixture.linuxRequests).toEqual([]);
  let release = async () => {};
  let started = () => {};
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  const empty = page.locator("[data-k2-part=Empty]");
  await page.route("**/api/admin/core/linux-identities?*", (route) => {
    release = () => route.continue();
    started();
  });
  try {
    await page
      .getByRole("button", { name: /Show accounts/ })
      .first()
      .click();
    await page.getByRole("option", { name: "Show all accounts" }).click();
    await requested;
    await empty.waitFor({ state: "visible" });
    expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
    expect(await page.locator("table").count()).toBe(0);
  } finally {
    await release();
  }
  await page.waitForFunction(() => document.querySelector('table[aria-busy="true"]') === null);
  expect(errors).toEqual([]);
}, 30_000);
