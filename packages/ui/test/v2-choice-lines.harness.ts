import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "./browser";
import { bundleV2Entry } from "./v2-bundle";
import type {} from "./v2-choice-lines.client";
import type { Scene } from "./v2-choice-lines.fixture";

const css = shippedV2Sheet(resolve(import.meta.dir, ".."));
const testCss = "html, body { margin: 0; } #root { padding: 16px; } .ti { display: inline-block; width: 1em; height: 1em; }";
export const kinds = ["points", "boxes", "cards"] as const;

let browser: Browser;
let client: string;
let server: (scene: Scene) => { html: string; script: string };
/** Called by each test file at its top: the browser and the fixture for its scenes. */
export const useChoiceScenes = () => {
  beforeAll(async () => {
    const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-choice-lines-")), "server.js");
    await Bun.write(file, await bundleV2Entry("v2-choice-lines.server.tsx", "ssr"));
    const [{ render }, bundled, launched] = await Promise.all([
      import(file) as Promise<{ render: (scene: Scene) => { html: string; script: string } }>,
      bundleV2Entry("v2-choice-lines.client.tsx", "dom"),
      launchBrowser(),
    ]);
    [server, client, browser] = [render, bundled, launched];
  }, launchHookMs);
  afterAll(async () => {
    await browser?.close();
  });
};

/** `drawn`: the server sent nothing, so the browser draws the scene. */
type Options = { width?: number; dark?: boolean; touch?: boolean; scale?: number; drawn?: boolean };
export const boxesOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-k2-part="Choice"] label, [data-k2-part="Choice"] label *')].map((part) =>
      JSON.stringify(part.getBoundingClientRect()),
    ),
  );
export const withScene = async (scene: Scene, run: (page: Page) => Promise<void>, options: Options = {}) => {
  const { width = 640, dark = false, touch = false, scale = 1, drawn = false } = options;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, deviceScaleFactor: scale });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const { html, script } = server(scene);
    await page.setContent(
      `<!doctype html><html lang="${scene.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root">${drawn ? "" : html}</div></body></html>`,
    );
    await settled(page);
    const first = await boxesOf(page);
    await page.evaluate((scene) => {
      window.__k2ChoiceScene = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Live === true);
    await settled(page);
    // nothing jumps when the page becomes live
    if (!drawn) expect(await boxesOf(page)).toEqual(first);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
export type Option = NonNullable<Parameters<Window["__choice"]["update"]>[0]>[number];
export const option = (page: Page, value: string) => page.locator(`input[value="${value}"]`);
export const card = (page: Page, value: string) => page.locator("label", { has: option(page, value) });
/** What the form sends now, what `onChange` was called with, and which options show as chosen. */
export const state = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => ({
    sent: new FormData(document.querySelector("form")!).getAll("invoice"),
    calls: window.__choice.calls,
    shown: [...document.querySelectorAll("label")]
      .filter((label) => label.querySelector(".k2-mark [data-checked], .k2-chip[data-pressed]"))
      .map((label) => label.querySelector("input")!.value),
  }));
};
export const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : document.activeElement?.role));
