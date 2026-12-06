import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import type {} from "../../test/notice-row-island.client";
import type { NoticeRowScene, NoticeRowState } from "../../test/notice-row-island.fixture";
import { bundleV2Entry } from "../../test/v2-bundle";

// A row with a reserve is as high as its own text and controls, and keeps that height through its states, also when its
// actions stack: from what the server sent, through the island's first render, to the running answer and the load. A
// receipt (`reserve` false) takes its content's height at once, and the section below moves up by exactly that.
const css = readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8");
const temp = mkdtempSync(resolve(tmpdir(), "k2b-ui-notice-row-"));
let browser: Browser;
let client: string;
let render: (scene: NoticeRowScene) => string;
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("notice-row-island.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("notice-row-island.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const SENTENCE = "Send the question about invoice 2026-118 from the heating company to Mrs Berger in accounting";
const WORD = "Rechnungskorrekturbestaetigungsversandfreigabeverfahrensanweisungsentwurfsvorlage";
/** What a row keeps that starts by loading: two lines of each text and one line of actions. */
const UNKNOWN = { plain: 156, eyebrow: 174 };

/** The row, the buttons in it and what stands below it. */
const geometry = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => {
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map((value) => Math.round(value * 10) / 10);
    };
    return {
      card: box(document.querySelector("#root .k2b-notice-card")!),
      quiet: box(document.querySelector("#root .k2b-notice-card__description")!),
      buttons: [...document.querySelectorAll("#root .k2b-button")].map(box),
      below: box(document.getElementById("following")!),
      page: document.documentElement.scrollWidth,
    };
  });
};

/** `then` runs in the island's own task, right after it starts. */
const open = async (width: number, theme: "light" | "dark", scene: NoticeRowScene, then = "") => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
      `<body class="k2b-ui" data-theme="${theme}" style="margin:0"><main style="display:grid;gap:12px;padding:16px"><div id="root">${render(scene)}</div><p id="following">After the notice</p></main></body></html>`,
  );
  const sent = await geometry(page);
  await page.evaluate((value) => {
    window.noticeRowScene = value;
  }, scene);
  await page.addScriptTag({ content: `${client};${then}` });
  await waitInPage(
    page,
    "the island did not start",
    () => window.setNoticeRow !== undefined,
    () => errors,
  );
  return { page, errors, sent };
};
/** The empty space between the text and the first control, and between the last one and the row's end. */
const spaces = (look: Awaited<ReturnType<typeof geometry>>) => {
  const first = look.buttons[0]!;
  const last = look.buttons.at(-1)!;
  return [first[1]! - look.quiet[1]! - look.quiet[3]!, look.card[1]! + look.card[3]! - last[1]! - last[3]!].map(Math.round);
};
/** Busy and loading keep the open row's height; the receipt is compact, and open again is as high as before. */
const keeps = async (page: Page, live: Awaited<ReturnType<typeof geometry>>) => {
  for (const state of ["busy", "loading"] as const) {
    await set(page, state);
    const next = await geometry(page);
    expect([state, next.card, next.below]).toEqual([state, live.card, live.below]);
  }
  await set(page, "receipt");
  const receipt = await geometry(page);
  const given = live.card[3]! - receipt.card[3]!;
  expect(given).toBeGreaterThan(40);
  expect(receipt.card.slice(0, 3)).toEqual(live.card.slice(0, 3));
  expect(receipt.below[1]).toBeCloseTo(live.below[1]! - given, 1);
  // Right below its text, nothing held.
  expect(Math.round(receipt.card[1]! + receipt.card[3]! - receipt.quiet[1]! - receipt.quiet[3]!)).toBe(11);
  await set(page, "open");
  const again = await geometry(page);
  expect([again.card, again.below]).toEqual([live.card, live.below]);
};
const set = (page: Page, state: NoticeRowState) => page.evaluate((value) => window.setNoticeRow!(value), state);

for (const [label, text] of [
  ["several words", SENTENCE],
  ["one unbroken word", WORD],
] as const)
  for (const width of [390, 320])
    for (const theme of ["light", "dark"] as const)
      test(`at ${width}px in ${theme}, an action of ${label} keeps the row's height from the server to the receipt`, async () => {
        for (const eyebrow of [false, true]) {
          const { page, errors, sent } = await open(width, theme, { label: text, eyebrow });
          try {
            // The actions stand below each other here, or the test proves nothing: in their order, the main action
            // below, both at full width, 40 px at least and two lines at most.
            const [decline, confirm] = sent.buttons as [number[], number[]];
            expect(decline[1]! + decline[3]!).toBeCloseTo(confirm[1]! - 8, 0);
            expect(confirm[2]).toBe(decline[2]!);
            expect([decline[3], confirm[3]]).toEqual([40, 58]);
            expect(spaces(sent)).toEqual([12, 11]);
            expect(sent.page).toBe(width);
            const live = await geometry(page);
            expect(live).toEqual(sent);
            for (const [x, y, w, h] of live.buttons as [number, number, number, number][]) {
              expect(x + w).toBeLessThanOrEqual(width - 16);
              expect(y + h).toBeLessThanOrEqual(live.card[1]! + live.card[3]! - 10);
            }
            await keeps(page, live);
            expect(errors).toEqual([]);
          } finally {
            await page.close();
          }
        }
      }, 60_000);

/** A font that finished loading: the row's own, unless another family is named. */
const fontArrives = (page: Page, family?: string) =>
  page.evaluate((name) => {
    const own = getComputedStyle(document.querySelector("#root .k2b-notice-card")!).fontFamily.split(",")[0]!.replaceAll(/["']/g, "");
    document.fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [{ family: name ?? own }] }));
  }, family);

// An answer given elsewhere ends the question in place: the row keeps its height, and its own font arriving later does
// not take back what the question needed, as the text it was measured with is gone.
for (const label of ["Enable", "Send the question about invoice 2026-118 to Mrs Berger"])
  test(`a question ended elsewhere keeps its height when the row's own font arrives later (${label.length > 10 ? "stacked" : "short"})`, async () => {
    for (const width of [390, 320]) {
      const { page, errors, sent } = await open(width, "light", { label, eyebrow: true });
      try {
        // The island shows the question before an answer elsewhere ends it (the next test ends it before the first frame).
        const shown = await geometry(page);
        expect([width, shown.card, shown.below]).toEqual([width, sent.card, sent.below]);
        await set(page, "elsewhere");
        const ended = await geometry(page);
        expect([width, ended.card, ended.below]).toEqual([width, sent.card, sent.below]);
        await fontArrives(page);
        const after = await geometry(page);
        expect([width, after.card, after.below]).toEqual([width, sent.card, sent.below]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

// A state the island already has when it starts (data resolved as it mounts) ends the question before the row's first
// frame: the row holds from its first render, so it keeps the height the server sent.
for (const label of ["Enable", "Send the question about invoice 2026-118 to Mrs Berger"])
  test(`a question ended before the row's first frame keeps the height it was sent with (${label.length > 10 ? "stacked" : "short"})`, async () => {
    for (const width of [390, 320]) {
      const { page, errors, sent } = await open(
        width,
        "light",
        { label, eyebrow: true },
        'queueMicrotask(() => window.setNoticeRow?.("elsewhere"));',
      );
      try {
        const ended = await geometry(page);
        expect(await page.locator("#root .k2b-notice-card").textContent()).toContain("Already decided elsewhere.");
        expect([width, ended.card, ended.below]).toEqual([width, sent.card, sent.below]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

test("a font that arrives while the row loads moves nothing, neither its own nor another", async () => {
  for (const start of ["open", "loading"] as const) {
    const { page, errors } = await open(390, "light", { label: "Enable", eyebrow: false, sentence: "Version 1 is ready.", start });
    try {
      const first = await geometry(page);
      await set(page, "loading");
      for (const family of [undefined, "Another Font"]) {
        await fontArrives(page, family);
        const now = await geometry(page);
        expect([start, family, now.card, now.below]).toEqual([start, family, first.card, first.below]);
      }
      // What it kept for unknown content stays when the content is there.
      await set(page, "open");
      await fontArrives(page);
      const open = await geometry(page);
      expect([start, open.card, open.below]).toEqual([start, first.card, first.below]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a font that arrives late takes back what the row held for its wider fallback", async () => {
  const { page, errors, sent } = await open(320, "light", { label: "Send the question to Mrs Berger", eyebrow: false });
  try {
    const held = await geometry(page);
    expect(held.card).toEqual(sent.card);
    expect(spaces(held)).toEqual([12, 11]);
    // The arriving font is narrower: the labels now fit their halves. The browser says so with `loadingdone`.
    await page.addStyleTag({ content: "#root .k2b-button { font-size: 3px !important; }" });
    expect((await geometry(page)).card[3]).toBe(held.card[3]!);
    // A font another part of the page loads says nothing about this row.
    await fontArrives(page, "Another Font");
    expect((await geometry(page)).card[3]).toBe(held.card[3]!);
    await fontArrives(page);
    const arrived = await geometry(page);
    expect(arrived.card[3]).toBeLessThan(held.card[3]!);
    expect(spaces(arrived)).toEqual([12, 11]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

for (const width of [390, 320])
  for (const [label, sentence] of [
    ["one line", "Version 1 is ready."],
    ["two lines", "Jana Probe from the accounting team has approved version 1 for you."],
  ] as const)
    test(`at ${width}px a row with a sentence of ${label} is as high as its content, in every state`, async () => {
      for (const eyebrow of [false, true]) {
        const { page, errors, sent } = await open(width, "light", { label: "Enable", eyebrow, sentence });
        try {
          // No empty band between the text and the controls: 12 px, and 11 px to the row's end.
          expect(spaces(sent)).toEqual([12, 11]);
          const live = await geometry(page);
          expect(live).toEqual(sent);
          await keeps(page, live);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }, 60_000);

test("a row that starts by loading keeps room for its unknown content and moves nothing when it arrives", async () => {
  for (const eyebrow of [false, true]) {
    const { page, errors, sent } = await open(390, "light", {
      label: "Enable",
      eyebrow,
      sentence: "Version 1 is ready.",
      start: "loading",
    });
    try {
      expect(sent.card[3]).toBe(eyebrow ? UNKNOWN.eyebrow : UNKNOWN.plain);
      expect(await geometry(page)).toEqual(sent);
      for (const state of ["open", "busy"] as const) {
        await set(page, state);
        const next = await geometry(page);
        expect([state, next.card, next.below]).toEqual([state, sent.card, sent.below]);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a row that changes by itself keeps room for two lines of each text, so no change moves anything", async () => {
  for (const eyebrow of [false, true]) {
    const { page, errors, sent } = await open(390, "light", { label: "Enable", eyebrow, sentence: "Version 1 is ready.", lines: true });
    try {
      expect(sent.card[3]).toBe(eyebrow ? UNKNOWN.eyebrow : UNKNOWN.plain);
      for (const state of ["busy", "loading", "open"] as const) {
        await set(page, state);
        const next = await geometry(page);
        expect([state, next.card, next.below]).toEqual([state, sent.card, sent.below]);
      }
      await set(page, "receipt");
      expect((await geometry(page)).card[3]).toBeLessThan(sent.card[3]!);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a one-line action keeps its row's height, and a new width measures the row anew", async () => {
  const { page, errors, sent } = await open(390, "light", { label: "Send", eyebrow: false });
  try {
    expect(spaces(sent)).toEqual([12, 11]);
    // Side by side in equal halves, 8 px apart, 40 px high.
    const [decline, confirm] = sent.buttons as [number[], number[]];
    expect([decline[1], decline[2], decline[3], confirm[3]]).toEqual([confirm[1], confirm[2], 40, 40]);
    expect(confirm[0]! - decline[0]! - decline[2]!).toBeCloseTo(8, 0);
    expect(await geometry(page)).toEqual(sent);
    await set(page, "busy");
    expect((await geometry(page)).card).toEqual(sent.card);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
  const wrapped = await open(320, "light", { label: "Send the question to Mrs Berger", eyebrow: false });
  try {
    const narrow = await geometry(wrapped.page);
    // Wider, the label fits its half: the row takes back the room it held for the stacked actions.
    await wrapped.page.setViewportSize({ width: 520, height: 900 });
    await wrapped.page.waitForFunction(
      (height) => document.querySelector("#root .k2b-notice-card")!.getBoundingClientRect().height < height,
      narrow.card[3]!,
    );
    const wide = await geometry(wrapped.page);
    await set(wrapped.page, "busy");
    expect((await geometry(wrapped.page)).card).toEqual(wide.card);
    expect(wrapped.errors).toEqual([]);
  } finally {
    await wrapped.page.close();
  }
}, 60_000);
