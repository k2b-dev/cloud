import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-touch.client";

// On a touch screen every button of a `Notice` takes taps in an area 44 px high around it, without growing; two
// areas never overlap, and they never cover a link in the words. With a mouse nothing changes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-touch.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  touch: boolean,
  run: (page: Page) => Promise<void>,
  which: "page" | "dialog" | "content" | "all" = "page",
) => {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: touch && width < 1024, hasTouch: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((value) => Object.assign(window, { __k2NoticeTouch: value }), which);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Each button of the messages: its box, and the run of rows through its middle that press it. */
const areas = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-notice .k2-btn")].map((button) => {
      button.scrollIntoView({ block: "center" });
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const takes = (y: number) => document.elementFromPoint(x, y)?.closest(".k2-btn") === button;
      const middle = box.top + box.height / 2;
      let top = middle;
      let bottom = middle;
      while (takes(top - 0.5)) top -= 0.5;
      while (takes(bottom + 0.5)) bottom += 0.5;
      const band = button.closest(".k2-notice")!.getBoundingClientRect();
      return {
        inside: top >= band.top - 0.5 && bottom <= band.bottom + 0.5,
        name: button.textContent?.trim() ?? "",
        height: Math.round(box.height),
        area: Math.round(bottom - top + 0.5),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    }),
  );

/**
 * Taps 3 px inside each edge of a button's 44 px area and returns what was taken. The exact edges are measured by hit
 * testing above: an engine may move a finger's tap that lands within a pixel of a neighbour onto that neighbour.
 */
const tapAround = async (page: Page, name: string, side = 0.5) => {
  const button = page.locator(".k2-notice .k2-btn", { hasText: name });
  await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const box = (await button.boundingBox())!;
  const middle = box.y + box.height / 2;
  const reach = Math.max(box.height, 44) / 2 - 3;
  const before = await page.evaluate(() => window.__k2Taken.length);
  for (const y of [middle - reach, middle + reach]) await page.touchscreen.tap(box.x + box.width * side, y);
  return page.evaluate((from) => window.__k2Taken.slice(from), before);
};

const names = [
  "Save smaller",
  "Reload",
  "Keep mine",
  "Retry save",
  "Edit here",
  "Copy text",
  "Discard",
  "Three demo entries wait. Open the list",
  "Dismiss",
  "Show",
  "Close note",
];

for (const width of [320, 390, 1440])
  test(`${browserName}, ${width} px touch: every button takes taps 44 px high inside its message and keeps its own height`, async () => {
    await withPage(width, true, async (page) => {
      const found = await areas(page);
      expect(found.map((one) => one.name)).toEqual(names);
      for (const one of found) expect({ ...one, enough: one.area >= 44 }).toEqual({ ...one, enough: true, inside: true, sideways: 0 });
      // the buttons keep their own height
      expect(found.filter((one) => ["Save smaller", "Retry save"].includes(one.name)).map((one) => one.height < 44)).toEqual([true, true]);
    });
  });

for (const width of [320, 390, 1440])
  test(`${browserName}, ${width} px touch: a finger 19 px above or below a button's middle takes that button`, async () => {
    await withPage(width, true, async (page) => {
      for (const name of names) expect({ name, taken: await tapAround(page, name) }).toEqual({ name, taken: [name, name] });
    });
  });

for (const width of [320, 390, 1440])
  test(`${browserName}, ${width} px touch: near the side of a button that has a neighbour, the finger still takes it`, async () => {
    await withPage(width, true, async (page) => {
      for (const name of ["Reload", "Keep mine", "Retry save", "Edit here", "Copy text", "Discard"])
        for (const side of [0.1, 0.9])
          expect({ name, side, taken: await tapAround(page, name, side) }).toEqual({ name, side, taken: [name, name] });
    });
  });

for (const width of [320, 390, 1440])
  test(`${browserName}, ${width} px touch: between buttons side by side and below each other a tap never reaches the wrong one`, async () => {
    await withPage(width, true, async (page) => {
      const taps = await page.evaluate(() => {
        const wrong: string[] = [];
        for (const host of document.querySelectorAll('[data-case="two"], [data-case="deeds"]')) {
          host.scrollIntoView({ block: "center" });
          const buttons = [...host.querySelectorAll<HTMLElement>(".k2-btn")];
          const boxes = buttons.map((button) => button.getBoundingClientRect());
          const all = host.getBoundingClientRect();
          // every point of the message presses nothing or the button nearest to it
          for (let y = all.top; y < all.bottom; y += 1)
            for (let x = all.left; x < all.right; x += 3) {
              const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(".k2-btn");
              if (!hit) continue;
              const far = boxes.map((box) =>
                Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom)),
              );
              const own = far[buttons.indexOf(hit)]!;
              if (own > Math.min(...far) + 1) wrong.push(`${hit.textContent} at ${x},${y}`);
            }
          // two areas never overlap: each area is 44 px high around its button's middle
          const area = boxes.map((box) => ({
            left: box.left,
            right: box.right,
            top: box.top + box.height / 2 - Math.max(box.height, 44) / 2,
            bottom: box.top + box.height / 2 + Math.max(box.height, 44) / 2,
          }));
          area.forEach((one, index) =>
            area.slice(index + 1).forEach((other) => {
              if (one.left < other.right && other.left < one.right && one.top < other.bottom - 0.5 && other.top < one.bottom - 0.5)
                wrong.push(`${buttons[index]!.textContent} overlaps a neighbour`);
            }),
          );
        }
        return wrong;
      });
      expect(taps).toEqual([]);
    });
  });

for (const width of [320, 390])
  test(`${browserName}, ${width} px touch: a tap in the gap between two lines of deeds goes to the nearer one`, async () => {
    await withPage(width, true, async (page) => {
      const host = page.locator('[data-case="deeds"]');
      await host.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const upper = (await host.getByRole("button", { name: "Retry save" }).boundingBox())!;
      const lower = (await host.getByRole("button", { name: "Copy text" }).boundingBox())!;
      const half = (upper.y + upper.height + lower.y) / 2;
      const x = upper.x + lower.width / 2;
      await page.touchscreen.tap(x, half - 3);
      await page.touchscreen.tap(x, half + 3);
      // at the edge of the message, left of the deeds, nothing is taken
      await page.touchscreen.tap(2, upper.y + upper.height / 2);
      expect(await page.evaluate(() => window.__k2Taken)).toEqual(["Retry save", "Copy text"]);
    });
  });

for (const width of [320, 390, 1440])
  test(`${browserName}, ${width} px touch: the areas cover no link in the words`, async () => {
    await withPage(width, true, async (page) => {
      const taken = await page.evaluate(() => {
        const link = document.querySelector<HTMLElement>('[data-case="link"] a')!;
        link.scrollIntoView({ block: "center" });
        const wrong: string[] = [];
        for (const box of link.getClientRects())
          for (let x = box.left + 0.5; x < box.right; x += 2)
            for (let y = box.top + 0.5; y < box.bottom; y += 2) if (document.elementFromPoint(x, y) !== link) wrong.push(`${x},${y}`);
        return wrong;
      });
      expect(taken).toEqual([]);
    });
  });

const content = [
  "Get demo messages here",
  "Not now",
  "Turn the demo on",
  "Dismiss",
  "Pick a demo day",
  "Later",
  "Choose",
  "Open the demo copy",
  "Try now",
  "Drop",
  "Retry live",
];

for (const width of [320, 390, 820, 1440])
  test(`${browserName}, ${width} px touch: a button among the words and the deeds by it each keep 44 px`, async () => {
    await withPage(
      width,
      true,
      async (page) => {
        const found = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".k2-notice .k2-btn")].map((button) => {
            button.scrollIntoView({ block: "center" });
            const box = button.getBoundingClientRect();
            const band = button.closest(".k2-notice")!.getBoundingClientRect();
            const middle = box.top + box.height / 2;
            // near both sides, where a button above or below may stand, and in the middle
            const runs = [box.left + 4, box.left + box.width / 2, box.right - 4].map((x) => {
              const takes = (y: number) => document.elementFromPoint(x, y)?.closest(".k2-btn") === button;
              let top = middle;
              let bottom = middle;
              while (takes(top - 0.5)) top -= 0.5;
              while (takes(bottom + 0.5)) bottom += 0.5;
              return { area: bottom - top + 0.5, inside: top >= band.top - 0.5 && bottom <= band.bottom + 0.5 };
            });
            return {
              name: button.textContent?.trim() ?? "",
              // where two areas meet, the half pixel on the line itself goes to the lower button
              enough: runs.every((run) => run.area >= 43.5),
              inside: runs.every((run) => run.inside),
            };
          }),
        );
        expect(found).toEqual(content.map((name) => ({ name, enough: true, inside: true })));
        for (const name of content) expect({ name, taken: await tapAround(page, name, 0.2) }).toEqual({ name, taken: [name, name] });
      },
      "content",
    );
  });

/**
 * Every combination of a message's parts, measured in one go: where each part stands in its message, and for a finger the
 * area around each button (its `::after`), whether two of them overlap and whether a press in it reaches that button.
 */
const combinations = async (width: number, touch: boolean) => {
  let found = { sideways: 0, messages: [] as { combo: string; height: number; parts: number[][]; wrong: string[] }[] };
  await withPage(
    width,
    touch,
    async (page) => {
      found = await page.evaluate((pressed) => {
        const messages = [...document.querySelectorAll<HTMLElement>("[data-combo]")].map((host) => {
          const notice = host.querySelector<HTMLElement>(".k2-notice")!;
          notice.scrollIntoView({ block: "center" });
          const band = notice.getBoundingClientRect();
          const wrong: string[] = [];
          const parts = [...notice.querySelectorAll<HTMLElement>(":scope > *, .k2-btn")].map((part) => {
            const box = part.getBoundingClientRect();
            return [box.left - band.left, box.top - band.top];
          });
          const areas = [...notice.querySelectorAll<HTMLElement>(".k2-btn")].map((button) => {
            const box = button.getBoundingClientRect();
            const name = (button.textContent?.trim() ?? "").slice(0, 12);
            const area = { button, name, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
            if (!pressed) return area;
            const own = getComputedStyle(button);
            const after = getComputedStyle(button, "::after");
            const edge = (side: string) =>
              Number.parseFloat(own.getPropertyValue(`border-${side}-width`)) + Number.parseFloat(after.getPropertyValue(side));
            area.left += edge("left");
            area.right -= edge("right");
            area.top += edge("top");
            area.bottom -= edge("bottom");
            return area;
          });
          if (pressed)
            areas.forEach(({ button, name, left, right, top, bottom }, index) => {
              if (!(bottom - top >= 43.5)) wrong.push(`${name}: ${bottom - top} px high`);
              if (top < band.top - 0.5 || bottom > band.bottom + 0.5)
                wrong.push(`${name}: leaves its message by ${Math.max(band.top - top, bottom - band.bottom)} px`);
              for (const other of areas.slice(index + 1))
                if (left < other.right - 0.5 && other.left < right - 0.5 && top < other.bottom - 0.5 && other.top < bottom - 0.5)
                  wrong.push(`${name} overlaps ${other.name}`);
              for (const y of [top + 1.5, (top + bottom) / 2, bottom - 1.5])
                if (document.elementFromPoint((left + right) / 2, y)?.closest(".k2-btn") !== button)
                  wrong.push(`${name}: a press ${Math.round(y - top)} px down its area misses it`);
            });
          return { combo: host.dataset.combo!, height: band.height, parts, wrong };
        });
        const sideways = Math.max(
          0,
          ...[...document.querySelectorAll<HTMLElement>("*")]
            .filter((element) => ["auto", "scroll"].includes(getComputedStyle(element).overflowX))
            .map((element) => element.scrollWidth - element.clientWidth),
        );
        return { sideways, messages };
      }, touch);
    },
    "all",
  );
  return found;
};

for (const width of [320, 390, 1024, 1440])
  test(`${browserName}, ${width} px: in every combination a finger gets its room and no part leaves its place`, async () => {
    const mouse = await combinations(width, false);
    const touch = await combinations(width, true);
    expect(touch.messages.length).toBe(80);
    expect(touch.sideways).toBe(0);
    const wrong = touch.messages.flatMap((message, index) => {
      const before = mouse.messages[index]!;
      // the room given on purpose: a message only grows, and what stands below that room moves down by no more. At most
      // 4 px above and 12 px below a sentence, 8 px between two lines of deeds, and one more line of 20 px where a long
      // sentence wraps before the deeds at the end.
      const room = message.height - before.height;
      const moved = message.parts.flatMap(([left, top], part) => {
        const [x, y] = before.parts[part]!;
        const dx = left! - x!;
        const dy = top! - y!;
        return Math.abs(dx) > 0.5 || dy < -0.5 || dy > room + 0.5 ? [`part ${part} moves by ${dx}, ${dy} (room ${room})`] : [];
      });
      if (room < -0.5 || room > 44.5) moved.push(`grows by ${room}`);
      return [...message.wrong, ...moved].map((what) => `${message.combo}: ${what}`);
    });
    expect(wrong).toEqual([]);
  }, 15_000);

test(`${browserName}, 390 px touch: in a dialog that scrolls the message takes a finger and nothing scrolls sideways`, async () => {
  await withPage(
    390,
    true,
    async (page) => {
      const button = page.getByRole("button", { name: "Try again" });
      await button.scrollIntoViewIfNeeded();
      expect(await tapAround(page, "Try again")).toEqual(["Try again", "Try again"]);
      await page.getByRole("link", { name: "Read why" }).tap();
      expect(await page.evaluate(() => window.__k2Taken.at(-1))).toBe("Read why");
      await settled(page);
      const sideways = await page.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>("*")].filter((element) => {
            const overflow = getComputedStyle(element).overflowX;
            return (overflow === "auto" || overflow === "scroll") && element.scrollWidth > element.clientWidth;
          }).length,
      );
      expect(sideways).toBe(0);
    },
    "dialog",
  );
});

test(`${browserName}, 1440 px mouse: a button takes a press on itself alone`, async () => {
  await withPage(1440, false, async (page) => {
    for (const one of await areas(page))
      expect({ name: one.name, area: one.area <= one.height + 1 }).toEqual({ name: one.name, area: true });
  });
});
