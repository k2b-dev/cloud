import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, settled } from "../../../test/browser";
import { manyEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, fingers } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/**
 * What the band of weeks draws in one frame, counted in elements and not in ms, because those say more about the machine
 * than about the calendar. The test's own clock hands out the frames one by one.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1440, height: 900 };
const scene = (count: number, rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: manyEvents(count),
  ...rest,
});
/** New elements in one frame at most. A full week that changes its look at once brings more than 300. */
const MOST = 240;

type Frame = {
  /** Elements that came new, and the places among them that hold no week. */
  brought: number;
  empty: number;
  /** Weeks in the picture that are drawn half as cards and half as rows. */
  mixed: string[];
  rowHeight: number;
};
/** Runs in the page: `frames` counts what each frame of the test's clock brings, and `pinch` goes on with a zoom gesture. */
const measure = () => {
  const { clock } = window.calendarPage;
  const area = document.querySelector<HTMLElement>(".k2-tcal-area")!;
  const watch = new MutationObserver(() => {});
  watch.observe(area, { subtree: true, childList: true });
  const band = () => document.querySelector<HTMLElement>(".k2-tcal-band");
  const mixed = () => {
    const box = band()?.getBoundingClientRect();
    if (!box) return [];
    return [...document.querySelectorAll<HTMLElement>(".k2-tcal-week")].flatMap((week) => {
      const { top, bottom } = week.getBoundingClientRect();
      if (bottom <= box.top + 1 || top >= box.bottom - 1) return [];
      const looks = [...week.querySelectorAll<HTMLElement>(".k2-tcal-entry")].map(({ dataset }) => dataset.look);
      return looks.includes("line") && looks.some((look) => look === "flat" || look === "card") ? [week.dataset.week!] : [];
    });
  };
  const frame = (): Frame => {
    watch.takeRecords();
    clock!.run(16);
    const added = new Set<Element>();
    for (const { addedNodes } of watch.takeRecords()) {
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const one of [node, ...node.querySelectorAll("*")]) if (one.isConnected) added.add(one);
      }
    }
    const empty = [...added].filter((one) => one.matches("[data-empty]")).length;
    return { brought: added.size - empty, empty, mixed: mixed(), rowHeight: Number.parseFloat(band()?.style.gridAutoRows || "0") };
  };
  /** One step of a gesture in each frame. It holds the middle of the picture. */
  const pinch = (factor: number, steps: number): Frame[] => {
    const { left, top, width, height } = area.getBoundingClientRect();
    const at = { clientX: left + width / 2, clientY: top + height / 2 };
    return Array.from({ length: steps }, () => {
      const deltaY = (-75 * Math.log(factor)) / steps;
      const event = new WheelEvent("wheel", { ...at, deltaY, ctrlKey: true, bubbles: true, cancelable: true });
      document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(event);
      return frame();
    });
  };
  Object.assign(window, { bandWork: { pinch, frames: (count: number) => Array.from({ length: count }, frame) } });
};
type Work = { pinch: (factor: number, steps: number) => Frame[]; frames: (count: number) => Frame[] };
declare global {
  interface Window {
    bandWork: Work;
  }
}

/** How long each week in the picture stood half in its old and half in its new look, in frames. */
const mixedFor = (frames: readonly Frame[]): number => {
  let longest = 0;
  const since = new Map<string, number>();
  for (const { mixed } of frames) {
    for (const week of since.keys()) if (!mixed.includes(week)) since.delete(week);
    for (const week of mixed) {
      since.set(week, (since.get(week) ?? 0) + 1);
      longest = Math.max(longest, since.get(week)!);
    }
  }
  return longest;
};
const most = (frames: readonly Frame[]) => Math.max(...frames.map(({ brought }) => brought));

for (const [name, steps] of [
  ["calm", 30],
  ["quick", 8],
] as const) {
  test(`a ${name} zoom brings as little into one frame with 3,000 events as with 300`, async () => {
    const seen: Record<number, number> = {};
    for (const count of [300, 3000]) {
      await pages.open(scene(count, { manual: true }), WIDE, async (page) => {
        await page.evaluate(measure);
        const { inwards, outwards } = await page.evaluate((steps) => {
          window.bandWork.frames(60);
          const inwards = [...window.bandWork.pinch(2.6, steps), ...window.bandWork.frames(70)];
          return { inwards, outwards: [...window.bandWork.pinch(1 / 2.6, steps), ...window.bandWork.frames(70)] };
        }, steps);
        // The whole way was gone: from the rows of a month to cards and back.
        const [low, high] = [outwards.at(-1)!.rowHeight, inwards.at(-1)!.rowHeight];
        expect(high).toBeGreaterThan(2 * low);
        const all = [...inwards, ...outwards];
        expect(all.filter(({ mixed }) => mixed.length > 1)).toEqual([]);
        expect(mixedFor(all)).toBeLessThanOrEqual(2);
        seen[count] = most(all);
        expect(await page.locator('.k2-tcal-week .k2-tcal-entry:is([data-look="flat"], [data-look="card"])').count()).toBe(0);
      });
    }
    expect(seen[300]).toBeLessThanOrEqual(MOST);
    expect(seen[3000]).toBeLessThanOrEqual(MOST);
  }, 60_000);
}

for (const size of [WIDE, { width: 1000, height: 800 }]) {
  test(`a click counts while a full week changes its look, on a page ${size.width} px wide`, async () => {
    await pages.open(scene(3000, { manual: true }), size, async (page) => {
      await page.evaluate(measure);
      await page.evaluate(() => window.bandWork.frames(60));
      const wrong: unknown[] = [];
      let tried = 0;
      for (const factor of [2.6, 1 / 2.6, 2.6, 1 / 2.6]) {
        for (let step = 0; step < 30; step++) {
          const [now] = await page.evaluate((factor) => window.bandWork.pinch(factor ** (1 / 30), 1), factor);
          // Two gestures in each direction: one for the days with their new look, one for those with the old one.
          const look = factor > 1 === tried % 4 < 2 ? "line" : "flat";
          const week = now!.mixed[0];
          if (!week) continue;
          const spot = await page.evaluate(
            ({ week, look }) => {
              for (const entry of document.querySelectorAll<HTMLElement>(`[data-week="${week}"] .k2-tcal-entry[data-look="${look}"]`)) {
                const { left, top, width, height } = entry.getBoundingClientRect();
                const at = { x: left + width / 2, y: top + height / 2 };
                if (document.elementFromPoint(at.x, at.y)?.closest(".k2-tcal-entry") === entry) return { ...at, id: entry.dataset.entry! };
              }
            },
            { week, look },
          );
          if (!spot) continue;
          tried++;
          await page.mouse.move(spot.x, spot.y);
          await page.mouse.down();
          await page.evaluate(() => window.bandWork.frames(4));
          await page.mouse.up();
          await page.evaluate(() => window.bandWork.frames(1));
          const title = await page
            .locator(".k2-tcal-window")
            .innerText()
            .catch(() => "nothing opened");
          if (!title.includes(`Termin ${spot.id.slice(1)}`)) wrong.push({ factor, step, week, look, spot, title });
          await page.keyboard.press("Escape");
          await page.evaluate(() => window.bandWork.frames(30));
          break;
        }
        await page.evaluate(() => window.bandWork.frames(90));
      }
      expect(wrong).toEqual([]);
      expect(tried).toBeGreaterThan(2);
    });
  }, 60_000);
}

test("the month opens from the year in small frames, and its empty places come only when it stands", async () => {
  for (const count of [300, 3000]) {
    await pages.open(scene(count, { step: "year", manual: true }), WIDE, async (page) => {
      await page.evaluate(measure);
      const frames = await page.evaluate(() => {
        window.bandWork.frames(60);
        return [...window.bandWork.pinch(1.6, 12), ...window.bandWork.frames(60)];
      });
      const opens = frames.findIndex(({ rowHeight }) => rowHeight > 0);
      expect(opens).toBeGreaterThan(0);
      const after = frames.slice(opens);
      // First the bare month, then its entries in parts, and at last all the empty places in a frame of their own.
      expect(most(after)).toBeLessThanOrEqual(280);
      const empty = after.flatMap((frame, at) => (frame.empty > 0 ? [{ at, brought: frame.brought }] : []));
      expect(empty.map(({ brought }) => brought)).toEqual([0]);
      expect(empty[0]!.at).toBeGreaterThan(1);
      expect(await page.locator(".k2-tcal-slot").count()).toBe(521);
      // Every day shows all it has room for, a few frames later.
      const entries = await page.locator(".k2-tcal-week .k2-tcal-entry").count();
      const before = await page.evaluate(() => {
        window.bandWork.frames(30);
        return document.querySelectorAll(".k2-tcal-week .k2-tcal-entry").length;
      });
      expect(before).toBe(entries);
    });
  }
}, 60_000);

test("a week stands alone in its place, so the browser lays out nothing else when one comes or goes", async () => {
  for (const size of [WIDE, { width: 390, height: 780 }]) {
    await pages.open(scene(300), size, async (page) => {
      await settled(page);
      const beside = await page.locator(".k2-tcal-week").evaluateAll((weeks) => weeks.map((week) => week.parentElement!.childElementCount));
      expect(beside.length).toBeGreaterThan(5);
      expect(new Set(beside)).toEqual(new Set([1]));
      const contain = await page
        .locator(".k2-tcal-slot")
        .evaluateAll((slots) => [...new Set(slots.map((slot) => getComputedStyle(slot).contain))]);
      expect(contain).toEqual(["size layout style"]);
    });
  }
}, 30_000);

test("a frame of the rolling band asks the browser for nothing, and what else changes its place meanwhile counts", async () => {
  await pages.open(scene(300, { manual: true }), WIDE, async (page) => {
    await page.evaluate(measure);
    const { asked, ends } = await page.evaluate(async () => {
      const root = document.querySelector<HTMLElement>("#root")!;
      const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
      const { calendar, setPlace } = window.calendarPage;
      window.bandWork.frames(60);
      let asks = 0;
      for (const name of ["clientHeight", "scrollTop"] as const) {
        const own = Object.getOwnPropertyDescriptor(Element.prototype, name)!;
        Object.defineProperty(band, name, {
          get() {
            asks++;
            return own.get!.call(this);
          },
          set(value: number) {
            own.set!.call(this, value);
          },
        });
      }
      /** Rolls some weeks on, until the calendar has heard of it. Its frame comes only when the test hands it out. */
      const roll = async (weeks: number) => {
        const heard = new Promise((done) => band.addEventListener("scroll", done, { once: true }));
        band.scrollTop += weeks * Number.parseFloat(band.style.gridAutoRows);
        await heard;
      };
      const settle = async () => {
        for (let round = 0; round < 6; round++) {
          window.bandWork.frames(20);
          for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
        }
      };
      const picture = () => {
        const { left, top, width } = band.getBoundingClientRect();
        const first = document.elementFromPoint(left + width / 2, top + 8)?.closest<HTMLElement>(".k2-tcal-week");
        const named = new Date(calendar!.from() * 864e5).toISOString().slice(0, 10);
        return { named, first: first?.dataset.week, off: Math.round((first?.getBoundingClientRect().top ?? 0) - top) + 0 };
      };
      const asked: number[] = [];
      for (let step = 0; step < 6; step++) {
        await roll(2);
        asks = 0;
        window.bandWork.frames(1);
        asked.push(asks);
      }
      const ends: Record<string, unknown>[] = [];
      for (const [what, change] of [
        ["nothing", () => {}],
        ["a jump", () => setPlace({ step: "month", date: "2029-01-10" })],
        ["another size", () => Object.assign(root.style, { height: "560px" })],
        ["back to the old size", () => Object.assign(root.style, { height: "" })],
        ["hidden", () => Object.assign(root.style, { display: "none" })],
        ["shown again", () => Object.assign(root.style, { display: "" })],
      ] as const) {
        if (what !== "shown again") await roll(3);
        change();
        window.bandWork.frames(1);
        await settle();
        if (what !== "hidden") ends.push({ what, ...picture() });
      }
      return { asked, ends };
    });
    expect(asked).toEqual([0, 0, 0, 0, 0, 0]);
    for (const { what, named, first, off } of ends) expect({ what, first, off }).toEqual({ what, first: named, off: 0 });
    expect(new Set(ends.map(({ named }) => named)).size).toBe(5);
  });
}, 30_000);

test("the browser skips the weeks beside the picture while the rows stretch, but not the one with the focus", async () => {
  await pages.open(scene(3000, { manual: true }), WIDE, async (page) => {
    await page.evaluate(measure);
    const { wrong, skipped, focused, afterwards } = await page.evaluate(() => {
      const skips = (slot: Element) => getComputedStyle(slot).contentVisibility === "hidden";
      const slots = () => [...document.querySelectorAll<HTMLElement>(".k2-tcal-slot:not([data-empty])")];
      window.bandWork.frames(60);
      document.querySelector<HTMLElement>('[data-day="2027-03-10"]')!.focus();
      const wrong: unknown[] = [];
      let skipped = 0;
      for (let step = 0; step < 30; step++) {
        window.bandWork.pinch(2.6 ** (1 / 30), 1);
        const box = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
        for (const slot of slots()) {
          const { top, bottom } = slot.getBoundingClientRect();
          const shows = bottom > box.top + 1 && top < box.bottom - 1;
          if (skips(slot)) skipped++;
          if (skips(slot) && (shows || slot.contains(document.activeElement))) wrong.push({ step, top, bottom });
        }
      }
      const focused = (document.activeElement as HTMLElement).dataset.day;
      window.bandWork.frames(70);
      return { wrong, skipped, focused, afterwards: slots().filter(skips).length };
    });
    expect(wrong).toEqual([]);
    expect(skipped).toBeGreaterThan(100);
    expect({ focused, afterwards }).toEqual({ focused: "2027-03-10", afterwards: 0 });
  });
}, 30_000);

test("after a zoom the skipped weeks come back a few in each frame, and the empty places in a frame of their own", async () => {
  await pages.open(scene(3000, { manual: true }), WIDE, async (page) => {
    await page.evaluate(measure);
    const zooms = await page.evaluate(() => {
      const count = (which: string, isIt: (style: CSSStyleDeclaration) => boolean) =>
        [...document.querySelectorAll(`.k2-tcal-slot${which}`)].filter((slot) => isIt(getComputedStyle(slot))).length;
      window.bandWork.frames(60);
      return [2.6, 1 / 2.6].map((factor) => {
        window.bandWork.pinch(factor, 30);
        return Array.from({ length: 70 }, () => {
          window.bandWork.frames(1);
          return {
            skipped: count(":not([data-empty])", (style) => style.contentVisibility === "hidden"),
            empty: count("[data-empty]", (style) => style.display !== "none"),
          };
        });
      });
    });
    for (const frames of zooms) {
      const back = frames.slice(1).map(({ skipped }, at) => frames[at]!.skipped - skipped);
      expect(frames[0]!.skipped).toBeGreaterThan(8);
      expect(frames.at(-1)!.skipped).toBe(0);
      // Two of them, and at the end of the gesture also those right beside the picture and the chosen one.
      expect(Math.max(...back)).toBeLessThanOrEqual(5);
      const comes = frames.findIndex(({ empty }) => empty > 0);
      expect(frames[0]!.empty).toBe(0);
      expect(frames[comes]!.empty).toBeGreaterThan(400);
      expect(back[comes - 1]).toBe(0);
    }
  });
}, 30_000);

/** Runs in the page: waits until nothing has moved for longer than the band takes to go to a week by itself, and says where the first week stands. */
const rested = async () => {
  const band = () => document.querySelector<HTMLElement>(".k2-tcal-band")!;
  const at = () => `${band().scrollTop} ${band().style.gridAutoRows} ${band().dataset.free} ${band().dataset.held}`;
  const begin = performance.now();
  for (let [since, last] = [begin, at()]; performance.now() - since < 1200; ) {
    if (performance.now() - begin > 8000) throw new Error(`never rested: ${at()}`);
    await new Promise(requestAnimationFrame);
    if (at() !== last) [since, last] = [performance.now(), at()];
  }
  const row = Number.parseFloat(band().style.gridAutoRows);
  const { top } = band().getBoundingClientRect();
  const first = [...document.querySelectorAll<HTMLElement>(".k2-tcal-week")].find((week) => week.getBoundingClientRect().bottom > top + 1);
  const off = band().scrollTop - Math.round(band().scrollTop / row) * row;
  const named = window.calendarPage.calendar!;
  return {
    step: named.step(),
    off: Math.round(Math.abs(off)),
    first: first?.dataset.week,
    named: new Date(named.from() * 864e5).toISOString().slice(0, 10),
  };
};
/** Opens the month out of the year with one gesture over a day, in the time of the browser, and goes on after so many frames. */
const openMonth = (page: Page, frames: number, over = "2027-06-16") =>
  page.evaluate(
    async ({ frames, over }) => {
      const { left, top, width, height } = document.querySelector(`.k2-tcal-area [data-day="${over}"]`)!.getBoundingClientRect();
      const at = { clientX: left + width / 2, clientY: top + height / 2 };
      for (let step = 0; !document.querySelector(".k2-tcal-band"); step++) {
        if (step > 60) throw new Error("the month never opened");
        const event = new WheelEvent("wheel", { ...at, deltaY: -4, ctrlKey: true, bubbles: true, cancelable: true });
        document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(event);
        await new Promise(requestAnimationFrame);
      }
      for (let frame = 0; frame < frames; frame++) await new Promise(requestAnimationFrame);
    },
    { frames, over },
  );

test("the month that opens out of the year is the one under the pointer", async () => {
  for (const [over, title] of [
    ["2027-04-14", "April 2027"],
    ["2027-06-16", "Juni 2027"],
    ["2027-11-17", "November 2027"],
  ] as const) {
    await pages.open(scene(3000, { step: "year" }), WIDE, async (page) => {
      await openMonth(page, 0, over);
      expect(await page.evaluate(rested)).toMatchObject({ step: "month", off: 0 });
      expect(await page.locator(".k2-tcal-heading h2").innerText()).toBe(title);
    });
  }
}, 30_000);

test("a band that the browser leaves 1 px beside a week goes there by itself, with rows of any height", async () => {
  const seen = await Promise.all(
    [780, 806, 832, 858, 884, 910].map(async (height) => {
      let end: unknown;
      await pages.open(scene(0), { width: 1440, height }, async (page) => {
        await settled(page);
        await page.locator(".k2-tcal-band").evaluate((band) => {
          band.style.scrollSnapType = "none";
          band.scrollTop += 1;
        });
        // settled: `rested` waits itself
        const { off, first } = await page.evaluate(rested);
        end = { height, off, first };
      });
      return end;
    }),
  );
  expect(seen).toEqual([780, 806, 832, 858, 884, 910].map((height) => ({ height, off: 0, first: "2027-03-01" })));
}, 30_000);

test("the wheel and Today rest on a week right after the month has opened out of the year", async () => {
  // From April the band glides to today, and from June it jumps there.
  for (const [how, over] of [
    ["wheel", "2027-06-16"],
    ["Today", "2027-04-14"],
    ["Today", "2027-06-16"],
  ] as const) {
    for (const frames of [0, 1, 2, 5]) {
      await pages.open(scene(300, { step: "year" }), WIDE, async (page) => {
        await page.mouse.move(720, 500);
        // settled: the first frames of the month are what this is about
        await openMonth(page, frames, over);
        if (how === "wheel") for (let step = 0; step < 6; step++) await page.mouse.wheel(0, 50);
        else await page.locator(".k2-tcal-today").click();
        // settled: `rested` waits itself
        const { named, ...end } = await page.evaluate(rested);
        expect({ how, over, frames, ...end }).toEqual({ how, over, frames, step: "month", off: 0, first: named });
        if (how === "Today") expect(named).toBe("2027-03-01");
      });
    }
  }
}, 90_000);

test.skipIf(browserName === "webkit")(
  "a finger rests on a week right after the month has opened out of the year",
  async () => {
    for (const frames of [0, 2, 5]) {
      await pages.open(scene(300, { step: "year" }), { width: 1024, height: 900, touch: true }, async (page) => {
        const swipe = await fingers(page);
        await openMonth(page, frames);
        const before = await page.evaluate(() => window.calendarPage.calendar!.from());
        await swipe((share) => [{ x: 500, y: 700 - 400 * share }], 160);
        const { named, ...end } = await page.evaluate(rested);
        expect({ frames, ...end }).toEqual({ frames, step: "month", off: 0, first: named });
        expect(Date.parse(named) / 864e5).toBeGreaterThan(before);
      });
    }
  },
  60_000,
);
