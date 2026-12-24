import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs } from "../../../../../../../packages/ui/test/browser";
import { echoGroups, trailingLines } from "./head-rule.test-fixture";

// The head-rule checks read plain markup, so their own rules are pinned on small pages without a screen around them.
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const page = async (body: string): Promise<Page> => {
  const opened = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await opened.setContent(`<!doctype html><html lang="de"><body style="margin: 0"><main>${body}</main></body></html>`);
  return opened;
};

const group = (head: string, rows: string[]) =>
  `<tr data-group=""><td colspan="2">${head}</td></tr>${rows.map((row) => `<tr><td>${row}</td><td>1 GB</td></tr>`).join("")}`;

test("echoGroups compares whole names: the head's words without its figures, the row's whole first cell", async () => {
  const opened = await page(
    `<table><tbody>${[
      // the echo: the head and its only row say the same, the head's count does not belong to its name
      group('<span><span>Standard</span><span class="k2-group-row-meta">1</span></span>', ["Standard"]),
      // a row that says more than the head is no echo, even where its first words are the head's
      group("<span>Archiv</span>", ["<span>Archiv</span><span> · integriert</span>"]),
      // a head whose first words are the row's is no echo either
      group("<span><b>Weitere</b> Buckets</span>", ["Weitere"]),
      // a head over several rows names what they share
      group("<span>Extern</span>", ["Extern", "Extern"]),
    ].join("")}</tbody></table>`,
  );
  try {
    expect(await echoGroups(opened)).toEqual(["Standard › Standard"]);
  } finally {
    await opened.close();
  }
});

test("trailingLines follows the pane's own scroll area, not a taller scroller inside it, and counts a black line", async () => {
  const line = "border-bottom: 1px solid rgb(0, 0, 0)";
  const opened = await page(
    `<div data-k2-part="Pane" style="height: 300px; display: flex; flex-direction: column">` +
      `<div style="overflow-y: auto; height: 120px">` +
      // a table's own scroller, taller than the pane's area: its rows draw lines, its end is not the pane's end
      `<div style="overflow-y: auto; height: 260px"><div style="height: 40px; ${line}">a</div><div style="height: 40px; ${line}">b</div></div>` +
      `<div data-k2-part="Bar" style="height: 40px">Links</div>` +
      `</div></div>` +
      // a second pane that ends with a line under its last part
      `<div data-k2-part="Pane" style="height: 200px; display: flex; flex-direction: column">` +
      `<div style="overflow-y: auto; height: 100px"><div data-k2-part="Section" style="height: 40px; ${line}">Zuletzt</div></div>` +
      `</div>`,
  );
  try {
    expect(await trailingLines(opened)).toEqual(["Section: Zuletzt"]);
  } finally {
    await opened.close();
  }
});
