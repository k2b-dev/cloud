import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";

// Rows of two lines with a lead in a virtual list part by a subtle line from their text on, as a nav's list does: in a
// pane, a conversation list keeps it. Inside a section the entries part by spacing alone, as a `List`'s do there (rule 9):
// a device list in a section drew a line between its entries once it became a `VirtualList`.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const rows = `
  <div class="k2-virtual" data-lines="2">
    <div class="k2-virtual-item"><div class="k2-row" data-lead><span class="k2-row-lead"><span class="k2-icon"></span></span><span>Laptop</span></div></div>
    <div class="k2-virtual-item"><div class="k2-row" data-lead><span class="k2-row-lead"><span class="k2-icon"></span></span><span>Phone</span></div></div>
    <div class="k2-virtual-item" data-last><div class="k2-row" data-lead><span class="k2-row-lead"><span class="k2-icon"></span></span><span>Tablet</span></div></div>
  </div>`;

const plain = `
  <div class="k2-list k2-virtual" data-lines="2">
    <div class="k2-virtual-item"><div class="k2-row"><span>Sender</span></div></div>
    <div class="k2-virtual-item" data-last><div class="k2-row"><span>Reader</span></div></div>
  </div>`;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("virtual rows with or without a lead draw lines in a pane and none inside a section", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui">
        <div id="pane">${rows}</div>
        <section class="k2-sec" id="section">${rows}</section>
        <div id="plain">${plain}</div>
        <section class="k2-sec" id="plain-section">${plain}</section>
      </body></html>`,
    );
    await settled(page);
    const lines = (id: string) =>
      page.evaluate(
        (root) =>
          [...document.querySelectorAll(`#${root} .k2-virtual-item > .k2-row`)].map(
            (row) => getComputedStyle(row, "::after").display !== "none" && getComputedStyle(row, "::after").content !== "none",
          ),
        id,
      );
    // in a pane: a line under every row but the last
    expect(await lines("pane")).toEqual([true, true, false]);
    // in a section: none
    expect(await lines("section")).toEqual([false, false, false]);
    const border = (id: string) =>
      page
        .locator(`#${id} .k2-row`)
        .first()
        .evaluate((row) => getComputedStyle(row).borderBottomWidth);
    expect(await border("plain")).not.toBe("0px");
    expect(await border("plain-section")).toBe("0px");
  } finally {
    await page.close();
  }
});
