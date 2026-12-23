import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import type {} from "../../test/chat-chapters.browser-harness";

const ui = resolve(import.meta.dir, "../..");
const assets = "http://k2b-ui.test/";
const packaged = (file: string) =>
  readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${assets}`);
const css = [packaged("styles.css"), packaged("onest.css"), packaged("tabler.css")];
/** Where the pictures of a run go, for a person to look at; nothing by default. */
const shots = process.env.CHAPTER_SHOTS;

setDefaultTimeout(30_000);

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  const build = await Bun.build({
    entrypoints: [resolve(ui, "test/chat-chapters.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "chat-chapters-dom",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not transform ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Chat chapters harness failed");
  bundle = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (
  width: number,
  chapters: number,
  options: { loaded?: number; dark?: boolean; height?: number; answer?: number } = {},
) => {
  const page = await browser.newPage({ viewport: { width, height: options.height ?? 844 } });
  await page.route(`${assets}**`, (route) =>
    route.fulfill({
      path: resolve(ui, "dist", new URL(route.request().url()).pathname.slice(1)),
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.setContent(
    `<!doctype html><html lang="en"><head>${css.map((sheet) => `<style>${sheet}</style>`).join("")}
      <style>body{margin:0} #root{display:flex;height:100dvh} #root>*{flex:1;min-width:0}</style></head>
      <body class="k2b-ui${options.dark ? " k2b-dark" : ""}"><div id="root"></div></body></html>`,
  );
  await page.evaluate(
    (scene) => {
      window.__scene = scene;
    },
    { chapters, loaded: options.loaded ?? chapters, answer: options.answer ?? 150 },
  );
  await page.addScriptTag({ content: bundle });
  await page.locator(".k2b-chat-timeline__content [data-chat-anchor]").first().waitFor();
  await settled(page);
  return page;
};

const nav = (page: Page) => page.getByRole("navigation", { name: "Jump in chat" });
const read = (page: Page) =>
  page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(".k2b-chat-timeline__viewport")!;
    const rail = document.querySelector<HTMLElement>(".k2b-chat-chapters__rail")!;
    const area = viewport.getBoundingClientRect();
    const box = rail.getBoundingClientRect();
    const marks = [...rail.querySelectorAll<HTMLElement>(".k2b-chat-chapters__mark")].map((mark) => {
      const rect = mark.getBoundingClientRect();
      return { index: Number(mark.dataset.index), top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    });
    return {
      area: { top: area.top, height: area.height },
      rail: { top: box.top, height: box.height, left: box.left, right: box.right, scrollTop: rail.scrollTop, whole: rail.scrollHeight },
      marks,
      fade: rail.getAttribute("data-scroll-fade"),
      mask: getComputedStyle(rail).maskImage,
      chat: viewport.scrollTop,
      current: rail.querySelector<HTMLElement>("[aria-current]")?.dataset.index,
      card: document.querySelector(".k2b-chat-chapters__card")?.textContent ?? null,
      text: Math.min(
        ...[...document.querySelectorAll(".k2b-chat-timeline__content p")]
          .map((node) => node.getBoundingClientRect())
          .filter((rect) => rect.bottom > area.top && rect.top < area.bottom)
          .map((rect) => rect.left),
      ),
    };
  });
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
/** One turn of the wheel over the marks, until they stand where it leads; at their end they stay. */
const wheel = async (page: Page, x: number, y: number, by: number) => {
  await page.mouse.move(x, y);
  const target = await page.locator(".k2b-chat-chapters__rail").evaluate((rail, delta) => {
    return Math.max(0, Math.min(rail.scrollHeight - rail.clientHeight, rail.scrollTop + delta));
  }, by);
  await page.mouse.wheel(0, by);
  await page.waitForFunction((top) => Math.abs(document.querySelector(".k2b-chat-chapters__rail")!.scrollTop - top) < 1, target);
  await settled(page);
};
/** Where the message of a chapter stands below the top of the reading area. A jump leads to 16 px. */
const landing = async (page: Page, index: number) => {
  await settled(page);
  return page
    .locator(`[data-chat-anchor="${index}"]`)
    .evaluate(
      (node) => node.getBoundingClientRect().top - document.querySelector(".k2b-chat-timeline__viewport")!.getBoundingClientRect().top,
    );
};
/** WebKit scrolls by whole pixels only, so a message may stand up to one pixel beside the 16. */
const atTheTop = (top: number) => expect(Math.abs(top - 16)).toBeLessThan(1);

for (const width of [1440, 390]) {
  describe(`Chat.Chapters at ${width}`, () => {
    test("126 chapters stay one gapless surface of at most half the reading height, in its middle and beside the text", async () => {
      const page = await open(width, 126);
      try {
        const seen = await read(page);
        expect(seen.rail.height).toBeLessThanOrEqual(seen.area.height / 2);
        expect(seen.rail.height).toBeGreaterThan(seen.area.height / 2 - 11);
        const above = seen.rail.top - seen.area.top;
        const below = seen.area.top + seen.area.height - (seen.rail.top + seen.rail.height);
        expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
        expect(seen.rail.whole).toBe(1260);
        // Every mark starts where the one before ends: no point of the rail misses.
        const pitches = seen.marks.slice(1).map((mark, index) => [mark.top - seen.marks[index]!.top, mark.top - seen.marks[index]!.bottom]);
        expect(pitches.length).toBeGreaterThan(30);
        for (const [pitch, gap] of pitches) {
          expect(pitch).toBeCloseTo(10, 1);
          expect(gap).toBeCloseTo(0, 1);
        }
        expect(seen.marks.every((mark) => mark.left === seen.rail.left && mark.right === seen.rail.right)).toBe(true);
        // Only the marks near the visible part exist.
        expect(seen.marks.length).toBeLessThan(80);
        // The marks never stand on the text of the conversation.
        expect(seen.text).toBeGreaterThanOrEqual(seen.rail.right);
        await shoot(page, `${width}-126`);
      } finally {
        await page.close();
      }
    });

    test("the wheel over the marks moves the marks and not the chat, and the fade shows only where more follow", async () => {
      const page = await open(width, 126);
      try {
        const before = await read(page);
        // The chat opens at its end, and so do the marks.
        expect(before.current).toBe("125");
        expect(before.fade).toBe("top");
        const x = before.rail.left + 12;
        const y = before.rail.top + before.rail.height / 2;
        await wheel(page, x, y, -300);
        const middle = await read(page);
        expect(middle.rail.scrollTop).toBeCloseTo(before.rail.scrollTop - 300, 0);
        expect(middle.chat).toBe(before.chat);
        expect(middle.fade).toBe("both");
        await wheel(page, x, y, -5000);
        const start = await read(page);
        expect(start.rail.scrollTop).toBe(0);
        expect(start.fade).toBe("bottom");
        // At the end of the marks the wheel still does not reach the chat.
        await wheel(page, x, y, -600);
        expect((await read(page)).chat).toBe(before.chat);
        // Beside them it moves the chat as ever, and the marks follow the reading place.
        await page.mouse.move(width / 2, y);
        await page.mouse.wheel(0, -4000);
        await page.waitForFunction((top) => document.querySelector(".k2b-chat-timeline__viewport")!.scrollTop < top - 3000, before.chat);
        await settled(page);
        const moved = await read(page);
        expect(Number(moved.current)).toBeLessThan(125);
        const current = moved.marks.find((mark) => mark.index === Number(moved.current))!;
        expect(current.top).toBeGreaterThanOrEqual(moved.rail.top);
        expect(current.bottom).toBeLessThanOrEqual(moved.rail.top + moved.rail.height);
        await shoot(page, `${width}-126-middle`);
      } finally {
        await page.close();
      }
    });

    test("every point of the rail names one chapter, and a press jumps to it", async () => {
      const page = await open(width, 126);
      try {
        const { rail } = await read(page);
        const x = rail.left + 12;
        // One pixel at a time over three marks: always a card, always the mark under the point.
        for (let y = rail.top + 100; y < rail.top + 130; y += 1) {
          await page.mouse.move(x, y);
          const index = Math.floor((rail.scrollTop + y - rail.top) / 10);
          expect(await page.locator(".k2b-chat-chapters__title").textContent()).toStartWith(`Question ${index} about`);
        }
        await settled(page);
        await shoot(page, `${width}-card`);
        const card = (await page.locator(".k2b-chat-chapters__card").boundingBox())!;
        expect(card.x).toBeGreaterThan(rail.right);
        expect(card.x + card.width).toBeLessThanOrEqual(width);
        // The card stays inside the reading area at both ends of the marks.
        for (const y of [rail.top + 1, rail.top + rail.height - 1]) {
          await page.mouse.move(x, y);
          await settled(page);
          const edge = (await page.locator(".k2b-chat-chapters__card").boundingBox())!;
          expect(edge.y).toBeGreaterThanOrEqual(0);
          expect(edge.y + edge.height).toBeLessThanOrEqual(844);
        }
        const y = rail.top + 60;
        const index = Math.floor((rail.scrollTop + 60) / 10);
        await page.mouse.click(x, y);
        atTheTop(await landing(page, index));
        expect((await read(page)).current).toBe(String(index));
      } finally {
        await page.close();
      }
    });
  });
}

test("few chapters stand together in the middle, and the wheel over them moves the chat", async () => {
  const page = await open(1440, 7);
  try {
    const seen = await read(page);
    expect(seen.rail.height).toBe(70);
    expect(Math.abs(seen.rail.top + 35 - (seen.area.top + seen.area.height / 2))).toBeLessThanOrEqual(1);
    expect(seen.fade).toBeNull();
    expect(seen.mask).toBe("none");
    await page.mouse.move(seen.rail.left + 12, seen.rail.top + 30);
    await page.mouse.wheel(0, -200);
    await page.waitForFunction((top) => document.querySelector(".k2b-chat-timeline__viewport")!.scrollTop < top, seen.chat);
    await shoot(page, "1440-7");
  } finally {
    await page.close();
  }
});

test("four chapters need no marks and take no room", async () => {
  const page = await open(390, 4);
  try {
    expect(await page.locator(".k2b-chat-chapters").count()).toBe(0);
    await page.evaluate(() => window.__addChapter());
    await nav(page).waitFor();
    expect(await nav(page).getByRole("button").count()).toBe(5);
  } finally {
    await page.close();
  }
});

test("the keyboard walks all chapters with one stop of the Tab key and jumps with Enter", async () => {
  const page = await open(1440, 126);
  try {
    expect(await nav(page).locator('button[tabindex="0"]').count()).toBe(1);
    await nav(page).locator('button[tabindex="0"]').focus();
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.index);
    await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("124");
    expect(await page.locator(".k2b-chat-chapters__title").textContent()).toStartWith("Question 124 about");
    await page.keyboard.press("Home");
    expect(await focused()).toBe("0");
    await settled(page);
    expect((await read(page)).rail.scrollTop).toBe(0);
    await page.keyboard.press("PageDown");
    expect(Number(await focused())).toBeGreaterThan(30);
    await page.keyboard.press("Escape");
    expect(await page.locator(".k2b-chat-chapters__card").count()).toBe(0);
    await page.keyboard.press("ArrowDown");
    const target = await focused();
    await page.keyboard.press("Enter");
    await settled(page);
    expect((await read(page)).current).toBe(target);
    expect(await focused()).toBe(target);
    // The wheel carries the marks far from the focused one: it keeps the focus.
    const { rail } = await read(page);
    await wheel(page, rail.left + 12, rail.top + 50, 5000);
    expect((await read(page)).rail.scrollTop).toBeGreaterThan(400);
    expect(await focused()).toBe(target);
    // Also upwards, past the focused mark in one turn, and from there the arrow goes on where the focus is.
    await page.keyboard.press("End");
    for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("115");
    await wheel(page, rail.left + 12, rail.top + 50, -500);
    expect(await focused()).toBe("115");
    await wheel(page, rail.left + 12, rail.top + 50, -5000);
    expect(await focused()).toBe("115");
    await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("114");
    // The mouse still rests on the marks; the card names the mark with the focus.
    await settled(page);
    expect((await read(page)).card).toStartWith("Question 114 about");
  } finally {
    await page.close();
  }
});

test("a chapter outside the loaded history loads first, its mark pulses meanwhile, and a failed load leaves the chat in place", async () => {
  const page = await open(1440, 126, { loaded: 20 });
  try {
    const before = await read(page);
    await wheel(page, before.rail.left + 12, before.rail.top + 50, -5000);
    await nav(page).getByRole("button", { name: "Message: Question 3 about", exact: false }).click();
    const busy = nav(page).locator('[aria-busy="true"]');
    await busy.waitFor();
    expect(await busy.getAttribute("data-index")).toBe("3");
    await page.evaluate(() => window.__load(false));
    await busy.waitFor({ state: "detached" });
    expect((await read(page)).chat).toBe(before.chat);
    await nav(page).getByRole("button", { name: "Message: Question 3 about", exact: false }).click();
    await busy.waitFor();
    await page.evaluate(() => window.__load(true));
    await busy.waitFor({ state: "detached" });
    await settled(page);
    expect(await page.evaluate(() => window.__asked)).toEqual(["3", "3"]);
    atTheTop(await landing(page, 3));
    expect((await read(page)).current).toBe("3");
  } finally {
    await page.close();
  }
});

test("a pressed mark stays the current one beside short answers and at the end of the chat, until the chat moves", async () => {
  const page = await open(1440, 40, { answer: 0 });
  try {
    const { rail } = await read(page);
    // The question after this one already stands above the reading line.
    await page.mouse.click(rail.left + 12, rail.top + 105);
    atTheTop(await landing(page, 10));
    const next = await landing(page, 11);
    expect(next).toBeLessThan(150);
    expect((await read(page)).current).toBe("10");
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(() => document.querySelector<HTMLElement>("[aria-current]")!.dataset.index !== "10");
    // The chat ends before the last but one chapter reaches the top.
    await nav(page).getByRole("button", { name: "Message: Question 38 about", exact: false }).click();
    await settled(page);
    expect((await read(page)).current).toBe("38");
  } finally {
    await page.close();
  }
});

test("a jump holds while the answer is being written", async () => {
  const page = await open(1440, 40);
  try {
    await page.evaluate(() => window.__write());
    await page.waitForFunction(() => document.querySelector(".growing")!.clientHeight > 240);
    const { rail } = await read(page);
    await page.mouse.click(rail.left + 12, rail.top + 55);
    const height = await page.evaluate(() => document.querySelector(".growing")!.clientHeight);
    // The answer keeps growing for many frames; the reader stays at the chapter.
    await page.waitForFunction((from) => document.querySelector(".growing")!.clientHeight > from + 480, height);
    await page.evaluate(() => window.__write());
    atTheTop(await landing(page, 5));
  } finally {
    await page.close();
  }
});

test("in dark, marks and card take the dark colours", async () => {
  const page = await open(1440, 126, { dark: true });
  try {
    const { rail } = await read(page);
    await page.mouse.move(rail.left + 12, rail.top + rail.height / 2);
    await settled(page);
    const colours = await page.evaluate(() => {
      const card = getComputedStyle(document.querySelector(".k2b-chat-chapters__card")!);
      const mark = getComputedStyle(document.querySelector("[aria-current]")!, "::before");
      return { card: card.backgroundColor, mark: mark.backgroundColor };
    });
    expect(colours.card).not.toBe("rgb(255, 255, 255)");
    expect(colours.mark).toBe("rgb(240, 171, 220)");
    await shoot(page, "1440-dark");
  } finally {
    await page.close();
  }
});
