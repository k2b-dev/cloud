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
// once; hydrated, the page has no mismatch, each component is made once more in the browser and stands once.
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

const open = async (live: Window["__slotLive"], only: Window["__slotOnly"]) => {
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
  await page.evaluate(
    ({ live, only }) => {
      window.__slotLive = live;
      window.__slotOnly = only;
    },
    { live, only },
  );
  await page.addScriptTag({ content: client });
  await page
    .waitForFunction(() => window.__k2Live === true)
    .catch((error: unknown) => {
      throw new Error(`not live: ${errors.join(" | ")}`, { cause: error });
    });
  await settled(page);
  return { page, errors };
};

for (const only of ["board", "color", "error", "dialog"] as const) {
  test(`${only}: the server makes the slot's component once`, () => {
    expect(render(only).built).toEqual({ [only]: 1 });
  });

  if (only !== "dialog")
    test(`${only}: hydrated, the slot's component is made once more and stands once, without a mismatch`, async () => {
      const { page, errors } = await open("hydrate", only);
      try {
        expect(errors).toEqual([]);
        expect(await page.evaluate(() => window.__slotBuilt)).toEqual({ [only]: 1 });
        expect(await page.locator(`[data-slot-probe="${only}"]`).count()).toBe(1);
      } finally {
        await page.close();
      }
    });
}

test("an open dialog makes its status once and shows it once", async () => {
  const { page, errors } = await open("dialog", "dialog");
  try {
    await page.getByRole("dialog").waitFor();
    await settled(page);
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => window.__slotBuilt)).toEqual({ dialog: 1 });
    expect(await page.locator('[data-slot-probe="dialog"]').count()).toBe(1);
  } finally {
    await page.close();
  }
});
