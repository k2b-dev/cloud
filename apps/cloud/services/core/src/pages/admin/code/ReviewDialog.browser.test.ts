import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../../packages/ui/test/dialog-places";
import { codeAreaBrowserFixture } from "./CodeArea.browser-fixture";
import { FIXTURE_VERSIONS, fixtureApprovalDetail } from "./CodeArea.fixture-data";

// The dialog that sends a version back or rejects it: each answer sends what it always sent, nothing moves while an
// administrator chooses, types or is refused, and a refusal keeps the message.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof codeAreaBrowserFixture>>;
let page: Page;
let errors: string[];
const goto = async (query = "", size = { width: 1440, height: 900 }, locale = "en") => {
  await page.setViewportSize(size);
  await page.goto(`${fixture.url}?locale=${locale}&sec=approvals&id=${FIXTURE_VERSIONS.rueckruf3}${query}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  await settled(page);
};
const ask = async (name = /^(Send back|Request changes|Zurückgeben|Änderungen anfordern) …$/) => {
  await page.locator("main").getByRole("button", { name }).filter({ visible: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  return dialog;
};
const answer = (dialog: Locator, value: string) => dialog.locator(`input[name="code-review-decision"][value="${value}"]`);
const confirm = (dialog: Locator) => dialog.locator('[data-slot="foot"] button').last();

beforeAll(async () => {
  fixture = await codeAreaBrowserFixture();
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

test("each answer sends what it always sent", async () => {
  for (const [value, outcome] of [
    ["changes", "changes_requested"],
    ["reject", "rejected"],
  ] as const) {
    fixture.reset();
    await goto();
    const dialog = await ask();
    await answer(dialog, value).check();
    await dialog.getByRole("textbox").fill("  Only for callbacks, please. ");
    const loaded = page.waitForEvent("load");
    await confirm(dialog).click();
    await loaded;
    expect(fixture.requests).toEqual([
      {
        path: "decide",
        body: { binding: fixtureApprovalDetail().binding, approved: false, outcome, comment: "Only for callbacks, please." },
      },
    ]);
  }
});

test("the dialog is reached and left with the keys and the pointer as always, and keeps the message", async () => {
  await goto();
  let dialog = await ask();
  await settled(page);
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type)).toBe("radio");
  await page.keyboard.press("ArrowDown");
  expect(await answer(dialog, "reject").isChecked()).toBe(true);
  await page.keyboard.press("ArrowUp");
  expect(await answer(dialog, "changes").isChecked()).toBe(true);
  await page.keyboard.press("Tab");
  expect(await dialog.getByRole("textbox").evaluate((field) => field === document.activeElement)).toBe(true);
  await page.keyboard.type("Please");
  await page.keyboard.press("Enter");
  await page.keyboard.type("change this.");
  const message = "Please\nchange this.";
  expect(await dialog.getByRole("textbox").inputValue()).toBe(message);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  dialog = await ask();
  expect(await dialog.getByRole("textbox").inputValue()).toBe(message);
  await page.mouse.click(5, 5);
  await dialog.waitFor({ state: "detached" });
  dialog = await ask();
  expect(await dialog.getByRole("textbox").inputValue()).toBe(message);
  expect(fixture.requests).toEqual([]);
});

const refusals = [
  ["SELF_APPROVAL", 403],
  ["REAUTHENTICATE", 403],
  ["REJECT_ONLY", 403],
  ["NOT_FOUND", 404],
  ["BUSY", 409],
  ["UNAVAILABLE", 409],
] as const;
for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  for (const locale of ["en", "de"])
    test(`at ${size.width} px, ${locale}: nothing moves while a person chooses, types and is refused`, async () => {
      await goto("&state=dialogfail", size, locale);
      const dialog = await ask();
      const text = dialog.getByRole("textbox");
      const before = await dialogPlaces(dialog);
      for (const value of ["reject", "changes"]) {
        await answer(dialog, value).check();
        expect({ value, ...(await dialogPlaces(dialog)) }).toEqual({ value, ...before });
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
      }
      // what must be written stays required
      await confirm(dialog).click();
      await dialog.getByRole("alert").waitFor();
      expect(fixture.requests).toEqual([]);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await text.fill("Not here.");
      expect(await dialog.getByRole("alert").count()).toBe(0);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await confirm(dialog).click();
      await dialog.getByRole("status").locator(".k2-text").waitFor();
      expect({ text: await text.inputValue(), ...(await dialogPlaces(dialog)) }).toEqual({ text: "Not here.", ...before });
      // the same dialog gets one refusal after the other
      await answer(dialog, "reject").check();
      for (const [code, status] of refusals) {
        await page.route(/\/decide(\?|$)/, (route) =>
          route.fulfill({ status, json: { code, message: `Private transport diagnostic ${code}` } }),
        );
        const answered = page.waitForResponse(/\/decide(\?|$)/);
        await confirm(dialog).click();
        await answered;
        await dialog.getByRole("status").locator(".k2-text").waitFor();
        expect({ code, text: await text.inputValue(), ...(await dialogPlaces(dialog)) }).toEqual({ code, text: "Not here.", ...before });
        expect(await dialog.getByRole("status").innerText()).not.toContain("Private transport diagnostic");
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
      }
      // in a low window the content scrolls and the buttons stay in view
      await page.setViewportSize({ width: size.width, height: 420 });
      const low = page.getByRole("dialog");
      await low.getByRole("textbox").focus();
      expect(await low.locator(".k2-dialog-body").evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
      await settled(page);
      for (const part of await low.locator('[data-slot="foot"] button').all()) {
        const box = (await part.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(420);
      }
      expect(errors.filter((error) => !/40[0-9]/.test(error))).toEqual([]);
    });
