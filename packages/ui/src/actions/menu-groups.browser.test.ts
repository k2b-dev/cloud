import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

const ui = resolve(import.meta.dir, "../..");
const entry = resolve(import.meta.dir, "menu-groups.fixture.ts");
const fixture = `
import {createComponent, render} from "solid-js/web";
import {Dropdown} from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
import {Menu} from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
const actions = (icon) => ["Copy", "Share"].map(label => ({label, icon, action:()=>{}, onClick:()=>{}}));
const first = {label:"Open", action:()=>{}, onClick:()=>{}};
render(() => [
  createComponent(Dropdown.Root,{phone:"sheet",items:[first,{sectionLabel:"Links",items:actions("ti ti-link")}],get children(){return createComponent(Dropdown.Trigger,{children:"Legacy"})}}),
  createComponent(Menu,{label:"Modern",items:[first,{title:"Links",items:actions("link")}]})
],document.getElementById("app"));
`;
let browser: Browser;
let script: string;
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
  if (!build.success) throw new AggregateError(build.logs);
  script = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`Dropdown and Menu name and draw the same group at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390, reducedMotion: "reduce" });
    const errors = pageErrors(page);
    try {
      page.setDefaultTimeout(4000);
      const css = ["styles", "v2"].map((name) => readFileSync(resolve(ui, `dist/${name}.css`), "utf8")).join("\n");
      await page.setContent(`<!doctype html><style>${css}</style><body class="k2b-ui k2-ui"><div id="app"></div></body>`);
      await page.addScriptTag({ content: script });
      for (const name of ["Legacy", "Modern"]) {
        await page.getByRole("button", { name }).click();
        const group = page.getByRole("group", { name: "Links" });
        await group.waitFor();
        await settled(page);
        const heading = group.getByText("Links", { exact: true });
        expect(
          await heading.evaluate((el) => {
            const s = getComputedStyle(el);
            return [s.fontSize, s.fontWeight, s.lineHeight, s.textTransform, el.getBoundingClientRect().height];
          }),
        ).toEqual(["12px", "500", "16px", "none", 28]);
        // The name starts where the words of its entries do.
        const [title, words] = await group.evaluate((el) =>
          ["Links", "Copy"].map((text) => {
            const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) {
              if (walk.currentNode.textContent?.trim() !== text) continue;
              const range = document.createRange();
              range.selectNodeContents(walk.currentNode);
              return range.getBoundingClientRect().left;
            }
            return Number.NaN;
          }),
        );
        expect(Math.abs(title! - words!)).toBeLessThanOrEqual(1);
        if (width === 390)
          expect(await group.evaluate((el) => !!el.closest(".k2b-gesture-menu__sheet-menu,[data-presentation=sheet]"))).toBe(true);
        await page.keyboard.press("Escape");
        await group.waitFor({ state: "hidden" });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
