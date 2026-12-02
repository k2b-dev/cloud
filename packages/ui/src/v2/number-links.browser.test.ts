import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let markup: string;
let client: string;
beforeAll(async () => {
  [browser, markup, client] = await Promise.all([launchBrowser(), serverMarkup("../v2-number-links"), demoBundle("../v2-number-links")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the server sends number targets once and leaves state and linked tile content alone", () => {
  for (const href of ["#accounts", "#documents", "#unread", "#today", "#archive", "#tables", "#projects"])
    expect(markup.match(new RegExp(`href="${href}"`, "g"))).toHaveLength(1);
  for (const href of ["#waiting", "#delayed", "#low", "#active"]) expect(markup).not.toContain(`href="${href}"`);
  expect(markup).not.toContain("Open documents");
});

for (const width of [1440, 390])
  test(`${width}: number links keep a quiet target, work by keyboard and skip clipped facts`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://number-links.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://number-links.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.locator("#root").evaluate((root) => {
            root.replaceChildren();
          });
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const links = await page.locator(".k2-number-link[href]").evaluateAll((links) =>
          links.map((link) => ({
            arrow: link.querySelector('[aria-hidden="true"]')?.textContent,
            ink: getComputedStyle(link).color === getComputedStyle(link.parentElement!).color,
            underline: getComputedStyle(link).textDecorationLine,
          })),
        );
        expect(links).toHaveLength(6);
        expect(links.every((link) => link.arrow === "›" && link.ink && link.underline === "none")).toBe(true);
      }
      const clipped = await page.locator(".k2-status-facts > .k2-fact").evaluateAll((facts) =>
        facts.map((fact) => ({
          away: fact.getBoundingClientRect().top >= fact.parentElement!.getBoundingClientRect().bottom - 1,
          inert: (fact as HTMLElement).inert,
        })),
      );
      expect(clipped.every((fact) => fact.away === fact.inert)).toBe(true);
      if (width === 390) expect(clipped.some((fact) => fact.away)).toBe(true);
      await page.getByRole("link", { name: "Accounts: 128", exact: true }).focus();
      await page.keyboard.press("Enter");
      expect(new URL(page.url()).hash).toBe("#accounts");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
