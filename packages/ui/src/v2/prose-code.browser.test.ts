import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Code in reading text reads sign by sign: inline code and a fenced block in Prose take the mono face, in the size of
// the text around them, also on a host that gives every element its text face (`* { font-family }`, as Cloud does).

const root = mkdtempSync(resolve(tmpdir(), "k2-v2-prose-code-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Prose } = await import("./content");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

const text = ["Setze `retries` auf 3:", "", "```json", '{ "retries": 3 }', "```"].join("\n");

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("inline and block code in Prose take the mono face in the size of the text", async () => {
  const markup = renderToString(() => createComponent(Prose, { markdown: text }));
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>* { font-family: "Onest", sans-serif; }</style></head><body class="k2-ui">${markup}</body></html>`,
    );
    await settled(page);
    const found = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(`.k2-prose ${selector}`)!);
      // the first face of a list; browsers differ in how they quote it
      const face = (family: string) => family.split(",")[0]!.replace(/["']/g, "").trim();
      const mono = face(getComputedStyle(document.body).getPropertyValue("--k2-font-mono"));
      return {
        mono,
        faces: ["p > code", "pre", "pre > code"].map((selector) => face(style(selector).fontFamily)),
        sizes: ["p > code", "pre > code"].map((selector) => style(selector).fontSize === style("p").fontSize),
        text: face(style("p").fontFamily),
      };
    });
    expect(found).toEqual({ mono: "Geist Mono", faces: Array(3).fill("Geist Mono"), sizes: [true, true], text: "Onest" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
