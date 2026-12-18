import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-field-source.demo";

// A field says where its value comes from (#6115): read by AI (a violet tint and the AI sign, named with the label),
// to be looked at (an amber edge that an error and the focus still win over) or confirmed (plain).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-field-source"), serverMarkup("../v2-field-source"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page, theme: string, mount: boolean) => {
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root">${markup}</div></body></html>`,
  );
  if (mount) {
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
  }
  await settled(page);
};

/** The ground and the edge of the control under each label, and the colour of a field's message. */
const looks = (page: Page) =>
  page.evaluate(() => {
    const token = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.querySelector(".k2-ui")!.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const fields: Record<string, { ground: string; edge: string; ring: string; message?: string }> = {};
    for (const field of document.querySelectorAll(".k2-field")) {
      const name = field.querySelector(".k2-field-name")!.textContent!;
      const control = field.querySelector(".k2-input") ?? field.querySelector(".k2-radio")!;
      const style = getComputedStyle(control);
      const message = field.querySelector(".k2-field-message");
      fields[name] = {
        ground: style.backgroundColor,
        edge: style.borderTopColor,
        ring: style.boxShadow,
        message: message ? getComputedStyle(message).color : undefined,
      };
    }
    return {
      fields,
      tokens: {
        surface: token("--k2-surface"),
        aiTint: token("--k2-ai-tint"),
        warn: token("--k2-warn-dot"),
        bad: token("--k2-bad"),
        blue: token("--k2-blue"),
        text2: token("--k2-text-2"),
      },
    };
  });

for (const theme of ["light", "dark"])
  for (const mount of [false, true])
    test(`in ${theme}, ${mount ? "mounted" : "as the server sent it"}, each field shows where its value comes from`, async () => {
      const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await open(page, theme, mount);
        const { fields, tokens } = await looks(page);
        const plain = fields.Notiz!;
        expect(plain.ground).toBe(tokens.surface);
        // read by AI: tinted, with a violet edge, the text control and the Select alike
        for (const name of ["Betrag", "Lieferant"]) {
          expect(fields[name]!.ground).toBe(tokens.aiTint);
          expect(fields[name]!.edge).not.toBe(plain.edge);
        }
        expect(fields.Lieferant!.edge).toBe(fields.Betrag!.edge);
        // to be looked at: an amber edge with a ring, also on the open point of a choice, and its hint in the text colour
        for (const name of ["Rechnungsnummer", "Kategorie"]) {
          expect(fields[name]!.edge).toBe(tokens.warn);
          expect(fields[name]!.ring).not.toBe("none");
        }
        expect(fields.Rechnungsnummer!.ground).toBe(tokens.surface);
        expect(fields.Rechnungsnummer!.message).toBe(tokens.text2);
        expect(fields.Notiz!.message).toBeUndefined();
        // an error keeps its own edge and colour
        expect(fields.IBAN!.edge).toBe(tokens.bad);
        expect(fields.IBAN!.ring).toBe("none");
        // confirmed looks as any value does
        expect(fields.Datum).toEqual(plain);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

test("the AI sign ends the label line, after the unit, and assistive technology reads it with the name", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page, "light", true);
    const signs = page.getByRole("img", { name: "Von der KI gelesen", exact: true });
    expect(await signs.count()).toBe(2);
    await page.getByRole("textbox", { name: "Betrag EUR Von der KI gelesen", exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Lieferant Von der KI gelesen", exact: true }).waitFor();
    // only a value read by AI carries the sign
    expect(await page.locator(".k2-field:not([data-src='ai']) .k2-field-label > .k2-icon").count()).toBe(0);
    const line = await page
      .locator(".k2-field-label")
      .first()
      .evaluate((label) => {
        const box = (element: Element) => element.getBoundingClientRect();
        const sign = box(label.querySelector(":scope > .k2-icon")!);
        const unit = box(label.querySelector(":scope > .k2-field-optional")!);
        return { label: box(label), sign, unit };
      });
    expect(Math.abs(line.sign.right - line.label.right)).toBeLessThan(1);
    expect(line.unit.right).toBeLessThanOrEqual(line.sign.left);
    expect(line.sign.height).toBeLessThanOrEqual(line.label.height);
    // the focus wins over the amber edge
    const number = page.getByRole("textbox", { name: "Rechnungsnummer", exact: true });
    await number.focus();
    await settled(page);
    const edge = await page.evaluate(() => {
      const control = document.activeElement!.closest(".k2-input")!;
      const probe = document.createElement("span");
      probe.style.color = "var(--k2-blue)";
      document.body.append(probe);
      const blue = getComputedStyle(probe).color;
      probe.remove();
      return { edge: getComputedStyle(control).borderTopColor, blue };
    });
    expect(edge.edge).toBe(edge.blue);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
