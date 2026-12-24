import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { launchBrowser, pageErrors } from "../../../../../../../packages/ui/test/browser";
import { jana, startContactsGeoHarness } from "./ContactAddressGeo.browser-fixture";

// The contacts filter searches while the person types (a short pause sends it). Its answer must never put back other
// words than the field holds: a pause after a space between two words, a search answering late, and typing meanwhile
// keep the words, the caret and the focus, on a phone and on a wide screen.
setDefaultTimeout(30_000);

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let harness: Awaited<ReturnType<typeof startContactsGeoHarness>>;
beforeAll(async () => {
  harness = await startContactsGeoHarness();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await harness?.stop();
});
afterEach(async () => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

const FIELD = 'input[placeholder="Kontakte filtern"]';
type Typed = { value: string; caret: number };

/** The filter holds what was typed, the caret where it was typed, the focus, and is the same element. */
const expectTyped = async (page: Page, typed: Typed, step: string) => {
  const state = await page.evaluate((selector) => {
    const { input } = (window as unknown as { searchProbe: { input: HTMLInputElement } }).searchProbe;
    return {
      focused: document.activeElement === input,
      // a field drawn again would be a new element; the page has a second, folded one for narrow lists
      same: input.isConnected && input.matches(selector),
      value: input.value,
      start: input.selectionStart,
    };
  }, FIELD);
  expect({ step, ...state }).toEqual({ step, focused: true, same: true, value: typed.value, start: typed.caret });
};

const typeKeys = async (page: Page, typed: Typed, text: string, pause: number) => {
  for (const key of text) {
    await page.keyboard.type(key);
    typed.value = typed.value.slice(0, typed.caret) + key + typed.value.slice(typed.caret);
    typed.caret += 1;
    await expectTyped(page, typed, `after "${key}"`);
    await page.waitForTimeout(pause);
  }
};

/** Opens the list with its filter focused; every list answer takes 400 ms, longer than the pause that sends a search. */
const openFilter = async (width: number) => {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    timezoneId: "Europe/Berlin",
    ...(width < 1024 ? { isMobile: true, hasTouch: true } : {}),
  });
  page.setDefaultTimeout(5_000);
  const asked: string[] = [];
  await page.route(/\/api\/contacts\/books\/team\/contacts\?/, async (route) => {
    asked.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({ response }).catch(() => undefined);
  });
  const errors = pageErrors(page);
  await page.goto(harness.url("contacts-search", { view: "workspace", contact: jana(), contacts: [jana()] }));
  // from the open contact back to the list, as a phone shows it
  // the page sets clientHeight once its islands run
  await page.waitForFunction(() => "clientHeight" in window);
  await page.evaluate(() => {
    const url = new URL(location.href);
    for (const key of ["contact", "contactBook"]) url.searchParams.delete(key);
    history.pushState(null, "", url);
    dispatchEvent(new PopStateEvent("popstate"));
  });
  // a narrow list folds the filter behind its search button
  const fold = page.locator(".contacts-results__compact-search > summary");
  await page.locator(`${FIELD}, .contacts-results__compact-search > summary`).locator("visible=true").first().waitFor();
  if (await fold.isVisible()) await (width < 1024 ? fold.tap() : fold.click());
  const field = page.locator(FIELD).locator("visible=true").first();
  await (width < 1024 ? field.tap() : field.click());
  await page.evaluate(() => Object.assign(window, { searchProbe: { input: document.activeElement } }));
  return { page, asked, errors };
};

for (const width of [390, 1440]) {
  test(`${width} px: Back to a contact supersedes an unfinished list search`, async () => {
    const { page, errors } = await openFilter(width);
    const field = page.locator(FIELD).locator("visible=true").first();
    const answer = Promise.withResolvers<void>();
    const requested = page.waitForRequest(/contacts\?.*q=Nobody/);
    await page.route(/contacts\?.*q=Nobody/, async (route) => {
      await answer.promise;
      await route.fulfill({ json: { data: [], favoriteKeys: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } } });
    });
    try {
      await field.fill("Nobody");
      await requested;
      await page.goBack();
      expect(new URL(page.url()).searchParams.get("contact")).toBe(jana().id);
      expect(await page.locator(FIELD).first().inputValue()).toBe("");
    } finally {
      answer.resolve();
    }
    await page.goForward();
    await field.waitFor();
    expect(await field.inputValue()).toBe("");
    expect(new URL(page.url()).searchParams.has("search")).toBe(false);
    expect(errors).toEqual([]);
  });

  test(`${width} px: a pause after a space keeps it, and words typed while the search answers late stay`, async () => {
    const { page, asked, errors } = await openFilter(width);
    const typed: Typed = { value: "", caret: 0 };
    await typeKeys(page, typed, "Jana", 40);
    // a pause after the space: the search for "Jana" goes out and answers while the person thinks of the next word
    await typeKeys(page, typed, " ", 900);
    await expectTyped(page, typed, "after the answer for Jana");
    // typing on while a search is on its way, also between two letters
    await typeKeys(page, typed, "Mül", 250);
    await page.evaluate(() =>
      (window as unknown as { searchProbe: { input: HTMLInputElement } }).searchProbe.input.setSelectionRange(2, 2),
    );
    typed.caret = 2;
    await typeKeys(page, typed, "n", 900);
    await expectTyped(page, typed, "after every answer");
    expect(asked).toContain("Jana");
    expect(errors).toEqual([]);
  });

  test(`${width} px: words typed right after Clear stay when the emptied list answers`, async () => {
    const { page, asked, errors } = await openFilter(width);
    const typed: Typed = { value: "", caret: 0 };
    await typeKeys(page, typed, "Jana", 40);
    await page.waitForTimeout(900);
    const clear = page.getByRole("button", { name: "Suche zurücksetzen" }).locator("visible=true").first();
    await (width < 1024 ? clear.tap() : clear.click());
    // the emptied list is on its way: the person types the next words at once
    const field = page.locator(FIELD).locator("visible=true").first();
    await field.focus();
    await page.evaluate(() => Object.assign(window, { searchProbe: { input: document.activeElement } }));
    Object.assign(typed, { value: "", caret: 0 });
    await expectTyped(page, typed, "after Clear");
    await typeKeys(page, typed, "plan", 40);
    await page.waitForTimeout(1_300);
    await expectTyped(page, typed, "after every answer");
    expect(asked).toContain("");
    expect(errors).toEqual([]);
  });
}
