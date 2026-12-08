import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const consent = "Ich bin einverstanden, dass die Werkstatt mich zu diesem Auftrag kontaktiert.";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-public-fields"), serverMarkup("../v2-public-fields")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) =>
  page.evaluate(() => {
    const token = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    const amount = input("amount");
    const consent = input("consent");
    const rowConsent = input("row-consent");
    const height = (element: Element) => element.getBoundingClientRect().height;
    const field = consent.closest(".k2-field")!;
    const message = field.querySelector(".k2-field-message");
    const marks = [...document.querySelectorAll<HTMLInputElement>(".k2-mark-input")].filter(
      (mark) => mark.name !== "plain-consent" && !mark.closest("fieldset"),
    );
    return {
      amount: {
        align: getComputedStyle(amount).textAlign,
        figures: getComputedStyle(amount).fontVariantNumeric,
        unit: getComputedStyle(amount.parentElement!.querySelector(".k2-input-end")!).color,
        defaultAlign: getComputedStyle(input("default")).textAlign,
      },
      // how far the thing at the end stands from the field's outer edge
      ends: Object.fromEntries(
        ["amount", "hours", "symbol", "button"].map((name) => {
          const field = input(name).closest(".k2-input")!;
          const end = field.querySelector(".k2-input-end")!;
          return [name, Math.round((field.getBoundingClientRect().right - end.getBoundingClientRect().right) * 100) / 100];
        }),
      ),
      locked: {
        field: getComputedStyle(input("locked").closest(".k2-input")!).backgroundColor,
        ink: getComputedStyle(input("locked")).color,
        select: getComputedStyle(document.querySelector("fieldset .k2-input[data-select]")!).backgroundColor,
        choice: getComputedStyle(document.querySelector("fieldset .k2-choice")!).opacity,
        chevron: getComputedStyle(document.querySelector("fieldset .k2-input[data-select] > .k2-icon")!).opacity,
        open: getComputedStyle(input("default").closest(".k2-input")!).backgroundColor,
      },
      well: token("--k2-n100"),
      bad: token("--k2-bad"),
      subtle: token("--k2-subtle"),
      marks: marks.map((mark) => ({
        invalid: mark.getAttribute("aria-invalid"),
        border: getComputedStyle(mark.nextElementSibling!).borderTopColor,
      })),
      consent: {
        height: height(field),
        contentHeight: height(consent.closest(".k2-choice")!) + (message ? height(message) + 4 : 0),
        top: field.getBoundingClientRect().top,
        controlTop: consent.closest(".k2-choice")!.getBoundingClientRect().top,
        labels: field.querySelectorAll(".k2-field-label").length,
        role: field.getAttribute("role"),
      },
      plain: {
        height: height(input("plain-consent").closest(".k2-field")!),
        controlHeight: height(input("plain-consent").closest(".k2-choice")!),
      },
      row: {
        fieldTop: rowConsent.closest(".k2-field")!.getBoundingClientRect().top,
        controlTop: rowConsent.closest(".k2-choice")!.getBoundingClientRect().top,
        neighbourTop: input("row-name").closest(".k2-input")!.getBoundingClientRect().top,
      },
    };
  });

for (const width of [1024, 390]) {
  test(`at ${width} px amounts, invalid marks and unlabelled consent agree on server and client and recover`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1200 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
      );
      let server: Awaited<ReturnType<typeof read>> | undefined;
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.addScriptTag({ content: bundle });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const found = await read(page);
        if (mounted) expect(found).toEqual(server!);
        else server = found;
        expect(found.amount.align).toBe("end");
        expect(found.amount.figures).toBe("tabular-nums");
        expect(found.amount.defaultAlign).not.toBe("end");
        expect(found.amount.unit).toBe(found.subtle);
        // a unit in words or as a symbol keeps the field's 12 px and its 1 px edge; a button reaches 8 px into them
        expect(found.ends).toEqual({ amount: 13, hours: 13, symbol: 13, button: 5 });
        // a group locked as a whole shows every field in it as locked
        expect(found.locked).toMatchObject({ field: found.well, ink: found.subtle, select: found.well, choice: "0.5", chevron: "0.5" });
        expect(found.locked.open).not.toBe(found.well);
        expect(found.marks.length).toBe(7);
        expect(found.marks.every((mark) => mark.invalid === "true" && mark.border === found.bad)).toBe(true);
        expect(found.consent.labels).toBe(0);
        expect(found.consent.role).toBeNull();
        expect(found.consent.height).toBe(found.consent.contentHeight);
        expect(found.consent.top).toBe(found.consent.controlTop);
        expect(found.plain.height).toBe(found.plain.controlHeight);
        if (width === 1024) expect(Math.abs(found.row.controlTop - found.row.neighbourTop)).toBeLessThanOrEqual(0.5);
        else expect(found.row.fieldTop).toBe(found.row.controlTop);
        const box = page.getByRole("checkbox", { name: consent, exact: true });
        expect(await box.count()).toBe(1);
        const described = await box.getAttribute("aria-describedby");
        expect(await page.locator(`[id="${described}"]`).textContent()).toContain("Bitte bestätige das");
      }
      // a wrong field that has the focus shows the focus' own edge, which reads at 3:1 on its ground
      await page.locator('input[name="wrong"]').focus();
      await settled(page);
      const focus = await page.evaluate(() => {
        const field = document.querySelector('input[name="wrong"]')!.closest(".k2-input")!;
        const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const light = (value: string) =>
          rgb(value)
            .map((channel) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4))
            .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
        const style = getComputedStyle(field);
        const [a, b] = [light(style.borderTopColor), light(style.backgroundColor)];
        return { border: style.borderTopColor, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
      });
      expect(focus.border).not.toBe((await read(page)).bad);
      expect(focus.ratio).toBeGreaterThanOrEqual(3);
      await page.locator('input[name="wrong"]').blur();
      await page.getByRole("button", { name: "Fehler wechseln" }).click();
      await settled(page);
      expect(await page.locator('.k2-mark-input[aria-invalid="true"]').count()).toBe(0);
      expect(await page.getByRole("checkbox", { name: consent, exact: true }).getAttribute("aria-describedby")).toBeNull();
      const valid = await read(page);
      expect(valid.consent.height).toBe(valid.consent.contentHeight);
      expect(valid.marks.every((mark) => mark.invalid === null && mark.border !== valid.bad)).toBe(true);
      await page.getByRole("button", { name: "Fehler wechseln" }).click();
      await settled(page);
      expect((await read(page)).marks.every((mark) => mark.invalid === "true" && mark.border === valid.bad)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}
