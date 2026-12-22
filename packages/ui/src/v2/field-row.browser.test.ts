import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-field-row"), serverMarkup("../v2-field-row")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) =>
  page.locator(".k2-frow").evaluateAll((rows) =>
    rows.map((row) => {
      const box = (element: Element) => {
        const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
        return { top, bottom, left, right, width, height };
      };
      return {
        box: box(row),
        children: [...row.children].map(box),
        fields: [...row.querySelectorAll(":scope > .k2-field")].map((field) => ({
          box: box(field),
          label: box(field.querySelector(".k2-field-label")!),
          unit: field.querySelector(".k2-field-optional") ? box(field.querySelector(".k2-field-optional")!) : null,
          control: box(field.querySelector(".k2-input")!),
          message: field.querySelector(".k2-field-message") ? box(field.querySelector(".k2-field-message")!) : null,
          action: field.querySelector(".k2-field-action") ? box(field.querySelector(".k2-field-action")!) : null,
        })),
      };
    }),
  );

for (const width of [1024, 390]) {
  test(`at ${width} px Field.Row aligns wrapped labels and controls and preserves ordinary rows, SSR and mounted`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://field-row.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://field-row.test/");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      let server: Awaited<ReturnType<typeof read>> | undefined;
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.addScriptTag({ content: bundle });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const rows = await read(page);
        const note = page.getByRole("textbox", { name: "Beschreibung" });
        const size = () =>
          note.evaluate((field) => {
            const outer = field.parentElement!.getBoundingClientRect();
            const inner = field.getBoundingClientRect();
            return { height: outer.height, top: inner.top - outer.top, bottom: outer.bottom - inner.bottom };
          });
        const height = width === 390 ? 44 : 36;
        const inset = (height - 20) / 2;
        expect(await size()).toEqual({ height, top: inset, bottom: inset });
        if (mounted) {
          await note.fill("Erste Zeile\nZweite Zeile");
          await settled(page);
          expect((await size()).height).toBe(height + 20);
          await note.fill("Kurz");
          await settled(page);
          expect((await size()).height).toBe(height);
        }
        if (mounted) expect(rows).toEqual(server!);
        else server = rows;
        for (const row of rows.slice(0, 4)) {
          const [long, short] = row.fields;
          expect(long!.label.height).toBeGreaterThan(20);
          expect(long!.label.height).toBeLessThanOrEqual(40);
          expect(short!.label.height).toBe(20);
          expect(short!.unit?.right).toBe(short!.control.right);
          expect(short!.unit!.bottom).toBeLessThanOrEqual(short!.label.bottom);
          expect(long!.control.top - long!.label.bottom).toBe(4);
          expect(short!.control.top - short!.label.bottom).toBe(4);
          if (width === 1024) {
            expect(Math.abs(long!.control.top - short!.control.top)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(long!.label.bottom - short!.label.bottom)).toBeLessThanOrEqual(0.5);
            expect(short!.box.left - long!.box.right).toBe(12);
          } else {
            expect(short!.box.left).toBe(long!.box.left);
            expect(short!.box.top - long!.box.bottom).toBe(12);
          }
          if (long!.message) expect(long!.message.top - long!.control.bottom).toBe(4);
          if (long!.action) {
            expect(long!.action.height).toBe(20);
            expect(long!.action.right).toBe(long!.control.right);
            expect(long!.action.left).toBeGreaterThanOrEqual(long!.label.right);
            expect(long!.action.bottom).toBeLessThanOrEqual(long!.control.top - 4);
          }
        }
        // Compare geometry to the previous CSS: one-line/no-message rows and non-Field children must not move.
        const legacy = await page.addStyleTag({
          content: `.k2-ui .k2-frow { grid-template-rows: none; gap: 12px; }
            .k2-ui .k2-frow > * { grid-row: auto; }
            .k2-ui .k2-frow > .k2-field { grid-template-rows: minmax(20px, auto) auto auto; }
            .k2-ui .k2-frow > .k2-field > .k2-field-label { align-self: center; }
            .k2-ui .k2-frow > .k2-field > .k2-field-action { align-self: auto; }`,
        });
        const before = await read(page);
        await legacy.evaluate((element) => element.parentNode?.removeChild(element));
        for (let index = width === 390 ? 0 : 4; index < rows.length; index++) {
          const relative = (row: (typeof rows)[number]) => {
            const box = (value: (typeof row)["box"]) => ({ ...value, top: value.top - row.box.top, bottom: value.bottom - row.box.top });
            return {
              height: row.box.height,
              children: row.children.map(box),
              fields: row.fields.map((field) => ({
                label: box(field.label),
                control: box(field.control),
                message: field.message && box(field.message),
                action: field.action && box(field.action),
              })),
            };
          };
          expect(relative(rows[index]!)).toEqual(relative(before[index]!));
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}
