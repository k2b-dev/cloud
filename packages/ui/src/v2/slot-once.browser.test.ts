import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-slot-once.client";

// A slot that a presence check and its content both read is made once (the class of #5378): `Board foot`,
// `ColorInput preview`, `ErrorScreen foot` and `Dialog status`, each holding a component. On the server each is made
// once; hydrated, the page has no mismatch, each component is made once more in the browser and stands once. A dialog's
// status is made only inside the open dialog: not on the server while it is closed, and cleaned up when it closes.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
type Rendered = { html: string; script: string; built: Record<string, number> };
let render: (only: string) => Rendered;
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-slot-once-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-slot-once.server.tsx", "ssr"));
  const [server, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: (only: string) => Rendered }>,
    bundleV2Entry("v2-slot-once.client.tsx", "dom"),
    launchBrowser(),
  ]);
  render = server.render;
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (only: Window["__slotOnly"]) => {
  const server = render(only);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
  );
  await page.evaluate((only) => {
    window.__slotOnly = only;
  }, only);
  await page.addScriptTag({ content: client });
  await page
    .waitForFunction(() => window.__k2Live === true)
    .catch((error: unknown) => {
      throw new Error(`not live: ${errors.join(" | ")}`, { cause: error });
    });
  await settled(page);
  return { page, errors };
};

for (const only of ["board", "color", "error"] as const) {
  test(`${only}: the server makes the slot's component once`, () => {
    expect(render(only).built).toEqual({ [only]: 1 });
  });

  test(`${only}: hydrated, the slot's component is made once more and stands once, without a mismatch`, async () => {
    const { page, errors } = await open(only);
    try {
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => window.__slotBuilt)).toEqual({ [only]: 1 });
      expect(await page.locator(`[data-slot-probe="${only}"]`).count()).toBe(1);
    } finally {
      await page.close();
    }
  });
}

test("a closed dialog's status is not made on the server", () => {
  expect(render("dialog").built).toEqual({});
});

test("a dialog's status is made once while it is open: hydrated closed, opened, changed, closed and opened again", async () => {
  const { page, errors } = await open("dialog");
  const state = () => page.evaluate(() => ({ built: { ...window.__slotBuilt }, alive: { ...window.__slotAlive } }));
  const shown = (name: string) => page.locator(`[data-slot-probe="${name}"]`).count();
  try {
    expect(errors).toEqual([]);
    expect(await state()).toEqual({ built: {}, alive: {} });

    await page.evaluate(() => window.__slotDialog.open(true));
    await page.getByRole("dialog").waitFor();
    await settled(page);
    expect(await state()).toEqual({ built: { "dialog-a": 1 }, alive: { "dialog-a": 1 } });
    expect(await shown("dialog-a")).toBe(1);

    await page.evaluate(() => window.__slotDialog.status("b"));
    await page.locator('[data-slot-probe="dialog-b"]').waitFor();
    await settled(page);
    expect(await state()).toEqual({ built: { "dialog-a": 1, "dialog-b": 1 }, alive: { "dialog-b": 1 } });
    expect([await shown("dialog-a"), await shown("dialog-b")]).toEqual([0, 1]);

    // closed, the status is cleaned up with the dialog
    await page.evaluate(() => window.__slotDialog.open(false));
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await settled(page);
    expect(await state()).toEqual({ built: { "dialog-a": 1, "dialog-b": 1 }, alive: {} });

    await page.evaluate(() => window.__slotDialog.open(true));
    await page.getByRole("dialog").waitFor();
    await settled(page);
    expect(await state()).toEqual({ built: { "dialog-a": 1, "dialog-b": 2 }, alive: { "dialog-b": 1 } });
    expect(await shown("dialog-b")).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
