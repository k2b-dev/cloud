import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { describeV2Page, measureV2Layout } from "./testing";

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
const row = '<div class="k2-row" data-k2-part="Row"><span class="k2-text">Entry</span></div>';

for (const width of [1440, 390])
  for (const [label, wrap, flagged] of [
    ["app wrapper", (content: string) => `<div class="app-rows">${content}</div>`, true],
    ["no wrapper", (content: string) => content, false],
    ["border", (content: string) => `<div style="border:1px solid black">${content}</div>`, false],
    ["background", (content: string) => `<div style="background:blue">${content}</div>`, false],
    ["padding", (content: string) => `<div style="padding:8px">${content}</div>`, false],
    ["own layout", (content: string) => `<div style="display:grid">${content}</div>`, false],
    ["display contents", (content: string) => `<div style="display:contents">${content}</div>`, true],
    ["island", (content: string) => `<solid-island>${content}</solid-island>`, false],
  ] as const)
    test(`${label} between section rows at ${width} px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 600 } });
      try {
        await page.setContent(
          `<style>${css}</style><body class="k2-ui"><section class="k2-sec" data-k2-part="Section">${row}${wrap(row)}</section></body>`,
        );
        const before = await page.locator("body").innerHTML();
        const measured = await measureV2Layout(page);
        expect(measured.wrappers.length).toBe(flagged ? 1 : 0);
        if (flagged) {
          expect(measured.wrappers[0]).toContain("div");
          expect(measured.wrappers[0]).toContain("Section");
          expect(measured.wrappers[0]).toContain("Row");
          expect(measured.wrappers[0]).toContain("remove the wrapper");
          expect(measured.problems).toContain(measured.wrappers[0]!);
          expect(await describeV2Page(page)).toContain("app wrapper without box");
        }
        if (label === "no wrapper") expect(measured.problems).toEqual([]);
        expect(await page.locator("body").innerHTML()).toBe(before);
      } finally {
        await page.close();
      }
    });

test("new spacing selectors are read from CSS, including a wrapper between siblings", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<style>${css}
      .k2-ui .k2-new-a + .k2-new-b { margin-top: 7px; }
      @media (min-width: 99999px) { .k2-ui .k2-new-parent > .k2-inactive { padding-top: 9px; } }
      </style><body class="k2-ui"><div class="k2-new-parent" data-k2-part="Parent">
      <div class="k2-new-a" data-k2-part="A"></div><div class="separator"></div><div class="k2-new-b" data-k2-part="B"></div>
      <div class="inactive-wrapper"><div class="k2-inactive" data-k2-part="Inactive"></div></div>
      </div></body>`);
    const { wrappers } = await measureV2Layout(page);
    expect(wrappers).toHaveLength(1);
    expect(wrappers[0]).toContain("div.separator");
    expect(wrappers[0]).toContain("B");
  } finally {
    await page.close();
  }
});

test("Canvas content is free", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<style>${css}</style><body class="k2-ui"><div data-k2-canvas><section class="k2-sec" data-k2-part="Section"><div>${row}</div></section></div></body>`,
    );
    expect((await measureV2Layout(page)).wrappers).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const wrapped of [true, false]) {
  test(`a form ${wrapped ? "between" : "above"} the v2 parts ${wrapped ? "loses" : "keeps"} field spacing`, async () => {
    const page = await browser.newPage();
    const field = '<div class="k2-field" data-k2-part="Field">Field</div>';
    const content = `<section class="k2-sec" data-k2-part="Section">${field}${wrapped ? `<form>${field}</form>` : field}</section>`;
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><body class="k2-ui">${wrapped ? content : `<form>${content}</form>`}</body>`,
      );
      await settled(page);
      const { wrappers } = await measureV2Layout(page);
      expect(wrappers).toHaveLength(wrapped ? 1 : 0);
      const spacing = await page
        .locator(".k2-field")
        .last()
        .evaluate((field) => {
          const style = getComputedStyle(field);
          return [style.marginTop, style.paddingLeft];
        });
      expect(spacing).toEqual(wrapped ? ["0px", "0px"] : ["12px", "20px"]);
    } finally {
      await page.close();
    }
  });

  test(`a row-end button ${wrapped ? "in a span loses" : "without a span keeps"} its edge alignment`, async () => {
    const page = await browser.newPage();
    const button = '<button class="k2-btn" data-k2-part="Button" data-variant="ghost" data-icon-only>Remove</button>';
    try {
      await page.setContent(`<style>${css}</style><body class="k2-ui">
        <div class="k2-row" data-k2-part="Row" data-lines="1" data-end>
          <span class="k2-row-l1">Entry</span><span class="k2-row-end">${wrapped ? `<span>${button}</span>` : button}</span>
        </div></body>`);
      await settled(page);
      expect((await measureV2Layout(page)).wrappers).toHaveLength(wrapped ? 1 : 0);
      expect(await page.locator("button").evaluate((button) => getComputedStyle(button).marginRight)).toBe(wrapped ? "0px" : "-10px");
    } finally {
      await page.close();
    }
  });
}
