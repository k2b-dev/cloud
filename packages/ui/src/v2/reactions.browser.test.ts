import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page, Route } from "playwright";
import { launchHookMs, settled } from "../../test/browser";
import { reactionsBrowser } from "../../test/v2-reactions-browser";
import { measureV2Layout } from "./testing";

let harness: Awaited<ReturnType<typeof reactionsBrowser>>;
beforeAll(async () => {
  harness = await reactionsBrowser();
}, launchHookMs);
afterAll(async () => {
  await harness?.close();
});
const withPage = (width: number, run: (page: Page) => Promise<void>) => harness.withPage(width, run);

const log = (page: Page) => page.evaluate(() => window.__k2ReactionLog);
const group = (page: Page) => page.getByRole("group", { name: "Reaktionen", exact: true });

for (const width of [1440, 1024, 390])
  test(`${width} px: a press toggles the reader's own reaction in place, and + adds one from its panel`, async () => {
    await withPage(width, async (page) => {
      const chips = () => group(page).locator(".k2-chip");
      const read = () => chips().evaluateAll((all) => all.map((chip) => `${chip.textContent} ${chip.getAttribute("aria-pressed")}`));
      expect(await read()).toEqual(["👍3 true", "🎉1 false", "👀12 false"]);
      // the chips and the "+" are controls of one height (28 px, 36 px on touch), on one line here
      const boxes = await group(page)
        .locator(":scope > :is(.k2-chip, .k2-btn)")
        .evaluateAll((all) =>
          all.map((part) => [Math.round(part.getBoundingClientRect().height), Math.round(part.getBoundingClientRect().top)]),
        );
      expect(new Set(boxes.map(([height]) => height))).toEqual(new Set([width < 1024 ? 36 : 28]));
      expect(new Set(boxes.map(([, top]) => top)).size).toBe(1);
      const spacing = await chips().evaluateAll((all) =>
        all.map((chip) => {
          const emoji = chip.querySelector(".k2-reaction-emoji")!.getBoundingClientRect();
          const count = chip.querySelector(".k2-reaction-count")!;
          return { gap: count.getBoundingClientRect().left - emoji.right, figures: getComputedStyle(count).fontVariantNumeric };
        }),
      );
      // proportional figures ("12", not "1 2"); the count's room keeps the chip's width (below, 3 to 2)
      expect(spacing).toEqual(Array.from({ length: 3 }, () => ({ gap: 4, figures: "normal" })));
      // the first chip stands on the text edge of its column, as the comment above it
      const edges = await page.evaluate(() => {
        const words = document.querySelector<HTMLElement>(".k2-sec > .k2-text")!;
        const text = words.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(words).paddingLeft);
        const first = document.querySelector(".k2-reactions > .k2-chip")!.getBoundingClientRect().left;
        return Math.round(first - text);
      });
      expect(edges).toBe(0);
      expect((await measureV2Layout(page)).problems).toEqual([]);

      // the reader takes back their 👍 by keyboard: the chip stays, and so does the focus; 3 to 2 keeps every chip's
      // width and place, as the count keeps the room of its one figure
      const thumbs = chips().first();
      const places = () =>
        chips().evaluateAll((all) => all.map((chip) => [chip.getBoundingClientRect().left, chip.getBoundingClientRect().width]));
      const before = await places();
      await thumbs.focus();
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await read()).toEqual(["👍2 false", "🎉1 false", "👀12 false"]);
      expect(await places()).toEqual(before);
      expect(await thumbs.evaluate((chip) => chip === document.activeElement)).toBe(true);

      // + searches the shared dataset; a pick adds the emoji and closes the panel
      await group(page).getByRole("button", { name: "Reaktion hinzufügen" }).click();
      await page.getByRole("searchbox", { name: "Emoji suchen" }).fill("folded_hands");
      await page.getByRole("gridcell").first().click();
      await settled(page);
      expect(await read()).toEqual(["👍2 false", "🎉1 false", "👀12 false", "🙏1 true"]);
      expect(await page.getByRole("grid").count()).toBe(0);
      expect(await log(page)).toEqual(["toggle:👍", "pick:🙏"]);
    });
  }, 20_000);

test("an app's own picker opens at the +, and reactions without onToggle are no controls", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Weitere Reaktion" }).click();
    expect(await log(page)).toEqual(["open:Weitere Reaktion"]);
    const read = page.getByRole("group", { name: "Reaktionen zum Lesen" });
    expect(await read.getByRole("button").count()).toBe(0);
    expect(await read.locator(".k2-chip").textContent()).toBe("❤️5");
  });
});

const add = (page: Page) => group(page).getByRole("button", { name: "Reaktion hinzufügen" });
const search = (page: Page) => page.getByRole("searchbox", { name: "Emoji suchen" });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);

for (const width of [1440, 390]) {
  test(`${width} px: keyboard grid, typing, filtering, Enter and Escape with focus return`, async () => {
    await withPage(width, async (page) => {
      await add(page).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("gridcell").first().waitFor();
      expect(await search(page).evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await page.locator(".k2-pop").getAttribute("data-presentation")).toBe(width < 1024 ? "sheet" : "popover");
      const emoji = await page.getByRole("gridcell").evaluateAll((cells) => cells.slice(0, 10).map((cell) => cell.textContent));
      await page.keyboard.press("ArrowDown");
      expect(await focused(page)).toBe(emoji[0]);
      await page.keyboard.press("ArrowRight");
      expect(await focused(page)).toBe(emoji[1]);
      await page.keyboard.press("ArrowDown");
      expect(await focused(page)).toBe(emoji[9]);
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowLeft");
      expect(await focused(page)).toBe(emoji[0]);
      await page.keyboard.type("tada");
      expect(await search(page).inputValue()).toBe("tada");
      expect(await page.getByRole("gridcell").first().textContent()).toBe("🎉");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.getByRole("grid").waitFor({ state: "hidden" });
      expect(await log(page)).toEqual(["pick:🎉", "toggle:🎉"]);
      expect(await add(page).evaluate((element) => element === document.activeElement)).toBe(true);
      await add(page).click();
      await search(page).fill("unfindable_emoji_xyz");
      await page.getByRole("status").filter({ hasText: "Keine Emoji gefunden." }).waitFor();
      await search(page).fill("Daumen hoch");
      expect(await page.getByRole("gridcell").first().textContent()).toBe("👍");
      await page.keyboard.press("Enter");
      await search(page).waitFor({ state: "hidden" });
      expect(await group(page).locator(".k2-chip").first().textContent()).toBe("👍3");
      await add(page).click();
      await search(page).fill("herz");
      // Escape closes even a non-empty search and returns to the exact trigger.
      await page.keyboard.press("Escape");
      await search(page).waitFor({ state: "hidden" });
      expect(await add(page).evaluate((element) => element === document.activeElement)).toBe(true);
    });
  }, 30_000);

  test(`${width} px: server chips, counts and + keep their elements and geometry through hydration`, async () => {
    const snapshot = (page: Page) =>
      group(page)
        .locator(":scope > :is(.k2-chip, .k2-btn)")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { text: element.textContent, name: element.getAttribute("aria-label"), x, y, width, height };
          }),
        );
    let before: Awaited<ReturnType<typeof snapshot>> = [];
    await harness.withPage(
      width,
      async (page) => {
        expect(await snapshot(page)).toEqual(before);
        expect(await group(page).locator(".k2-chip").allTextContents()).toEqual(["👍3", "🎉1", "👀12"]);
        expect(await page.evaluate(() => document.querySelectorAll("[data-sent-chip]").length)).toBe(3);
        expect(await page.getByRole("grid").count()).toBe(0);
      },
      {
        fonts: true,
        beforeHydrate: async (page) => {
          before = await snapshot(page);
          await group(page)
            .locator(".k2-chip")
            .evaluateAll((elements) => elements.forEach((element) => element.setAttribute("data-sent-chip", "")));
          expect(await add(page).count()).toBe(1);
        },
      },
    );
  });
}

test("the emoji data is a lazy chunk, requested only on first open, with a loading state", async () => {
  let requests = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const route = async (request: Route) => {
    requests += 1;
    await held;
    await request.continue();
  };
  try {
    await harness.withPage(
      1440,
      async (page) => {
        expect(harness.initialInputs.some((input) => input.endsWith("emoji-data.ts"))).toBe(false);
        expect(harness.lazyInputs.some((input) => input.endsWith("emoji-data.ts"))).toBe(true);
        expect(requests).toBe(0);
        await add(page).click();
        await page.getByRole("status").filter({ hasText: "Emoji werden geladen…" }).waitFor();
        await search(page).press("Enter");
        expect(await log(page)).toEqual([]);
        release();
        await page.getByRole("gridcell").first().waitFor();
        expect(requests).toBe(1);
        await page.keyboard.press("Escape");
        await search(page).waitFor({ state: "hidden" });
        await add(page).click();
        await page.getByRole("gridcell").first().waitFor();
        expect(requests).toBe(1);
      },
      { chunk: route },
    );
  } finally {
    release();
  }
});

test("a failed data load offers retry, and a late load after Escape neither reopens nor steals focus", async () => {
  let requests = 0;
  await harness.withPage(
    1440,
    async (page) => {
      await add(page).click();
      await page.getByRole("alert").filter({ hasText: "Emoji konnten nicht geladen werden." }).waitFor();
      await search(page).fill("tada");
      await page.getByRole("button", { name: "Erneut versuchen" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("gridcell").first().waitFor();
      expect(requests).toBe(2);
      expect(await page.getByRole("gridcell").first().textContent()).toBe("🎉");
      expect(await search(page).inputValue()).toBe("tada");
      expect(await search(page).evaluate((element) => element === document.activeElement)).toBe(true);
    },
    {
      chunk: async (route) => {
        requests += 1;
        if (requests === 1) await route.fulfill({ status: 503, body: "unavailable" });
        else await route.continue();
      },
    },
  );

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await harness.withPage(
      390,
      async (page) => {
        await add(page).click();
        await page.getByRole("status").filter({ hasText: "Emoji werden geladen…" }).waitFor();
        await search(page).focus();
        await page.keyboard.press("Escape");
        await search(page).waitFor({ state: "hidden" });
        const loaded = page.waitForResponse((response) => response.url().endsWith(harness.dataChunk));
        release();
        await loaded;
        await settled(page);
        expect(await search(page).count()).toBe(0);
        expect(await add(page).evaluate((element) => element === document.activeElement)).toBe(true);
      },
      {
        chunk: async (route) => {
          await held;
          await route.continue();
        },
      },
    );
  } finally {
    release();
  }
});

test("a supplied quick choice still calls onPick and closes its panel", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Schnell reagieren" }).click();
    await page.getByRole("button", { name: "🙏", exact: true }).click();
    expect(await log(page)).toEqual(["quick:🙏"]);
    expect(await page.getByRole("button", { name: "🙏", exact: true }).count()).toBe(0);
  });
});

test("a wide touch screen keeps the eight emoji columns at least 44 px wide", async () => {
  await harness.withPage(
    1440,
    async (page) => {
      await add(page).click();
      await page.getByRole("gridcell").first().waitFor();
      await settled(page);
      const box = await page.getByRole("gridcell").first().boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBe(44);
      expect(await page.locator(".k2-pop").getAttribute("data-presentation")).toBe("popover");
    },
    { touch: true },
  );
});

for (const width of [390, 1440])
  test(`${width} px touch: 36 px reactions have 44 px hit areas that meet without overlapping`, async () => {
    await harness.withPage(
      width,
      async (page) => {
        const targets = await group(page).evaluate((element) => {
          const controls = [...element.querySelectorAll<HTMLElement>(":scope > :is(.k2-chip, .k2-btn)")];
          const ownerAt = (x: number, y: number) => {
            const found = document.elementFromPoint(x, y)?.closest<HTMLElement>(".k2-chip, .k2-btn");
            return found ? controls.indexOf(found) : -1;
          };
          return controls.map((control, index) => {
            const box = control.getBoundingClientRect();
            const hit = getComputedStyle(control, "::after");
            const next = controls[index + 1]?.getBoundingClientRect();
            const middle = next ? (box.right + next.left) / 2 : undefined;
            const y = box.top + box.height / 2;
            return {
              height: box.height,
              hitHeight: Number.parseFloat(hit.height),
              widthAdded: Number.parseFloat(hit.width) - box.width,
              above: ownerAt(box.left + box.width / 2, box.top - 4),
              expected: index,
              boundary:
                middle === undefined
                  ? undefined
                  : {
                      gap: next!.left - box.right,
                      before: ownerAt(middle - 1, y),
                      after: ownerAt(middle + 1, y),
                      middle: ownerAt(middle, y),
                      owners: controls.filter((candidate) => document.elementsFromPoint(middle, y).includes(candidate)).length,
                    },
            };
          });
        });
        expect(targets).toHaveLength(4);
        for (const target of targets) {
          expect(target.height).toBe(36);
          expect(target.hitHeight).toBe(44);
          expect(target.widthAdded).toBeCloseTo(8, 2);
          expect(target.above).toBe(target.expected);
          if (target.boundary) {
            expect(target.boundary.gap).toBe(8);
            expect(target.boundary.before).toBe(target.expected);
            expect(target.boundary.after).toBe(target.expected + 1);
            expect([target.expected, target.expected + 1]).toContain(target.boundary.middle);
            expect(target.boundary.owners).toBe(1);
          }
        }
      },
      { touch: true, fonts: true },
    );
  });

for (const width of [1440, 390]) {
  test(`${width} px: the picker module waits for first open, keeps its geometry while loading and is cached`, async () => {
    let requests = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await harness.withPage(
        width,
        async (page) => {
          expect(harness.initialInputs.filter((input) => /\/(?:emoji-picker|emoji-index)\.tsx?$/.test(input))).toEqual([]);
          expect(requests).toBe(0);
          await add(page).click();
          await page.getByRole("status").filter({ hasText: "Emoji werden geladen…" }).waitFor();
          expect(await search(page).count()).toBe(0);
          await settled(page);
          const before = await page.locator(".k2-pop").boundingBox();
          release();
          await page.getByRole("gridcell").first().waitFor();
          await settled(page);
          expect(await page.locator(".k2-pop").boundingBox()).toEqual(before);
          expect(await search(page).evaluate((element) => element === document.activeElement)).toBe(true);
          await page.keyboard.press("Escape");
          await search(page).waitFor({ state: "hidden" });
          expect(await add(page).evaluate((element) => element === document.activeElement)).toBe(true);
          await add(page).click();
          await page.getByRole("gridcell").first().waitFor();
          expect(requests).toBe(1);
        },
        {
          pickerChunk: async (route) => {
            requests += 1;
            await held;
            await route.continue();
          },
        },
      );
    } finally {
      release();
    }
  }, 20_000);

  test(`${width} px: a failed picker module offers retry and then focuses the search`, async () => {
    let requests = 0;
    await harness.withPage(
      width,
      async (page) => {
        await add(page).click();
        await page.getByRole("alert").filter({ hasText: "Emoji konnten nicht geladen werden." }).waitFor();
        await page.getByRole("button", { name: "Erneut versuchen" }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("gridcell").first().waitFor();
        expect(requests).toBe(2);
        expect(await search(page).evaluate((element) => element === document.activeElement)).toBe(true);
        await search(page).fill("tada");
        await page.keyboard.press("Enter");
        await search(page).waitFor({ state: "hidden" });
        expect(await log(page)).toEqual(["pick:🎉", "toggle:🎉"]);
      },
      {
        pickerChunk: async (route) => {
          requests += 1;
          if (requests === 1) await route.abort();
          else await route.continue();
        },
      },
    );
  }, 20_000);
}

test("a picker module arriving after Escape stays closed and leaves focus on +", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await harness.withPage(
      390,
      async (page) => {
        await add(page).click();
        await page.getByRole("status").filter({ hasText: "Emoji werden geladen…" }).waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".k2-pop").waitFor({ state: "hidden" });
        const loaded = page.waitForResponse((response) => response.url().endsWith(harness.pickerChunk));
        release();
        await loaded;
        await settled(page);
        expect(await search(page).count()).toBe(0);
        expect(await add(page).evaluate((element) => element === document.activeElement)).toBe(true);
      },
      {
        pickerChunk: async (route) => {
          await held;
          await route.continue();
        },
      },
    );
  } finally {
    release();
  }
});

/** Decode the actual screenshot in the browser: only saturated glyph pixels count, never the neutral cell surface. */
const colouredPixels = async (page: Page, png: Buffer) =>
  page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let coloured = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      const red = pixels[at]!;
      const green = pixels[at + 1]!;
      const blue = pixels[at + 2]!;
      if (pixels[at + 3]! > 200 && Math.max(red, green, blue) > 100 && Math.max(red, green, blue) - Math.min(red, green, blue) > 50)
        coloured += 1;
    }
    return coloured;
  }, png.toString("base64"));

for (const width of [1440, 390])
  test(`${width} px: every cell uses emoji presentation, and text-default emoji paint in colour without changing the pick`, async () => {
    await harness.withPage(
      width,
      async (page) => {
        await add(page).click();
        await page.getByRole("gridcell").first().waitFor();
        const styles = await page.getByRole("gridcell").evaluateAll((cells) => ({
          supported: CSS.supports("font-variant-emoji", "emoji"),
          variants: [...new Set(cells.map((cell) => getComputedStyle(cell).getPropertyValue("font-variant-emoji")))],
          fonts: [...new Set(cells.map((cell) => getComputedStyle(cell).fontFamily))],
        }));
        if (styles.supported) expect(styles.variants).toEqual(["emoji"]);
        expect(styles.fonts).toHaveLength(1);
        for (const font of ["Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"]) expect(styles.fonts[0]).toContain(font);
        expect(
          await group(page)
            .locator(".k2-reaction-emoji")
            .first()
            .evaluate((element) => getComputedStyle(element).fontFamily),
        ).toBe(styles.fonts[0]!);
        // All of the first rows paint in colour, including faces that the body font drew as monochrome outlines.
        const firstRows = page.getByRole("row").first();
        for (const cell of await firstRows.getByRole("gridcell").all())
          expect(await colouredPixels(page, await cell.screenshot())).toBeGreaterThan(20);
        // The shared data generator already qualifies text-default code points with VS16. Keep that identity on pick.
        for (const [query, emoji] of [
          ["relaxed", "☺️"],
          ["heart", "❤️"],
          ["v", "✌️"],
        ]) {
          await search(page).fill(query!);
          const cell = page.getByRole("gridcell").filter({ hasText: new RegExp(`^${emoji}$`) });
          await cell.waitFor();
          expect(await cell.textContent()).toContain("\uFE0F");
          expect(await colouredPixels(page, await cell.screenshot())).toBeGreaterThan(20);
          await cell.click();
          await search(page).waitFor({ state: "hidden" });
          expect(await log(page)).toContain(`pick:${emoji}`);
          await add(page).click();
          await page.getByRole("gridcell").first().waitFor();
        }
      },
      { fonts: true },
    );
  }, 30_000);
