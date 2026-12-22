import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-combobox.client";
import { lookupTiming } from "./lookup-search";
import { measureV2Layout } from "./testing";

// A text field that suggests while a person types (Combobox, test/v2-combobox.client.tsx): the focus stays in the
// field while ↓ and ↑ mark a suggestion (`aria-activedescendant`), Enter takes it, Escape closes the list and a second
// Escape puts back the last text taken, Tab leaves and takes no marked suggestion. "Leeren" empties the field and gives the focus back; it keeps its place
// while the field is empty. Without `allowCustom` a text no one chose goes back to the last one. Keys of an input
// method's composition never choose. Opening the list moves nothing.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-combobox.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const changes = (page: Page) => page.evaluate(() => window.__k2ComboChanges!.splice(0));
const brand = (page: Page) => page.getByRole("combobox", { name: "Marke" });
/** The brand field's "Leeren"; `includeHidden` finds it also while the empty field keeps it unseen. */
const brandClear = (page: Page) =>
  page.locator("[data-k2-part='Combobox']").first().getByRole("button", { name: "Leeren", includeHidden: true });
const options = (page: Page) => page.getByRole("option").allTextContents();
/** Escape twice: the first closes the list (or, on a closed one, goes back), the second goes back to the last text taken. */
const goBack = async (page: Page) => {
  await page.keyboard.press("Escape");
  await settled(page);
  await page.keyboard.press("Escape");
};
/** Types and waits until the suggestions for the typed text are there. */
const typeAndWait = async (page: Page, text: string) => {
  await brand(page).pressSequentially(text);
  await page.waitForFunction((typed) => window.__k2Loads!.includes(typed), text);
  await page.getByRole("listbox").waitFor({ state: "visible" });
  await settled(page);
};

for (const width of [1440, 390])
  test(`${width} px: typing suggests; ↓ marks one with the focus in the field, Enter takes it; opening moves nothing`, async () => {
    await withPage(width, async (page) => {
      const field = brand(page);
      const before = await page.evaluate(() =>
        [...document.querySelectorAll(".k2-input, .k2-text")].map((element) => JSON.stringify(element.getBoundingClientRect())),
      );
      expect(await field.getAttribute("aria-expanded")).not.toBe("true");
      await field.focus();
      await typeAndWait(page, "Hol");
      // the app was asked once, after typing paused
      expect(await page.evaluate(() => window.__k2Loads)).toEqual(["Hol"]);
      expect(await field.getAttribute("aria-expanded")).toBe("true");
      expect(await options(page)).toEqual(["Holzwerk BrandtMöbel", "HolzlandBaumarkt", "Hollandia"]);
      // the list stands over the page: no field and no text moved
      expect(
        await page.evaluate(() =>
          [...document.querySelectorAll(".k2-input, .k2-text")].map((element) => JSON.stringify(element.getBoundingClientRect())),
        ),
      ).toEqual(before);
      // the list opens under the field's edge and is at least as wide; the text field is the whole field, so a press
      // anywhere in it types, and its words keep the field's 12 px
      const box = (await page.locator("[data-k2-part='Combobox']").first().boundingBox())!;
      const list = (await page.getByRole("listbox").boundingBox())!;
      expect(Math.abs(list.x - box.x)).toBeLessThanOrEqual(0.5);
      expect(list.width).toBeGreaterThanOrEqual(box.width - 0.5);
      expect(list.y).toBeGreaterThanOrEqual(box.y + box.height - 0.5);
      expect(await field.boundingBox()).toEqual(box);
      expect(await field.evaluate((element) => getComputedStyle(element).paddingLeft)).toBe("13px");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const marked = await field.getAttribute("aria-activedescendant");
      expect(marked).toBeTruthy();
      expect(await page.locator(`[id="${marked}"]`).textContent()).toBe("HolzlandBaumarkt");
      expect(await field.evaluate((element) => document.activeElement === element)).toBe(true);
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await field.inputValue()).toBe("Holzland");
      expect((await changes(page)).at(-1)).toBe("Holzland|holzland");
      expect(await field.getAttribute("aria-expanded")).not.toBe("true");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("Tab leaves with the typed text and takes no marked suggestion; Escape closes and keeps the text", async () => {
  await withPage(1440, async (page) => {
    const field = brand(page);
    await field.focus();
    await typeAndWait(page, "Holz");
    await page.keyboard.press("ArrowDown");
    expect(await field.getAttribute("aria-activedescendant")).toBeTruthy();
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await field.inputValue()).toBe("Holz");
    expect((await changes(page)).filter((change) => !change.endsWith("|"))).toEqual([]);
    expect(await page.getByRole("listbox").count()).toBe(0);
    // the next stop is "Leeren", which a typed text brings into reach; the one after it is the next field
    expect(await brandClear(page).evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await brandClear(page).evaluate((button) => getComputedStyle(button).boxShadow)).not.toBe("none");
    expect(await field.evaluate((element) => getComputedStyle(element.closest(".k2-input")!).boxShadow)).toBe("none");
    await page.keyboard.press("Tab");
    const supplier = page.getByRole("combobox", { name: "Lieferant" });
    expect(await supplier.evaluate((element) => element === document.activeElement)).toBe(true);
    // a typed brand no list knows stays a value
    await field.focus();
    await field.fill("");
    await typeAndWait(page, "Holzmanufaktur Ost");
    expect(await page.getByText("Keine Ergebnisse").count()).toBe(1);
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await field.inputValue()).toBe("Holzmanufaktur Ost");
    expect(await page.getByRole("listbox").count()).toBe(0);
    expect((await changes(page)).at(-1)).toBe("Holzmanufaktur Ost|");
  });
}, 20_000);

test("Leeren empties the field with one press, gives the focus back, and keeps its place while the field is empty", async () => {
  await withPage(1440, async (page) => {
    const field = brand(page);
    const clear = brandClear(page);
    const end = page.locator("[data-k2-part='Combobox'] > .k2-input-end").first();
    const empty = { box: await end.boundingBox(), field: await field.boundingBox() };
    // while the field is empty "Leeren" is out of sight and out of reach, but keeps its place
    expect(await clear.count()).toBe(1);
    expect(await end.evaluate((element) => getComputedStyle(element).visibility)).toBe("hidden");
    expect(await page.locator("[data-k2-part='Combobox']").first().getByRole("button", { name: "Leeren" }).count()).toBe(0);
    await field.focus();
    await typeAndWait(page, "Kra");
    // ↓ marks the first suggestion, Enter takes it
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await field.inputValue()).toBe("Kraus & Söhne");
    expect(await end.evaluate((element) => getComputedStyle(element).visibility)).toBe("visible");
    expect({ box: await end.boundingBox(), field: await field.boundingBox() }).toEqual(empty);
    await changes(page);
    await clear.click();
    await settled(page);
    expect(await field.inputValue()).toBe("");
    expect(await changes(page)).toEqual(["|"]);
    expect(await field.evaluate((element) => document.activeElement === element)).toBe(true);
    expect(await page.getByRole("listbox").count()).toBe(0);
  });
}, 20_000);

test("without allowCustom a text no one chose goes back to the last chosen one", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Lieferant" });
    await field.focus();
    await field.fill("");
    await field.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await settled(page);
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
    expect((await changes(page)).at(-1)).toBe("Spedition Kraus|");
    // a chosen suggestion is the new one to go back to
    await field.fill("");
    await field.pressSequentially("Haas");
    await page.waitForFunction(() => window.__k2Loads!.includes("Haas"));
    await page.getByRole("option", { name: "Spedition Haas" }).click();
    await settled(page);
    await field.pressSequentially(" Süd");
    // Tab twice: past "Leeren", part of the field, out of it
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    expect((await changes(page)).at(-1)).toBe("Spedition Haas|spedition-haas");
  });
}, 20_000);

test("without allowCustom a text no one chose goes back to the value the app holds now, also one it set itself", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Lieferant" });
    // the app loads another supplier into the field (it began with Spedition Kraus)
    await page.evaluate(() => window.__k2SetSupplier!("Spedition Haas"));
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    await field.focus();
    await field.fill("");
    await field.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await settled(page);
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    expect((await changes(page)).at(-1)).toBe("Spedition Haas|");
  });
}, 20_000);

test("without allowCustom a value the app sets later counts, also one a person once typed and that went back", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Lieferant" });
    await field.focus();
    await field.fill("");
    await field.pressSequentially("Spedition Haas");
    await page.waitForFunction(() => window.__k2Loads!.includes("Spedition Haas"));
    await settled(page);
    await goBack(page);
    await settled(page);
    // typed, not chosen: back to the supplier it began with
    expect(await field.inputValue()).toBe("Spedition Kraus");
    // the app then holds exactly the text that was typed: that is its value now, and a new text no one chose goes back to it
    await page.evaluate(() => window.__k2SetSupplier!("Spedition Haas"));
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    await field.fill("");
    await field.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await settled(page);
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    expect((await changes(page)).at(-1)).toBe("Spedition Haas|");
  });
}, 20_000);

test("without allowCustom what the app answers while a person edits only changes the text, whatever it answers", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Lieferant" });
    await field.focus();
    // the app answers a pasted "haas" with "HAAS" during the edit: that changes the text, not the value it holds
    await page.evaluate(() => (window.__k2UpperSupplier = true));
    await field.fill("haas");
    await settled(page);
    expect(await field.inputValue()).toBe("HAAS");
    await page.evaluate(() => (window.__k2UpperSupplier = false));
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
    // after the edit the app sets exactly "haas" itself, such as a record it loaded: that is its value now
    await page.evaluate(() => window.__k2SetSupplier!("haas"));
    await settled(page);
    expect(await field.inputValue()).toBe("haas");
    await field.fill("");
    await field.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await settled(page);
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("haas");
    expect((await changes(page)).at(-1)).toBe("haas|");
  });
}, 20_000);

test("under Suspense, answers while a person edits, at once or later, change only the text; values outside of editing count", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Spediteur" });
    // the record loads under Suspense (the supplier beside it holds the same name)
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLInputElement>("input[role='combobox']")].filter((input) => input.value === "Spedition Kraus")
          .length === 2,
    );
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
    await field.focus();
    // at once: the app answers "haas" with "HAAS" in the same turn
    await page.evaluate(() => (window.__k2UpperCarrier = true));
    await field.fill("haas");
    await settled(page);
    expect(await field.inputValue()).toBe("HAAS");
    await page.evaluate(() => (window.__k2UpperCarrier = false));
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
    // later: the app answers "haas" again 40 ms after, in capitals, while the person still edits
    await page.evaluate(() => (window.__k2LateUpper = true));
    await field.fill("haas");
    await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.value === "HAAS");
    await page.evaluate(() => (window.__k2LateUpper = false));
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
    // outside of editing, at once and later: the app's value is the one to go back to
    await page.evaluate(() => window.__k2SetCarrier!("Spedition Haas"));
    await settled(page);
    await field.fill("Ham");
    await page.waitForFunction(() => window.__k2Loads!.includes("Ham"));
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Haas");
    await field.blur();
    await page.evaluate(() => setTimeout(() => window.__k2SetCarrier!("Spedition Kraus"), 40));
    const input = await field.elementHandle();
    await page.waitForFunction((element) => (element as HTMLInputElement).value === "Spedition Kraus", input);
    await field.fill("Ham");
    await page.waitForFunction(() => window.__k2Loads!.filter((query) => query === "Ham").length === 2);
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
  });
}, 20_000);

test("Escape on the open list only closes it and keeps the text; on the closed list it puts back the last text taken", async () => {
  await withPage(1440, async (page) => {
    // with allowCustom: a chosen brand, then a typed text that no one takes
    const field = brand(page);
    await field.focus();
    await typeAndWait(page, "Holzl");
    await page.getByRole("option", { name: /^Holzland/ }).click();
    await settled(page);
    expect(await field.inputValue()).toBe("Holzland");
    await field.fill("");
    await typeAndWait(page, "Kra");
    await changes(page);
    await page.keyboard.press("Escape");
    await settled(page);
    expect({ text: await field.inputValue(), list: await page.getByRole("listbox").count(), changes: await changes(page) }).toEqual({
      text: "Kra",
      list: 0,
      changes: [],
    });
    await page.keyboard.press("Escape");
    await settled(page);
    expect({ text: await field.inputValue(), changes: await changes(page) }).toEqual({ text: "Holzland", changes: ["Holzland|holzland"] });
    // without allowCustom the same two steps
    const supplier = page.getByRole("combobox", { name: "Lieferant" });
    await supplier.focus();
    await supplier.fill("");
    await supplier.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await settled(page);
    expect({ text: await supplier.inputValue(), list: await page.getByRole("listbox").count() }).toEqual({ text: "Hamburg", list: 0 });
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await supplier.inputValue()).toBe("Spedition Kraus");
  });
}, 20_000);

test("a focus in the list, such as on Erneut versuchen, stays in the edit: what the app answers then changes only the text", async () => {
  await withPage(1440, async (page) => {
    const field = page.getByRole("combobox", { name: "Spediteur" });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLInputElement>("input[role='combobox']")].filter((input) => input.value === "Spedition Kraus")
          .length === 2,
    );
    await settled(page);
    await page.evaluate(() => (window.__k2LoadFails = true));
    await field.focus();
    await field.fill("haas");
    const retry = page.getByRole("button", { name: "Erneut versuchen" });
    await retry.waitFor({ state: "visible" });
    await retry.focus();
    // the app answers while the focus stands in the list: a later, normalised answer of the edit
    await page.evaluate(() => window.__k2SetCarrier!("HAAS"));
    await settled(page);
    expect(await field.inputValue()).toBe("HAAS");
    await page.evaluate(() => (window.__k2LoadFails = false));
    await field.focus();
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Spedition Kraus");
  });
}, 20_000);

test("the edit ends when the focus leaves the field and its list: with allowCustom the text is taken, without it goes back", async () => {
  await withPage(1440, async (page) => {
    // with allowCustom: Escape closes the list and the edit goes on; leaving the field takes the text
    const field = brand(page);
    await field.focus();
    await typeAndWait(page, "Holzmanufaktur");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.getByRole("listbox").count()).toBe(0);
    await field.blur();
    await settled(page);
    expect(await field.inputValue()).toBe("Holzmanufaktur");
    // taken: a later text no one takes goes back to it, not to the empty field it began with
    await field.focus();
    await field.pressSequentially(" Ost");
    await page.waitForFunction(() => window.__k2Loads!.includes("Holzmanufaktur Ost"));
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await goBack(page);
    await settled(page);
    expect(await field.inputValue()).toBe("Holzmanufaktur");
    // without allowCustom: leaving the field with a closed list and a text no one chose goes back
    const supplier = page.getByRole("combobox", { name: "Lieferant" });
    await supplier.focus();
    await supplier.fill("");
    await supplier.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await supplier.inputValue()).toBe("Hamburg");
    await changes(page);
    await supplier.blur();
    await settled(page);
    expect({ text: await supplier.inputValue(), changes: await changes(page) }).toEqual({
      text: "Spedition Kraus",
      changes: ["Spedition Kraus|"],
    });
  });
}, 20_000);

test("Tab to Leeren stays in the edit; leaving the field goes back once; a press on Leeren during the edit reports only the empty text", async () => {
  await withPage(1440, async (page) => {
    const supplier = page.getByRole("combobox", { name: "Lieferant" });
    const clear = page.locator("[data-k2-part='Combobox']").nth(1).getByRole("button", { name: "Leeren", includeHidden: true });
    const focused = (locator: typeof supplier) => locator.evaluate((element) => element === document.activeElement);
    await supplier.focus();
    await supplier.fill("");
    await supplier.pressSequentially("Hamburg");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hamburg"));
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await changes(page);
    // Tab closes the list and goes to "Leeren", part of the field: the edit goes on, the text stays
    await page.keyboard.press("Tab");
    await settled(page);
    expect({ focus: await focused(clear), text: await supplier.inputValue(), changes: await changes(page) }).toEqual({
      focus: true,
      text: "Hamburg",
      changes: [],
    });
    await page.keyboard.press("Shift+Tab");
    await settled(page);
    expect({ focus: await focused(supplier), text: await supplier.inputValue(), changes: await changes(page) }).toEqual({
      focus: true,
      text: "Hamburg",
      changes: [],
    });
    // leaving the field and its list ends the edit: one way back
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    expect({ focus: await focused(supplier), text: await supplier.inputValue(), changes: await changes(page) }).toEqual({
      focus: false,
      text: "Spedition Kraus",
      changes: ["Spedition Kraus|"],
    });
    // a press on "Leeren" during an edit empties the field once, with no way back before it
    await supplier.focus();
    await supplier.fill("");
    await supplier.pressSequentially("Ham");
    await page.waitForFunction(() => window.__k2Loads!.includes("Ham"));
    await page.getByRole("listbox").waitFor({ state: "visible" });
    await changes(page);
    await clear.click();
    await settled(page);
    expect({ text: await supplier.inputValue(), changes: await changes(page) }).toEqual({ text: "", changes: ["|"] });
  });
}, 20_000);

test("Enter with nothing marked keeps the typed text; ↓ opens a closed list on its first suggestion, ↑ on its last", async () => {
  await withPage(1440, async (page) => {
    const field = brand(page);
    await field.focus();
    await typeAndWait(page, "Hol");
    // the list is open, nothing is marked: Enter takes no suggestion, not even the first
    expect(await field.getAttribute("aria-activedescendant")).toBeNull();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await field.inputValue()).toBe("Hol");
    expect((await changes(page)).filter((change) => !change.endsWith("|"))).toEqual([]);
    // a closed list: ↓ opens it with the same suggestions, the text stays; Escape closes it again
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.getByRole("listbox").count()).toBe(0);
    await page.keyboard.press("ArrowDown");
    await settled(page);
    await page.getByRole("listbox").waitFor({ state: "visible" });
    expect(await options(page)).toEqual(["Holzwerk BrandtMöbel", "HolzlandBaumarkt", "Hollandia"]);
    expect(await field.inputValue()).toBe("Hol");
    // as in Lookup and Select (the shared combobox): ↓ opens the list on its first suggestion, marked, not taken
    expect(await field.getAttribute("aria-activedescendant")).toBe(await page.getByRole("option").first().getAttribute("id"));
    await page.keyboard.press("Escape");
    await settled(page);
    await page.keyboard.press("ArrowUp");
    await settled(page);
    await page.getByRole("listbox").waitFor({ state: "visible" });
    expect(await field.inputValue()).toBe("Hol");
    // ↑ opens it on its last suggestion
    expect(await field.getAttribute("aria-activedescendant")).toBe(await page.getByRole("option").last().getAttribute("id"));
    // Enter on the closed list after Escape keeps the text as well
    await page.keyboard.press("Escape");
    await settled(page);
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await field.inputValue()).toBe("Hol");
    expect((await changes(page)).filter((change) => !change.endsWith("|"))).toEqual([]);
  });
}, 20_000);

test("keys of an input method's composition never choose a suggestion", async () => {
  await withPage(1440, async (page) => {
    const field = brand(page);
    await field.focus();
    await typeAndWait(page, "Hol");
    await page.keyboard.press("ArrowDown");
    await changes(page);
    // Enter that ends a composition belongs to the input method
    await field.evaluate((element) =>
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })),
    );
    await settled(page);
    expect(await field.inputValue()).toBe("Hol");
    expect(await changes(page)).toEqual([]);
    expect(await page.getByRole("listbox").count()).toBe(1);
    // the same Enter outside a composition takes it
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await field.inputValue()).toBe("Holzwerk Brandt");
  });
}, 20_000);

test("a slow search shows placeholders after 150 ms, a failed one says so and loads again", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate((ms) => (window.__k2LoadMs = ms), lookupTiming.placeholder * 4);
    const field = brand(page);
    await field.focus();
    await field.pressSequentially("Hol");
    await page.locator(".k2-lookup-skel[data-shown]").waitFor({ state: "visible" });
    expect(await page.getByRole("listbox").getAttribute("aria-busy")).toBe("true");
    expect(await page.locator(".k2-lookup-skel > .k2-skel").count()).toBe(1);
    await page.getByRole("option").first().waitFor({ state: "visible" });
    expect(await page.locator(".k2-lookup-skel").count()).toBe(0);
    await page.evaluate(() => {
      window.__k2LoadMs = 20;
      window.__k2LoadFails = true;
    });
    await field.pressSequentially("z");
    const error = page.locator('[data-k2-part="Combobox.list"] [role="alert"]');
    await error.waitFor({ state: "visible" });
    expect(await error.textContent()).toBe("Fehler. Erneut versuchen");
    expect((await error.boundingBox())?.height).toBeLessThanOrEqual(44);
    await page.evaluate(() => (window.__k2LoadFails = false));
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.getByRole("option", { name: /Holzwerk Brandt/ }).waitFor({ state: "visible" });
  });
}, 20_000);

test("a list that closes while its search loads ends that search: Escape and Tab abort it, and nothing shows later", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate((ms) => (window.__k2LoadMs = ms), lookupTiming.placeholder * 4);
    const field = brand(page);
    for (const key of ["Escape", "Tab"]) {
      await field.focus();
      await field.fill("");
      await field.pressSequentially("Kra");
      await page.waitForFunction(() => window.__k2Loads!.includes("Kra"));
      await page.evaluate(() => {
        window.__k2Loads!.length = 0;
        window.__k2Aborted!.length = 0;
      });
      await page.keyboard.press(key);
      // its signal aborted, so the fixture's load never answers: no list comes, and the typed text stays
      await page.waitForFunction(() => window.__k2Aborted!.includes("Kra"));
      await settled(page);
      expect(await page.getByRole("listbox").count()).toBe(0);
      expect(await field.inputValue()).toBe("Kra");
    }
  });
}, 20_000);

test("a list closed while its search loaded opens again with the arrows and loads for the text", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate((ms) => (window.__k2LoadMs = ms), lookupTiming.placeholder * 4);
    const field = brand(page);
    await field.focus();
    await field.pressSequentially("Hol");
    await page.waitForFunction(() => window.__k2Loads!.includes("Hol"));
    await page.evaluate(() => (window.__k2Aborted!.length = 0));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.__k2Aborted!.includes("Hol"));
    await settled(page);
    expect(await page.getByRole("listbox").count()).toBe(0);
    for (const key of ["ArrowDown", "ArrowUp"]) {
      await page.evaluate(() => {
        window.__k2LoadMs = 20;
        window.__k2Loads!.length = 0;
      });
      await page.keyboard.press(key);
      await page.getByRole("option", { name: /Holzwerk Brandt/ }).waitFor({ state: "visible" });
      expect({
        key,
        expanded: await field.getAttribute("aria-expanded"),
        loads: await page.evaluate(() => [...window.__k2Loads!]),
      }).toEqual({
        key,
        expanded: "true",
        loads: ["Hol"],
      });
      expect(await field.inputValue()).toBe("Hol");
      // closed again while it loads, for the next key
      await page.evaluate((ms) => (window.__k2LoadMs = ms), lookupTiming.placeholder * 4);
      await page.keyboard.press("Escape");
      await settled(page);
      await page.evaluate(() => (window.__k2Loads!.length = 0));
      await field.fill("");
      await field.pressSequentially("Hol");
      await page.waitForFunction(() => window.__k2Loads!.includes("Hol"));
      await page.keyboard.press("Escape");
      await settled(page);
    }
  });
}, 20_000);

test("a plain selection field leaves its popup intact and owns its one-line empty result", async () => {
  await withPage(390, async (page) => {
    const input = page.getByRole("combobox", { name: "Lieferant" });
    const field = page.locator('[data-k2-part="Combobox"][data-variant="plain"]');
    expect(await field.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe("rgba(0, 0, 0, 0)");
    await input.fill("a".repeat(256));
    const result = page.getByText("Keine Ergebnisse");
    await result.waitFor();
    expect((await result.boundingBox())?.height).toBeLessThanOrEqual(24);
    const popup = page.locator('[data-k2-part="Combobox.list"]');
    expect(await popup.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
    await input.press("Escape");
    expect(await popup.count()).toBe(0);
  });
}, 20_000);
