import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const axe = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const entry = resolve(import.meta.dir, "button-field-aria.fixture.ts");
const hint = "PDF or photo (JPG, PNG, WebP), at most 25 MB.";
const fixture = `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { ColorInput, DatePicker, FileDropzone, ImageInput, PinInput, SelectChip, Switch } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
render(() => [
  createComponent(FileDropzone, {
    label: "Attachment", title: "Scan of the contract", hint: ${JSON.stringify(hint)}, required: true,
    description: "Upload one file.", choose: async () => { throw new Error("Try again."); }, onDrop() {},
  }),
  createComponent(FileDropzone, { "aria-label": "Receipt", title: "Choose a photo", onDrop() {} }),
  createComponent(ColorInput, { label: "Accent", required: true, value: "#123abc" }),
  createComponent(ColorInput, { label: "Swatch", required: true, compact: true, value: "#123abc" }),
  createComponent(DatePicker, { label: "Due", required: true, appearance: "plain", value: "2026-10-09" }),
  createComponent(SelectChip, { label: "State", required: true, value: "open", options: [{ value: "open", label: "Open" }] }),
  createComponent(PinInput, { label: "Code", required: true, value: "" }),
  createComponent(Switch, { label: "Notify me", required: true, value: false }),
  createComponent(ImageInput, { label: "Avatar", required: true, value: null, onValueChange() {} }),
], document.querySelector("main"));
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the field buttons.");
const script = await build.outputs[0]!.text();

/** Pins only `Date` in the page (timers and frames stay real): the clock flows on from `at`. */
const pinDate = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`required field buttons expose their visible text at ${width} px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    try {
      await page.setContent(`<!doctype html><html lang="en"><style>${css}</style><body class="k2b-ui"><main></main></body></html>`);
      await page.evaluate(pinDate, Date.parse("2026-10-09T12:00:00Z"));
      await page.addScriptTag({ content: script });
      await page.addScriptTag({ content: axe });
      await settled(page);
      const issues = await page.evaluate(async () => {
        const result = await window.axe!.run(document, {
          runOnly: { type: "rule", values: ["aria-allowed-attr", "label-content-name-mismatch"] },
          rules: { "label-content-name-mismatch": { enabled: true } },
        });
        return result.violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
      });
      expect(issues).toEqual([]);
      const zone = page.getByRole("button", { name: /Attachment.*Scan of the contract/ });
      expect(await zone.count()).toBe(1);
      expect(await page.getByRole("button", { name: /Receipt.*Choose a photo/ }).count()).toBe(1);
      await zone.click();
      await page.getByRole("alert").waitFor();
      expect(await zone.getAttribute("aria-invalid")).toBe("true");
      const description = await zone.evaluate((button) =>
        button
          .getAttribute("aria-describedby")
          ?.split(" ")
          .map((id) => document.getElementById(id)?.textContent),
      );
      expect(description).toEqual(expect.arrayContaining(["Required", "Upload one file.", hint, "Try again."]));
    } finally {
      await page.close();
    }
  }, 20_000);
