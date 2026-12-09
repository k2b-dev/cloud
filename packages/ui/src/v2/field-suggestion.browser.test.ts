import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-field-suggestion.demo";

// A field shows a value AI proposes beside its name and in its empty control, and only "Übernehmen" makes it the value
// (#6112). "Alle übernehmen" takes the certain ones of empty fields and never writes over the person's value or an
// unsure one; nothing moves when a value is taken over.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([
    demoBundle("../v2-field-suggestion"),
    serverMarkup("../v2-field-suggestion"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page, mount: boolean, theme = "light") => {
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root">${markup}</div></body></html>`,
  );
  if (mount) {
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
  }
  await settled(page);
};

/** Per field: the words beside its name, its state, what the control shows when empty, and where the control stands. */
const fields = (page: Page) =>
  page.evaluate(() => {
    const found: Record<string, { status: string; state: string | null; shows: string; top: number }> = {};
    for (const field of document.querySelectorAll(".k2-field")) {
      const name = field.querySelector(".k2-field-name")!.textContent!;
      const words = field.querySelector(".k2-field-suggest-words");
      const input = field.querySelector<HTMLInputElement>(".k2-input > input:not([type=hidden])");
      const select = field.querySelector(".k2-input-value");
      found[name] = {
        status: words?.textContent ?? "",
        state: field.getAttribute("data-suggest"),
        shows: input ? input.value || `(${input.placeholder})` : (select?.textContent ?? ""),
        top: Math.round(field.querySelector(".k2-input")!.getBoundingClientRect().top),
      };
    }
    return found;
  });

for (const mount of [false, true])
  test(`${mount ? "mounted" : "as the server sent it"}, each field shows its suggestion beside its name and in its empty control`, async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1000 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page, mount);
      const found = await fields(page);
      expect(Object.fromEntries(Object.entries(found).map(([name, field]) => [name, [field.state, field.status, field.shows]]))).toEqual({
        Betrag: ["open", "Vorschlag", "(128,40)"],
        Rechnungsdatum: ["open", "Vorschlag", "(26.11.2026)"],
        Lieferant: ["open", "Vorschlag", "Bürobedarf Nord"],
        Belegnummer: ["unsure", "unsicher", "(2026-4471)"],
        Notiz: ["differs", "KI: Büromaterial", "Für das Lager"],
        "Fällig am": ["loading", "KI liest …", "(TT.MM.JJJJ)"],
        Zahlungsart: ["accepted", "von KI", "Überweisung"],
        Verwendungszweck: [null, "", "()"],
      });
      // assistive technology hears the suggestion with the field, and "Übernehmen" with the field's name
      const amount = page.getByRole("textbox", { name: "Betrag EUR", exact: true });
      expect(await amount.getAttribute("aria-describedby")).toBeTruthy();
      expect(await amount.evaluate((input) => document.getElementById(input.getAttribute("aria-describedby")!)!.textContent)).toBe(
        "Vorschlag von KI: 128,40, nicht übernommen.",
      );
      await page.getByRole("button", { name: "Übernehmen Belegnummer", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: /^Übernehmen/ }).count()).toBe(5);
      // the notice counts them and offers the three certain values of empty fields
      await page.getByText("KI hat 6 Felder gelesen · 1 übernommen · 3 offen · 1 unsicher", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Alle übernehmen (3)", exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("“Alle übernehmen” takes the certain values of empty fields over, keeps the focus, and nothing moves", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1000 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page, true);
    const before = await fields(page);
    const all = page.getByRole("button", { name: "Alle übernehmen (3)", exact: true });
    await all.focus();
    await all.press("Enter");
    await page
      .getByText("3 Vorschläge übernommen. 1 unsicherer Wert bleibt offen: Belegnummer.", { exact: true })
      .waitFor({ state: "attached" });
    await settled(page);
    const after = await fields(page);
    expect(Object.fromEntries(Object.entries(after).map(([name, field]) => [name, [field.state, field.shows]]))).toEqual({
      Betrag: ["accepted", "128,40"],
      Rechnungsdatum: ["accepted", "26.11.2026"],
      Lieferant: ["accepted", "Bürobedarf Nord"],
      Belegnummer: ["unsure", "(2026-4471)"],
      Notiz: ["differs", "Für das Lager"],
      "Fällig am": ["loading", "(TT.MM.JJJJ)"],
      Zahlungsart: ["accepted", "Überweisung"],
      Verwendungszweck: [null, "()"],
    });
    for (const name of Object.keys(before)) expect({ name, top: after[name]!.top }).toEqual({ name, top: before[name]!.top });
    // nothing certain is open: the button stays, keeps the focus and says why
    const none = page.getByRole("button", { name: "Alle übernehmen (0)", exact: true });
    expect(await none.evaluate((button) => button === document.activeElement)).toBe(true);
    await page.getByText("4 übernommen · 1 unsicher", { exact: false }).waitFor();
    // the unsure value is taken over on its own, and the focus goes on in its control
    await page.getByRole("button", { name: "Übernehmen Belegnummer", exact: true }).click();
    await settled(page);
    const number = page.getByRole("textbox", { name: "Belegnummer", exact: true });
    expect(await number.inputValue()).toBe("2026-4471");
    expect(await number.evaluate((input) => input === document.activeElement)).toBe(true);
    expect((await fields(page)).Belegnummer!.status).toBe("von KI");
    // the person's own note is taken over only when they ask for it
    await page.getByRole("button", { name: "Übernehmen Notiz", exact: true }).click();
    expect(await page.getByRole("textbox", { name: "Notiz", exact: true }).inputValue()).toBe("Büromaterial");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const theme of ["light", "dark"])
  test(`in ${theme} an open control is tinted, an unsure one has the amber edge, one being read is a dashed well`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 1000 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page, true, theme);
      const looks = await page.evaluate(() => {
        const token = (name: string) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${name})`;
          document.querySelector(".k2-ui")!.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        };
        const control = (state: string) => getComputedStyle(document.querySelector(`.k2-field[data-suggest="${state}"] .k2-input`)!);
        return {
          open: control("open").backgroundColor === token("--k2-ai-tint"),
          unsure: control("unsure").borderTopColor === token("--k2-warn-dot"),
          loading: control("loading").borderTopStyle,
          accepted: control("accepted").backgroundColor === token("--k2-surface"),
          // the status stands in the label line: the name and its status share one 20 px line
          line: [...document.querySelectorAll(".k2-field[data-suggest] .k2-field-suggest")].every((status) => {
            const label = status.parentElement!.querySelector(".k2-field-label")!.getBoundingClientRect();
            const box = status.getBoundingClientRect();
            return Math.abs(box.top - label.top) < 1 && box.height <= 20 && box.left >= label.right;
          }),
        };
      });
      expect(looks).toEqual({ open: true, unsure: true, loading: "dashed", accepted: true, line: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
