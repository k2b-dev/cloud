import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-action.client";

// A toast with a head (`title`): 1–4 words in the weight of a title over the sentence, in the toast's ink, on the
// bars' surface and on the error toast's own; assistive technology reads the head first, then the sentence. A toast
// without one is its one sentence as before. Read from the boxes and colours as they are drawn, at 1440 and 390 px, in
// light and dark and with forced colours.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the status sign takes its width as in an app
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
/** `TOAST_TITLE_SHOTS=<folder>` saves the light toasts with and without a head, for a look by eye. */
const shots = process.env.TOAST_TITLE_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-toast-action.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Open = { theme?: "light" | "dark"; forced?: boolean };

const open = async (width: number, { theme = "light", forced = false }: Open, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    if (forced) await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${iconCss}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""} style="--k2-app: #0f766e"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Closes every toast and waits until none is left. */
const clear = async (page: Page, ids: string[]) => {
  await page.evaluate((ids) => {
    for (const id of ids) window.__k2Toast.dismiss(id);
  }, ids);
  await page.waitForFunction(() => !document.querySelector(".k2-toast"));
};

/** Two frames after the toasts settled: the region measures once per frame. */
const drawn = async (page: Page) => {
  await settled(page);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

const long = "Die übrigen Belege stehen oben in der Liste und warten, bis jemand sie einem Konto zuordnet oder als privat markiert.";

/** Reads each toast: its parts in order, their boxes, weights, contrast and labels. */
const readToasts = (page: Page) =>
  page.evaluate(() => {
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
      return (high! + 0.05) / (low! + 0.05);
    };
    const region = document.querySelector<HTMLElement>(".k2-toasts")!.getBoundingClientRect();
    const toasts = [...document.querySelectorAll<HTMLElement>(".k2-toast")].map((toast) => {
      const box = toast.getBoundingClientRect();
      const surface = rgb(getComputedStyle(toast).backgroundColor);
      const head = toast.querySelector<HTMLElement>(".k2-toast-title");
      const sentence = toast.querySelector<HTMLElement>(".k2-toast-title + *");
      const text = toast.querySelector<HTMLElement>(".k2-toast-text")!;
      const button = toast.querySelector<HTMLElement>(":scope > .k2-btn");
      const sign = toast.querySelector<HTMLElement>(":scope > .k2-icon")?.getBoundingClientRect();
      const words = (element: HTMLElement | null) => {
        if (!element) return undefined;
        const style = getComputedStyle(element);
        const at = element.getBoundingClientRect();
        return {
          text: element.textContent,
          weight: style.fontWeight,
          lineHeight: style.lineHeight,
          top: at.top,
          bottom: at.bottom,
          contrast: contrast(rgb(style.color, `rgb(${surface.join(",")})`), surface),
          painted: style.color !== getComputedStyle(toast).backgroundColor,
        };
      };
      const labelled = (attribute: string) =>
        (toast.getAttribute(attribute) ?? "")
          .split(" ")
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ");
      return {
        type: toast.dataset.type ?? "",
        // the toast's own parts by their k2 classes (an icon also carries its glyph's)
        parts: [...toast.children].map((child) => [...child.classList].filter((name) => name.startsWith("k2-")).join(" ")),
        height: box.height,
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        middle: (box.top + box.bottom) / 2,
        /** The vertical centre of the status sign. */
        sign: sign ? (sign.top + sign.bottom) / 2 : undefined,
        overflows: toast.scrollWidth > toast.clientWidth || text.scrollWidth > text.clientWidth,
        head: words(head),
        sentence: words(sentence ?? (head ? null : text)),
        button: button ? { left: button.getBoundingClientRect().left, right: button.getBoundingClientRect().right } : undefined,
        name: labelled("aria-labelledby"),
        description: labelled("aria-describedby"),
      };
    });
    return { region: { top: region.top, bottom: region.bottom, height: region.height }, toasts, width: innerWidth, height: innerHeight };
  });

test("a toast without a head is its one sentence, as before", async () => {
  await open(1440, {}, async (page) => {
    const ids = await page.evaluate(() => [
      window.__k2Toast("Gespeichert", { status: "ok" }),
      window.__k2Toast("Speichern fehlgeschlagen", { status: "bad", retry: () => {} }),
    ]);
    await page.locator(".k2-toast[data-type='error']").waitFor();
    await drawn(page);
    const found = await readToasts(page);
    expect(
      found.toasts.map(({ type, parts, height, head, name, description }) => ({ type, parts, height, head, name, description })),
    ).toEqual([
      {
        type: "error",
        parts: ["k2-icon", "k2-toast-text", "k2-btn"],
        height: 44,
        head: undefined,
        name: "Speichern fehlgeschlagen",
        description: "",
      },
      { type: "success", parts: ["k2-icon", "k2-toast-text"], height: 44, head: undefined, name: "Gespeichert", description: "" },
    ]);
    for (const toast of found.toasts) {
      expect({ weight: toast.sentence?.weight, lineHeight: toast.sentence?.lineHeight }).toEqual({ weight: "400", lineHeight: "20px" });
      // its sign stands in the middle of the toast, as before
      expect({ type: toast.type, sign: Math.abs(toast.sign! - toast.middle) <= 0.5 }).toEqual({ type: toast.type, sign: true });
    }
    await clear(page, ids);
  });
}, 30_000);

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: a head stands over the sentence, both read in order, nothing overflows, the stack stays whole`, async () => {
      await open(width, { theme }, async (page) => {
        const ids = await page.evaluate((long) => {
          const deeds: string[] = [];
          return [
            window.__k2Toast("Ein Rest steht oben.", {
              title: "2 Paare zugeordnet",
              status: "ok",
              action: { label: "Anzeigen", onClick: () => deeds.push("show") },
            }),
            window.__k2Toast(long, { title: "Belege abgeglichen", undo: () => {} }),
            window.__k2Toast("Die Bank hat nicht geantwortet.", { title: "Abgleich fehlgeschlagen", status: "bad", retry: () => {} }),
          ];
        }, long);
        await page.locator(".k2-toast[data-type='error']").waitFor();
        await drawn(page);
        const found = await readToasts(page);
        // newest first
        expect(found.toasts.map((toast) => [toast.type, toast.name, toast.description])).toEqual([
          ["error", "Abgleich fehlgeschlagen", "Die Bank hat nicht geantwortet."],
          ["default", "Belege abgeglichen", long],
          ["success", "2 Paare zugeordnet", "Ein Rest steht oben."],
        ]);
        for (const toast of found.toasts) {
          const at = { width, theme, type: toast.type };
          // head and sentence stand in the one text block, the sign (with a status) before it, the button after it
          expect({ ...at, parts: toast.parts.filter((name) => name !== "k2-icon" && name !== "k2-btn") }).toEqual({
            ...at,
            parts: ["k2-toast-text"],
          });
          // the head in the weight of a title over the sentence, in the same line height; words 4.5:1 on either surface
          expect({
            ...at,
            weights: [toast.head?.weight, toast.sentence?.weight],
            lineHeights: [toast.head?.lineHeight, toast.sentence?.lineHeight],
            order: toast.head!.bottom <= toast.sentence!.top,
            contrast: Math.min(toast.head!.contrast, toast.sentence!.contrast) >= 4.5,
          }).toEqual({ ...at, weights: ["600", "400"], lineHeights: ["20px", "20px"], order: true, contrast: true });
          // a sign stands on the head's line: centred on its first line box, also where the head takes two lines
          if (toast.sign !== undefined)
            expect({
              ...at,
              sign: Math.abs(toast.sign - (toast.head!.top + Number.parseFloat(toast.head!.lineHeight) / 2)) <= 0.5,
            }).toEqual({
              ...at,
              sign: true,
            });
          // whole in the window, 16 px from its sides at most as wide as it lets, the button inside the toast
          expect({
            ...at,
            overflows: toast.overflows,
            inside: toast.left >= 16 - 0.5 && toast.right <= found.width - 16 + 0.5,
            button: toast.button ? toast.button.left >= toast.left && toast.button.right <= toast.right : true,
          }).toEqual({ ...at, overflows: false, inside: true, button: true });
        }
        // the stack is its toasts and their 8 px gaps, whole in the window
        const heights = found.toasts.reduce((sum, toast) => sum + toast.height, 0);
        expect({
          stack: Math.round(found.region.height),
          top: found.region.top >= 0,
          bottom: found.region.bottom <= found.height,
        }).toEqual({ stack: Math.round(heights + 8 * (found.toasts.length - 1)), top: true, bottom: true });
        // the long sentence wraps on the phone, its head stays one line
        if (width === 390) {
          const wrapped = found.toasts[1]!;
          expect({ head: wrapped.head!.bottom - wrapped.head!.top, more: wrapped.sentence!.bottom - wrapped.sentence!.top > 20 }).toEqual({
            head: 20,
            more: true,
          });
        }
        if (shots && theme === "light") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: resolve(shots, `title-${width}.png`) });
          await clear(page, ids);
          const plain = await page.evaluate(() => [
            window.__k2Toast("2 Paare zugeordnet", { status: "ok", action: { label: "Anzeigen", onClick: () => {} } }),
            window.__k2Toast("Belege abgeglichen", { undo: () => {} }),
            window.__k2Toast("Abgleich fehlgeschlagen", { status: "bad", retry: () => {} }),
          ]);
          await page.locator(".k2-toast[data-type='error']").waitFor();
          await drawn(page);
          await page.screenshot({ path: resolve(shots, `plain-${width}.png`) });
          await clear(page, plain);
          return;
        }
        await clear(page, ids);
      });
    }, 30_000);

test("the head and the sentence are said in order, the head first", async () => {
  await open(1440, {}, async (page) => {
    const ids = await page.evaluate(() => [window.__k2Toast("Ein Rest steht oben.", { title: "2 Paare zugeordnet", status: "ok" })]);
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[aria-live]")].some((live) => live.textContent?.includes("2 Paare zugeordnet. Ein Rest steht oben.")),
    );
    await clear(page, ids);
  });
}, 30_000);

for (const width of [1440, 390])
  test(`${width}: with forced colours the head and the sentence are painted in the system's colours, the head still in its weight`, async () => {
    await open(width, { forced: true }, async (page) => {
      const ids = await page.evaluate(() => [
        window.__k2Toast("Ein Rest steht oben.", {
          title: "2 Paare zugeordnet",
          status: "ok",
          action: { label: "Anzeigen", onClick: () => {} },
        }),
        window.__k2Toast("Die Bank hat nicht geantwortet.", { title: "Abgleich fehlgeschlagen", status: "bad", retry: () => {} }),
      ]);
      await page.locator(".k2-toast[data-type='error']").waitFor();
      await drawn(page);
      const found = await readToasts(page);
      for (const toast of found.toasts)
        expect({
          width,
          type: toast.type,
          painted: [toast.head?.painted, toast.sentence?.painted],
          weight: toast.head?.weight,
          overflows: toast.overflows,
        }).toEqual({ width, type: toast.type, painted: [true, true], weight: "600", overflows: false });
      await clear(page, ids);
    });
  }, 30_000);
