import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { List, Row } = await import("./content");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const theme of ["light", "dark"])
  for (const width of [1440, 390])
    test(`${theme}, ${width}: pairing tint has no selection control, exposes its state and preserves row height`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const markup = renderToString(() =>
          createComponent(List, {
            label: "Payments",
            get children() {
              return [
                createComponent(Row, {
                  lines: ["Selected payment", "Invoice 2026-1184"],
                  mark: { icon: "receipt", color: "#0f766e" },
                  select: { selected: true, mode: "tint" },
                }),
                createComponent(Row, {
                  lines: ["Other payment", "Invoice 2026-1198"],
                  mark: { icon: "receipt", color: "#0f766e" },
                  select: { selected: false, mode: "tint" },
                }),
                createComponent(Row, { lines: ["Plain payment", "Invoice 2026-1200"], mark: { icon: "receipt", color: "#0f766e" } }),
                createComponent(Row, {
                  lines: ["Open payment", "Invoice 2026-1201"],
                  current: true,
                  select: { selected: false, mode: "tint" },
                }),
              ];
            },
          }),
        );
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui">${markup}</body></html>`,
        );
        await settled(page);
        const rows = page.getByRole("listitem");
        expect(await rows.count()).toBe(4);
        expect(await page.getByRole("checkbox").count()).toBe(0);
        expect(await page.locator(".k2-mark-input, .k2-tick, [data-select]").count()).toBe(0);
        expect(await rows.nth(0).getAttribute("aria-current")).toBe("true");
        expect(await rows.nth(1).getAttribute("aria-current")).toBeNull();
        expect(await rows.nth(3).getAttribute("aria-current")).toBe("true");
        const look = await rows.evaluateAll((elements) => {
          const probe = document.createElement("i");
          elements[0]!.append(probe);
          probe.style.background = "var(--k2-blue-tint)";
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return {
            expected,
            rows: elements.slice(0, 3).map((row) => ({
              fill: getComputedStyle(row).backgroundColor,
              height: row.getBoundingClientRect().height,
              border: getComputedStyle(row).borderTopWidth,
              divider: `${getComputedStyle(row).borderBottomWidth} ${getComputedStyle(row).borderBottomColor}`,
              mark: row.querySelector("[data-k2-part=Mark]") !== null,
            })),
          };
        });
        expect(look.rows[0]!.fill).toBe(look.expected);
        expect(look.rows[1]!.fill).toBe(look.rows[2]!.fill);
        expect(look.rows[0]!.height).toBe(look.rows[2]!.height);
        expect(look.rows[1]!.height).toBe(look.rows[2]!.height);
        expect(look.rows[0]!.border).toBe(look.rows[2]!.border);
        expect(look.rows.every((row) => row.mark)).toBe(true);
        // rows 1 and 4 are marked, so their lines and the one of row 3, before row 4, have no ink and keep their place
        expect(look.rows[0]!.divider).toBe("1px rgba(0, 0, 0, 0)");
        expect(look.rows[2]!.divider).toBe("1px rgba(0, 0, 0, 0)");
        expect(look.rows[1]!.divider).toStartWith("1px ");
        expect(look.rows[1]!.divider).not.toBe(look.rows[2]!.divider);
        expect(await rows.nth(3).evaluate((row) => getComputedStyle(row).borderBottomWidth)).toBe("0px");
      } finally {
        await page.close();
      }
    });
