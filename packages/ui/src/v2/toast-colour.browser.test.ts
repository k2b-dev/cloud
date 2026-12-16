import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-action.client";

// A toast always uses the light surface and its inks. Check the actual paint, including a dark page,
// beside a floating bar, whose own primary surface must stay independent of the toast.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-toast-action.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// a blue, Mail's teal, Notebooks' yellow, a red and a brown: the app's colour never reaches a toast
const apps = ["#2563eb", "#0f766e", "#eab308", "#dc2626", "#8b5e34"];

const open = async (width: number, theme: "light" | "dark", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root"></div><div class="k2-floatbar" id="bar">Leiste</div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Reading = {
  type: string;
  surface: string;
  /** The words, the sign and the text button as painted, and their contrast on the surface. */
  inks: string[];
  words: number;
  marks: number;
};

/** Shows a success, a report with Undo and an error with retry; reads each and the bar, then closes the toasts. */
const readToasts = async (page: Page) => {
  const ids = await page.evaluate(() => [
    window.__k2Toast("Gespeichert", { status: "ok" }),
    window.__k2Toast("Datensatz gelöscht", { undo: () => {} }),
    window.__k2Toast("Speichern fehlgeschlagen", { status: "bad", retry: () => {} }),
  ]);
  await page.locator(".k2-toast[data-type='error']").waitFor();
  await settled(page);
  const found = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgb = (color: string, under = "#ffffff") => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = under;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = ([r, g, b]: number[]) => {
      const [lr, lg, lb] = [r!, g!, b!].map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
    };
    const contrast = (a: number[], b: number[]) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((high! + 0.05) / (low! + 0.05)) * 100) / 100;
    };
    const colour = (variable: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${variable})`;
      document.querySelector(".k2-toasts")!.append(probe);
      const value = rgb(getComputedStyle(probe).color).join(",");
      probe.remove();
      return value;
    };
    const bar = document.getElementById("bar")!;
    const toasts = [...document.querySelectorAll<HTMLElement>(".k2-toast")].map((toast): Reading => {
      const surface = rgb(getComputedStyle(toast).backgroundColor);
      const words = [toast.querySelector(".k2-toast-text"), toast.querySelector(".k2-btn-label")]
        .filter((element): element is Element => element !== null)
        .map((element) => rgb(getComputedStyle(element).color, `rgb(${surface.join(",")})`));
      const marks = [toast.querySelector(":scope > .k2-icon")]
        .filter((element): element is Element => element !== null)
        .map((element) => rgb(getComputedStyle(element).color, `rgb(${surface.join(",")})`));
      return {
        type: toast.dataset.type ?? "",
        surface: surface.join(","),
        inks: [...words, ...marks].map((ink) => ink.join(",")),
        words: Math.min(...words.map((ink) => contrast(ink, surface))),
        marks: Math.min(9, ...marks.map((ink) => contrast(ink, surface))),
      };
    });
    return {
      toasts,
      bar: { surface: rgb(getComputedStyle(bar).backgroundColor).join(","), ink: rgb(getComputedStyle(bar).color).join(",") },
      primary: colour("--k2-primary"),
      n950: colour("--k2-n950"),
      bad: colour("--k2-bad"),
      ok: colour("--k2-ok"),
      report: colour("--k2-muted"),
    };
  });
  await page.evaluate((ids) => {
    for (const id of ids) window.__k2Toast.dismiss(id);
  }, ids);
  await page.waitForFunction(() => !document.querySelector(".k2-toast"));
  return found;
};

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: each toast keeps a white surface, readable words and a distinct sign in every app colour`, async () => {
      await open(width, theme, async (page) => {
        for (const app of apps) {
          await page.evaluate((colour) => document.body.style.setProperty("--k2-app", colour), app);
          await settled(page);
          const found = await readToasts(page);
          expect({ app, types: found.toasts.map((toast) => toast.type).sort() }).toEqual({
            app,
            types: ["default", "error", "success"],
          });
          for (const toast of found.toasts) {
            const sign = toast.type === "error" ? found.bad : toast.type === "success" ? found.ok : found.report;
            const inks = toast.type === "success" ? [found.n950, sign] : [found.n950, found.n950, sign];
            expect({ app, surface: toast.surface, inks: toast.inks }).toEqual({ app, surface: "255,255,255", inks });
            expect({ app, type: toast.type, words: toast.words >= 4.5, marks: toast.marks >= 3 }).toEqual({
              app,
              type: toast.type,
              words: true,
              marks: true,
            });
            // Floating bars still use the primary colour.
            expect({ app, ink: found.bar.ink, surface: found.bar.surface }).toEqual({ app, ink: "255,255,255", surface: found.primary });
          }
        }
      });
    }, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a toast reached with F6 shows its focus ring, off its surface, also in a blue app`, async () => {
    await open(1440, theme, async (page) => {
      for (const app of ["#2563eb", "#0f766e"]) {
        await page.evaluate((colour) => document.body.style.setProperty("--k2-app", colour), app);
        const ids = await page.evaluate(() => [
          window.__k2Toast("Gespeichert", { status: "ok" }),
          window.__k2Toast("Datensatz gelöscht", { undo: () => {} }),
        ]);
        await page.locator(".k2-toast[data-type='success']").waitFor();
        await page.getByRole("button", { name: "Verschieben" }).focus();
        await page.keyboard.press("F6");
        await page.waitForFunction(() => document.activeElement?.classList.contains("k2-toast") === true);
        await settled(page);
        const ring = await page.evaluate(() => {
          const toast = document.activeElement as HTMLElement;
          const colour = (variable: string) => {
            const probe = document.createElement("span");
            probe.style.color = `var(${variable})`;
            toast.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return value;
          };
          return {
            type: toast.dataset.type,
            visible: toast.matches(":focus-visible"),
            shadow: getComputedStyle(toast).boxShadow,
            expected: `${colour("--k2-surface")} 0px 0px 0px 2px, ${colour("--k2-blue")} 0px 0px 0px 4px`,
          };
        });
        expect({ app, type: ring.type === "error", visible: ring.visible, ring: ring.shadow.startsWith(ring.expected) }).toEqual({
          app,
          type: false,
          visible: true,
          ring: true,
        });
        await page.evaluate((ids) => {
          for (const id of ids) window.__k2Toast.dismiss(id);
        }, ids);
        await page.waitForFunction(() => !document.querySelector(".k2-toast"));
      }
    });
  }, 30_000);
