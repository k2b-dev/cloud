import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-file-drop.client";
import type {} from "../../test/v2-file-drop.fixture";

// A place to drop or pick files (`FileDrop`) in an attach dialog, and the whole note's page as one (`FileDropTarget`),
// test/v2-file-drop.fixture.tsx: dragged files turn the place's edge whole and its words to "Zum Anhängen loslassen",
// a drop or a pick hands the files over, a kind `accept` rules out is rejected; on a touch screen the place is the
// framed "Dateien auswählen". The page's target shows only while files are dragged over the window. Rendered on the
// server and hydrated, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .k2-pane { position: relative; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-file-drop-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-file-drop.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-file-drop.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (phone: boolean, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 800 } },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate(() => {
      window.__k2Sent = document.getElementById("root")!.cloneNode(true);
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Drags files of the given names and kinds onto `selector` (dragenter, dragover), drops them unless `drop` is false. */
const drag = (page: Page, selector: string, files: [string, string][], drop = true) =>
  page.evaluate(
    ([target, list, release]) => {
      const zone = document.querySelector(target)!;
      const data = new DataTransfer();
      for (const [name, type] of list) data.items.add(new File(["x"], name, { type }));
      const fire = (type: string, at: EventTarget) =>
        at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
      fire("dragenter", zone);
      fire("dragover", zone);
      if (release) fire("drop", zone);
    },
    [selector, files, drop] as const,
  );

const dropped = (page: Page) => page.evaluate(() => window.__k2Files);

test("1440 px: dragged files turn the edge whole and the words to release; a drop hands them over", async () => {
  await withPage(false, async (page) => {
    const zone = page.locator(".k2-file-drop-zone");
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "visible" });
    expect(await zone.getAttribute("data-dragging")).toBeNull();
    await drag(page, ".k2-file-drop-zone", [["Lageplan.png", "image/png"]], false);
    await page.getByText("Zum Anhängen loslassen", { exact: true }).waitFor({ state: "visible" });
    const look = await zone.evaluate((element) => ({ border: getComputedStyle(element).borderTopStyle }));
    expect(look.border).toBe("solid");
    await drag(page, ".k2-file-drop-zone", [
      ["Angebot.pdf", "application/pdf"],
      ["Lageplan.png", "image/png"],
    ]);
    await page.waitForFunction(() => window.__k2Files.length > 0);
    expect(await dropped(page)).toEqual(["drop:Angebot.pdf,Lageplan.png"]);
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "visible" });
  });
});

test("1440 px: a kind the place does not take is rejected; picking files hands them over", async () => {
  await withPage(false, async (page) => {
    await drag(page, ".k2-file-drop-zone", [["notes.zip", "application/zip"]]);
    await page.waitForFunction(() => window.__k2Files.length > 0);
    expect(await dropped(page)).toEqual(["reject:notes.zip"]);
    await page
      .locator(".k2-file-drop input[type=file]")
      .setInputFiles([{ name: "Rechnung.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") }]);
    await page.waitForFunction(() => window.__k2Files.length > 1);
    expect(await dropped(page)).toEqual(["reject:notes.zip", "drop:Rechnung.pdf"]);
  });
});

test("390 px, touch: the place is the framed button and the hint, without words about dragging", async () => {
  await withPage(true, async (page) => {
    const choose = page.locator(".k2-file-drop-touch .k2-btn");
    await choose.waitFor({ state: "visible" });
    expect(await choose.getAttribute("data-variant")).toBe("secondary");
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "hidden" });
    await page.locator(".k2-file-drop-hint").waitFor({ state: "visible" });
  });
});

test("the whole page takes files: its target shows only while files are dragged, a drop anywhere hands them over", async () => {
  await withPage(false, async (page) => {
    const target = page.locator(".k2-file-target-zone");
    await target.waitFor({ state: "hidden" });
    await drag(page, "body", [["Foto.jpg", "image/jpeg"]], false);
    await page.getByText("Zum Einfügen an der Cursorstelle loslassen", { exact: true }).waitFor({ state: "visible" });
    await drag(page, ".k2-pane > .k2-scroll", [["Foto.jpg", "image/jpeg"]]);
    await page.waitForFunction(() => window.__k2Files.some((entry) => entry.startsWith("page:")));
    expect(await dropped(page)).toContain("page:Foto.jpg");
    await target.waitFor({ state: "hidden" });
  });
});

test("hydration: the live page is what the server sent", async () => {
  await withPage(false, async (page) => {
    expect(await page.evaluate(sentVsLive)).toEqual([]);
  });
});
