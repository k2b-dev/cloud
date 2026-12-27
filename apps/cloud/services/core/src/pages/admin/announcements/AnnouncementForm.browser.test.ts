import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { adminV2BrowserFixture } from "../admin-v2.browser-fixture";

// The form of an announcement or a banner: the two cards send what the choice always sent, nothing moves while an
// administrator chooses or saving is refused, and a refusal stands at its field and keeps every entry.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof adminV2BrowserFixture>>;
let page: Page;
let errors: string[];
const stored = "aaaaaaaa-0000-4000-8000-000000000002";
const goto = async (entry: string, size = { width: 1440, height: 900 }, locale = "en") => {
  await page.setViewportSize(size);
  await page.goto(`${fixture.url}/admin/announcements?entry=${entry}&locale=${locale}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const kind = (value: string) => page.locator(`input[name="kind"][value="${value}"]`);
const button = (name: string) => page.locator("main").getByRole("button", { name, exact: true }).filter({ visible: true });
const title = () => page.getByRole("textbox", { name: /^Title/ });
const body = () => page.getByRole("textbox", { name: /^Body/ });

beforeAll(async () => {
  fixture = await adminV2BrowserFixture();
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

test("an announcement and a banner send what they always sent, new and stored", async () => {
  const sent: unknown[] = [];
  await page.route("**/api/admin/core/announcements**", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: { message: "Synthetic refusal" } });
  });
  for (const value of ["announcement", "banner"]) {
    await goto("new");
    await kind(value).check();
    await title().fill("Maintenance");
    await body().fill("On Saturday.");
    await button("Create").click();
    await page.getByText("Synthetic refusal").first().waitFor();
    expect(sent.pop()).toEqual({ kind: value, title: "Maintenance", body: "On Saturday.", tone: "info" });
    await goto(stored);
    await kind(value).check();
    await button("Save").click();
    await page.getByText("Synthetic refusal").first().waitFor();
    expect(sent.pop()).toMatchObject({ kind: value, title: "Wartung am Samstag", tone: "warning", expiresAt: null });
  }
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test(`at ${size.width} px nothing moves while an administrator chooses, types and gets an error`, async () => {
    let refusal: { status: number; json: unknown } = { status: 500, json: {} };
    const sent: { [key: string]: unknown }[] = [];
    await page.route("**/api/admin/core/announcements**", async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill(refusal);
    });
    const places = async () => {
      await settled(page);
      return page
        .locator(".k2-pane[data-detail]")
        .last()
        .locator(".k2-tile-button, .k2-input, .k2-field, .k2-btn")
        .evaluateAll((parts) =>
          parts.map((part) => {
            const box = part.getBoundingClientRect();
            return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
          }),
        );
    };
    await goto("new", size);
    const before = await places();
    expect(before.length).toBeGreaterThan(8);
    await kind("announcement").focus();
    await page.keyboard.press("ArrowRight");
    expect(await kind("banner").isChecked()).toBe(true);
    expect(await places()).toEqual(before);
    // both are missing: nothing is sent
    await button("Create").click();
    expect(await page.locator(".k2-field").getByRole("alert").count()).toBe(2);
    expect(sent).toEqual([]);
    expect(await places()).toEqual(before);
    const long = "x".repeat(181);
    await title().fill(long);
    await body().fill("On Saturday.");
    expect(await places()).toEqual(before);
    refusal = { status: 400, json: { message: "title: Too big: expected string to have <=180 characters" } };
    await button("Create").click();
    await page.getByRole("alert").getByText("The title may have at most 180 characters.").waitFor();
    expect(await places()).toEqual(before);
    expect([await title().inputValue(), await body().inputValue(), await kind("banner").isChecked()]).toEqual([long, "On Saturday.", true]);
    await title().fill("Maintenance");
    expect(await page.getByRole("alert").filter({ hasText: "180" }).count()).toBe(0);
    refusal = { status: 500, json: { message: "Internal server error" } };
    await button("Create").click();
    await page.locator(".k2-fswap").getByText("Internal server error").waitFor();
    expect(await places()).toEqual(before);
    expect([await title().inputValue(), await body().inputValue(), await kind("banner").isChecked()]).toEqual([
      "Maintenance",
      "On Saturday.",
      true,
    ]);
    expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
    // on the phone the buttons stay in view above a form that scrolls; a wide window has them at the end of the form
    if (size.width !== 390) return;
    await page.setViewportSize({ width: size.width, height: 420 });
    await settled(page);
    for (const part of [button("Create"), page.getByRole("link", { name: "Cancel", exact: true })]) {
      const box = (await part.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(420);
    }
    // the refused answers are the only thing the browser reports
    expect(errors.filter((error) => !/status of (400|500)/.test(error))).toEqual([]);
  });
