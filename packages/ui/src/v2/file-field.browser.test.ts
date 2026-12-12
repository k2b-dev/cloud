import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-file-field.fixture";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-file-field-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-file-field.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-file-field.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: Field names and describes FileDrop, owns its inset and locks every file path`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        hasTouch: width === 390,
        colorScheme: dark ? "dark" : "light",
      });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await settled(page);
        const choose = page.getByRole("button", { name: "Documents Choose files", exact: true });
        const locked = page.getByRole("button", { name: "Archived documents Choose files", exact: true });
        const before = await choose.boundingBox();
        expect(await locked.isDisabled()).toBe(true);
        const descriptions = () =>
          choose.evaluate((element) =>
            element
              .getAttribute("aria-describedby")
              ?.split(" ")
              .map((id) => document.getElementById(id)?.textContent)
              .join(" "),
          );
        expect(await descriptions()).toBe("Attach the project brief. PDF · up to 5 MB");
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await choose.boundingBox()).toEqual(before);
        const field = choose.locator("xpath=ancestor::div[@data-k2-part='Field']");
        const zone = field.locator(".k2-file-drop-zone");
        await field.locator(".k2-field-label").click();
        expect(await choose.evaluate((element) => document.activeElement === element)).toBe(true);
        await choose.evaluate((element) => element.blur());
        const edge = await field.locator(".k2-field-label").boundingBox();
        expect((await zone.boundingBox())?.x).toBe(edge?.x);
        if (width === 390) {
          expect(await choose.evaluate((element) => getComputedStyle(element).borderTopColor)).toBe("rgba(0, 0, 0, 0)");
          expect((await choose.boundingBox())?.height).toBeGreaterThanOrEqual(36);
        }
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `file-field-ready-light-${width}.png`) });
        }
        await page.evaluate(() => window.__setFileError?.("Choose a PDF document."));
        expect(await choose.getAttribute("aria-invalid")).toBe("true");
        expect(await descriptions()).toContain("Choose a PDF document.");
        expect(await descriptions()).not.toContain("Attach the project brief.");
        expect(await field.locator(".k2-file-drop").getAttribute("data-invalid")).toBe("");
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `file-field-error-light-${width}.png`) });
        await choose.press("Enter");
        await page.waitForFunction(() => window.__fileAsked === 1);
        await page.evaluate(() => window.__setFileDisabled?.(true));
        expect(await choose.isDisabled()).toBe(true);
        // A disabled control cannot take a drop or paste, even when events are dispatched directly.
        await zone.evaluate((element) => {
          const data = new DataTransfer();
          data.items.add(new File(["Example"], "locked.pdf", { type: "application/pdf" }));
          element.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }));
          element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
          element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
        });
        expect(await zone.getAttribute("data-over")).toBeNull();
        await locked.dispatchEvent("click");
        expect(await page.evaluate(() => window.__fileChosen)).toEqual([]);
        await page.evaluate(() => window.__setFileDisabled?.(false));
        await page.evaluate(() => window.__fileAnswer?.());
        await settled(page);
        expect(await page.evaluate(() => window.__fileChosen)).toEqual([]);
        // A fresh choice after unlocking works; the late answer to the cancelled request did not.
        await choose.press("Space");
        await page.waitForFunction(() => window.__fileAsked === 2);
        await page.evaluate(() => window.__fileAnswer?.());
        await page.waitForFunction(() => window.__fileChosen?.length === 1);
        expect(await page.evaluate(() => window.__fileChosen)).toEqual(["project-brief.pdf"]);
        await field
          .locator("input[type=file]")
          .setInputFiles([{ name: "native.pdf", mimeType: "application/pdf", buffer: Buffer.from("Example") }]);
        await page.waitForFunction(() => window.__fileChosen?.length === 2);
        expect(await page.evaluate(() => window.__fileChosen)).toEqual(["project-brief.pdf", "native.pdf"]);
        // A shared lock also cancels a pending custom choice, even across a lock/unlock cycle.
        await page.evaluate(() => window.__setInheritedFileDisabled?.(false));
        await locked.press("Enter");
        await page.evaluate(() => window.__setInheritedFileDisabled?.(true));
        expect(await locked.isDisabled()).toBe(true);
        await page.evaluate(() => window.__setInheritedFileDisabled?.(false));
        await page.evaluate(() => window.__fileAnswer?.());
        await settled(page);
        expect(await page.evaluate(() => window.__fileChosen)).toEqual(["project-brief.pdf", "native.pdf"]);
        await locked.press("Enter");
        await page.evaluate(() => window.__fileAnswer?.());
        await settled(page);
        expect(await page.evaluate(() => window.__fileChosen)).toEqual(["project-brief.pdf", "native.pdf", "inherited.pdf"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
