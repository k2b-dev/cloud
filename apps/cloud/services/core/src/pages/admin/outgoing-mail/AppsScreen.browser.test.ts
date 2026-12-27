import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { outgoingMailBrowserFixture } from "./OutgoingMail.browser-fixture";

// Which senders an app may use, as cards: each one sends what the choice always sent, and nothing in the form moves
// while an administrator chooses or saving is refused.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof outgoingMailBrowserFixture>>;
let page: Page;
let errors: string[];
const path = "/api/admin/core/outgoing-mail/apps/invoices";
const goto = async (width = 1440, locale = "en") => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto(`${fixture.url}/admin/outgoing-mail/apps?app=invoices&locale=${locale}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const mode = (value: string) => page.locator(`input[name="mode"][value="${value}"]`);
const section = () => page.locator('[data-k2-part="Section"]').first();
const save = () => section().getByRole("button", { name: /^(Save|Speichern)$/ });

beforeAll(async () => {
  fixture = await outgoingMailBrowserFixture();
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
  const sent: unknown[] = [];
  await page.route(`**${path}`, async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: { message: "Synthetic refusal" } });
  });
  for (const value of ["default", "selected", "none"]) {
    await goto();
    await mode(value).check();
    if (value === "selected") await page.getByRole("checkbox", { name: /Newsletter/ }).check();
    await save().click();
    await page.getByText("Synthetic refusal").first().waitFor();
  }
  expect(sent).toEqual([{ mode: "default" }, { mode: "selected", profiles: ["newsletter"] }, { mode: "selected", profiles: [] }]);
});

for (const width of [1440, 390])
  test(`at ${width} px nothing moves while an administrator chooses or saving is refused`, async () => {
    await page.route(`**${path}`, (route) => route.fulfill({ status: 500, json: {} }));
    for (const locale of ["en", "de"]) {
      await goto(width, locale);
      const places = async () => {
        await settled(page);
        return page.locator("main .k2-sec, main .k2-tile-button, main .k2-choice, main .k2-sec .k2-btn").evaluateAll((parts) =>
          parts.map((part) => {
            const box = part.getBoundingClientRect();
            return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
          }),
        );
      };
      await save().scrollIntoViewIfNeeded();
      const before = await places();
      for (const value of ["none", "selected", "default"]) {
        await mode(value).check({ force: true });
        await save().scrollIntoViewIfNeeded();
        expect({ locale, value, places: await places() }).toEqual({ locale, value, places: before });
      }
      await mode("none").focus();
      await page.keyboard.press("ArrowUp");
      expect(await mode("selected").isChecked()).toBe(true);
      await mode("none").check();
      await save().click();
      await section()
        .locator(".k2-fswap")
        .getByText(/was not saved|wurde nicht gespeichert|could not|konnte nicht/i)
        .first()
        .waitFor();
      expect({ locale, places: await places() }).toEqual({ locale, places: before });
      expect(await mode("none").isChecked()).toBe(true);
      expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
    }
    expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
  });
