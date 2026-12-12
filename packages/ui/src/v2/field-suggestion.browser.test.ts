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

/** What reached the owner: each control change by field, and each report of a take-over. */
const owner = (page: Page) =>
  page.evaluate(() => {
    const counter = document.querySelector("[data-writes]")!;
    const words = (name: string) => (counter.getAttribute(name) ?? "").split(" ").filter(Boolean);
    return { writes: words("data-writes"), reports: words("data-reports") };
  });

/** The field whose control has the focus, by its name. */
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest(".k2-field")?.querySelector(".k2-field-name")?.textContent ?? null);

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
        Uhrzeit: ["open", "Vorschlag", "(09:30)"],
        // a select shows the words of the value it is offered
        Lieferant: ["open", "Vorschlag", "Bürobedarf Nord"],
        Belegnummer: ["unsure", "unsicher", "(2026-4471)"],
        Notiz: [
          "differs",
          "KI: Büromaterial für das Lager in der Hafenstraße, Lieferung vom 26. November in zwei Kartons",
          "Für das Lager",
        ],
        Kostenstelle: ["differs", "KI: 4700", "4711"],
        "Fällig am": ["loading", "KI liest …", "(TT.MM.JJJJ)"],
        Zahlungsart: ["accepted", "von KI", "Überweisung"],
        Verwendungszweck: [null, "", "()"],
      });
      // assistive technology hears the suggestion with the field, and "Übernehmen" with the field's name
      const amount = page.getByRole("textbox", { name: "Betrag EUR", exact: true });
      expect(await amount.evaluate((input) => document.getElementById(input.getAttribute("aria-describedby")!)!.textContent)).toBe(
        "Vorschlag von KI: 128,40, nicht übernommen.",
      );
      // a field without a suggestion points at no description
      expect(
        await page.getByRole("textbox", { name: "Verwendungszweck optional", exact: true }).getAttribute("aria-describedby"),
      ).toBeNull();
      await page.getByRole("button", { name: "Übernehmen Belegnummer", exact: true }).waitFor();
      // the value its owner keeps fixed offers nothing to take over
      expect(await page.getByRole("button", { name: /^Übernehmen/ }).count()).toBe(6);
      expect(await page.getByRole("button", { name: "Übernehmen Kostenstelle", exact: true }).count()).toBe(0);
      // the notice says what was read and counts nothing the fields say themselves; it offers the four certain values
      expect(await page.locator(".k2-notice-title").textContent()).toBe("KI hat 8 Felder aus Beleg 2026-4471.pdf gelesen");
      await page.getByRole("button", { name: "Alle übernehmen (4)", exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const width of [1024, 390])
  test(`${width} px: “Alle übernehmen” writes each certain value once through its control, hides keeping its place, and nothing moves`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1500 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page, true);
      const before = await fields(page);
      const notice = () => page.locator(".k2-notice").evaluate((element) => Math.round(element.getBoundingClientRect().height));
      const tall = await notice();
      await page.getByRole("button", { name: "Alle übernehmen (4)", exact: true }).focus();
      // a second press before the amount's owner answered writes nothing again
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page
        .getByText("4 Vorschläge übernommen. 1 unsicherer Wert bleibt offen: Belegnummer.", { exact: true })
        .waitFor({ state: "attached" });
      await page.locator(".k2-field[data-suggest=accepted]", { hasText: "Betrag" }).waitFor();
      await settled(page);
      const after = await fields(page);
      expect(Object.fromEntries(Object.entries(after).map(([name, field]) => [name, [field.state, field.shows]]))).toEqual({
        Betrag: ["accepted", "128,40"],
        Rechnungsdatum: ["accepted", "26.11.2026"],
        Uhrzeit: ["accepted", "09:30"],
        Lieferant: ["accepted", "Bürobedarf Nord"],
        Belegnummer: ["unsure", "(2026-4471)"],
        Notiz: ["differs", "Für das Lager"],
        Kostenstelle: ["differs", "4711"],
        "Fällig am": ["loading", "(TT.MM.JJJJ)"],
        Zahlungsart: ["accepted", "Überweisung"],
        Verwendungszweck: [null, "()"],
      });
      expect(await owner(page)).toEqual({ writes: ["amount", "date", "time", "supplier"], reports: ["amount+date+time+supplier"] });
      for (const name of Object.keys(before)) expect({ name, top: after[name]!.top }).toEqual({ name, top: before[name]!.top });
      // nothing certain is open: the deed hides and keeps its place, and the focus goes on to the value still open
      expect(
        await page
          .locator(".k2-notice-end > .k2-btn")
          .last()
          .evaluate((button) => getComputedStyle(button).visibility),
      ).toBe("hidden");
      expect(await notice()).toBe(tall);
      expect(await focused(page)).toBe("Belegnummer");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("“Übernehmen” writes the value once through its control, puts the focus in it, and a changed value is the person's again", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1000 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page, true);
    // a select's button takes the focus, as a press on its label gives it
    await page.getByRole("button", { name: "Übernehmen Lieferant", exact: true }).click();
    await settled(page);
    expect((await fields(page)).Lieferant).toMatchObject({ state: "accepted", status: "von KI", shows: "Bürobedarf Nord" });
    expect(await focused(page)).toBe("Lieferant");
    await page.getByRole("button", { name: "Übernehmen Uhrzeit", exact: true }).click();
    await settled(page);
    expect(await focused(page)).toBe("Uhrzeit");
    expect((await fields(page)).Uhrzeit).toMatchObject({ state: "accepted", shows: "09:30" });
    // the unsure value is taken over on its own
    await page.getByRole("button", { name: "Übernehmen Belegnummer", exact: true }).click();
    await settled(page);
    const number = page.getByRole("textbox", { name: "Belegnummer", exact: true });
    expect(await number.inputValue()).toBe("2026-4471");
    expect(await focused(page)).toBe("Belegnummer");
    expect((await fields(page)).Belegnummer!.status).toBe("von KI");
    // a quick double press while the owner has not answered yet writes once
    await page.getByRole("button", { name: "Übernehmen Betrag EUR", exact: true }).dblclick();
    await page.locator(".k2-field[data-suggest=accepted]", { hasText: "Betrag" }).waitFor();
    expect(await owner(page)).toEqual({
      writes: ["supplier", "time", "number", "amount"],
      reports: ["supplier", "time", "number", "amount"],
    });
    // a value the person changes is theirs: the suggestion stands beside it again, and an emptied field offers it anew
    await page.getByRole("textbox", { name: "Zahlungsart", exact: true }).fill("Bar");
    await settled(page);
    expect((await fields(page)).Zahlungsart).toMatchObject({ state: "differs", status: "KI: Überweisung" });
    const time = page.getByRole("textbox", { name: "Uhrzeit", exact: true });
    await time.fill("");
    await time.press("Enter");
    await settled(page);
    expect((await fields(page)).Uhrzeit).toMatchObject({ state: "open", status: "Vorschlag", shows: "(09:30)" });
    // the person's own note is taken over only when they ask for it
    await page.getByRole("button", { name: "Übernehmen Notiz", exact: true }).click();
    expect(await page.getByRole("textbox", { name: "Notiz", exact: true }).inputValue()).toBe(
      "Büromaterial für das Lager in der Hafenstraße, Lieferung vom 26. November in zwei Kartons",
    );
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const width of [390, 1024])
  test(`${width} px: a long suggestion beside a narrow field leaves the field's name whole`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await open(page, true);
      // the long note, and a long name beside a long status in a row of two
      const looks = await page.evaluate(() =>
        ["Notiz", "Rechnungsdatum"].map((title) => {
          const field = [...document.querySelectorAll<HTMLElement>(".k2-field")].find(
            (each) => each.querySelector(".k2-field-name")?.textContent === title,
          )!;
          const name = field.querySelector<HTMLElement>(".k2-field-name")!;
          const label = field.querySelector<HTMLElement>(".k2-field-label")!.getBoundingClientRect();
          const status = field.querySelector<HTMLElement>(".k2-field-suggest")!.getBoundingClientRect();
          const button = field.querySelector<HTMLElement>(".k2-field-suggest > .k2-btn")!.getBoundingClientRect();
          return {
            title,
            // one line, not cut, with the status beside it and not over it
            whole: name.scrollWidth <= name.clientWidth + 1 && label.height <= 20 && status.left >= label.right,
            // "Übernehmen" whole and inside the field (its pad reaches 6 px past the end, as a text button's does)
            button: button.width > 60 && button.right <= field.getBoundingClientRect().right + 7,
          };
        }),
      );
      expect(looks).toEqual([
        { title: "Notiz", whole: true, button: true },
        { title: "Rechnungsdatum", whole: true, button: true },
      ]);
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
