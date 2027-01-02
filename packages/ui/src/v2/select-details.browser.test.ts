import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const onest = readFileSync(resolve(import.meta.dir, "../../dist/onest.css"), "utf8").replace(
  /url\((["']?)(\.\/[^"')]+)\1\)/g,
  (_, _quote: string, file: string) =>
    `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
);
const fonts = `${onest}\n${inlineIconSheet()}`;
let browser: Browser;
let bundle: string;
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-select-details-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-select-details.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-select-details.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Pins only `Date` in the page, for the code that runs after it; timers and frames stay real. */
const pinDate = (at: number) => {
  const RealDate = Date;
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: ids survive hydration and activation; option details remain separate from the value`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}#root>form{display:contents}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await settled(page);
        const ids = ["delivery-service", "delivery-day", "delivery-handover"];
        const before = await Promise.all(ids.map((id) => page.locator(`#${id}`).boundingBox()));
        expect(await page.getByRole("combobox", { name: "Service", exact: true }).getAttribute("id")).toBe("delivery-service");
        expect(await page.getByRole("textbox", { name: "Delivery day", exact: true }).getAttribute("id")).toBe("delivery-day");
        expect(await page.getByRole("radiogroup", { name: "Handover", exact: true }).getAttribute("id")).toBe("delivery-handover");
        expect(await page.getByRole("textbox", { name: "Reference day", exact: true }).getAttribute("id")).toBe("reference-day");
        for (const name of ["Delivery day", "Reference day", "Review day"]) {
          const input = page.getByRole("textbox", { name, exact: true });
          const label = input.locator("xpath=ancestor::div[@data-k2-part='Field']").locator("label.k2-field-label");
          expect(await label.getAttribute("for")).toBe(await input.getAttribute("id"));
          await label.click();
          expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
        }
        const uniqueIds = () =>
          page.locator("[id]").evaluateAll((els) => els.map((el) => el.id).filter((id, i, all) => all.indexOf(id) !== i));
        expect(await uniqueIds()).toEqual([]);
        await page.evaluate(pinDate, Date.parse("2026-12-10T12:00:00Z"));
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await Promise.all(ids.map((id) => page.locator(`#${id}`).boundingBox()))).toEqual(before);
        const day = page.locator("#delivery-day");
        const dayField = day.locator("xpath=ancestor::div[@data-k2-part='Field']");
        await dayField.locator(".k2-field-label").click();
        expect(await day.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await day.getAttribute("aria-invalid")).toBe("true");
        const dayDescription = await day.getAttribute("aria-describedby");
        expect(await page.locator(`[id="${dayDescription}"]`).innerText()).toBe("Confirm the delivery day.");
        expect(await page.locator("#locked-service").isDisabled()).toBe(true);
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `controls-ready-light-${width}.png`) });
        }
        const service = page.locator("#delivery-service");
        await service.focus();
        await service.press("ArrowDown");
        const standard = page.getByRole("option", { name: "Standard", exact: true });
        await standard.waitFor();
        expect(await service.count()).toBe(1);
        expect(await service.getAttribute("aria-expanded")).toBe("true");
        const contentId = await service.getAttribute("aria-controls");
        expect(await page.locator(`[id="${contentId}"]`).getAttribute("role")).toBe("listbox");
        expect(await service.innerText()).toBe("Standard");
        expect(
          await standard.evaluate((element) =>
            element
              .getAttribute("aria-describedby")
              ?.split(" ")
              .map((id) => document.getElementById(id)?.textContent)
              .join(" "),
          ),
        ).toBe("A scheduled delivery during the working week. 3–5 days");
        const weekend = page.getByRole("option", { name: "Weekend", exact: true });
        expect(await weekend.getAttribute("aria-disabled")).toBe("true");
        await settled(page);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `options-open-light-${width}.png`) });
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        expect(await service.innerText()).toBe("Express");
        expect(await service.getAttribute("id")).toBe("delivery-service");
        await settled(page);
        expect(await Promise.all(ids.map((id) => page.locator(`#${id}`).boundingBox()))).toEqual(before);
        const formData = () => page.evaluate(() => [...new FormData(document.querySelector<HTMLFormElement>("#delivery-form")!).entries()]);
        expect(await formData()).toContainEqual(["service", "express"]);
        await page.locator("#delivery-extras").click();
        await page.getByRole("option", { name: "Signature", exact: true }).click();
        await page.keyboard.press("Escape");
        expect(await page.locator("#delivery-extras").innerText()).toBe("Tracking, Signature");
        expect(await formData()).toContainEqual(["extras", "signature"]);
        await day.fill("12/24/2026");
        await day.press("Tab");
        expect(await formData()).toContainEqual(["day", "2026-12-24"]);
        await page.locator("#delivery-handover").getByRole("radio", { name: "At reception", exact: true }).check();
        expect(await formData()).toContainEqual(["handover", "At reception"]);
        expect(await page.locator("#delivery-notices").getAttribute("role")).toBe("group");
        await page.getByRole("option", { name: "Noah Reed", exact: true }).waitFor();
        expect(await uniqueIds()).toEqual([]);
        const groups = await page
          .locator(".k2-lookup [role=group]")
          .evaluateAll((els) =>
            els.map((el) => ({ label: el.getAttribute("aria-labelledby"), heading: el.querySelector(".k2-opt-head")?.id })),
          );
        expect(groups.length).toBe(2);
        for (const group of groups) {
          expect(group.label).toBe(group.heading ?? null);
          expect(group.heading).toBeTruthy();
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
