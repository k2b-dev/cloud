import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

let browser: Browser;
let client: string;
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-links.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const line = (target: Locator) =>
  target.evaluate((node) => {
    const style = getComputedStyle(node);
    return { line: style.textDecorationLine, ink: style.color, color: style.textDecorationColor };
  });
const fill = (target: Locator) => target.evaluate((node) => getComputedStyle(node).backgroundColor);

for (const theme of ["light", "dark"])
  for (const width of [1440, 390])
    test(`${theme}, ${width}: the title identifies the opening target and yields to separate row actions`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2500);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><style>${css}body{margin:0}#root{position:fixed;inset:0;display:flex}</style><body class="k2-ui" data-theme="${theme}"><div id="root"></div></body>`,
        );
        await page.addScriptTag({ content: client });
        await settled(page);
        const row = page.locator(".k2-row[data-current]");
        const title = row.locator(".k2-row-title");
        const edit = row.getByRole("button", { name: "Edit" });
        const sender = page.getByRole("link", { name: "Anne" });
        const invoice = page.getByRole("link", { name: "Invoice" });
        const first = width === 390 ? page.locator(".k2-table-phone .k2-row-title").first() : invoice;
        const quiet = await line(title);
        const tableQuiet = await line(first);
        const textQuiet = await line(sender);
        // a title stands without a line until the pointer is where a press opens the row, in a list as in a table; so does a
        // link alone in its line (link-line.browser.test.ts)
        for (const cue of [quiet, textQuiet, tableQuiet]) expect(cue.line).toBe("none");
        expect((await line(page.getByText("Preview", { exact: true }))).line).toBe("none");
        expect((await line(page.getByText("Filed", { exact: true }))).line).toContain("line-through");
        for (const words of ["Yesterday", "PDF", "No attachment", "Sender", "Draft"]) {
          expect((await line(page.getByText(words, { exact: true }).first())).line).toBe("none");
        }
        const box = await row.boundingBox();
        const tint = await fill(row);
        const idle = await fill(edit);
        await hoverInPlace(row);
        await settled(page);
        const over = { line: "underline", ink: quiet.ink, color: quiet.ink };
        expect(await line(title)).toEqual(over);
        await hoverInPlace(edit);
        await settled(page);
        expect(await line(title)).toEqual(quiet);
        expect(await fill(edit)).not.toBe(idle);
        expect(await fill(row)).toBe(tint);
        await hoverInPlace(sender);
        await settled(page);
        expect(await line(sender)).toEqual({ line: "underline", ink: textQuiet.ink, color: textQuiet.ink });
        await hoverInPlace(width === 390 ? invoice : page.getByRole("cell", { name: "Draft" }).first());
        await settled(page);
        expect(await line(first)).toEqual({ line: "underline", ink: tableQuiet.ink, color: tableQuiet.ink });
        if (width === 1440) {
          const revise = page.getByRole("button", { name: "Revise" });
          const disabled = page.locator('.k2-btn[aria-disabled="true"]');
          // under the pointer the row's grey is the button's own at rest, so the button stands one step further there
          await hoverInPlace(page.getByRole("cell", { name: "Draft" }).first());
          await settled(page);
          const off = await fill(disabled);
          await hoverInPlace(disabled);
          await settled(page);
          expect(await fill(disabled)).toBe(off);
          expect(await disabled.evaluate((node) => getComputedStyle(node).cursor)).not.toBe("pointer");
          await hoverInPlace(revise);
          await settled(page);
          expect(await line(first)).toEqual(tableQuiet);
          expect(await fill(revise)).not.toBe(off);
        }
        for (const name of ["Current", "Chosen"]) {
          const cell = page.getByRole("cell", { name, exact: true }).filter({ has: page.getByRole("button") });
          await settled(page);
          const tintBefore = await fill(cell);
          await hoverInPlace(cell);
          await settled(page);
          // a marked row answers the pointer too, one step stronger than at rest
          expect(await fill(cell)).not.toBe(tintBefore);
          const opener = cell.getByRole("button");
          expect((await line(opener)).line).toBe("underline");
          await hoverInPlace(page.getByRole("checkbox", { name, exact: true }));
          await settled(page);
          expect((await line(opener)).line).toBe("none");
        }
        await page.mouse.move(0, 790);
        await page.keyboard.press("Tab");
        await settled(page);
        expect(await line(title)).toEqual(over);
        await page.keyboard.press("Tab");
        expect(await edit.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
        await settled(page);
        expect(await line(title)).toEqual(quiet);
        expect(await row.boundingBox()).toEqual(box);
        await sender.focus();
        await settled(page);
        expect((await line(sender)).line).toBe("underline");
        expect(await sender.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe("solid");
        // in a table the focus is the ring alone
        await invoice.focus();
        await settled(page);
        expect((await line(first)).line).toBe("none");
        if (width === 1440) expect(await first.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe("solid");
        await edit.click();
        expect(await page.evaluate(() => location.hash)).toBe("#edit");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20000);
