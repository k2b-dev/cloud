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

// A code block keeps its lines on a surface of its own: a line longer than the column scrolls inside the block, so the
// page never scrolls sideways. Inline code stays text in the line.
const long = `{ "event": "delivery.failed", "endpoint": "https://hooks.example.org/inbound/orders", "attempt": 3, "status": 502, "nextRetryAt": "2026-12-08T14:05:00Z", "requestId": "req_7f3a9c2e", "pad": "${"x".repeat(6)}" }`;

for (const width of [390, 1440])
  test(`at ${width} px a code block with a 200-character line stands on its surface and scrolls inside, the page does not`, async () => {
    expect(long).toHaveLength(200);
    const markup = renderToString(() =>
      createComponent(Prose, { markdown: ["Der Webhook meldet `delivery.failed`:", "", "```json", long, "```"].join("\n") }),
    );
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="k2-ui" style="margin:0">${markup}</body></html>`,
      );
      await settled(page);
      const found = await page.evaluate(() => {
        const pre = document.querySelector<HTMLElement>(".k2-prose pre")!;
        const code = getComputedStyle(document.querySelector(".k2-prose p > code")!);
        const style = getComputedStyle(pre);
        return {
          page: document.documentElement.scrollWidth === document.documentElement.clientWidth,
          scrolls: pre.scrollWidth > pre.clientWidth && style.overflowX === "auto",
          lines: Math.round(pre.querySelector("code")!.getBoundingClientRect().height / Number.parseFloat(style.lineHeight)),
          surface: style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.boxShadow !== "none",
          inline: [code.backgroundColor, code.paddingLeft],
        };
      });
      expect(found).toEqual({ page: true, scrolls: true, lines: 1, surface: true, inline: ["rgba(0, 0, 0, 0)", "0px"] });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
