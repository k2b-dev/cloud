import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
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

test("turning on the FreeIPA administrator switch names who gains and loses the right, asks red, and asks again when the list changed", async () => {
  await goto("/admin/signin/freeipa");
  const toggle = page.getByRole("switch", { name: "FreeIPA may determine administrators" });
  // A v2 switch is pressed at its label, as a person does.
  const flip = () => page.locator("label").filter({ has: toggle }).click();
  expect(await toggle.isChecked()).toBe(false);
  fixture.changePreviewOnce();
  await flip();
  const asked = page.getByRole("alertdialog").or(page.getByRole("dialog", { name: "Let FreeIPA determine administrators?" }));
  await asked.waitFor();
  expect(await asked.textContent()).toContain("Become administrators: Ada Admin. Lose the administrator right: Bert Basis.");
  expect(await asked.getByRole("button", { name: "Turn on" }).getAttribute("data-danger")).toBe("");
  await asked.getByRole("button", { name: "Turn on" }).click();
  // The server applied nothing: the list changed, so the question comes again with the current list.
  await page.getByText("The list changed in the meantime.", { exact: false }).waitFor();
  expect(await asked.textContent()).toContain("Become administrators: Ada Admin, Cora Neu.");
  await asked.getByRole("button", { name: "Turn on" }).click();
  await asked.waitFor({ state: "hidden" });
  await page.getByText("Managed through the administrator source.", { exact: true }).waitFor();
  expect(await toggle.isChecked()).toBe(true);
  expect(fixture.sourcePuts).toEqual([
    { enabled: true, confirmed: { granted: ["aaaaaaaa-0000-4000-8000-00000000000a"], revoked: ["bbbbbbbb-0000-4000-8000-00000000000b"] } },
    {
      enabled: true,
      confirmed: {
        granted: ["aaaaaaaa-0000-4000-8000-00000000000a", "cccccccc-0000-4000-8000-00000000000c"],
        revoked: ["bbbbbbbb-0000-4000-8000-00000000000b"],
      },
    },
  ]);

  // Turning off takes nobody's right away: a plain question, and the mapping is Cloud's again.
  await flip();
  const off = page.getByRole("alertdialog").or(page.getByRole("dialog", { name: "Let Cloud determine administrators?" }));
  await off.waitFor();
  expect(await off.getByRole("button", { name: "Turn off" }).getAttribute("data-danger")).toBeNull();
  await off.getByRole("button", { name: "Turn off" }).click();
  await off.waitFor({ state: "hidden" });
  await page.getByText("Managed through the administrator source.", { exact: true }).waitFor({ state: "detached" });
  expect(await toggle.isChecked()).toBe(false);
  expect(fixture.sourcePuts.at(-1)).toEqual({ enabled: false });
  expect(errors).toEqual([]);
}, 30_000);

test("the administrator switch shows each state on its own: held administrators, no administrator left, the wait after an update", async () => {
  const toggle = () => page.getByRole("switch", { name: "FreeIPA may determine administrators" });
  // FreeIPA determines administrators and withdrew one: Cloud keeps the right and says whom
  await goto("/admin/signin/freeipa?sourceManagedAdmins=true&held=true");
  await page.getByText("1 administrator kept", { exact: true }).waitFor();
  expect(await page.getByRole("link", { name: /Bert Basis/ }).getAttribute("href")).toBe(
    "/admin/people/bbbbbbbb-0000-4000-8000-00000000000b",
  );
  expect(await page.getByText("No administrator left", { exact: true }).count()).toBe(0);
  expect(await toggle().isChecked()).toBe(true);
  // nobody can administer any more: the warning stands alone, nobody is held
  await goto("/admin/signin/freeipa?noneLeft=true");
  await page.getByText("No administrator left", { exact: true }).waitFor();
  expect(await page.getByText("1 administrator kept", { exact: true }).count()).toBe(0);
  // during the wait after an update the server refuses every change, so the switch does not offer one
  await goto("/admin/signin/freeipa?upgradePending=true");
  await page.getByText("Available shortly after the update", { exact: true }).waitFor();
  expect(await toggle().isDisabled()).toBe(true);
  expect(errors).toEqual([]);

  const shots = process.env.CLOUD_PEOPLE_SHOTS;
  if (!shots) return;
  // one realistic picture per state, in German, light
  const states = [
    ["aus", ""],
    ["an", "sourceManagedAdmins=true"],
    ["frage", ""],
    ["gehalten", "sourceManagedAdmins=true&held=true"],
    ["kein-admin", "noneLeft=true"],
    ["warten", "upgradePending=true"],
  ] as const;
  for (const width of [1440, 390])
    for (const [name, query] of states) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture.url}/admin/signin/freeipa${query ? `?${query}` : ""}`);
      await page.waitForSelector('body[data-ready="true"]');
      const german = page.getByRole("switch", { name: "FreeIPA darf Administratoren bestimmen" });
      await page.getByRole("heading", { name: "Administratoren", exact: true }).scrollIntoViewIfNeeded();
      if (name === "frage") {
        await page.locator("label").filter({ has: german }).click();
        await page
          .getByRole("alertdialog")
          .or(page.getByRole("dialog", { name: "FreeIPA Administratoren bestimmen lassen?" }))
          .waitFor();
      }
      await settled(page);
      await page.screenshot({ path: `${shots}/admin-switch-${name}-${width}.png` });
    }
}, 90_000);

test("a changed Linux setup saves only with the range confirmed as reserved", async () => {
  await goto("/admin/signin/linux");
  await page.getByRole("textbox", { name: /^Login shell/ }).fill("/bin/zsh");
  const save = button("Check and save setup");
  expect(await save.isDisabled()).toBe(true);
  // a changed setup stops selecting until it is saved or discarded
  expect(await page.getByRole("checkbox", { name: "Select eligible loaded accounts" }).count()).toBe(0);
  await page.getByRole("checkbox", { name: "I have reserved this range for Cloud" }).check();
  await save.click();
  await page.locator('[data-k2-part="Toast"]').getByText("Configuration saved; no accounts were changed.").waitFor();
  expect(fixture.linuxRequests).toContain("PUT reserved=true");
  expect(errors).toEqual([]);
}, 30_000);

test("selected accounts are backfilled after one question, one by one, and can stop after the current one", async () => {
  await goto("/admin/signin/linux");
  await page.getByRole("checkbox", { name: "Select eligible loaded accounts" }).check();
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

for (const width of [1440, 390]) {
  test(`Linux inventory scroll keeps the filter and the explicit selection at ${width}px`, async () => {
    await goto("/admin/signin/linux?state=pages&scope=all&q=account", width);
    const table = page.locator(width < 1024 ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
    await table.evaluate((element) => element.scrollIntoView({ block: "start" }));
    expect(fixture.linuxRequests).toEqual([]);
    if (width === 1440) {
      const all = page.getByRole("checkbox", { name: "Select eligible loaded accounts" });
      await all.click();
      expect(await all.evaluate((element) => element instanceof HTMLInputElement && element.indeterminate)).toBe(true);
      await button("Backfill 50 selected accounts").waitFor();
    }
    await table.evaluate((element) => {
      element.scrollIntoView({ block: "end" });
    });
    await table.getByText("account51", { exact: true }).first().waitFor({ timeout: 5000 });
    const requests = fixture.linuxRequests.map((value) => Object.fromEntries(new URLSearchParams(value.split("?")[1])));
    expect(requests).toEqual([{ after: "aaaaaaaa-1111-4111-8111-000000000050", scope: "all", search: "account" }]);
    expect(await page.getByText("Next page", { exact: true }).count()).toBe(0);
    if (width === 1440) {
      await button("Backfill 50 selected accounts").waitFor();
      expect(await page.getByRole("checkbox", { name: /account51/ }).isChecked()).toBe(false);
    }
    expect(errors).toEqual([]);
  }, 30_000);
}

test("Linux inventory hides account data and drops the selection if access expires during scrolling", async () => {
  await goto("/admin/signin/linux?state=pages");
  await page.route("**/api/admin/core/linux-identities?*", (route) => route.fulfill({ status: 403, json: { code: "admin_required" } }));
  const table = page.locator(".k2-table-scroll:visible").first();
  await table.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const all = page.getByRole("checkbox", { name: "Select eligible loaded accounts" });
  await all.click();
  expect(await all.evaluate((element) => element instanceof HTMLInputElement && element.indeterminate)).toBe(true);
  await table.evaluate((element) => {
    element.scrollIntoView({ block: "end" });
  });
  await page.locator('[data-k2-part="Failed"]').getByText("Administrator access is required.").waitFor({ timeout: 5000 });
  expect(await table.count()).toBe(0);
  expect(await button(/Backfill 50/).count()).toBe(0);
  expect(errors).toEqual([]);
}, 30_000);

test("a held Linux filter keeps the status and table geometry until it fails", async () => {
  for (const width of [1440, 390]) {
    await goto("/admin/signin/linux?state=pages", width);
    const status = page.locator('[data-k2-part="StatusRow"]');
    const table = page.locator(width < 1024 ? ".k2-table-phone" : '[data-k2-part="Table"]');
    const next = page.locator('[data-k2-part="Button"]').filter({ hasText: /^Next page$/ });
    const regions = [status, table];
    await table.waitFor();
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
      expect(await next.count()).toBe(0);
      await release();
      release = async () => {};
      await page.locator('[data-k2-part="Failed"]').waitFor();
      expect(await table.count()).toBe(0);
      expect(await next.count()).toBe(0);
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
    // A loading row counts as a row. A page left while it reads sends one more read, which the next test would count.
    await page.waitForFunction(() => document.querySelector('table[aria-busy="true"]') === null);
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
