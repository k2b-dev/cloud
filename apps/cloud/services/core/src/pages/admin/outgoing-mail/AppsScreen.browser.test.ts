import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { inSight } from "../../../../../../../../packages/ui/test/dialog-places";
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
    await page.getByText("Could not change access", { exact: true }).first().waitFor();
  }
  expect(sent).toEqual([{ mode: "default" }, { mode: "selected", profiles: ["newsletter"] }, { mode: "selected", profiles: [] }]);
});

for (const width of [1440, 390])
  test(`at ${width} px nothing moves while an administrator chooses or saving is refused`, async () => {
    let refusal: unknown = {};
    let status = 500;
    const refuse = (route: Route) => (refusal === "lost" ? route.abort() : route.fulfill({ status, json: refusal }));
    await page.route(`**${path}`, refuse);
    await page.route(`**${path}/log-access`, refuse);
    for (const locale of ["en", "de"]) {
      await goto(width, locale);
      const places = async () => {
        await settled(page);
        return page.locator("main .k2-sec, main .k2-tile-button, main .k2-choice, main .k2-sec .k2-btn").evaluateAll((parts) =>
          parts.flatMap((part) => {
            const box = part.getBoundingClientRect();
            // the phone's own parts have no size in a wide window
            if (!box.width) return [];
            // from the first part, because a reason in the lower form scrolls the page
            const top = box.top - parts[0]!.getBoundingClientRect().top;
            return [box.left, top, box.width, box.height].map(Math.round).join(" ");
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
      // the reasons the server names have their room too, its own words never show, and each reason is in sight
      for (const [code, says] of [
        ["profile_unknown", /no longer exists|gibt es nicht mehr/],
        ["invalid_profile", /entries are not valid|Angaben sind ungültig/],
        ["other", /^(Could not change access|Der Zugriff konnte nicht geändert werden)$/],
        // a reason without words of its own stands behind the general sentence, cut to the room there is
        ["new_rule", /^(Could not change access|Der Zugriff konnte nicht geändert werden): Internal words .*…$/],
        ["lost", /^(No connection to the server|Keine Verbindung zum Server)\. .*\.$/],
      ] as const) {
        status = code === "new_rule" ? 400 : 500;
        refusal = code === "lost" ? "lost" : { code, message: `Internal words ${"and more ".repeat(40)}` };
        await save().click();
        const reason = section().locator(".k2-fswap [role=none]:not(:disabled)").getByText(says);
        await reason.waitFor();
        expect({ locale, code, seen: await inSight(reason), places: await places() }).toEqual({ locale, code, seen: true, places: before });
      }
      // the form for the send log below it keeps its button in place too
      const log = page.locator('[data-k2-part="Section"]').last();
      for (const [code, says] of [
        [
          "bad_input",
          /^(Could not change send log access|Der Zugriff aufs Sendeprotokoll konnte nicht geändert werden): Internal words .*…$/,
        ],
        ["lost", /^(No connection to the server|Keine Verbindung zum Server)\. .*\.$/],
        ["other", /^(Could not change send log access|Der Zugriff aufs Sendeprotokoll konnte nicht geändert werden)$/],
      ] as const) {
        status = code === "bad_input" ? 400 : 500;
        refusal = code === "lost" ? "lost" : { code, message: `Internal words ${"and more ".repeat(40)}` };
        await log.getByRole("button", { name: /^(Save|Speichern)$/ }).click();
        const reason = log.locator(".k2-fswap [role=none]:not(:disabled)").getByText(says);
        await reason.waitFor();
        expect({ locale, code, seen: await inSight(reason), places: await places() }).toEqual({ locale, code, seen: true, places: before });
      }
      refusal = {};
      await save().click();
      await section()
        .locator(".k2-fswap [role=none]:not(:disabled)")
        .getByText(/^(Could not change access|Der Zugriff konnte nicht geändert werden)$/)
        .waitFor();
      // read in the forms: what was announced to a screen reader stays outside them for a moment
      expect(await page.locator("main .k2-sec").getByText("and more").count()).toBe(0);
      expect(await mode("none").isChecked()).toBe(true);
      expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
    }
    expect(errors.filter((error) => !/500|400|ERR_FAILED|Blocked/.test(error))).toEqual([]);
  });
