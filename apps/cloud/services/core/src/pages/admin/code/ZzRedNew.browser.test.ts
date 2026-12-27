import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, missedByFinger, offLook, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { paneStartsAtTop } from "../head-rule.test-fixture";
import { codeAreaBrowserFixture } from "./CodeArea.browser-fixture";
import { FIXTURE_NOW, FIXTURE_VERSIONS, fixtureApprovalDetail, fixtureHistory } from "./CodeArea.fixture-data";

// Administration › Code on v2: every section keeps the layout rules at every width with the worst case included, the
// sections stand nested in the admin bar, a review is decided with its dialogs and recoveries, comments are written at
// their lines, the policy saves with what it pauses, and an automation pauses and its unused database is deleted.
setDefaultTimeout(30_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof codeAreaBrowserFixture>>;
let page: Page;
let errors: string[] = [];
let pause = 0;
let endedTests = 0;
const goto = async (query: string, viewport = { width: 1440, height: 900 }, locale = "de", hasTouch = false) => {
  const startedIn = endedTests;
  if (page && !page.isClosed()) {
    expect(errors).toEqual([]);
    await page.close();
  }
  const opened = await browser.newPage({ viewport, hasTouch }).then(async (opening) => (await Bun.sleep(pause), opening));
  // A test that ran into its limit while its page opened must not write the page of the test after it, or navigate it.
  if (startedIn !== endedTests) {
    await opened.close();
    throw new Error(`goto("${query}"): its test has ended`);
  }
  page = opened;
  opened.setDefaultTimeout(8000);
  await opened.addInitScript((at) => {
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      apply: (target) => new target(at).toString(),
      get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
    });
  }, FIXTURE_NOW);
  errors = pageErrors(opened);
  await opened.goto(`${fixture.url}?locale=${locale}&${query}`);
  await opened.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const reload = async () => {
  await page.waitForLoadState("load");
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const review = `sec=approvals&id=${FIXTURE_VERSIONS.rueckruf3}`;
const main = () => page.locator("main");
const button = (name: string) => main().getByRole("button", { name, exact: true }).filter({ visible: true });
/** The policy's "Für andere sichtbar" folds under "Lesen und Ändern": open it, then choose "Automatisch" among its values. */
const allowSharedWithoutAsking = async () => {
  const row = main().getByRole("radiogroup", { name: "Für andere sichtbar" });
  if (!(await row.isVisible())) await main().getByText("Lesen und Ändern", { exact: true }).click();
  await row.getByRole("radio", { name: "Automatisch" }).check();
};
const tab = (name: string) =>
  main()
    .getByRole("navigation", { name: name === "Änderungen" ? "Änderungen" : "Ansichten" })
    .getByRole("link", { name: new RegExp(`^${name}\\b`) });

beforeAll(async () => {
  fixture = await codeAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(() => fixture.reset());
// Each test's page closes with it. A test that ran into its limit keeps running: its next step then fails on the closed
// page, or in goto() where it was still opening one, so it never touches the page of the test after it (#6799).
afterEach(async () => {
  endedTests++;
  await page?.close();
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});


for (const delay of [100, 300, 1000]) {
  test(`runs into its limit while a page opens +${delay}`, async () => {
    const began = performance.now();
    pause = 0;
    await goto("sec=code");
    await Bun.sleep(3940 - (performance.now() - began));
    pause = delay;
    await goto("sec=databases");
  }, 4000);
  test(`the test after it keeps its page +${delay}`, async () => {
    pause = 0;
    await goto("sec=policy");
    await Bun.sleep(1500);
    expect(new URL(page.url()).searchParams.get("sec")).toBe("policy");
  });
}
