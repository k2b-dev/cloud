import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-hydrate.client";

// A record's head made on the server hydrates with every slot that takes JSX: `actions`, `problem` and `tabs` as a
// pane's head (also one that scrolls away, whose line makes its own deeds), `switcher` in a head bar. Each slot is made once (#5378: `<Show when={props.actions}>` made it twice,
// and the browser looked for nodes the server never sent).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-record-head-hydrate-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-record-head-hydrate.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-record-head-hydrate.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a record's head with actions, a problem, tabs and a switcher hydrates without a mismatch, and its deeds stay once", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, hasTouch: true });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    const before = await page.locator("#root").innerHTML();
    for (const id of ["customer", "company"]) expect(before.match(new RegExp(`href="#${id}"`, "g"))).toHaveLength(1);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    expect(errors).toEqual([]);
    // hydration takes the server's nodes: each deed, tab and the switcher is there once, as the server drew it
    const count = (name: string) =>
      page
        .getByRole("button", { name, exact: true })
        .or(page.getByRole("tab", { name, exact: true }))
        .count();
    expect(await count("Laufzettel")).toBe(1);
    expect(await count("Weitere Aktionen")).toBe(1);
    expect(await page.getByRole("button", { name: /Allgemein/ }).count()).toBe(1);
    // each tab once, by its name; the problem's link (a component of its own) once
    for (const tab of ["Übersicht", "Artikel"]) expect(await page.locator(".k2-ohead-tabs .k2-tab", { hasText: tab }).count()).toBe(1);
    // ("Mehr" stays in the page, hidden, while every tab has room)
    expect(await page.locator(".k2-pane:not([data-head-scrolls]) .k2-ohead-tabs .k2-tab:not([hidden])").count()).toBe(2);
    expect(await page.locator(".k2-ohead-problem").getByRole("link", { name: "Klären", exact: true }).count()).toBe(1);
    expect(await page.getByRole("link", { name: "Klären", exact: true }).count()).toBe(1);
    // a head that scrolls away: the block and its line each have their own deed, once; the tabs stand once, after the
    // block; the problem's link stands once, in the block (the line shows only its sign)
    const scrolling = page.locator(".k2-pane[data-head-scrolls]");
    expect(await scrolling.locator(".k2-ohead .k2-btn", { hasText: "Etikett" }).count()).toBe(1);
    expect(await scrolling.locator(".k2-ohead-line .k2-btn", { hasText: "Etikett" }).count()).toBe(1);
    expect(await scrolling.locator(".k2-btn", { hasText: "Etikett" }).count()).toBe(2);
    expect(await scrolling.locator(".k2-ohead-tabs[data-sticks] .k2-tab:not([hidden])").count()).toBe(2);
    expect(await scrolling.locator(".k2-tab:not([hidden])").count()).toBe(2);
    expect(await scrolling.getByRole("link", { name: "Prüfen", exact: true }).count()).toBe(1);
    expect(await page.locator(".k2-ohead-meta > a[href='#customer']").count()).toBe(1);
    const company = page.locator(".k2-record-meta > a[href='#company']");
    expect(await company.count()).toBe(1);
    expect(
      await company.evaluate((link) => {
        const box = link.getBoundingClientRect();
        const bar = link.closest(".k2-bar")!.getBoundingClientRect();
        return box.height >= 44 && box.width >= 44 && box.bottom <= bar.bottom && box.top >= bar.top;
      }),
    ).toBe(true);
    expect(await page.locator(".k2-ohead-line-facts a, a a").count()).toBe(0);
    // and the hydrated head still answers: its menu opens
    await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Stornieren" }).waitFor();
    expect(before.length).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
});
