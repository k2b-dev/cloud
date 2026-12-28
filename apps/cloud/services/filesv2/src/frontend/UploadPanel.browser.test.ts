import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";

// Row heights, the toast rail's corner, scrolling and touch hit areas need a real layout engine.
const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;
const appCss = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8")
  // Tailwind directives; the panel uses only its own classes and @k2b/ui.
  .replace(/^@(import|source|custom-variant)[^\n]*\n/gm, "");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./UploadPanel.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-upload-panel-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Upload panel harness build failed");
  return build.outputs[0]!.text();
};

const harness = await buildHarness();
const assets: Record<string, [string, string | Buffer]> = {
  "/harness.js": ["text/javascript; charset=utf-8", harness],
  // As in Cloud: the app sheet first, @k2b/ui after it.
  "/app.css": ["text/css", appCss],
  "/styles.css": ["text/css", readFileSync(`${ui}dist/styles.css`, "utf8")],
  "/tabler.css": ["text/css", readFileSync(`${ui}dist/tabler.css`, "utf8")],
};
const page = (theme: "light" | "dark", lang: string) =>
  `<!doctype html><html lang="${lang}" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/styles.css">` +
  `</head><body class="k2b-ui" data-theme="${theme}"><div id="root"></div><script src="/harness.js"></script></body></html>`;

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (options: BrowserContextOptions, theme: "light" | "dark" = "light", lang = "en", clock = false) => {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const tab = await context.newPage();
  // A flowing fake clock lets a test skip a retry delay instead of waiting for it in real time.
  if (clock) await tab.clock.install();
  await tab.route("http://upload.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: page(theme, lang) });
    const asset = assets[path] ?? (path.endsWith(".woff2") ? ["font/woff2", readFileSync(`${ui}dist${path}`)] : null);
    return asset ? route.fulfill({ contentType: asset[0], body: asset[1] }) : route.fulfill({ status: 404 });
  });
  await tab.goto("http://upload.test/");
  await tab.waitForFunction(() => !!window.uploads);
  return tab;
};
const settle = (tab: Page) => tab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30))));
const run = async (tab: Page, script: string) => {
  await tab.evaluate(script);
  await settle(tab);
};
/** Rests the mouse on the middle of an element. */
const pointAt = async (tab: Page, selector: string) => {
  const box = (await (await tab.$(selector))!.boundingBox())!;
  await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};
const active = '.filesv2-upload-row[data-status="working"]';
/** On a phone the panel starts as one line; tests about the rows open the list first. */
const expand = async (tab: Page) => {
  if ((await tab.getAttribute(".filesv2-upload", "data-expanded")) !== "false") return;
  await tab.click(".filesv2-upload__toggle");
  await tab.waitForFunction(() => document.querySelector(".filesv2-upload")?.getAttribute("data-expanded") === "true");
};

/** Invented demo files, sizes in bytes. */
const demo: [string, number][] = [
  ["Offer_2026-10.pdf", 1_200_000],
  ["Invoice_0815.pdf", 400_000],
  ["Team_meeting_minutes.docx", 250_000],
  ["Autumn_presentation.pptx", 8_600_000],
  ["Summer_party/IMG_0412.jpg", 4_800_000],
  ["Summer_party/IMG_0413.jpg", 5_100_000],
  ["Summer_party/IMG_0414.jpg", 4_600_000],
  ["Summer_party/IMG_0415.jpg", 5_300_000],
  ["Summer_party/IMG_0416.jpg", 4_900_000],
  ["Budget_2027.xlsx", 900_000],
  ["Tour_video.mp4", 32_500_000],
  ["Notes.md", 20_000],
];

/** Boxes of everything that must keep its place while numbers change, rounded to whole pixels. */
const boxes = (tab: Page) =>
  tab.evaluate(() =>
    Object.fromEntries(
      [
        ".filesv2-upload",
        ".filesv2-upload__icon",
        ".filesv2-upload__title",
        ".filesv2-upload__summary",
        ".filesv2-upload__toggle",
        ".filesv2-upload__bar",
        ".filesv2-upload__scroll",
        ".filesv2-upload__count",
        ".filesv2-upload__action",
      ].map((selector) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return [selector, [box.left, box.top, box.width, box.height].map(Math.round)];
      }),
    ),
  );

describe("upload panel in a browser", () => {
  test("nothing moves while bytes, counts, failures and appended files change", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
      const first = await boxes(tab);
      // The panel sits in the toast rail's corner, at the bottom right on a desktop.
      const [left, top, width, height] = first[".filesv2-upload"]!;
      expect(left! + width!).toBeGreaterThan(1440 - 40);
      expect(top! + height!).toBeGreaterThan(900 - 40);
      await run(tab, "window.uploads.progress(40_000)");
      expect(await boxes(tab)).toEqual(first);
      for (let index = 0; index < 6; index++) await run(tab, "window.uploads.finish()");
      await run(tab, "window.uploads.progress(2_000_000)");
      expect(await tab.getAttribute(".filesv2-upload__bar", "aria-valuenow")).toBe("32");
      expect(await boxes(tab)).toEqual(first);
      await run(tab, "window.uploads.fail('Connection lost')");
      expect(await tab.textContent(".filesv2-upload__errors")).toBe("1 error");
      expect(await boxes(tab)).toEqual(first);
      await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 5).map(([name, size]) => [`Scans/${name}`, size]))})`);
      expect(await tab.textContent(".filesv2-upload__count")).toBe("6 of 17 files");
      expect(await boxes(tab)).toEqual(first);
      // Each row has the same height, with or without a failure reason.
      const heights = await tab.$$eval(".filesv2-upload-row", (rows) => [
        ...new Set(rows.map((row) => row.getBoundingClientRect().height)),
      ]);
      expect(heights).toEqual([36]);
    } finally {
      await tab.context().close();
    }
  });

  test("the list follows the file in flight and holds still while the pointer is inside it", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
      for (let index = 0; index < 6; index++) await run(tab, "window.uploads.finish()");
      const scrollTop = () => tab.$eval(".filesv2-upload__scroll", (element) => element.scrollTop);
      // One finished row stays above the active one.
      expect(await scrollTop()).toBe(5 * 36);
      expect(await tab.getAttribute('.filesv2-upload-row[data-status="working"]', "style")).toContain("--filesv2-upload-index: 6");
      await pointAt(tab, `${active} .filesv2-upload-row__progress`);
      await run(tab, "window.uploads.finish()");
      expect(await scrollTop()).toBe(5 * 36);
      // Finishing a file removes its byte count from under the resting pointer. WebKit then sends no pointerleave when
      // the pointer goes, unless a later hover update came first, so the pointer leaves right away (#1371).
      await pointAt(tab, `${active} .filesv2-upload-row__progress`);
      await tab.evaluate("window.uploads.finish()");
      expect(await scrollTop()).toBe(5 * 36);
      await tab.mouse.move(10, 10);
      await settle(tab);
      expect(await scrollTop()).toBe(7 * 36);
    } finally {
      await tab.context().close();
    }
  });

  test("a finished batch leaves after eight seconds once the pointer left, also when its row changed under the pointer", async () => {
    const tab = await open(desktop, "light", "en", true);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 2))})`);
      await run(tab, "window.uploads.finish()");
      // As above: the last file's byte count leaves from under the pointer, and the pointer leaves right after it.
      await pointAt(tab, `${active} .filesv2-upload-row__progress`);
      await tab.evaluate("window.uploads.finish()");
      await tab.mouse.move(10, 10);
      await settle(tab);
      expect(await tab.getAttribute(".filesv2-upload", "data-phase")).toBe("done");
      // Done: "View" opens the folder, and the round close button of the slot appears.
      expect(await tab.getAttribute('a[aria-label="View “Projects”"]', "href")).toBe("#Projects");
      expect(await tab.locator('button[aria-label="Close: Upload"]').count()).toBe(1);
      await tab.clock.fastForward(8_000);
      await tab.waitForSelector(".filesv2-upload", { state: "detached", timeout: 2_000 });
    } finally {
      await tab.context().close();
    }
  });

  test("another toast keeps the list where it was, with its rows and the focus", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
      for (let index = 0; index < 6; index++) await run(tab, "window.uploads.finish()");
      await tab.focus(".filesv2-upload__scroll");
      const state = () =>
        tab.evaluate(() => {
          const list = document.querySelector<HTMLElement>(".filesv2-upload__scroll")!;
          const view = list.getBoundingClientRect();
          return {
            scrollTop: list.scrollTop,
            focused: document.activeElement === list,
            // Rows that actually fill the visible part of the list.
            visible: [...list.querySelectorAll(".filesv2-upload-row")].filter((row) => {
              const box = row.getBoundingClientRect();
              return box.bottom > view.top && box.top < view.bottom;
            }).length,
          };
        });
      const before = await state();
      expect(before).toEqual({ scrollTop: 5 * 36, focused: true, visible: 5 });
      await run(tab, "window.uploads.notify('Link copied')");
      expect(await state()).toEqual(before);
    } finally {
      await tab.context().close();
    }
  });

  test("a double-click on Try again retries the failed files and leaves them running", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 4))})`);
      await run(tab, "window.uploads.fail('Connection lost')");
      await run(tab, "window.uploads.finish()");
      await run(tab, "window.uploads.fail('Connection lost')");
      await run(tab, "window.uploads.finish()");
      await tab.waitForTimeout(600);
      await tab.dblclick(".filesv2-upload__action");
      await settle(tab);
      expect(await tab.textContent(".filesv2-upload__action")).toBe("Cancel all");
      expect(await tab.$$eval(".filesv2-upload-row", (rows) => rows.map((row) => (row as HTMLElement).dataset.status))).toEqual([
        "working",
        "success",
        "pending",
        "success",
      ]);
    } finally {
      await tab.context().close();
    }
  });

  test("Cancel works as soon as the panel appears and hands keyboard focus to the close button", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 3))})`);
      await tab.focus(".filesv2-upload__action");
      await tab.keyboard.press("Enter");
      await settle(tab);
      expect(await tab.textContent(".filesv2-upload__title")).toBe("Upload cancelled");
      // The slot's round close button appears once nothing runs and takes the focus.
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Close: Upload");
    } finally {
      await tab.context().close();
    }
  });

  test("collapsing keeps the headline, bar and count in one line; the list returns on the active file", async () => {
    const tab = await open(desktop);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
      for (let index = 0; index < 8; index++) await run(tab, "window.uploads.finish()");
      await tab.click('button[aria-label="Hide file list"]');
      await settle(tab);
      expect(await tab.isVisible(".filesv2-upload__scroll")).toBeFalse();
      expect(await tab.isVisible(".filesv2-upload__title")).toBeTrue();
      expect(await tab.isVisible(".filesv2-upload__bar")).toBeTrue();
      expect(await tab.isVisible(".filesv2-upload__foot")).toBeFalse();
      expect(await tab.textContent(".filesv2-upload__summary")).toBe("8 of 12 files");
      expect(await tab.getAttribute('button[aria-label="Show file list"]', "aria-expanded")).toBe("false");
      await tab.click('button[aria-label="Show file list"]');
      await settle(tab);
      expect(await tab.$eval(".filesv2-upload__scroll", (element) => element.scrollTop)).toBe(7 * 36);
    } finally {
      await tab.context().close();
    }
  });

  /** Contrast of an element's text against the toast surface, after the browser resolved both colors to sRGB. */
  const contrast = (tab: Page, selector: string) =>
    tab.evaluate((selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const luminance = (color: string) => {
        const [r, g, b] = rgb(color).map((value) => {
          const channel = value / 255;
          return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const text = luminance(getComputedStyle(element).color);
      const surface = luminance(getComputedStyle(element.closest("[data-k2b-toast]")!).backgroundColor);
      return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
    }, selector);

  for (const [device, options] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      const lang = device === "phone" ? "de" : "en";
      test(`waiting for the network or a busy server keeps every box in place (${device}, ${theme})`, async () => {
        const tab = await open(options, theme, lang, true);
        const text = {
          en: {
            title: "Waiting for network",
            network: "Waiting for network",
            busy: "File server busy, trying again soon",
            retrying: "Trying again",
            uploading: "Uploading to “Projects”",
          },
          de: {
            title: "Wartet auf Netzwerk",
            network: "Wartet auf Netzwerk",
            busy: "Dateiserver ausgelastet, gleich neuer Versuch",
            retrying: "Neuer Versuch",
            uploading: "Hochladen nach „Projects“",
          },
        }[lang];
        const shot = async (state: string) => {
          if (process.env.SHOTS) await tab.screenshot({ path: `${process.env.SHOTS}/filesv2-upload-wait-${device}-${theme}-${state}.png` });
        };
        const rowState = () =>
          tab.$eval(active, (row) => {
            const reason = row.querySelector<HTMLElement>(".filesv2-upload-row__reason");
            return {
              wait: (row as HTMLElement).dataset.wait ?? null,
              reason: reason?.textContent ?? null,
              // The reason fits its row: no ellipsis on a 390 px phone either.
              fits: reason ? reason.scrollWidth <= reason.clientWidth : true,
              box: (({ left, top, width, height }) => [left, top, width, height].map(Math.round))(row.getBoundingClientRect()),
              // A working row always has its second line (bytes, a wait or Finishing…), so the name never moves.
              name: Math.round(row.querySelector(".filesv2-upload-row__base")!.getBoundingClientRect().top),
            };
          });
        try {
          await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
          await expand(tab);
          for (let index = 0; index < 3; index++) await run(tab, "window.uploads.finish()");
          await run(tab, "window.uploads.progress(100_000)");
          const first = await boxes(tab);
          const row = await rowState();
          expect(row.wait).toBeNull();

          // The network goes away: the file in flight waits, nothing else starts, nothing moves.
          await tab.context().setOffline(true);
          await run(tab, "window.uploads.interrupt('network')");
          expect(await tab.textContent(".filesv2-upload__title")).toBe(text.title);
          const waiting = await rowState();
          expect(waiting).toEqual({ ...row, wait: "network", reason: text.network, fits: true });
          expect(await boxes(tab)).toEqual(first);
          expect(await tab.$$eval('.filesv2-upload-row[data-status="pending"]', (rows) => rows.length)).toBeGreaterThan(0);
          expect(await contrast(tab, `${active} .filesv2-upload-row__reason`)).toBeGreaterThanOrEqual(4.5);
          expect(await contrast(tab, `${active} .filesv2-upload-row__status`)).toBeGreaterThanOrEqual(3);
          await shot("network");

          // Back online: the same file tries again at once, and the panel returns to the upload once Cloud answers.
          await tab.context().setOffline(false);
          await settle(tab);
          await run(tab, "window.uploads.alive()");
          expect(await tab.textContent(".filesv2-upload__title")).toBe(text.uploading);
          const retrying = { ...waiting, wait: "retrying", reason: text.retrying };
          expect(await rowState()).toEqual(retrying);
          expect(await boxes(tab)).toEqual(first);

          // A busy file server: a calm reason while the queue waits, then a new try on the same file.
          await run(tab, "window.uploads.interrupt('busy')");
          expect(await rowState()).toEqual({ ...waiting, wait: "busy", reason: text.busy });
          expect(await boxes(tab)).toEqual(first);
          expect(await contrast(tab, `${active} .filesv2-upload-row__reason`)).toBeGreaterThanOrEqual(4.5);
          await shot("busy");
          // The first busy retry waits 2 s; skip it instead of spending it in real time.
          await tab.clock.fastForward(2_000);
          await settle(tab);
          expect(await rowState()).toEqual(retrying);
          expect(await boxes(tab)).toEqual(first);
          await shot("retrying");
          await run(tab, "window.uploads.progress(200_000)");
          expect(await rowState()).toEqual(retrying);
          expect(await boxes(tab)).toEqual(first);
          const heights = await tab.$$eval(".filesv2-upload-row", (rows) => [
            ...new Set(rows.map((row) => row.getBoundingClientRect().height)),
          ]);
          expect(heights).toHaveLength(1);
        } finally {
          await tab.context().close();
        }
      });

      test(`finishing a large file keeps every box in place (${device}, ${theme})`, async () => {
        const tab = await open(options, theme, lang, true);
        const text = {
          en: { finishing: "Finishing…", status: "Finishing", busy: "File server busy, trying again soon" },
          de: { finishing: "Wird abgeschlossen…", status: "Wird abgeschlossen", busy: "Dateiserver ausgelastet, gleich neuer Versuch" },
        }[lang];
        const shot = async (state: string) => {
          if (process.env.SHOTS)
            await tab.screenshot({ path: `${process.env.SHOTS}/filesv2-upload-finishing-${device}-${theme}-${state}.png` });
        };
        const rowState = () =>
          tab.$eval(active, (row) => {
            const reason = row.querySelector<HTMLElement>(".filesv2-upload-row__reason");
            const round = (box: DOMRect) => [box.left, box.top, box.width, box.height].map(Math.round);
            return {
              phase: (row as HTMLElement).dataset.phase ?? null,
              reason: reason?.textContent ?? null,
              progress: row.querySelector(".filesv2-upload-row__progress")?.textContent ?? null,
              fits: reason ? reason.scrollWidth <= reason.clientWidth : true,
              spoken: row.querySelector(".filesv2-upload-row__name .k2b-sr-only:last-child")?.textContent ?? null,
              box: round(row.getBoundingClientRect()),
              ring: round(row.querySelector(".filesv2-upload-row__status")!.getBoundingClientRect()),
              name: Math.round(row.querySelector(".filesv2-upload-row__base")!.getBoundingClientRect().top),
            };
          });
        try {
          await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
          await expand(tab);
          for (let index = 0; index < 3; index++) await run(tab, "window.uploads.finish()");
          await run(tab, "window.uploads.progress(8_600_000)");
          const first = await boxes(tab);
          const sending = await rowState();
          expect(sending.reason).toBeNull();
          // While bytes travel, the second line counts them; it is already there, so later lines move nothing.
          expect(sending.progress).toMatch(lang === "de" ? / von / : / of /);
          await shot("sending");

          // A commit that answers within a second says nothing, so small files do not flicker.
          await run(tab, "window.uploads.finishing()");
          await tab.clock.fastForward(500);
          await settle(tab);
          expect(await rowState()).toEqual(sending);

          // A longer commit shows the calm line in the reason slot; the row, its ring and the panel stay where they are.
          await tab.clock.fastForward(500);
          await settle(tab);
          const finishing = await rowState();
          expect(finishing).toEqual({
            ...sending,
            phase: "finishing",
            reason: text.finishing,
            progress: null,
            fits: true,
            spoken: `, ${text.status}`,
          });
          expect(await boxes(tab)).toEqual(first);
          expect(await contrast(tab, `${active} .filesv2-upload-row__reason`)).toBeGreaterThanOrEqual(4.5);
          await shot("finishing");

          // A busy answer to the commit replaces the line in the same slot, and the new try finishes in it again.
          await run(tab, "window.uploads.interrupt('busy')");
          expect(await rowState()).toMatchObject({
            phase: null,
            reason: text.busy,
            progress: null,
            box: sending.box,
            ring: sending.ring,
            name: sending.name,
          });
          expect(await boxes(tab)).toEqual(first);
          await tab.clock.fastForward(2_000);
          await settle(tab);
          await run(tab, "window.uploads.finishing()");
          await tab.clock.fastForward(1_000);
          await settle(tab);
          expect(await rowState()).toEqual(finishing);
          expect(await boxes(tab)).toEqual(first);

          await run(tab, "window.uploads.finish()");
          expect(await boxes(tab)).toEqual(first);
          const heights = await tab.$$eval(".filesv2-upload-row", (rows) => [
            ...new Set(rows.map((row) => row.getBoundingClientRect().height)),
          ]);
          expect(heights).toHaveLength(1);
        } finally {
          await tab.context().close();
        }
      });
    }
  }

  for (const theme of ["light", "dark"] as const) {
    test(`on a ${theme} phone the panel sits at the top edge, fits 390 px and takes taps on 44 px targets`, async () => {
      const tab = await open(phone, theme, "de");
      try {
        await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
        // On a phone the panel starts as one line.
        expect(await tab.getAttribute(".filesv2-upload", "data-expanded")).toBe("false");
        await expand(tab);
        for (let index = 0; index < 6; index++) await run(tab, "window.uploads.finish()");
        await run(tab, "window.uploads.fail('Verbindung unterbrochen')");
        const layout = await tab.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(".filesv2-upload")!;
          const box = panel.closest("[data-k2b-toast]")!.getBoundingClientRect();
          // Every point 21 px from a control's centre still reaches it.
          const reach = (selector: string) => {
            const control = document.querySelector<HTMLElement>(selector)!;
            const { left, top, width, height } = control.getBoundingClientRect();
            const [x, y] = [left + width / 2, top + height / 2];
            const hits = [
              [x, y - 21],
              [x, y + 21],
              [x - 21, y],
              [x + 21, y],
            ].map(([px, py]) => document.elementFromPoint(px!, py!));
            return hits.every((hit) => hit?.closest("button") === control);
          };
          return {
            top: Math.round(box.top),
            left: Math.round(box.left),
            right: Math.round(box.right),
            // The rows bleed into the toast's padding on purpose; nothing may leave the toast or the rail.
            overflow: Math.max(
              ...[panel.closest<HTMLElement>("[data-k2b-toast]")!, panel.closest<HTMLElement>("[data-k2b-toast-container]")!].map(
                (element) => element.scrollWidth - element.clientWidth,
              ),
            ),
            retry: reach('.filesv2-upload-row[data-status="failed"] button'),
            action: reach(".filesv2-upload__action"),
            title: panel.querySelector(".filesv2-upload__title")!.textContent,
            summaryColor: getComputedStyle(panel.querySelector(".filesv2-upload__summary")!).color,
            surface: getComputedStyle(panel.closest("[data-k2b-toast]")!).backgroundColor,
          };
        });
        expect(layout.top).toBeLessThan(40);
        expect(layout.left).toBeGreaterThanOrEqual(0);
        expect(layout.right).toBeLessThanOrEqual(390);
        expect(layout.overflow).toBeLessThanOrEqual(0);
        expect(layout.retry).toBeTrue();
        expect(layout.action).toBeTrue();
        expect(layout.title).toBe("Hochladen nach „Projects“");
        expect(layout.summaryColor).not.toBe(layout.surface);
        await tab.screenshot({ path: `/tmp/filesv2-upload-phone-${theme}.png` });
      } finally {
        await tab.context().close();
      }
    });
  }
});

// A phone has no hint that a tap could open, so the row itself has to show the whole reason.
const reasons = {
  en: {
    folder: "A folder here has this name. Rename it and try again, or choose the file again under another name.",
    file: "“Photos” is a file here, not a folder. Rename it and try again, or choose the folder again under another name.",
    server: `This file cannot be stored in this place: ${"Summer_party_".repeat(9)}2026.jpg. Ask the administration to change the rule.`,
  },
  de: {
    folder: "Hier heißt schon ein Ordner so. Benenne ihn um und versuch es erneut, oder wähl die Datei unter einem anderen Namen neu aus.",
    file: "„Photos“ ist hier eine Datei, kein Ordner. Benenne sie um und versuch es erneut, oder wähl den Ordner unter einem anderen Namen neu aus.",
    server: `Diese Datei kann hier nicht liegen: ${"Sommerfest_".repeat(11)}2026.jpg. Bitte die Administration, die Regel zu ändern.`,
  },
} as const;
/**
 * The rendered rows of the list, and what of them a person can read: where the list stands, and with `by` also after each
 * scroll by that many pixels until the list ends. All in one call, because a call for each step takes seconds on a busy machine.
 */
const walk = (tab: Page, by = 0) =>
  tab.evaluate(async (by) => {
    const scroll = document.querySelector<HTMLElement>(".filesv2-upload__scroll")!;
    const read = () => {
      const view = scroll.getBoundingClientRect();
      const rows = [...scroll.querySelectorAll<HTMLElement>(".filesv2-upload-row")].map((row) => {
        const box = row.getBoundingClientRect();
        const reason = row.querySelector<HTMLElement>(".filesv2-upload-row__reason");
        const text = reason?.getBoundingClientRect();
        const button = row.querySelector("button")?.getBoundingClientRect();
        return {
          name: row.querySelector(".filesv2-upload-row__base")!.textContent!,
          reason: reason?.textContent ?? null,
          // the text lies inside its row, uncut, and does not reach the retry button
          whole:
            !!reason &&
            !!text &&
            reason.scrollWidth <= reason.clientWidth &&
            reason.scrollHeight <= reason.clientHeight &&
            text.bottom <= box.bottom + 0.5 &&
            (!button || (text.right <= button.left && button.right <= view.right)),
          inView: !!text && text.top >= view.top - 0.5 && text.bottom <= view.bottom + 0.5,
          height: box.height,
          top: box.top - view.top,
        };
      });
      return {
        rows,
        height: view.height,
        // each row begins where the one before it ends
        gaps: [...new Set(rows.slice(1).map((row, index) => Math.round(row.top - rows[index]!.top - rows[index]!.height)))],
      };
    };
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const reads = [read()];
    for (let before = scroll.scrollTop; by; before = scroll.scrollTop) {
      scroll.scrollBy(0, by);
      if (scroll.scrollTop === before) break;
      // The first frame draws the rows and measures their reasons, the second one shows them at that height.
      await frame();
      await frame();
      reads.push(read());
    }
    return reads;
  }, by);
const list = async (tab: Page) => (await walk(tab))[0]!;
/** Places of the buttons a finger could be on. */
const buttons = (tab: Page) =>
  tab.$$eval(".filesv2-upload button", (all) =>
    all
      .filter((button) => button.checkVisibility())
      .map((button) => {
        const box = button.getBoundingClientRect();
        return [button.getAttribute("aria-label"), Math.round(box.left), Math.round(box.top)];
      }),
  );

for (const lang of ["en", "de"] as const) {
  for (const [name, options] of [
    ["phone", phone],
    ["narrow phone", { ...phone, viewport: { width: 320, height: 844 } }],
    ["desktop", desktop],
  ] as const) {
    for (const [kind, reason] of Object.entries(reasons[lang])) {
      test(`the whole reason of a failure stands in its row (${lang}, ${name}, ${kind})`, async () => {
        const tab = await open(options, "light", lang);
        try {
          await run(tab, `window.uploads.add([["Plan", 9]], ${JSON.stringify(kind)})`);
          await run(tab, `window.uploads.fail(${JSON.stringify(reason)})`);
          await settled(tab);
          const { rows } = await list(tab);
          expect(rows).toMatchObject([{ name: "Plan", reason, whole: true, inView: true }]);
          const width = options.viewport!.width;
          const panel = (await tab.locator(".filesv2-upload").boundingBox())!;
          expect(panel.x).toBeGreaterThanOrEqual(0);
          expect(panel.x + panel.width).toBeLessThanOrEqual(width);
          await tab.locator(".filesv2-upload__action").waitFor({ state: "visible" });
          if (process.env.SHOTS) await tab.screenshot({ path: `${process.env.SHOTS}/reason-${kind}-${width}-${lang}.png` });
        } finally {
          await tab.context().close();
        }
      });
    }
  }
}

test("twenty failures on a phone scroll in the list, with the head and the buttons in view", async () => {
  const tab = await open(phone, "light", "de");
  try {
    const names = Array.from({ length: 24 }, (_, index) => `Datei_${index + 1}.txt`);
    await run(tab, `window.uploads.add(${JSON.stringify(names.map((name) => [name, 9]))})`);
    await expand(tab);
    const before = await boxes(tab);
    // the first, the last and others between them arrive
    await tab.evaluate(
      async ([count, reason]) => {
        for (let index = 0; index < count; index++) {
          if (index % 6 === 1) window.uploads.finish();
          else window.uploads.fail(reason);
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        }
      },
      [names.length, reasons.de.folder] as const,
    );
    await settled(tab);
    const after = await boxes(tab);
    for (const part of [".filesv2-upload", ".filesv2-upload__toggle", ".filesv2-upload__scroll", ".filesv2-upload__bar"])
      expect(after[part]).toEqual(before[part]);
    if (process.env.SHOTS) await tab.screenshot({ path: `${process.env.SHOTS}/reason-many-390-de.png` });
    // Through the whole list and back, each failure is whole where it comes into view, and no rows overlap or leave a gap.
    for (const by of [150, -150]) {
      const seen = new Set<string>();
      for (const now of await walk(tab, by)) {
        expect(now.gaps).toEqual([0]);
        for (const row of now.rows) {
          expect(row.whole).toBe(row.reason !== null);
          if (row.inView) seen.add(row.name);
        }
      }
      expect(seen.size).toBe(20);
    }
    await tab.locator(".filesv2-upload__action").waitFor({ state: "visible" });
  } finally {
    await tab.context().close();
  }
});

test("a failure in a list that was closed, and a phone turned on its side, leave no overlap", async () => {
  const tab = await open(phone);
  try {
    await run(tab, `window.uploads.add(${JSON.stringify(demo)})`);
    for (let index = 0; index < demo.length; index++)
      await run(tab, index % 2 ? `window.uploads.fail(${JSON.stringify(reasons.en.file)})` : "window.uploads.finish()");
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 390, height: 844 },
    ]) {
      await tab.setViewportSize(viewport);
      await settled(tab);
      const now = await list(tab);
      expect(now.gaps).toEqual([0]);
      expect(now.rows.every((row) => row.whole === (row.reason !== null))).toBeTrue();
    }
  } finally {
    await tab.context().close();
  }
});

for (const [name, options] of [
  ["phone", phone],
  ["desktop", desktop],
] as const) {
  test(`a file that fails moves no button under a pressed pointer, and the list grows after it (${name})`, async () => {
    const tab = await open(options, "light", "en", true);
    try {
      await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 3))})`);
      await expand(tab);
      const before = await buttons(tab);
      const height = (await list(tab)).height;
      const press = (type: string) =>
        tab.$eval(
          ".filesv2-upload__action",
          (button, type) => button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" })),
          type,
        );
      // The rows are measured in real frames, which the fake clock does not wait for: `settled` does.
      await press("pointerdown");
      await run(tab, `window.uploads.fail(${JSON.stringify(reasons.en.folder)})`);
      await settled(tab);
      expect((await buttons(tab)).filter(([label]) => !String(label).startsWith("Try again: "))).toEqual(before);
      expect((await list(tab)).height).toBe(height);
      await press("pointerup");
      await tab.clock.runFor(600);
      await settled(tab);
      const grown = await list(tab);
      expect(grown.height).toBeGreaterThan(height);
      expect(grown.rows[0]).toMatchObject({ whole: true, inView: true });

      // A second failure, then the first file is tried again: it keeps its place, so the other button stays.
      await run(tab, `window.uploads.fail(${JSON.stringify(reasons.en.folder)})`);
      await settled(tab);
      const other = (all: unknown[][]) => all.find(([label]) => label === `Try again: ${demo[1]![0]}`);
      const place = other(await buttons(tab));
      expect(place).toBeDefined();
      await run(tab, "window.uploads.queue.retry([0])");
      await run(tab, "window.uploads.finish()");
      await settled(tab);
      expect(other(await buttons(tab))).toEqual(place);
      await run(tab, "window.uploads.finish()");
      await tab.clock.runFor(600);
      await settled(tab);
      // Once nothing runs, only the file that failed is higher than a row.
      const end = await list(tab);
      expect(end.gaps).toEqual([0]);
      expect(end.rows.map((row) => row.height > Math.min(...end.rows.map((other) => other.height)))).toEqual([false, true, false]);
    } finally {
      await tab.context().close();
    }
  });
}

test("a failure whose reason fits its line keeps every row at its height", async () => {
  const tab = await open(desktop);
  try {
    await run(tab, `window.uploads.add(${JSON.stringify(demo.slice(0, 3))})`);
    const { height } = await list(tab);
    await run(tab, "window.uploads.finish()");
    await run(tab, "window.uploads.fail('Connection lost')");
    await run(tab, "window.uploads.finish()");
    const now = await list(tab);
    expect(now.height).toBe(height);
    expect(now.rows.map((row) => row.height)).toEqual([36, 36, 36]);
  } finally {
    await tab.context().close();
  }
});

test("a long upload's byte-based ETA fits in the summary line without moving controls and disappears while offline", async () => {
  const tab = await open(phone, "light", "de", true);
  try {
    await run(
      tab,
      'window.uploads.add([["Rundgang.mp4", 1000000], ...Array.from({length:80}, (_,i)=>[`Foto_${i}.jpg`,50000])], "Projektatelier")',
    );
    const before = await boxes(tab);
    await run(tab, "window.uploads.progress(0)");
    await tab.clock.runFor(10000);
    await run(tab, "window.uploads.progress(200000)");
    // The phone shows one line: the count, then the remaining time of a long upload.
    expect(await tab.locator(".filesv2-upload__summary").textContent()).toMatch(/^0 von 81 Dateien · ca\. \d+ Min\.$/);
    const after = await boxes(tab);
    expect(after[".filesv2-upload__toggle"]).toEqual(before[".filesv2-upload__toggle"]);
    expect(after[".filesv2-upload"]).toEqual(before[".filesv2-upload"]);
    const fits = await tab.locator(".filesv2-upload__summary").evaluate((element) => element.scrollWidth <= element.clientWidth);
    expect(fits).toBeTrue();
    await run(tab, "window.uploads.interrupt('network')");
    expect(await tab.locator(".filesv2-upload__summary").textContent()).toBe("0 von 81 Dateien");
  } finally {
    await tab.context().close();
  }
});

test("leaving asks while a file is on its way, and a download started meanwhile does not", async () => {
  // Two real servers: Filegate answers downloads from its own address, a second origin, so the browser treats each one
  // as a navigation and asks before it.
  const cloud = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      const [type, body] = pathname === "/" ? ["text/html", page("light", "en")] : (assets[pathname] ?? [null, null]);
      return typeof body === "string" ? new Response(body, { headers: { "Content-Type": type } }) : new Response(null, { status: 404 });
    },
  });
  const filegate = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("bytes", { headers: { "Content-Disposition": 'attachment; filename="Report.pdf"' } }),
  });
  const context = await browser.newContext(desktop);
  const tab = await context.newPage();
  const asked: string[] = [];
  tab.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  const leave = () => tab.evaluate(() => location.assign("/?away"));
  try {
    await tab.goto(cloud.url.href);
    await tab.waitForFunction(() => !!window.uploads);
    // the browser asks only on a page someone has used
    await tab.mouse.click(5, 5);
    await run(tab, `window.uploads.add([["Offer.pdf", 100]])`);
    for (const kind of ["file", "archive"] as const) {
      const [download] = await Promise.all([
        tab.waitForEvent("download"),
        tab.evaluate(([kind, url]) => window.uploads.download(kind, url), [kind, filegate.url.href] as const),
      ]);
      expect(download.suggestedFilename()).toBe("Report.pdf");
    }
    expect(asked).toEqual([]);
    // Each start excuses its own question only: the next way out asks.
    const question = tab.waitForEvent("dialog");
    await leave();
    await question;
    expect(asked).toEqual(["beforeunload"]);
    expect(tab.url()).toBe(cloud.url.href);
    // A start the browser asks nothing about excuses no other way out: a link inside the app right after it asks.
    expect(
      await tab.evaluate(() => {
        window.uploads.download("file", "/?same-origin");
        return window.uploads.excused();
      }),
    ).toBe(false);
    // the file is stored: nothing is lost any more
    await run(tab, "window.uploads.finish()");
    await Promise.all([tab.waitForURL("**/?away"), leave()]);
    expect(asked).toEqual(["beforeunload"]);
  } finally {
    await context.close();
    await Promise.all([cloud.stop(true), filegate.stop(true)]);
  }
}, 30_000);

test("a short upload never shows a remaining time", async () => {
  const tab = await open(desktop, "light", "en", true);
  try {
    await run(tab, 'window.uploads.add([["Notes.md", 1000000], ["Budget.xlsx", 200000]])');
    await run(tab, "window.uploads.progress(0)");
    await tab.clock.runFor(4000);
    // About 5 s left: below the 10 s from which a remaining time shows.
    await run(tab, "window.uploads.progress(800000)");
    expect(await tab.evaluate(() => window.uploads.queue.remainingSeconds())).toBeLessThan(10);
    expect(await tab.locator(".filesv2-upload__summary").textContent()).not.toContain("·");
  } finally {
    await tab.context().close();
  }
});

test("a manual retry discards the rate from the previous run", async () => {
  const tab = await open(phone, "light", "de", true);
  try {
    await run(tab, 'window.uploads.add([["a.mp4", 1000000], ["b.mp4", 1000000]])');
    await run(tab, 'window.uploads.fail("failed")');
    await run(tab, "window.uploads.progress(0)");
    await tab.clock.runFor(10000);
    await run(tab, "window.uploads.progress(200000)");
    expect(await tab.evaluate(() => window.uploads.queue.remainingSeconds())).not.toBeNull();
    await run(tab, "window.uploads.finish()");
    await tab.clock.runFor(600000);
    await run(tab, "window.uploads.queue.retry()");
    expect(await tab.evaluate(() => window.uploads.queue.remainingSeconds())).toBeNull();
  } finally {
    await tab.context().close();
  }
});
