import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { measureV2Layout } from "../../../../packages/ui/src/v2/testing";
import { browserName, launchBrowser, settled } from "../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../packages/ui/test/ssr-test-plugin";

// The Fibel demo screens Mail and Kundenakte against the approved mockup (mail.html, akte.html, draft 16): the v2
// layout rules, and the boxes of their parts in the numbers measured in the mockup, in the same shell frame (rail
// 56 px, card inset 8 px; phone bar 52 px). A screen that drifts from its mockup fails here, not in a review.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-screens-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { V2ScreenPage } = await import("./V2DemoPage");
const css = readFileSync(resolve(import.meta.dir, "../../../../packages/ui/src/v2/v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../../../packages/ui/dist");
const origin = "https://v2-screens.test";
// Fibel's own CSS: the frame of the Cloud shell (rail 56 px, card inset 8 px; on the phone the platform's bar of
// 52 px) and the drawings in a Canvas
const fibel = readFileSync(resolve(import.meta.dir, "../cloud-ui.css"), "utf8").replace(/@import[^;]+;/g, "");

/** The screens of the Fibel pages, each on its page of its own (`V2ScreenPage`), as /en/ui/v2/screen/<name> shows it. */
const screens = {
  mail: "mail",
  // the inbox while nothing is open: the phone's first page
  mailList: "mail-list",
  // the inbox in a window of 1024 px: the sidebar is a drawer (opened once the island is live)
  mailTablet: "mail-tablet",
  record: "record",
  deliveries: "deliveries",
  table: "table",
  // the states of the primitives (no mockup of its own): only the layout rules
  keys: "keys",
  // a record's own head (accounts-v2-mockup v4): only the layout rules here, its numbers in their own test below
  accountRecord: "account-record",
  groupRecord: "group-record",
} as const;

/** Boxes relative to the workspace, measured in the mockup at 1440 × 900 and 390 × 844 (left,top width×height). */
const mockup: Record<keyof typeof screens, Record<number, Record<string, [string, string]>>> = {
  mail: {
    1440: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "250,1 1125x56"],
      status: ['[data-k2-part="StatusRow"]', "250,57 432x52"],
      row: [".k2-list > .k2-row", "250,109 432x73"],
      readerHead: ['.k2-pane[data-detail] > [data-slot="head"] > .k2-bar', "683,57 692x52"],
      // A notice is a band from line to line with no line of its own (Valentin's rule of 08.12.): the mockup's line under
      // it is gone, so the notice is 1 px shorter than the mockup's 85 and what follows stands 1 px higher.
      notice: ['.k2-notice[data-tone="ai"]', "683,149 692x84"],
      // the first message 12 px below the framed composer, with no line between them (Valentin, v2 of ui-v2-bausteine)
      message: [".k2-pane[data-detail] .k2-canvas + .k2-band", "683,455 692x285"],
      listGrip: [".k2-split .k2-grip", "677,460 11x20"],
    },
  },
  // the mockup's phone shows the list with nothing open
  // the concept's drawer in a window of 1024 px; the mockup draws none, so only the layout rules
  mailTablet: { 1024: {} },
  mailList: {
    390: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "0,0 390x44"],
      status: ['[data-k2-part="StatusRow"]', "0,44 390x52"],
      row: [".k2-list > .k2-row", "0,96 390x73"],
    },
  },
  record: {
    1440: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "250,1 1125x56"],
      tabs: ['[data-slot="head"] > .k2-tabs-nav', "250,57 1125x44"],
      // the notice's band has no line under it (Valentin's rule of 08.12.): 1 px shorter than the mockup's 65, and all
      // below it 1 px higher
      notice: [".k2-notice", "250,101 1125x64"],
      cells: [".k2-cells", "250,165 1125x117"],
      section: [".k2-sec", "250,282 765x181"],
      todo: [".k2-sec .k2-row", "250,334 765x60"],
      // the mockup's 200 px and two rows of 32 px more: the kinds of the head ("Kundentyp", "Art") also stand in the
      // facts, since on the phone they give way to the name (decision of 27.11., #4465)
      facts: [".k2-facts", "1016,498 359x264"],
      // the rail of the shell beside the app: its logo and the open app (Kunden)
      railLogo: [".ui-v2-rail__logo", "-44,4 32x32"],
      railApp: [".ui-v2-rail__app[data-current]", "-48,92 40x36"],
    },
    390: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "0,0 390x57"],
      tabs: ['[data-slot="head"] > .k2-tabs-nav', "0,57 390x44"],
      // the band without its line (see 1440)
      notice: [".k2-notice", "0,101 390x136"],
      cells: [".k2-cells", "0,237 390x279"],
      section: [".k2-sec", "0,516 390x245"],
      todo: [".k2-sec .k2-row", "0,568 390x92"],
    },
  },
  // Customer record · service requests
  deliveries: {
    1440: {
      // the pane's last section draws no line under it (#4887), so it ends 1 px above the mockup's 945
      section: [".k2-sec", "250,101 1125x944"],
      group: [".k2-group", "270,185 1085x254"],
      groupHead: [".k2-gh", "271,186 1083x56"],
      steps: [".k2-steps", "271,286 1083x72"],
      table: [".k2-group .k2-table", "271,636 1083x124"],
      // the inline facts with their end: the part is the line around the list
      facts: ['[data-k2-part="Facts"]', "271,836 1083x32"],
      folded: [".k2-group[data-folded]", "270,897 1085x58"],
      railApp: [".ui-v2-rail__app[data-current]", "-48,92 40x36"],
    },
    390: {
      // mockup v17: the steps stand 12 px apart on the phone, so all below them moves 16 px down
      // no line under the pane's last section (#4887): 1 px above the mockup's 1421
      section: [".k2-sec", "0,101 390x1420"],
      group: [".k2-group", "16,205 358x382"],
      groupHead: [".k2-gh", "17,206 356x84"],
      steps: [".k2-steps", "17,354 356x148"],
      table: [".k2-group .k2-table", "17,908 356x204"],
      facts: ['[data-k2-part="Facts"]', "17,1192 356x64"],
      folded: [".k2-group[data-folded]", "16,1285 358x102"],
    },
  },
  keys: { 1440: {}, 390: {} },
  accountRecord: { 1440: {}, 390: {} },
  groupRecord: { 1440: {}, 390: {} },
  // tabelle-grids.html; the table is wider than its column and scrolls sideways
  table: {
    1440: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "250,1 1125x56"],
      status: ['[data-k2-part="StatusRow"]', "250,57 1125x52"],
      firstHead: ["thead th:nth-child(2)", "294,109 260x36"],
      group: ["tbody tr[data-group]", "250,145 1724x36"],
      row: ["tbody tr:nth-child(2)", "250,181 1724x40"],
      personCell: ["tbody tr:nth-child(2) td:nth-child(5)", "806,181 176x40"],
    },
    // The mockup has no head here (its path gives way to the phone bar). The head keeps its bar for the table's own
    // search as a symbol (#4139), so everything under it starts 56 px lower than in the mockup.
    390: {
      head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "0,0 390x56"],
      status: ['[data-k2-part="StatusRow"]', "0,56 390x52"],
      phoneGroup: [".k2-table-phone .k2-bar", "0,108 390x36"],
      phoneRow: [".k2-table-phone .k2-row", "0,144 390x53"],
    },
  },
};

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Page = Awaited<ReturnType<Browser["newPage"]>>;

/**
 * Opens one screen in the shell frame, with the built fonts, so it wraps its text in Onest like the mockup. The page
 * and the fonts come through `page.route` from this process, under an origin of their own: the browser may run in
 * another container (CI's WebKit through `TEST_BROWSER_ENDPOINT`), which sees none of this machine's files.
 */
const show = async (name: keyof typeof screens, width: number, scale = 1): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width, height: width < 1024 ? 844 : 900 }, deviceScaleFactor: scale });
  const html = renderToString(() => createComponent(V2ScreenPage, { name: screens[name] }));
  const markup =
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="${origin}/onest.css">` +
    `<link rel="stylesheet" href="${origin}/tabler.css">` +
    `<style>${css}</style><style>${fibel}</style><style>html, body { margin: 0; height: 100%; }</style>` +
    // as every page of @k2b/ssr sends it: an island's host has no box of its own
    `<style>solid-client, solid-island { display: contents; }</style></head>` +
    `<body>${html}</body></html>`;
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/${name}.html`) return route.fulfill({ contentType: "text/html", body: markup });
    // the stylesheets and the fonts they name, from the built package; nothing outside it
    const file = resolve(dist, `.${path}`);
    if (!file.startsWith(`${dist}/`)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file });
  });
  await page.goto(`${origin}/${name}.html`);
  await page.evaluate(async () => {
    await Promise.all([400, 500, 600].map((weight) => document.fonts.load(`${weight} 13px "Onest"`)));
    // one glyph of the icon font (U+EA0F), so the font itself loads
    await document.fonts.load('16px "tabler-icons"', "");
    await document.fonts.ready;
  });
  await settled(page);
  return page;
};

describe("v2 demo screens keep the mockup", () => {
  for (const name of Object.keys(screens) as (keyof typeof screens)[])
    for (const width of Object.keys(mockup[name]).map(Number))
      for (const scale of [1, 2])
        test(`${name} at ${width} px, DPR ${scale}`, async () => {
          const page = await show(name, width, scale);
          try {
            // This frame already supplies the Cloud phone bar; the Workspace must not add another trigger.
            expect(await page.locator(".ui-v2-screen[data-k2-host-navigation]").count()).toBe(1);
            if (width < 1024) await page.locator(".k2-ws-toggle").waitFor({ state: "hidden" });
            const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
            expect(layout.problems).toEqual([]);
            const boxes = await page.evaluate((parts) => {
              const ws = document.querySelector("[data-k2-workspace]")!.getBoundingClientRect();
              return Object.fromEntries(
                Object.entries(parts).map(([part, [selector]]) => {
                  const box = document.querySelector(selector)!.getBoundingClientRect();
                  return [part, `${box.left - ws.left},${box.top - ws.top} ${box.width}x${box.height}`];
                }),
              );
            }, mockup[name][width]!);
            // Three texts end within a few px of their place: the meta line of the first statement in the record ("alle
            // 4 offenen Belege …"), the inline facts of a delivery on the phone, and the message in Mail. With the Plex
            // build of @k2b/ui they break in Chromium as in the mockup, in WebKit at another word; the mockup's own font
            // breaks the same in both engines. In WebKit only the parts above them are compared.
            const webkitBreaks: Partial<Record<keyof typeof screens, Record<number, string[]>>> = {
              mail: { 1440: ["message"] },
              record: { 1440: ["cells", "section", "todo", "facts"] },
              deliveries: { 390: ["facts", "folded", "section"] },
            };
            const wraps = new Set(browserName === "webkit" ? (webkitBreaks[name]?.[width] ?? []) : []);
            const expected = Object.fromEntries(Object.entries(mockup[name][width]!).map(([part, [, box]]) => [part, box]));
            for (const part of wraps) {
              delete boxes[part];
              delete expected[part];
            }
            expect(boxes).toEqual(expected);
          } finally {
            await page.close();
          }
        }, 30_000);

  // The mockup draws no phone with a message open; the parts come from the v2 rules: the message takes the place of the
  // list, its way back to the inbox a bar of 44 px above its head, and the list's row opens the message by its address.
  // On the phone an open message is the page: the head of the workspace (its views) gives way, and the message's way
  // back, the part `Back`, stands where the phone bar names the app, as the Cloud shell shows it. It is the one way
  // back on the page, a link that takes the focus.
  test("mail at 390 px with a message open: the message is the page, its way back in the phone bar", async () => {
    const page = await show("mail", 390);
    try {
      const found = await page.evaluate(() => {
        const box = (selector: string) => {
          const r = document.querySelector(selector)!.getBoundingClientRect();
          return `${r.left},${r.top} ${r.width}x${r.height}`;
        };
        const seen = (element: Element) => {
          const style = getComputedStyle(element);
          return element.getClientRects().length > 0 && style.visibility !== "hidden";
        };
        return {
          list: document.querySelector('.k2-pane[aria-label="Breite der Liste"]')!.getBoundingClientRect().width,
          head: seen(document.querySelector('.k2-ws-main > [data-slot="head"] > .k2-bar')!),
          bar: box(".ui-v2-phonebar"),
          back: box('.k2-pane[data-detail] > [data-k2-part="Back"]'),
          detail: box(".k2-pane[data-detail]"),
          // the app's name in the bar gives its place to the way back; nothing else leads back
          name: seen(document.querySelector(".ui-v2-phonebar__name")!),
          ways: [...document.querySelectorAll("a, button")].filter(
            (element) => seen(element) && /Posteingang|zurück/i.test(element.textContent ?? element.getAttribute("aria-label") ?? ""),
          ).length,
        };
      });
      expect(found).toEqual({
        list: 0,
        head: false,
        bar: "0,0 390x52",
        back: "0,0 390x52",
        detail: "0,0 390x844",
        name: false,
        ways: 1,
      });
      const back = page.getByRole("link", { name: "Posteingang" });
      expect(await back.getAttribute("href")).toBe("/en/ui/v2/screen/mail-list");
      await back.focus();
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.closest('[data-k2-part="Back"]') !== null)).toBe(true);
      // it takes the pointer, too: the picture of the bar lies above it but lets clicks through
      const point = await back.boundingBox();
      expect(
        await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-k2-part="Back"]') !== null, [
          point!.x + point!.width / 2,
          point!.y + point!.height / 2,
        ] as const),
      ).toBe(true);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    } finally {
      await page.close();
    }
    const list = await show("mailList", 390);
    try {
      expect(await list.locator(".k2-pane[data-detail]").count()).toBe(0);
      expect(await list.locator('.k2-row a.k2-row-open[href="/en/ui/v2/screen/mail"]').count()).toBe(1);
    } finally {
      await list.close();
    }
  }, 30_000);

  // A window of 1024 px (Mail's workspace 958 px): the sidebar does not fit beside the list and the reader, so it is a
  // drawer, on the page the server sends. The workspace keeps room for the reader also while no message is open, so the
  // inbox with nothing open has the drawer too: opening a message never moves the sidebar.
  for (const name of ["mailTablet", "mailList", "mail"] as const)
    test(`${name} at 1024 px: the sidebar is a drawer, its button at the start of the head, the reader keeps 400 px`, async () => {
      const page = await show(name, 1024);
      try {
        const found = await page.evaluate(() => ({
          side: document.querySelector(".k2-ws-side")!.getClientRects().length,
          toggle: document.querySelector(".k2-ws-toggle")!.getClientRects().length,
          reader: document.querySelector(".k2-pane[data-detail]")?.getBoundingClientRect().width ?? null,
        }));
        expect([found.side, found.toggle]).toEqual([0, 1]);
        if (found.reader !== null) expect(found.reader).toBeGreaterThanOrEqual(400);
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("mail at 390 px with a message open: nothing in it is cut, nothing breaks inside", async () => {
    const page = await show("mail", 390);
    try {
      const found = await page.evaluate(() => {
        const detail = document.querySelector(".k2-pane[data-detail]")!;
        // the line under the head: the facts of the conversation and who reads along; what has no room wraps
        const bar = detail.querySelector(':scope > [data-slot="status"] > .k2-bar')!;
        const box = bar.getBoundingClientRect();
        const style = getComputedStyle(bar);
        const inner = {
          left: box.left + Number.parseFloat(style.paddingLeft),
          right: box.right - Number.parseFloat(style.paddingRight),
          top: box.top + Number.parseFloat(style.paddingTop),
          bottom: box.bottom - Number.parseFloat(style.paddingBottom),
        };
        // what shows: the bar's own "…" stands hidden until something folds into it
        const things = [...bar.querySelectorAll(".k2-inline > :not([hidden]), .k2-bar-end > :not([hidden])")];
        const cut = things
          .filter((thing) => {
            const r = thing.getBoundingClientRect();
            // whole inside the bar's padding, and shown by every box around it that clips
            const clipped = (() => {
              for (let up = thing.parentElement; up && up !== bar; up = up.parentElement) {
                const s = getComputedStyle(up);
                if (s.display === "contents" || s.overflow === "visible") continue;
                const c = up.getBoundingClientRect();
                if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) return true;
              }
              return false;
            })();
            return (
              clipped ||
              r.left < inner.left - 0.5 ||
              r.right > inner.right + 0.5 ||
              r.top < inner.top - 0.5 ||
              r.bottom > inner.bottom + 0.5 ||
              thing.scrollWidth > thing.clientWidth + 0.5
            );
          })
          .map((thing) => thing.textContent?.trim());
        // the end follows the last thing on its line when it has room there
        // things whose middles lie within 8 px of each other stand on one line (a chip, an avatar and a text differ)
        const middles = things
          .map((thing) => {
            const r = thing.getBoundingClientRect();
            return (r.top + r.bottom) / 2;
          })
          .sort((a, b) => a - b);
        const lines = middles.filter((middle, index) => index === 0 || middle - middles[index - 1]! > 8).length;
        // the composer's head: the recipient and the sender's choices each on one line, inside the box
        const top = document.querySelector(".ui-v2-composer__top")!.getBoundingClientRect();
        const parts = [...document.querySelectorAll(".ui-v2-composer__part")].map((part) => {
          const r = part.getBoundingClientRect();
          return [r.height, r.right <= top.right + 0.5];
        });
        // the sender of the message on one line beside its address
        const sender = detail.querySelector(".k2-band > .k2-row .k2-row-title")!.getBoundingClientRect().height;
        return { cut, lines, parts, sender };
      });
      expect(found).toEqual({
        cut: [],
        lines: 2,
        parts: [
          [36, true],
          [36, true],
        ],
        sender: 20,
      });
    } finally {
      await page.close();
    }
  }, 30_000);

  // On the phone the platform's bar (52 px) stands above the app, as the mockup draws it, so the page has no empty
  // strip at the top: the app's switcher in Mail, the way back to a list in a record and in the table. (An open
  // message brings its own way back into the bar, above.)
  for (const [name, title] of [
    ["mailList", "Mail"],
    ["record", "Kunden"],
    ["table", "Aufträge"],
  ] as const)
    test(`${name} at 390 px: the platform's bar stands above the app`, async () => {
      const page = await show(name, 390);
      try {
        const found = await page.evaluate(() => {
          const bar = document.querySelector(".ui-v2-phonebar")!.getBoundingClientRect();
          return {
            bar: `${bar.left},${bar.top} ${bar.width}x${bar.height}`,
            app: document.querySelector("[data-k2-workspace]")!.getBoundingClientRect().top,
            title: document.querySelector(".ui-v2-phonebar__title")!.textContent,
          };
        });
        expect(found).toEqual({ bar: "0,0 390x52", app: 52, title });
      } finally {
        await page.close();
      }
    }, 30_000);

  // akte.html: the record is a favourite, so the star in the head is a toggle that is on, in the orange of the mockup
  test("record at 1440 px: the favourite star is on", async () => {
    const page = await show("record", 1440);
    try {
      const star = await page.evaluate(() => {
        const button = document.querySelector('[data-k2-part="Button"][aria-label="Favorit"]')!;
        return [button.getAttribute("aria-pressed"), getComputedStyle(button.querySelector(".k2-icon")!).color];
      });
      expect(star).toEqual(["true", "rgb(180, 83, 9)"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  // Between 768 and 1440 px the identity in the record's head never runs under the head's actions, and its name stays
  // in sight: the identifiers give way first, then the name is cut with "…" (akte.html at 1024 px cuts the actions
  // instead). A long name is set in the page, so the test sees the worst case of real data.
  for (const name of ["record", "deliveries"] as const)
    for (const width of [1024, 760] as const)
      for (const long of [false, true])
        test(`${name} at ${width} px${long ? " with a long name" : ""}: the head's name stays in sight beside its actions`, async () => {
          const page = await show(name, width);
          try {
            if (long)
              await page.evaluate(() => {
                document.querySelector(".k2-record-name")!.textContent =
                  "Elisa Katharina Berger-Nordmann, Netzwerktechnik und IT-Service aus Oberschöneweide";
              });
            const found = await page.evaluate(() => {
              const bar = document.querySelector('.k2-ws-main > [data-slot="head"] > .k2-bar')!;
              const box = bar.getBoundingClientRect();
              const start = bar.querySelector(".k2-bar-start")!.getBoundingClientRect();
              const end = bar.querySelector(".k2-bar-end")!.getBoundingClientRect();
              const inside = (selector: string) => {
                const r = bar.querySelector(selector)!.getBoundingClientRect();
                return (
                  r.width > 40 * (selector === ".k2-av" ? 0 : 1) &&
                  r.left >= start.left - 0.5 &&
                  r.right <= start.right + 0.5 &&
                  r.top >= box.top &&
                  r.bottom <= box.bottom
                );
              };
              // the newest entries of the record's main column (400 px at 1024) stand one under the other, so their text
              // keeps whole lines instead of breaking after every word
              const digest = document.querySelector(".k2-digest-text")?.getBoundingClientRect().width ?? null;
              return {
                apart: start.right <= end.left + 0.5,
                actions: end.right <= box.right + 0.5,
                avatar: inside(".k2-av"),
                name: inside(".k2-record-name"),
                digest,
              };
            });
            expect(found).toMatchObject({ apart: true, actions: true, avatar: true, name: true });
            if (name === "record" && width === 1024) expect(found.digest).toBeGreaterThan(300);
          } finally {
            await page.close();
          }
        }, 30_000);

  // A record's head scrolls away with its page (`Pane headScrolls`): it stands first in the column and goes with it. On
  // a wide screen the record's own split columns scroll on their own, as in the mockup, so the head stays there; where
  // the context column moves under the main one the page scrolls as one. The demo is the server's picture alone, so its
  // line stays unseen and out of reach (the page's script brings it).
  for (const name of ["accountRecord", "groupRecord"] as const)
    for (const width of [390] as const)
      test(`${name} at ${width} px: the head scrolls away with the page`, async () => {
        const page = await show(name, width);
        try {
          const found = await page.evaluate(() => {
            const pane = document.querySelector<HTMLElement>(".k2-pane[data-head-scrolls]")!;
            const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll")!;
            const head = pane.querySelector<HTMLElement>(".k2-ohead")!;
            const before = head.getBoundingClientRect().top - column.getBoundingClientRect().top;
            column.scrollTop = column.scrollHeight;
            const line = getComputedStyle(pane.querySelector(".k2-ohead-line")!);
            return {
              first: Math.round(before),
              scrolls: column.scrollTop > 0,
              gone: head.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
              line: line.visibility,
            };
          });
          expect(found).toEqual({ first: 0, scrolls: true, gone: true, line: "hidden" });
        } finally {
          await page.close();
        }
      }, 30_000);

  // A head with a path and a search (Grids): on the phone the path gives way to the shell's phone bar, the search stays
  // as its symbol at the end of the head.
  test("table at 390 px: the head lets its path go and keeps its search as a symbol", async () => {
    const page = await show("table", 390);
    try {
      const found = await page.evaluate(() => {
        const bar = document.querySelector('.k2-ws-main > [data-slot="head"] > .k2-bar')!;
        const box = bar.getBoundingClientRect();
        const search = bar.querySelector(".k2-input[data-search]")!.getBoundingClientRect();
        const path = bar.querySelector(".k2-path")!;
        return {
          path: path.getClientRects().length,
          search: [Math.round(search.width), Math.round(search.height)],
          atEnd: Math.round(box.right - Number.parseFloat(getComputedStyle(bar).paddingRight) - search.right),
        };
      });
      // Phone fields grow to 44 px high; the folded icon keeps its 36 px place in the head.
      expect(found).toEqual({ path: 0, search: [36, 44], atEnd: 0 });
    } finally {
      await page.close();
    }
  }, 30_000);
});
