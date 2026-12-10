import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-date-disabled.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-date-hydration-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-date-disabled.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-date-disabled.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const pinDate = (page: Page) =>
  page.evaluate(() => {
    const RealDate = Date;
    const at = Date.UTC(2026, 11, 10, 12);
    class FixedDate extends RealDate {
      constructor(...args: ConstructorParameters<DateConstructor> | []) {
        if (args.length === 0) super(at);
        else super(...(args as ConstructorParameters<DateConstructor>));
      }
      static override now() {
        return at;
      }
    }
    globalThis.Date = FixedDate as DateConstructor;
  });

for (const width of [1440, 390])
  test(`${width}: inline lookup edges align and embedded calendar focus belongs to the field`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await pinDate(page);
    try {
      const { html, script } = server();
      await page.setContent(
        `<!doctype html><html lang="en"><head>${script}<style>${css}\n${fonts}</style><style>body{margin:0}#root{display:flex;height:100vh}#root>form{display:contents}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      await settled(page);
      const lookup = page.locator('[data-k2-part="Lookup"]');
      const field = lookup.locator("..");
      const search = lookup.locator(".k2-lookup-search");
      const label = field.locator(".k2-field-label");
      expect((await search.boundingBox())!.x).toBeCloseTo((await label.boundingBox())!.x, 1);
      expect((await search.boundingBox())!.width).toBeCloseTo((await lookup.boundingBox())!.width, 1);
      const date = page.locator('[data-k2-part="DateInput"]').nth(2);
      const button = date.getByRole("button");
      await button.focus();
      await settled(page);
      const focus = await button.evaluate((element) => {
        const style = getComputedStyle(element);
        const parent = getComputedStyle(element.closest(".k2-input")!);
        return {
          shadow: style.boxShadow,
          outline: style.outlineStyle,
          border: style.borderColor,
          color: style.color,
          parentShadow: parent.boxShadow,
        };
      });
      expect(focus.shadow).toBe("none");
      expect(focus.outline).toBe("none");
      expect(focus.border).toBe("rgba(0, 0, 0, 0)");
      expect(focus.parentShadow).not.toBe("none");
      if (process.env.UI_FEATURE_SHOTS) {
        mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
        await page
          .locator(".k2-scroll")
          .first()
          .evaluate((element) => {
            element.scrollTop = 0;
          });
        await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `04-6240-datum-light-${width}.png`) });
        await lookup.scrollIntoViewIfNeeded();
        await settled(page);
        await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `04-6240-weitere-light-${width}.png`) });
      }
    } finally {
      await page.close();
    }
  });

for (const width of [1440, 390])
  test(`${width}: unlocking reconciles an interrupted date draft before an immediate form submission`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    await pinDate(page);
    try {
      const { html, script } = server();
      await page.setContent(
        `<!doctype html><html lang="en"><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}#root>form{display:contents}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      await settled(page);
      await page.evaluate(() => window.__setDateDisabled?.(false));
      let submitted = 0;
      for (const [name, expected] of [
        ["delivery", "2026-12-24"],
        ["appointment", "2026-12-24T09:30"],
      ]) {
        const input =
          name === "delivery"
            ? page.getByRole("textbox", { name: "Delivery date", exact: true })
            : page.getByRole("group", { name: "Appointment", exact: true }).last().getByRole("textbox", { name: "Day", exact: true });
        await input.fill("12/24/2026");
        expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.evaluate(() => {
          window.__setDateDisabled?.(false);
          document.querySelector<HTMLFormElement>("#dates")!.requestSubmit();
        });
        expect(await page.evaluate(() => window.__dateSubmits)).toBe(++submitted);
        expect(await page.locator(`input[type=hidden][name=${name}]`).inputValue()).toBe(expected!);
        await input.fill("not a date");
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.evaluate(() => {
          window.__setDateDisabled?.(false);
          document.querySelector<HTMLFormElement>("#dates")!.requestSubmit();
        });
        expect(await page.evaluate(() => window.__dateSubmits)).toBe(submitted);
        expect(await input.inputValue()).toBe("not a date");
        expect(await input.evaluate((el) => (el as HTMLInputElement).validity.valid)).toBe(false);
        await input.fill("12/24/2026");
        await input.press("Tab");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

for (const width of [1440, 390])
  test(`${width}: unlocking reconciles interrupted standalone and appointment time drafts before submission`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    await pinDate(page);
    try {
      const { html, script } = server();
      await page.setContent(
        `<!doctype html><html lang="en"><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}#root>form{display:contents}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      await settled(page);
      await page.evaluate(() => window.__setDateDisabled?.(false));
      let submitted = 0;
      for (const [name, expected] of [
        ["time", "14:45"],
        ["appointment", "2026-12-18T14:45"],
      ]) {
        const input =
          name === "time"
            ? page.getByRole("textbox", { name: "Dispatch time", exact: true })
            : page.getByRole("group", { name: "Appointment", exact: true }).last().getByRole("textbox", { name: "Time", exact: true });
        await input.fill("2:45 pm");
        expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.evaluate(() => {
          window.__setDateDisabled?.(false);
          document.querySelector<HTMLFormElement>("#dates")!.requestSubmit();
        });
        expect(await page.evaluate(() => window.__dateSubmits)).toBe(++submitted);
        expect(await page.locator(`input[type=hidden][name=${name}]`).inputValue()).toBe(expected!);
        await input.fill("not a time");
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.evaluate(() => {
          window.__setDateDisabled?.(false);
          document.querySelector<HTMLFormElement>("#dates")!.requestSubmit();
        });
        expect(await page.evaluate(() => window.__dateSubmits)).toBe(submitted);
        expect(await input.inputValue()).toBe("not a time");
        expect(await input.evaluate((element) => (element as HTMLInputElement).validity.valid)).toBe(false);
        await input.fill("2:45 pm");
        await input.press("Tab");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: field locks controls and date submission; enabling restores the calendar`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
      page.setDefaultTimeout(3000);
      await pinDate(page);
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}#root>form{display:contents}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await settled(page);
        const owners = page.getByRole("searchbox", { name: "Search Owners", exact: true });
        expect(await owners.isDisabled()).toBe(true);
        expect(await page.getByRole("option", { name: "Ada Brook", exact: true }).getAttribute("aria-disabled")).toBe("true");
        const before = await page.getByRole("textbox", { name: "Delivery date" }).boundingBox();
        const ownersBefore = await owners.boundingBox();
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await page.getByRole("textbox", { name: "Delivery date" }).boundingBox()).toEqual(before);
        expect(await owners.boundingBox()).toEqual(ownersBefore);
        expect(await owners.isDisabled()).toBe(true);
        const lee = page.getByRole("option", { name: "Lee Rowan", exact: true });
        await lee.waitFor();
        expect(await lee.getAttribute("aria-disabled")).toBe("true");
        const delivery = page.getByRole("textbox", { name: "Delivery date" });
        expect(await delivery.isDisabled()).toBe(true);
        expect(await page.getByRole("textbox", { name: "Locked date" }).isDisabled()).toBe(true);
        expect(await page.getByRole("textbox", { name: "Start date" }).isDisabled()).toBe(false);
        const date = page.locator('[data-k2-part="DateInput"]').first();
        expect(await date.getByRole("button").isDisabled()).toBe(true);
        for (const name of ["Appointment", "Locked appointment"]) {
          const pair = page.getByRole("group", { name, exact: true }).last();
          expect(await pair.getByRole("textbox", { name: "Day", exact: true }).isDisabled()).toBe(true);
          expect(await pair.getByRole("textbox", { name: "Time", exact: true }).isDisabled()).toBe(true);
          expect(await pair.getByRole("button").isDisabled()).toBe(true);
        }
        expect(await page.getByRole("radio", { name: "PDF", exact: true }).isDisabled()).toBe(true);
        expect(await page.getByRole("link", { name: "Email", exact: true }).getAttribute("href")).toBeNull();
        expect(await page.getByRole("link", { name: "Email", exact: true }).getAttribute("aria-disabled")).toBe("true");
        expect(await page.getByRole("link", { name: "Email", exact: true }).getAttribute("tabindex")).toBe("-1");
        const formula = page.locator('[data-k2-part="CodeField"]');
        expect(await formula.getAttribute("data-disabled")).toBe("");
        expect(await formula.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
          await date.evaluate((el) => getComputedStyle(el).backgroundColor),
        );
        expect(await page.getByRole("button", { name: "Review project" }).isEnabled()).toBe(true);
        const description = await delivery.getAttribute("aria-describedby");
        expect(await page.locator(`[id="${description}"]`).textContent()).toBe("Available after the project is approved.");
        for (const name of ["Project name", "Dispatch time", "Maker", "Formula"])
          expect(await page.getByRole(name === "Maker" ? "combobox" : "textbox", { name, exact: true }).isDisabled()).toBe(true);
        expect(await page.getByRole("checkbox", { name: "Send updates" }).isDisabled()).toBe(true);
        const names = () => page.evaluate(() => [...new FormData(document.querySelector<HTMLFormElement>("#dates")!).keys()]);
        expect(await names()).toEqual(["start"]);
        // Tab reaches only the page action, label action and the enabled start date/calendar.
        await page.getByRole("button", { name: "Toggle availability" }).focus();
        for (let step = 0; step < 8; step++) {
          await page.keyboard.press("Tab");
          expect(await page.evaluate(() => document.activeElement?.closest("[data-disabled], [aria-disabled=true]") !== null)).toBe(false);
        }
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `date-disabled-light-${width}.png`) });
          await formula.scrollIntoViewIfNeeded();
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `code-field-disabled-light-${width}.png`) });
          await owners.scrollIntoViewIfNeeded();
          await settled(page);
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `lookup-disabled-light-${width}.png`) });
          await page
            .locator(".k2-scroll")
            .first()
            .evaluate((el) => {
              el.scrollTop = 0;
            });
        }
        await page.evaluate(() => window.__setDateDisabled?.(false));
        expect(await delivery.isEnabled()).toBe(true);
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `date-enabled-light-${width}.png`) });
          await formula.scrollIntoViewIfNeeded();
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `code-field-enabled-light-${width}.png`) });
          await owners.scrollIntoViewIfNeeded();
          await settled(page);
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `lookup-enabled-light-${width}.png`) });
          await page
            .locator(".k2-scroll")
            .first()
            .evaluate((el) => {
              el.scrollTop = 0;
            });
        }
        expect(await page.getByRole("radio", { name: "PDF", exact: true }).isEnabled()).toBe(true);
        expect(await page.getByRole("link", { name: "Email", exact: true }).getAttribute("href")).toBe("#email");
        const regions = page.getByRole("combobox", { name: "Regions", exact: true });
        // A lock arriving before lazy activation cancels the queued opening too.
        await regions.evaluate((el) => {
          (el as HTMLButtonElement).click();
          window.__setDateDisabled?.(true);
        });
        expect(await regions.isDisabled()).toBe(true);
        await page.locator("[data-slot=select-content]:visible").waitFor({ state: "hidden" });
        await page.evaluate(() => window.__setDateDisabled?.(false));
        await regions.click();
        await page.locator("[data-slot=select-content]:visible").waitFor();
        await page.keyboard.press("Escape");
        const enabledPair = page.getByRole("group", { name: "Appointment", exact: true }).last();
        expect(await enabledPair.getByRole("textbox", { name: "Day", exact: true }).isEnabled()).toBe(true);
        expect(await enabledPair.getByRole("textbox", { name: "Time", exact: true }).isEnabled()).toBe(true);
        const recipients = page.getByRole("combobox", { name: "Recipients", exact: true });
        await recipients.fill("unfinished-address");
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.evaluate(() => document.querySelector<HTMLFormElement>("#dates")!.requestSubmit());
        expect(await page.evaluate(() => window.__dateSubmits)).toBe(1);
        await page.evaluate(() => window.__setDateDisabled?.(false));
        await recipients.fill("");
        expect(await names()).toContain("delivery");
        expect(await names()).toContain("appointment");
        expect(await names()).toContain("time");
        expect(await names()).not.toContain("locked");
        // Select replaces its SSR trigger with its lazy behaviour after first use; the field lock must survive it.
        await page.getByRole("combobox", { name: "Priority", exact: true }).click();
        await page.locator("[data-slot=select-content]:visible").waitFor();
        await page.keyboard.press("Escape");
        await delivery.fill("12/22/2026");
        await delivery.press("Tab");
        expect(await page.locator('input[name="delivery"]').inputValue()).toBe("2026-12-22");
        await delivery.press("Alt+ArrowDown");
        await page.locator(".k2-dpop").waitFor();
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.locator(".k2-dpop").waitFor({ state: "hidden" });
        expect(await delivery.isDisabled()).toBe(true);
        expect(await page.getByRole("combobox", { name: "Priority", exact: true }).isDisabled()).toBe(true);
        expect(await regions.isDisabled()).toBe(true);
        expect(await names()).toEqual(["start"]);
        const code = page.getByRole("textbox", { name: "Formula", exact: true });
        await page.evaluate(() => {
          window.__setCodeCompletion?.(true);
          window.__replaceCode?.();
        });
        expect(await page.locator('[data-k2-part="CodeField.popup"]').count()).toBe(0);
        expect(await code.getAttribute("aria-controls")).toBeNull();
        expect(await code.inputValue()).toBe("quantity * price");
        await page.evaluate(() => window.__setDateDisabled?.(false));
        await code.scrollIntoViewIfNeeded();
        await code.focus();
        await page.getByRole("option", { name: "total", exact: true }).waitFor();
        await settled(page);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `completion-enabled-light-${width}.png`) });
        await page.evaluate(() => window.__setDateDisabled?.(true));
        await page.getByRole("option", { name: "total", exact: true }).waitFor({ state: "hidden" });
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `completion-disabled-light-${width}.png`) });
        await page.keyboard.press("Enter");
        await page.evaluate(() => window.__replaceCode?.());
        expect(await page.evaluate(() => window.__codeCompletions)).toBe(0);
        expect(await code.inputValue()).toBe("quantity * price");
        await page.evaluate(() => window.__setDateDisabled?.(false));
        await page.getByRole("option", { name: "total", exact: true }).click();
        expect(await code.inputValue()).toBe("total");
        expect(await page.evaluate(() => window.__codeCompletions)).toBe(1);
        await page.evaluate(() => window.__setCodeCompletion?.(false));
        // Lookup inherits the lock at hydration, after it was searchable, and restores search and choice when unlocked.
        await owners.fill("Lee");
        await lee.waitFor();
        await page.evaluate(() => window.__setDateDisabled?.(true));
        expect(await owners.isDisabled()).toBe(true);
        expect(await lee.getAttribute("aria-disabled")).toBe("true");
        await lee.dispatchEvent("click");
        await lee.dispatchEvent("keydown", { key: " " });
        expect(await page.evaluate(() => window.__lookupChanges)).toBe(0);
        await page.evaluate(() => window.__setDateDisabled?.(false));
        expect(await owners.isEnabled()).toBe(true);
        await owners.fill("");
        await lee.focus();
        await lee.press("Space");
        expect(await lee.getAttribute("aria-selected")).toBe("true");
        expect(await page.evaluate(() => window.__lookupChanges)).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
