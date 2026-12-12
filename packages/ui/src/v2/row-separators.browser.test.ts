import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { groupedRowsFixture, markedRowsFixture } from "../../test/v2-marked-rows.fixture";

const sheets = ["v2.css", "../../dist/v2.css"].map((path) => readFileSync(resolve(import.meta.dir, path), "utf8"));
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const [sheet, css] of sheets.entries())
  for (const theme of ["light", "dark"])
    for (const width of [1440, 390])
      test(`${sheet ? "shipped" : "source"}, ${theme}, ${width}: marked rows part by tint without moving`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await page.setContent(
            `<!doctype html><html><head><style>${css}</style></head><body class="k2-ui" data-theme="${theme}">${markedRowsFixture}${groupedRowsFixture}</body></html>`,
          );
          await settled(page);
          for (const density of ["1", "2", "3"]) {
            await page.locator(".k2-row, .k2-virtual, .k2-table").evaluateAll((elements, value) => {
              for (const element of elements) element.setAttribute("data-lines", element.matches("table") && value === "3" ? "1" : value);
            }, density);
            for (const name of ["list", "nav", "virtual", "phone", "digest", "section", "table", "grid", "virtual-table"]) {
              const root = page.locator(`[data-case="${name}"]`);
              const rows = root.locator(".k2-row, tbody > tr");
              const geometry = () =>
                rows.evaluateAll((elements) =>
                  elements.map((row) => {
                    const { x, y, width, height } = row.getBoundingClientRect();
                    return { x, y, width, height };
                  }),
                );
              await rows.nth(2).evaluate((row) => {
                if (row instanceof HTMLElement) row.focus({ preventScroll: true });
              });
              const shadows = () =>
                rows
                  .nth(2)
                  .evaluate((row) => [row, ...row.querySelectorAll(":scope > td")].map((element) => getComputedStyle(element).boxShadow));
              const focused = await shadows();
              const before = await geometry();
              const lines = () =>
                rows.evaluateAll((elements) =>
                  elements.map((row) => {
                    const clear = (color: string) => color === "transparent" || color === "rgba(0, 0, 0, 0)";
                    const visible = (style: CSSStyleDeclaration) =>
                      Number.parseFloat(style.borderBottomWidth) > 0 && !clear(style.borderBottomColor);
                    const pseudo = getComputedStyle(row, "::after");
                    const connector = getComputedStyle(row, "::before");
                    return {
                      line:
                        visible(getComputedStyle(row)) ||
                        (pseudo.content !== "none" && pseudo.display !== "none" && visible(pseudo)) ||
                        [...row.querySelectorAll(":scope > td")].some((cell) => visible(getComputedStyle(cell))),
                      connector: connector.content !== "none" && !clear(connector.backgroundColor),
                    };
                  }),
                );
              const plain = await lines();
              for (const state of ["current", "selected"]) {
                const attribute =
                  name.includes("table") || name === "grid" ? (state === "current" ? "aria-current" : "data-selected") : `data-${state}`;
                await rows.nth(2).evaluate((row, attr) => row.setAttribute(attr, "true"), attribute);
                const marked = await lines();
                expect(marked.slice(1, 3), `${name}, ${density}, ${state}`).toEqual([
                  { line: false, connector: false },
                  { line: false, connector: false },
                ]);
                expect(marked[0]).toEqual(plain[0]);
                expect(marked[3]).toEqual(plain[3]);
                expect(await geometry()).toEqual(before);
                expect(await shadows()).toEqual(focused);
                await rows.nth(2).evaluate((row, attr) => row.removeAttribute(attr), attribute);
                expect(await lines()).toEqual(plain);
              }
              // A menu tint alone is not a marked row and keeps every separator.
              await rows.nth(2).evaluate((row) => row.setAttribute("data-menu-open", ""));
              expect(await lines()).toEqual(plain);
              await rows.nth(2).evaluate((row) => row.removeAttribute("data-menu-open"));
              if (!["digest", "section"].includes(name) && before[0]!.height > 0) expect(plain[0]!.line).toBe(true);
              // The clear lines are no row's separators: the column head's line stays under a marked first row, under
              // "select all" (every row blue under a sticky head) and in a scrolled virtual table, whose first child is
              // then its spacer row.
              if (["table", "grid", "virtual-table"].includes(name)) {
                const head = root.locator("thead th");
                const ink = () => head.evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).borderBottomColor));
                const header = await ink();
                expect(header.every((color) => color !== "rgba(0, 0, 0, 0)")).toBe(true);
                await rows.first().evaluate((row) => row.setAttribute("aria-current", "true"));
                expect(await ink()).toEqual(header);
                expect((await lines())[0]!.line).toBe(false);
                await rows.evaluateAll((elements) => {
                  for (const row of elements) row.setAttribute("data-selected", "");
                });
                expect(await ink()).toEqual(header);
                if (name === "grid" || name === "virtual-table") expect((await lines()).at(-1)).toEqual(plain.at(-1));
                expect(await geometry()).toEqual(before);
                await rows.evaluateAll((elements) => {
                  for (const row of elements) row.removeAttribute("data-selected");
                });
                if (name === "virtual-table") {
                  await root
                    .locator("tbody")
                    .evaluate((body) =>
                      body.insertAdjacentHTML("afterbegin", '<tr class="k2-virtual-gap" aria-hidden="true"><td colspan="2"></td></tr>'),
                    );
                  expect(await ink()).toEqual(header);
                  await root.locator("tbody > .k2-virtual-gap").evaluate((gap) => gap.remove());
                }
                await rows.first().evaluate((row) => row.removeAttribute("aria-current"));
                expect(await lines()).toEqual(plain);
              }
              // A marked final row drops its own line; a grid's end line and a section's line are no row's and stay,
              // and the section keeps its painted tint extension.
              await rows.last().evaluate((row) => row.setAttribute(row.matches("tr") ? "aria-current" : "data-current", "true"));
              if (name === "grid" || name === "virtual-table") expect((await lines()).at(-1)).toEqual(plain.at(-1));
              else expect((await lines()).at(-1)!.line).toBe(false);
              expect(await geometry()).toEqual(before);
              if (name === "section") {
                expect(await root.locator(".k2-sec").evaluate((section) => getComputedStyle(section).borderBottomColor)).not.toBe(
                  "rgba(0, 0, 0, 0)",
                );
                expect(await rows.last().evaluate((row) => getComputedStyle(row, "::after").backgroundColor)).toBe(
                  await rows.last().evaluate((row) => getComputedStyle(row).backgroundColor),
                );
              }
              await rows.last().evaluate((row) => {
                row.removeAttribute("aria-current");
                row.removeAttribute("data-current");
              });
            }
          }
          // A group head's clear line is the group's, not the row's above it: it stays.
          for (const name of ["list", "virtual", "table", "phone"]) {
            const group = page.locator(`[data-group-case="${name}"]`);
            const target = group.locator(".k2-row, tr:not([data-group])").nth(1);
            const line = () =>
              group
                .locator(".k2-list-group, .k2-bar, tr[data-group] > td")
                .evaluate((head) =>
                  head.matches("td") ? getComputedStyle(head, "::before").backgroundColor : getComputedStyle(head).borderTopColor,
                );
            const plain = await line();
            expect(plain).not.toBe("rgba(0, 0, 0, 0)");
            await target.evaluate((row) => row.setAttribute(row.matches("tr") ? "aria-current" : "data-current", "true"));
            expect(await line(), `${name} group head`).toBe(plain);
          }
        } finally {
          await page.close();
        }
      }, 20_000);
