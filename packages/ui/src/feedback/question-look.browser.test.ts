import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";

// A question before something is taken away is one thing for the person: `prompts.confirm` with the variant `danger`
// draws the frame, the words and the buttons of v2's `Dialog.confirm`, on a wide screen and on a phone, in light and
// dark (test/question-look.demo.tsx asks the same question both ways). `UI_QUESTION_SHOTS=<dir>` saves both.
const ui = resolve(import.meta.dir, "../..");
const css = `${readFileSync(resolve(ui, "dist/styles.css"), "utf8")}\n${readFileSync(resolve(ui, "src/v2/v2.css"), "utf8")}`;
const shots = process.env.UI_QUESTION_SHOTS;
/** What every app's page starts from (Tailwind's base layer): without it a paragraph keeps the browser's own margins. */
const reset =
  "@layer base{*,::before,::after,::backdrop{box-sizing:border-box;margin:0;padding:0;border:0 solid}h1,h2,h3{font-size:inherit;font-weight:inherit}button,input{font:inherit;color:inherit;background:transparent}}";

let browser: Browser;
let client: string;
beforeAll(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  [browser, client] = await Promise.all([launchBrowser(), demoBundle("../question-look")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** What a person sees of the open question. */
const look = (page: Page) =>
  page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>(".k2-dialog[data-alert], dialog[open].k2b-dialog")!;
    const box = (element: Element | Range) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map((value) => Math.round(value * 2) / 2);
    };
    const type = (element: Element) => {
      const style = getComputedStyle(element);
      return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.color].join(" ");
    };
    const words = frame.querySelector(".k2-dialog-body > .k2-text, .k2b-dialog__body")!;
    const range = document.createRange();
    range.selectNodeContents(words);
    const style = getComputedStyle(frame);
    const veil = document.querySelector(".k2-backdrop");
    const backdrop = veil ? getComputedStyle(veil) : getComputedStyle(frame, "::backdrop");
    return {
      frame: box(frame),
      drawn: [style.borderTopWidth, style.outlineStyle, style.borderRadius, style.backgroundColor, style.boxShadow],
      veil: [backdrop.backgroundColor, backdrop.backdropFilter],
      title: [...box(frame.querySelector("h2")!).slice(1, 2), type(frame.querySelector("h2")!)],
      words: [box(range).slice(0, 2), Math.round(range.getBoundingClientRect().height), type(words)],
      buttons: [...frame.querySelectorAll("button")].map((button) => {
        const shown = getComputedStyle(button);
        return [button.textContent!.trim(), box(button), shown.backgroundColor, shown.borderRadius, type(button)];
      }),
      icons: frame.querySelectorAll("i, svg, .k2-icon").length,
    };
  });

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${width} ${theme}: prompts.confirm draws the question of Dialog.confirm`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 900 },
        hasTouch: width === 390,
        isMobile: width === 390,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        await page.route("http://question.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path === "/"
            ? route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${reset}</style><style>${css}</style><style>:root{--k2b-font-sans:Onest}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2b-ui k2-ui" data-theme="${theme}"><div id="root"></div></body></html>`,
              })
            : route.fulfill({ path: resolve(ui, "dist", `.${path}`) });
        });
        await page.goto("http://question.test/");
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__mounted === true);
        const found = [];
        for (const way of ["Ask in v2", "Ask with prompts"]) {
          await page.getByRole("button", { name: way }).click();
          await page.getByRole("button", { name: "Delete", exact: true }).waitFor();
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await settled(page);
          found.push(await look(page));
          if (shots) await page.screenshot({ path: join(shots, `${way === "Ask in v2" ? "v2" : "prompts"}-${theme}-${width}.png`) });
          await page.getByRole("button", { name: "Cancel" }).click();
          await page.getByRole("button", { name: "Delete", exact: true }).waitFor({ state: "detached" });
        }
        expect(found[1]).toEqual(found[0]);
        expect(found[1]).toMatchObject({ icons: 0 });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);
