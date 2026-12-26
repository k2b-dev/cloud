import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

// The footer of `prompts.*`: buttons that do not fit side by side stand below each other, the main one last, and every
// label is read whole. Which fit depends on real text metrics, so a real engine runs the shipped build and stylesheet.

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
// Lives only in memory; its path makes bare imports resolve from this package.
const entry = resolve(import.meta.dir, "dialog-foot.fixture.ts");
const fixture = `
import { prompts } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
window.openPrompt = (kind, confirmText, cancelText) => {
  const options = { title: "Entwurf schließen?", confirmText, cancelText };
  if (kind === "confirm") void prompts.confirm("Die Änderungen gehen verloren.", { ...options, variant: "danger" });
  if (kind === "phrase") void prompts.confirm("Die Änderungen gehen verloren.", { ...options, variant: "danger", confirmationPhrase: "Atlas" });
  if (kind === "alert") void prompts.alert("Die Änderungen sind gespeichert.", options);
  if (kind === "form") void prompts.form({ ...options, fields: { name: { type: "text", label: "Name" } } });
};
`;

let browser: Browser;
let client: string;
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
  if (!build.success) throw new AggregateError(build.logs, "dialog foot fixture failed");
  client = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const labels: Record<string, [confirm: string, cancel: string]> = {
  "two long labels": ["Änderungen verwerfen und schließen", "Weiter bearbeiten"],
  "one very long word": ["Datenschutzgrundverordnungseinwilligungsbestätigung", "Abbrechen"],
  "short labels": ["Speichern", "Abbrechen"],
};

const withPrompt = async (kind: string, width: number, text: number, names: [string, string], run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 500 });
  try {
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html { font-size: ${text}% }</style></head><body class="k2b-ui"></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.evaluate(([kind, confirm, cancel]) => Reflect.get(window, "openPrompt")(kind, confirm, cancel), [kind, ...names]);
    await page.locator("dialog[open] .k2b-dialog__actions").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Every button's box, and whether its words lie inside it and it inside the dialog. */
const buttons = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>("dialog[open] .k2b-dialog__actions button")].map((button) => {
      const box = button.getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(button);
      const whole = [...words.getClientRects()].every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5);
      const hit = (y: number) => document.elementFromPoint(box.left + box.width / 2, y) === button;
      return {
        // a tap anywhere on the button, its upper and lower edge too, is this button's and no neighbor's tap area
        takesTaps: hit(box.top + 1) && hit(box.top + box.height / 2) && hit(box.bottom - 1),
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        width: Math.round(box.width),
        whole: whole && box.left >= dialog.left - 0.5 && box.right <= dialog.right + 0.5,
      };
    });
  });

for (const kind of ["confirm", "phrase", "alert", "form"])
  for (const [name, names] of Object.entries(labels))
    test(`${kind}, ${name}: every label is whole and every button takes its taps, also narrow and with large text`, async () => {
      for (const [width, text] of [
        [1440, 100],
        [390, 100],
        [320, 100],
        [390, 125],
        [390, 150],
        [390, 200],
        [320, 200],
      ] as const)
        await withPrompt(kind, width, text, names, async (page) => {
          // on a phone the tap areas of touch screens apply, else the taps below would prove nothing
          if (width < 500) expect(await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches)).toBe(true);
          const all = await buttons(page);
          expect(all.map((button) => button.takesTaps)).toEqual(all.map(() => true));
          expect(all.map((button) => button.whole)).toEqual(all.map(() => true));
          // reading order is the keyboard's order: each one stands after the one before it, or on a line under it
          for (let index = 1; index < all.length; index++) {
            const [before, button] = [all[index - 1]!, all[index]!];
            if (button.top < before.bottom - 0.5) expect(button.left).toBeGreaterThan(before.left);
            else expect(button.top).toBeGreaterThan(before.bottom);
          }
          // buttons that fit keep their own width, at the end of the line
          if (name === "short labels" && text === 100) for (const button of all) expect(button.width).toBeLessThan(120);
        });
    }, 60_000);
