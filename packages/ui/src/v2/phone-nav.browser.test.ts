import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
let markup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-phone-nav"), serverMarkup("../v2-phone-nav")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const scopes = [
  { scope: "standalone", marker: "" },
  ...["data-k2-host-navigation", "data-k2-host-search", "data-k2-host-menu"].flatMap((marker) => [
    { scope: "hosted", marker },
    { scope: "nested", marker },
    { scope: "inner-hosted", marker },
  ]),
];
for (const { scope, marker } of scopes)
  for (const width of scope === "standalone" || scope === "hosted" ? [1440, 1024, 390] : [390])
    test(`Standalone phone navigation before and after mounting at ${width}px (${scope} ${marker})`, async () => {
      const hosted = scope !== "standalone";
      const innerHost = scope === "inner-hosted";
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.route("http://phone-nav.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path === "/"
            ? route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui" ${innerHost ? "" : marker}><div id="root" ${scope === "nested" || innerHost ? 'class="k2-ui"' : ""} ${innerHost ? marker : ""}>${markup}</div></body></html>`,
              })
            : route.fulfill({ path: resolve(dist, `.${path}`) });
        });
        await page.goto("http://phone-nav.test/");
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        // The standalone server sends the room and trigger without a Cloud layout or client measurements.
        expect(Number(await page.locator(".k2-ws").getAttribute("data-k2-room"))).toBeGreaterThan(0);
        const shape = () =>
          page.evaluate(() => {
            const box = (selector: string) => {
              const rect = document.querySelector(selector)!.getBoundingClientRect();
              return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
            };
            return {
              head: box('.k2-ws-main > [data-slot="head"] > .k2-bar'),
              toggle: box(".k2-ws-toggle"),
              side: box(".k2-ws-side"),
              body: box(".k2-pane"),
            };
          });
        const sent = await shape();
        expect(sent.head.height).toBe(width < 1024 && !hosted ? 44 : 56);
        const tabShape = () =>
          page.evaluate(() => {
            const head = document.querySelector('.k2-ws-main > [data-slot="head"] > .k2-bar')!.getBoundingClientRect();
            const location = document.querySelector(".k2-bar-start > .k2-inline > .k2-text")!.getBoundingClientRect();
            const tab = document.querySelector(".k2-tab[aria-current]")!.getBoundingClientRect();
            return { line: head.bottom, marker: tab.bottom, gap: tab.left - location.right };
          });
        const tabs = await tabShape();
        expect(Math.abs(tabs.marker - tabs.line)).toBeLessThanOrEqual(0.5);
        expect(tabs.gap).toBe(width < 1024 ? 16 : 12);
        expect(sent.toggle.width > 0).toBe(width < 1280 && (width >= 1024 || !hosted));
        expect(sent.side.width > 0).toBe(width >= 1280);
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__mounted === true);
        await settled(page);
        expect(await shape()).toEqual(sent);
        expect(await tabShape()).toEqual(tabs);
        if (width < 1280 && (width >= 1024 || !hosted)) {
          const toggle = page.getByRole("button", { name: "Seitenleiste zeigen" });
          await toggle.click();
          const panel = page.getByRole("dialog", { name: "Seitenleiste", exact: true });
          await panel.waitFor();
          await settled(page);
          expect(await panel.getAttribute("data-presentation")).toBe(width < 1024 ? "sheet" : null);
          const bounds = await panel.boundingBox();
          expect(bounds).not.toBeNull();
          if (width < 1024) {
            expect(bounds!.width).toBe(width);
            expect(Math.abs(bounds!.y + bounds!.height - 900)).toBeLessThanOrEqual(1);
          }
          expect(await panel.locator('[data-k2-part="Nav"]').count()).toBe(1);
          expect(await panel.evaluate((element) => element.contains(document.activeElement))).toBe(true);
          await panel.getByRole("searchbox", { name: "In Anfragen suchen" }).fill("Küche");
          await page.evaluate(() => {
            Reflect.set(window, "__navBody", document.querySelector(".k2-ws-side-body"));
          });
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
          expect(await toggle.evaluate((button) => button === document.activeElement)).toBe(true);
          await toggle.click();
          await panel.waitFor();
          expect(await panel.getByRole("searchbox", { name: "In Anfragen suchen" }).inputValue()).toBe("Küche");
          expect(await page.evaluate(() => Reflect.get(window, "__navBody") === document.querySelector(".k2-ws-side-body"))).toBe(true);
          await panel.getByRole("link", { name: "Archiv", exact: true }).click();
          await panel.waitFor({ state: "detached" });
          expect(await page.evaluate(() => location.hash)).toBe("#archive");
          await toggle.click();
          await panel.waitFor();
          await page.waitForFunction(() => document.querySelector('[data-k2-part="Drawer"]')?.contains(document.activeElement));
          await page.setViewportSize({ width: 1440, height: 900 });
          await panel.waitFor({ state: "detached" });
          await page.waitForFunction(() => document.activeElement?.closest(".k2-ws-side") !== null);
          expect(await page.locator('.k2-ws-side [aria-current="page"]').evaluate((entry) => entry === document.activeElement)).toBe(true);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);

// A host's bar (Cloud's phone bar) shows under 64rem, not under 1024px. With a 12 px browser font 64rem is 768 px: from
// there to 1024 px no host bar shows, so the hosted workspace keeps its own menu button, or its navigation is out of
// reach. With a 20 px font 64rem is 1280 px: from 1024 px to there the host's bar stands above the wide layout, so the
// workspace leaves its button to it instead of offering the navigation twice. There a column beside the workspace (the
// panel) leaves it 1000 px, too few for its sidebar beside its columns, so its sidebar is a drawer as on a narrower
// window. Only Chromium sets the browser's font size (Page.setFontSizes).
const fonts = [
  { font: 12, edge: 768, widths: [752, 767, 768, 900, 1023], host: undefined },
  { font: 20, edge: 1280, widths: [1100, 1200, 1279, 1280, 1340], host: 1000 },
];
for (const marker of ["data-k2-host-navigation", "data-k2-host-search", "data-k2-host-menu"])
  for (const { font, edge, widths, host } of fonts)
    for (const width of widths)
      test.skipIf(browserName === "webkit")(
        `${width}px with a ${font} px browser font: a hosted workspace has its menu button exactly where no host bar shows (${marker})`,
        async () => {
          const page = await browser.newPage({ viewport: { width, height: 900 } });
          page.setDefaultTimeout(2000);
          const errors = pageErrors(page);
          try {
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Page.setFontSizes", { fontSizes: { standard: font } });
            await page.route("http://phone-nav.test/**", (route) => {
              const path = new URL(route.request().url()).pathname;
              return path === "/"
                ? route.fulfill({
                    contentType: "text/html",
                    body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0 ${width - (host ?? width)}px 0 0;display:flex}</style></head><body class="k2-ui" ${marker}><div id="root">${markup}</div></body></html>`,
                  })
                : route.fulfill({ path: resolve(dist, `.${path}`) });
            });
            await page.goto("http://phone-nav.test/");
            await page.evaluate(() => document.fonts.ready);
            await page.addScriptTag({ content: client });
            await page.waitForFunction(() => window.__mounted === true);
            await settled(page);
            const hostBar = width < edge;
            const toggle = page.getByRole("button", { name: "Seitenleiste zeigen" });
            await toggle.waitFor({ state: hostBar ? "hidden" : "visible" });
            expect(await page.locator(".k2-ws-side").evaluate((side) => side.getBoundingClientRect().width)).toBe(0);
            if (!hostBar) {
              await toggle.click();
              const panel = page.getByRole("dialog", { name: "Seitenleiste", exact: true });
              await panel.waitFor();
              expect(await panel.locator('[data-k2-part="Nav"]').count()).toBe(1);
              await page.keyboard.press("Escape");
              await panel.waitFor({ state: "detached" });
            }
            expect(errors).toEqual([]);
          } finally {
            await page.close();
          }
        },
        20_000,
      );

// The drawer is open with the focus in it, and the window narrows past 64rem: the host's bar takes the navigation, the
// workspace's menu button leaves and the drawer closes. The focus goes to the host's own button for the navigation
// (`data-k2-host-navigation-button`), not to the sidebar that no longer shows. With a 20 px font a column beside the
// workspace (the panel) leaves it 1000 px of the wider window, as above, and keeps its own width as the window narrows,
// so the workspace narrows with it.
for (const { font, from, to, host } of [
  { font: 20, from: 1340, to: 1200, host: 1000 },
  { font: 12, from: 900, to: 752, host: undefined },
])
  test.skipIf(browserName === "webkit")(
    `${from} to ${to}px with a ${font} px browser font: the drawer that closes for the host's bar hands its focus to the host's button`,
    async () => {
      const page = await browser.newPage({ viewport: { width: from, height: 900 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Page.setFontSizes", { fontSizes: { standard: font } });
        await page.route("http://phone-nav.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path === "/"
            ? route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:48px ${from - (host ?? from)}px 0 0;display:flex}</style></head><body class="k2-ui" data-k2-host-navigation><button data-k2-host-navigation-button aria-label="Bar">Navigation</button><div id="root">${markup}</div></body></html>`,
              })
            : route.fulfill({ path: resolve(dist, `.${path}`) });
        });
        await page.goto("http://phone-nav.test/");
        await page.evaluate(() => document.fonts.ready);
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__mounted === true);
        await settled(page);
        await page.getByRole("button", { name: "Seitenleiste zeigen" }).click();
        const panel = page.getByRole("dialog", { name: "Seitenleiste", exact: true });
        await panel.waitFor();
        await panel.locator("a[href], button").first().focus();
        expect(await panel.evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
        await page.setViewportSize({ width: to, height: 900 });
        await panel.waitFor({ state: "detached" });
        await settled(page);
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bar");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
    20_000,
  );

for (const state of ["collapsible", "collapsed"] as const)
  for (const width of [1024, 390, 320])
    test(`${width}px: the menu button covers nothing of the head of a ${state} workspace with the rail, before and after mounting`, async () => {
      const [sentMarkup, script] = await Promise.all([serverMarkup(`../v2-phone-nav-${state}`), demoBundle(`../v2-phone-nav-${state}`)]);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.route("http://phone-nav.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path === "/"
            ? route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sentMarkup}</div></body></html>`,
              })
            : route.fulfill({ path: resolve(dist, `.${path}`) });
        });
        await page.goto("http://phone-nav.test/");
        await page.evaluate(() => document.fonts.ready);
        const room = () =>
          page.evaluate(() => {
            const button = document.querySelector(".k2-ws-toggle")!.getBoundingClientRect();
            const start = document.querySelector('[data-slot="head"] > .k2-bar > .k2-bar-start')!.getBoundingClientRect();
            return {
              shown: button.width > 0,
              gap: start.left - button.right,
              side: document.querySelector(".k2-ws-side")!.getBoundingClientRect().width,
            };
          });
        await settled(page);
        const sent = await room();
        const phone = width < 1024;
        expect(sent.shown).toBe(phone);
        if (phone) expect(sent.gap).toBeGreaterThanOrEqual(0);
        // where the columns leave the sidebar no room it is its rail, on the phone the menu button's sheet
        expect(sent.side).toBe(phone ? 0 : 56);
        await page.locator("#root").evaluate((root) => {
          root.replaceChildren();
        });
        await page.addScriptTag({ content: script });
        await page.waitForFunction(() => window.__mounted === true);
        await settled(page);
        expect(await room()).toEqual(sent);
        if (phone) {
          await page.locator(".k2-ws-toggle").click();
          const sheet = page.locator('.k2-drawer[data-presentation="sheet"]');
          await sheet.waitFor();
          // the sheet shows the whole sidebar, also of one that was left narrowed
          await sheet.getByText("Archiv", { exact: true }).waitFor({ state: "visible" });
          await page.keyboard.press("Escape");
          await sheet.waitFor({ state: "detached" });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);
