import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-edge.client";

// A dialog ends visibly on the page (test/v2-dialog-edge.client.tsx). On a dark page the shadow and the veil cannot part
// the dialog from what lies beside it, so a hairline stands just outside its box (#7676).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; background: var(--k2-surface); } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-edge.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Look = { theme: "light" | "dark"; width: number; forced?: boolean };

const withPage = async ({ theme, width, forced }: Look, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    if (forced) await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui${theme === "dark" ? " dark" : ""}"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const openOver = async (page: Page) => {
  await page.getByRole("button", { name: "Ordner wählen" }).click();
  const over = page.getByRole("dialog", { name: "Ordner wählen" });
  await over.waitFor({ state: "visible" });
  await settled(page);
  return over;
};

type Side = "top" | "right" | "bottom" | "left";

/** The sides of a dialog that border on the page: all four in the middle of the window, the top of a sheet. */
const sides = (width: number): Side[] => (width < 1024 ? ["top"] : ["top", "right", "bottom", "left"]);

/** How much the painted pixel just outside a side differs from the page 5 px further out, as a contrast ratio. */
const edgeContrast = async (page: Page, dialog: Locator, side: Side) => {
  const box = (await dialog.boundingBox())!;
  const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  const clip = {
    top: { x: middle.x, y: Math.round(box.y) - 6, width: 1, height: 6 },
    bottom: { x: middle.x, y: Math.round(box.y + box.height), width: 1, height: 6 },
    left: { x: Math.round(box.x) - 6, y: middle.y, width: 6, height: 1 },
    right: { x: Math.round(box.x + box.width), y: middle.y, width: 6, height: 1 },
  }[side];
  const strip = await page.screenshot({ clip, scale: "css" });
  return page.evaluate(
    async ({ png, outward }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const pixels = canvas.getContext("2d")!;
      pixels.drawImage(image, 0, 0);
      const data = pixels.getImageData(0, 0, image.width, image.height).data;
      const light = Array.from({ length: data.length / 4 }, (_, at) => {
        const [r = 0, g = 0, b = 0] = [0, 1, 2].map((channel) => {
          const value = data[at * 4 + channel]! / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
      });
      // from the dialog's side outward
      const strip = outward ? light : light.reverse();
      const [edge, beside] = [strip[0]!, strip[5]!];
      return Math.max(edge, beside) / Math.min(edge, beside);
    },
    { png: strip.toString("base64"), outward: side === "bottom" || side === "right" },
  );
};

for (const width of [1440, 390]) {
  const name = width < 1024 ? "a sheet" : "a dialog";

  test(`on a dark page ${name} has an edge where it borders on the page, and so has one over it`, async () => {
    await withPage({ theme: "dark", width }, async (page) => {
      const first = page.getByRole("dialog", { name: "Bericht ablegen" });
      for (const side of sides(width)) expect({ side, seen: (await edgeContrast(page, first, side)) > 1.2 }).toEqual({ side, seen: true });
      const over = await openOver(page);
      for (const side of sides(width)) expect({ side, seen: (await edgeContrast(page, over, side)) > 1.2 }).toEqual({ side, seen: true });
    });
  });

  test(`the edge of ${name} takes no room, and a light page draws none`, async () => {
    const looks: { box: unknown; shadow: string }[] = [];
    for (const theme of ["light", "dark"] as const) {
      await withPage({ theme, width }, async (page) => {
        const dialog = page.getByRole("dialog");
        looks.push({ box: await dialog.boundingBox(), shadow: await dialog.evaluate((element) => getComputedStyle(element).boxShadow) });
      });
    }
    const [light, dark] = looks;
    expect(dark!.box).toEqual(light!.box);
    expect(light!.shadow).not.toContain("0px 0px 0px 1px");
    expect(dark!.shadow).toContain("0px 0px 0px 1px");
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`in forced colours a ${theme} dialog has one line, the outline`, async () => {
    await withPage({ theme, width: 1440, forced: true }, async (page) => {
      const dialog = page.getByRole("dialog");
      const drawn = await dialog.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: `${style.outlineStyle} ${style.outlineWidth}`, border: style.borderTopWidth };
      });
      expect(drawn).toEqual({ outline: "solid 1px", border: "0px" });
      // also while the dialog itself holds the focus
      await dialog.evaluate((element: HTMLElement) => {
        element.tabIndex = -1;
        element.focus({ focusVisible: true });
      });
      expect(await dialog.evaluate((element) => [element.matches(":focus-visible"), getComputedStyle(element).outlineStyle])).toEqual([
        true,
        "solid",
      ]);
      // only Chromium forces colours: WebKit answers the media query and paints the page's own
      if (browserName !== "chromium") return;
      expect(await dialog.evaluate((element) => getComputedStyle(element).boxShadow)).toBe("none");
      for (const side of sides(1440)) expect({ side, seen: (await edgeContrast(page, dialog, side)) > 1.2 }).toEqual({ side, seen: true });
    });
  });
}
