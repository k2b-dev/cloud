import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

// Field.Swap: the versions of what a choice asks share one place of one height, and only the one shown can be reached.
// Field.Row pair: two fields stay side by side on the phone.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let bundle: string;
let markup: string;
let press: { bundle: string; markup: string };
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-field-swap"), serverMarkup("../v2-field-swap")]);
  press = { bundle: await demoBundle("../v2-field-swap-press"), markup: await serverMarkup("../v2-field-swap-press") };
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Where every label, control and button stands, also those of the versions that do not show. */
const places = async (page: Page) => {
  await settled(page);
  return page
    .locator(".k2-field-label, .k2-field > .k2-input, .k2-btn")
    .evaluateAll((parts) => parts.map((part) => JSON.stringify(part.getBoundingClientRect())));
};

for (const width of [1440, 390])
  test(`at ${width} px a choice moves nothing, and only the shown version can be reached`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
      );
      const server = await places(page);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      expect(await places(page)).toEqual(server);
      const top = async (control: Locator) => Math.round((await control.boundingBox())!.y);
      const name = await top(page.locator(".k2-input").filter({ has: page.getByRole("textbox", { name: "Name" }) }));
      // the pair stands on one line at every width, its controls on one height
      expect(await top(page.getByRole("combobox", { name: "When" }))).toBe(name);
      expect(await page.getByRole("textbox", { name: "Address" }).count()).toBe(0);
      await page.getByRole("radio", { name: "Fetch" }).check();
      expect(await places(page)).toEqual(server);
      expect(await top(page.getByRole("combobox", { name: "How often" }))).toBe(name);
      await page.getByText("You get a key.").waitFor({ state: "hidden" });
      const address = page.getByRole("textbox", { name: "Address" });
      await address.fill("wrong");
      await page.getByText("Not an address").waitFor({ state: "visible" });
      expect(await places(page)).toEqual(server);
      const key = (await page.getByRole("textbox", { name: "Key" }).boundingBox())!;
      const beside = Math.round(key.y) === Math.round((await address.boundingBox())!.y);
      expect(beside).toBe(width === 1440);
      // the hidden version is no stop of the Tab key and keeps its text
      await page.getByRole("radio", { name: "Send" }).check();
      await page.getByRole("combobox", { name: "When" }).focus();
      await page.keyboard.press("Tab");
      expect(await page.getByRole("button", { name: "Add" }).evaluate((button) => button === document.activeElement)).toBe(true);
      await page.getByRole("radio", { name: "Fetch" }).check();
      expect(await address.inputValue()).toBe("wrong");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a version that is not shown neither holds up a plain form nor sends its value, and keeps what was typed", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    const form = page.getByRole("form", { name: "Plain" });
    const sent = page.locator("output");
    const submit = form.getByRole("button", { name: "Send the form" });
    // the hidden version holds an empty required field
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]');
    // shown, it is part of the form again: empty it holds the form up, filled it is sent
    await page.getByRole("radio", { name: "Fetch" }).check();
    const target = form.getByRole("textbox", { name: "Target" });
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]');
    expect(await target.evaluate((input) => input === document.activeElement)).toBe(true);
    await target.fill("10.0.0.5");
    await submit.click();
    expect(await sent.textContent()).toBe('[["group","Hall 2"]]\n[["target","10.0.0.5"]]');
    // filled and hidden, it is neither sent nor reached, by Tab or by assistive technology
    await page.getByRole("radio", { name: "Send" }).check();
    await submit.click();
    expect((await sent.textContent())!.split("\n").at(-1)).toBe('[["group","Hall 2"]]');
    expect(await target.count()).toBe(0);
    await form.getByRole("textbox", { name: "Group" }).focus();
    await page.keyboard.press("Tab");
    expect(await submit.evaluate((button) => button === document.activeElement)).toBe(true);
    await page.getByRole("radio", { name: "Fetch" }).check();
    expect(await target.inputValue()).toBe("10.0.0.5");
    // the group that does this means nothing by itself
    expect(await form.getByRole("group").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("in a wide pane the place ends where the fields around it end", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await settled(page);
    const widths = await page
      .locator(".k2-sec-body > .k2-frow, .k2-sec-body > .k2-fswap, .k2-sec > .k2-frow, .k2-sec > .k2-fswap")
      .evaluateAll((parts) => parts.map((part) => `${part.getAttribute("data-k2-part")} ${part.getBoundingClientRect().width}`));
    expect(widths).toEqual(["Field.Row 600", "Field.Swap 600"]);
  } finally {
    await page.close();
  }
});

declare global {
  interface Window {
    __pressed?: EventTarget | null;
    __show?: (pair: "low" | "high", trio: "first" | "second" | "third") => void;
    find(text: string, caseSensitive?: boolean, backwards?: boolean, wrap?: boolean): boolean;
  }
}

// The versions lie on each other, so a hidden one could take what is meant for the one shown. Two and three versions, low
// and high in turn; each shows once (v2-field-swap-press.demo.tsx).
const swaps = { pair: ["low", "high"], trio: ["first", "second", "third"] } as const;
for (const { by, width } of [
  { by: "mouse", width: 1440 },
  { by: "finger", width: 390 },
])
  test(`every field of the version shown takes a press by ${by} over its whole area, and no other version is reached`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1400 }, hasTouch: by === "finger" });
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${press.markup}</div></body></html>`,
      );
      await page.addScriptTag({ content: press.bundle });
      await page.waitForFunction(() => window.__mounted === true && !!window.__show);
      // a press is only noted: no list opens over the fields, and no field scrolls
      await page.evaluate(() => {
        for (const type of ["pointerdown", "mousedown", "touchend", "click"])
          window.addEventListener(
            type,
            (event) => {
              if (type === "pointerdown") window.__pressed = event.target;
              event.preventDefault();
              event.stopImmediatePropagation();
            },
            { capture: true, passive: false },
          );
      });
      for (const [at, trio] of swaps.trio.entries()) {
        const pair = swaps.pair[at % 2]!;
        await page.evaluate(([pair, trio]) => window.__show!(pair, trio), [pair, trio] as const);
        await settled(page);
        const shown = [pair, trio];
        const hidden = [...swaps.pair, ...swaps.trio].filter((name) => !shown.some((other) => other === name));

        // each field and each control in it, at nine points up to its edges (the corners are round)
        const parts = page.locator(".k2-fswap-version").locator(".k2-field, .k2-input, .k2-btn").filter({ visible: true });
        const points = await parts.evaluateAll((parts) =>
          parts.flatMap((part) => {
            const box = part.getBoundingClientRect();
            // between the label and the control of a field stands only the version itself
            const own = part.matches(".k2-field") ? part.closest(".k2-fswap-version")! : part;
            return [0.04, 0.5, 0.96].flatMap((across) =>
              [0.1, 0.5, 0.9].map((down) => {
                const [x, y] = [box.left + box.width * across, box.top + box.height * down];
                const there = document.elementFromPoint(x, y);
                return { x, y, covered: own.contains(there) ? undefined : there?.outerHTML.slice(0, 60) };
              }),
            );
          }),
        );
        expect(points.length).toBeGreaterThanOrEqual(4 * 9);
        const missed = points.flatMap(({ x, y, covered }) => (covered ? [`${x} ${y} under ${covered}`] : []));
        for (const { x, y } of points) {
          await page.evaluate(() => {
            window.__pressed = undefined;
          });
          if (by === "finger") await page.touchscreen.tap(x, y);
          else await page.mouse.click(x, y);
          // a browser may give a finger's press to the nearest control beside it, but never to a hidden version
          const wrong = await page.evaluate(() => {
            const target = window.__pressed;
            if (!(target instanceof Element)) return "not pressed";
            return target.closest(".k2-fswap > fieldset:disabled > .k2-fswap-version") ? "pressed a hidden version" : undefined;
          });
          if (wrong) missed.push(`${x} ${y} ${wrong}`);
        }
        expect({ shown, missed }).toEqual({ shown, missed: [] });

        // not seen, not found by the search in the page, not said by a screen reader
        await settled(page);
        const seen = await page.locator(".k2-fswap > fieldset:disabled > .k2-fswap-version").evaluateAll((versions) => ({
          versions: versions.length,
          visible: versions
            .flatMap((version) => [version, ...version.querySelectorAll("*")])
            .filter((element) => getComputedStyle(element).visibility !== "hidden").length,
        }));
        expect({ shown, ...seen }).toEqual({ shown, versions: 3, visible: 0 });
        const words = (await page.locator(".k2-fswap").evaluateAll((places) => places.map((place) => place.textContent))).join(" ");
        const said = (await Promise.all((await page.locator(".k2-fswap").all()).map((place) => place.ariaSnapshot()))).join(" ");
        const found = async (text: string) => page.evaluate((text) => window.find(text, true, false, true), text);
        for (const name of [...shown, ...hidden]) {
          const text = words.includes(`${name} text`) ? `${name} text` : `${name} stars`;
          const reached = shown.some((other) => other === name);
          expect({ text, found: await found(text), said: said.includes(text) }).toEqual({ text, found: reached, said: reached });
        }

        // Tab goes from the button before them to the one after them and stops only in what shows
        await page.getByRole("button", { name: "Before" }).focus();
        const stops = new Set<string>();
        for (let step = 0; step < 20; step++) {
          await page.keyboard.press("Tab");
          const stop = await page.evaluate(() => {
            const active = document.activeElement;
            const version = active?.closest(".k2-fswap-version");
            return version ? (version.textContent ?? "").split(" ")[0]! : (active?.textContent ?? "");
          });
          stops.add(stop);
          if (stop === "After") break;
        }
        expect([...stops]).toEqual([...shown, "After"]);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
