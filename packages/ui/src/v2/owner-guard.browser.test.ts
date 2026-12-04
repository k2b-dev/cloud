// The guard against computations without an owner (`test/ownerless-guard.ts`): it fails a test on one, also before the
// mount, and the props an app writes as conditions make none when a press reads them.
// Runs in Chromium and in WebKit (TEST_BROWSER=webkit).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { PluginBuilder } from "bun";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { ownerlessRatchet } from "../../test/ownerless-known";
import { resolveSolidDev } from "../../test/solid-test-plugin";
import type {} from "../../test/v2-behavior/button-condition.demo";
import { contractCss, demoBundle, openDemo } from "../../test/v2-behavior/harness";

let browser: Browser;
let css: string;
beforeAll(async () => {
  [css, browser] = await Promise.all([contractCss(), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a memo outside any owner before the mount fails the test", async () => {
  const page = await openDemo(browser, await demoBundle("ownerless"), css);
  try {
    await settled(page);
    expect(pageErrors(page).some((error) => error.includes("computations created outside a createRoot"))).toBe(true);
    // made on purpose and checked: no finding for the ratchet
    ownerlessRatchet.consume(1);
  } finally {
    await page.close();
  }
}, 20_000);

// The apps build their harnesses with `Bun.build` and a plugin of their own; under `bun test` (NODE_ENV "test") Bun
// resolves Solid's development build, whatever the conditions. The launcher puts the guard before the page's scripts,
// and a build that resolves Solid's modules itself takes `resolveSolidDev`.
const entry = resolve(import.meta.dir, "../../test/ownerless-app.entry.ts");
const ownerless = async (script: string) => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  // a test's own collector of console errors, as some app tests keep: the guard reports as a debug message, so a listed
  // file's memo never reaches it (#5480)
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: script });
    await settled(page);
    expect(consoleErrors).toEqual([]);
    const found = errors.some((error) => error.includes("computations created outside a createRoot"));
    // the entry's one memo, made on purpose and checked by the caller: no finding for the ratchet
    if (found) ownerlessRatchet.consume(1);
    return found;
  } finally {
    await page.close();
  }
};
const built = async (config: Omit<Bun.BuildConfig, "entrypoints">) => {
  const result = await Bun.build({ entrypoints: [entry], target: "browser", ...config });
  if (!result.success) throw new AggregateError(result.logs, "the app entry did not build");
  return result.outputs[0]!.text();
};
// as the split and lazy-chunk builds resolved Solid before: its production modules, which warn about nothing
const productionSolid = (build: PluginBuilder): void => {
  build.onResolve({ filter: /^solid-js(?:\/(?:web|store))?$/ }, (args) => {
    const module = args.path === "solid-js" ? "solid" : args.path.slice("solid-js/".length);
    return { path: Bun.resolveSync(`${args.path}/dist/${module}.js`, import.meta.dir) };
  });
};

// The launcher listens on the context before any page is there: a popup's first script, whose console messages arrive
// before the popup is announced as a page, still reports its memo.
test("a memo outside an owner in a popup's first script counts for the ratchet", async () => {
  const script = await built({ conditions: ["browser"] });
  const page = await browser.newPage();
  try {
    await page
      .context()
      .route("http://popup.test/**", (route) =>
        route.fulfill({ contentType: "text/html", body: `<!doctype html><script>${script}</script>` }),
      );
    await page.setContent("<!doctype html><html><body></body></html>");
    const opened = page.waitForEvent("popup");
    await page.evaluate(() => void window.open("http://popup.test/", "_blank"));
    const popup = await opened;
    await popup.waitForLoadState("load");
    await settled(popup);
    // made on purpose: taking it back works only if the launcher counted it
    expect(() => ownerlessRatchet.consume(1)).not.toThrow();
  } finally {
    await page.close();
  }
}, 20_000);

// A test that closes the browser a page names, past `launchBrowser`'s own close, still meets the check.
test("closing the browser a page names checks the file's memos outside an owner too", async () => {
  const own = await launchBrowser();
  const page = await own.newPage();
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ content: await built({ conditions: ["browser"] }) });
  await settled(page);
  const browserOfPage = page.context().browser();
  if (!browserOfPage) throw new Error("the page names no browser");
  const closing = await browserOfPage.close().then(
    () => "closed without a check",
    (error: unknown) => String(error),
  );
  expect(closing).toContain("memo(s) outside an owner");
  // made on purpose and met by the check: no finding left for the file
  ownerlessRatchet.consume(1);
}, 20_000);

test("an app's harness bundle, built with a plain Bun.build, fails the test on a memo outside any owner", async () => {
  expect(await ownerless(await built({ conditions: ["browser"] }))).toBe(true);
}, 20_000);

// A harness that defines NODE_ENV as "production" makes Bun pick Solid's production build, which warns about nothing:
// the functional harnesses leave it out (the size measurements keep it), so the guard sees what they render.
test("a harness bundle that defines NODE_ENV as production stays silent, which is why the functional harnesses leave it out", async () => {
  expect(await ownerless(await built({ conditions: ["browser"], define: { "process.env.NODE_ENV": '"production"' } }))).toBe(false);
}, 20_000);

test("a build that resolves Solid itself reports through resolveSolidDev, and says nothing with Solid's production modules", async () => {
  expect(await ownerless(await built({ plugins: [{ name: "own-solid", setup: (build) => resolveSolidDev(build) }] }))).toBe(true);
  expect(await ownerless(await built({ plugins: [{ name: "production-solid", setup: productionSolid }] }))).toBe(false);
}, 20_000);

for (const presses of [1, 3])
  test(`conditions in a button's and a chip's props make no memo when pressed (${presses} presses, then the condition changes)`, async () => {
    const page = await openDemo(browser, await demoBundle("button-condition"), css);
    const errors = pageErrors(page);
    try {
      const send = page.getByRole("button", { name: "Senden" });
      const count = () => page.evaluate(() => window.__k2Presses?.() ?? -1);
      // disabled while busy: no press counts
      for (let index = 0; index < presses; index++) await send.click({ force: true });
      expect(await count()).toBe(0);
      await page.evaluate(() => window.__k2Busy?.(false));
      for (let index = 0; index < presses; index++) await send.click();
      expect(await count()).toBe(presses);
      // the other branch of the condition: still enabled
      await page.evaluate(() => window.__k2Mode?.(false));
      await send.click();
      expect(await count()).toBe(presses + 1);
      await page.evaluate(() => window.__k2Mode?.(true));
      await page.getByRole("link", { name: "Weiter" }).click();
      await page.getByRole("button", { name: "Filter" }).click();
      expect(await count()).toBe(presses + 3);
      // a bound button, a menu and a selection bar whose props are conditions
      const save = page.getByRole("button", { name: "Speichern" });
      for (let index = 0; index < presses; index++) await save.click();
      expect(await count()).toBe(2 * presses + 3);
      const more = page.getByRole("button", { name: "Mehr" });
      await more.click();
      await page.getByRole("menuitem", { name: "Kopieren" }).click();
      expect(await count()).toBe(2 * presses + 4);
      await more.press("Enter");
      await page.getByRole("menuitem", { name: "Kopieren" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Kopieren" }).waitFor({ state: "detached" });
      // Escape with nothing else open clears the selection; the bar measures again when the condition changes
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("Escape");
      expect(await count()).toBe(2 * presses + 5);
      await page.evaluate(() => window.__k2Mode?.(false));
      await settled(page);
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("Escape");
      expect(await count()).toBe(2 * presses + 6);
      await settled(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
