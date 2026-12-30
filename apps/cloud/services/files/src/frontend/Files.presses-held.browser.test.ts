import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import {
  chain,
  DOUBLE_CLICK_MS,
  FORMS,
  FRAME_MS,
  folder,
  follow,
  garden,
  openPresses,
  STOOD_MS,
  under,
  until,
} from "./files-presses.fixture";
import { GARDEN } from "./files-scenes.fixture";
import type { FakeFiles } from "./files-server.fixture";
import { openFiles, prepareShell } from "./files-shell.fixture";

// What belongs to one press: a press again at the same place, the click of a finger or a button that was held, and a key
// in between. What each change does to a press after it stands in `Files.presses.browser.test.ts`.

setDefaultTimeout(120_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Well before a finger that is held opens the menu of its row. */
const MENU_MS = 450;

/** How long the page is busy in these tests: longer than it takes to press, and to forget what stood there before. */
const BUSY_MS = 1_500;
/** Keeps the page busy from the frame that shows another entry at the point, or any other change. It tells as that begins. */
const keepBusy = (tab: Page, after: "moved" | "elsewhere") =>
  tab.evaluate(
    ([when, long]) => {
      const { place } = window.__since;
      let begun = false;
      const busy = () => {
        if (begun || (when === "moved" && window.__since.place === place)) return;
        begun = true;
        changes.disconnect();
        window.__tell("busy");
        const end = performance.now() + long;
        while (performance.now() < end);
      };
      // The page itself looks at such changes too and notes in the next frame what stands where. This comes right after it.
      const changes = new MutationObserver(() => requestAnimationFrame(busy));
      changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      if (when === "elsewhere") document.body.classList.toggle("changed");
    },
    [after, BUSY_MS] as const,
  );

/** Which files the page asks for, so what a press did something to. Each folder waits for `slow`. */
const asks = (files: FakeFiles) => {
  const seen: { asked: string[]; slow?: Promise<void> } = { asked: [] };
  files.before = ({ method, path }) => {
    const id = method === "GET" && path.match(/^\/entries\/([^/]+)$/)?.[1];
    // One that somebody deleted counts too, because the page may still ask for it.
    if (id && files.entries.get(id)?.size !== null) seen.asked.push(id);
    return path.endsWith("/view") ? seen.slow : undefined;
  };
  return seen;
};
/** The file under the last press, and whether it had stood there for long enough. */
const pressedFile = (tab: Page) =>
  tab.evaluate((stood) => {
    const { at, on, noted } = window.__press;
    return { aimed: on.place?.match(/[0-9a-f-]{36}/)?.[0] ?? null, counts: at - noted.place > stood };
  }, STOOD_MS + FRAME_MS);

for (const [form, look, width] of FORMS)
  describe(`One press and what belongs to it, ${form} at ${width} px`, () => {
    const phone = width < 600;

    test("pressed again and again, a file counts soon; the second half of a double click never does", async () => {
      const files = chain();
      const { tab, context, changed, point } = await openPresses(browser, files, look, width);
      try {
        if (!phone) await tab.mouse.move(...point);
        const asked: string[] = [];
        files.before = ({ method, path }) => void (method === "GET" && /^\/entries\/[^/]+$/.test(path) && asked.push(path.split("/")[2]!));
        let above = 9;
        /** Lets another file come to the point; the answer is when, on the page's clock, and which one. */
        const change = async () => {
          await Bun.sleep(600);
          asked.length = 0;
          changed.clear();
          files.add(GARDEN, `AA ${above--}.txt`, 5);
          files.tell(GARDEN);
          await until("the change", () => changed.has("place"));
          return { since: await tab.evaluate(() => window.__since.place), hit: await under(tab, point) };
        };
        /** Presses once the file has stood there for so long. */
        const pressAt = async (since: number, stood: number) => {
          const now = await tab.evaluate(() => performance.now());
          await Bun.sleep(Math.max(0, since + stood - now));
          await (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
          return (await tab.evaluate(() => window.__press.at)) - since;
        };
        for (const pace of [200, 350, 450]) {
          // settled: the presses follow the change at set times, before the page is at rest
          const { since, hit } = await change();
          const stood: number[] = [];
          while (asked.length === 0) {
            stood.push(await pressAt(since, 100 + stood.length * pace));
            await Bun.sleep(80);
            // The first press and what belongs to it may do nothing, and neither may what comes too early.
            const [first, now] = [stood[0]!, stood.at(-1)!];
            if (now < STOOD_MS) expect({ pace, stood, asked }).toEqual({ pace, stood, asked: [] });
            else if (now > STOOD_MS + 2 * FRAME_MS && (now === first || now - first > DOUBLE_CLICK_MS))
              expect({ pace, stood, asked }).toEqual({ pace, stood, asked: [hit!] });
          }
          expect(asked).toEqual([hit!]);
        }
        // settled: the same as above, for the two halves of a double click
        const { since } = await change();
        const [first, second] = [await pressAt(since, 220), await pressAt(since, 370)];
        await Bun.sleep(150);
        if (first < STOOD_MS && second - first < DOUBLE_CLICK_MS) expect({ first, second, asked }).toEqual({ first, second, asked: [] });
      } finally {
        await context.close();
      }
    });

    // Only Chromium lets a test hold a finger down. The click comes after the finger is up, and a change can come between.
    test.skipIf(!phone || browserName !== "chromium")(
      "a finger does something only to the file it went down on, whenever a change comes",
      async () => {
        const files = chain();
        const { tab, context, point } = await openPresses(browser, files, look, width);
        try {
          const finger = await context.newCDPSession(tab);
          // A page that has much to do gets the click only later, and what waited for the finger can come before it.
          await tab.evaluate(() => {
            const busy = () => {
              const end = performance.now() + 40;
              while (performance.now() < end);
            };
            window.addEventListener("touchend", busy, { capture: true, passive: false });
          });
          const [x, y] = point;
          const seen = asks(files);
          let above = 0;
          /** Each prepares its change and returns what lets it happen. */
          const kinds = {
            "somebody adds a file": async () => () => {
              files.add(GARDEN, `AA ${99 - above++}.txt`, 5);
              files.tell(GARDEN);
            },
            "somebody deletes this file": async () => {
              const id = (await under(tab, point))!;
              return () => {
                files.entries.delete(id);
                files.tell(GARDEN);
              };
            },
            "a slow folder opens": async () => {
              const wait = Promise.withResolvers<void>();
              seen.slow = wait.promise;
              await follow(tab, folder(1));
              return wait.resolve;
            },
          };
          const lines: string[] = [];
          // Counted from the moment the finger goes down: before it, while it is down, and after it is up. In turns.
          for (const [row, [kind, prepare]] of Object.entries(kinds).entries())
            for (const [column, held] of [0, 50, 130, 400].entries())
              for (const when of (row + column) % 2 ? [held / 2, held + 100] : [-20, held + 5]) {
                await Bun.sleep(350);
                const happen = await prepare();
                await Bun.sleep(100);
                const change = when < 0 ? happen() : undefined;
                if (when < 0) await Bun.sleep(-when);
                seen.asked = [];
                // settled: the finger goes up and the change comes at set times, before the page is at rest
                await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
                const down = performance.now();
                const later = when < 0 ? change : Bun.sleep(when).then(happen);
                await Bun.sleep(held);
                await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
                const long = performance.now() - down;
                await later;
                await Bun.sleep(400);
                const { aimed, counts } = await pressedFile(tab);
                const { asked } = seen;
                const result = { kind, held, when, asked };
                lines.push(`${kind}, held ${held}, change at ${when}: ${asked.length ? "acts" : "nothing"}`);
                // On a slow machine the finger may be down for so long that the menu of its row opens.
                const menu = (await tab.getByRole("menu").count()) > 0;
                if (menu) await tab.keyboard.press("Escape");
                // While the finger is down nothing moves, so its file is the one that opens.
                if (when >= 0 && when < held && counts && long < MENU_MS) expect(result).toEqual({ ...result, asked: [aimed!] });
                else expect([[], [aimed]]).toContainEqual(asked);
                seen.slow = undefined;
                if (kind === "a slow folder opens") {
                  await tab.waitForURL(`**/app/files/${folder(1)}*`);
                  await tab.evaluate(() => history.back());
                  await tab.waitForURL(`**${garden}*`);
                  await settled(tab);
                }
              }
          console.info(`${form} ${width} finger | ${lines.join(" | ")}`);
        } finally {
          await context.close();
        }
      },
      // 24 presses, each with its waits.
      240_000,
    );

    test.skipIf(phone)("a key while the button of the mouse is down, or between two presses, makes neither of them count", async () => {
      const files = chain();
      const { tab, context, changed, point } = await openPresses(browser, files, look, width);
      try {
        await tab.mouse.move(...point);
        const seen = asks(files);
        for (const [index, key] of ["Control", "Shift", "a"].entries()) {
          await Bun.sleep(600);
          seen.asked = [];
          const pages = context.pages().length;
          changed.clear();
          files.add(GARDEN, `AA ${9 - index}.txt`, 5);
          files.tell(GARDEN);
          // settled: the press comes right after the change
          await until("the change", () => changed.has("place"));
          await tab.mouse.down();
          await tab.keyboard.press(key);
          await tab.mouse.up();
          await Bun.sleep(200);
          const stood = await tab.evaluate(() => window.__press.at - window.__since.place);
          if (stood < STOOD_MS) expect({ key, asked: seen.asked, pages: context.pages().length }).toEqual({ key, asked: [], pages });
          await Bun.sleep(700);
          await settled(tab);
          seen.asked = [];
          const aimed = await under(tab, point);
          await tab.mouse.click(...point);
          await tab.keyboard.press(key);
          await tab.mouse.click(...point);
          await until("the file", () => seen.asked.length > 0);
          await Bun.sleep(200);
          expect({ key, asked: seen.asked, pages: context.pages().length }).toEqual({ key, asked: [aimed!], pages });
        }
      } finally {
        await context.close();
      }
    });

    // In WebKit a tap of Playwright gets its time only when the page hears of it, so there it never comes too early.
    test.skipIf(phone && browserName === "webkit")(
      "on a busy page a press right after a change does nothing, and the next one counts",
      async () => {
        const files = chain();
        const { tab, context, changed, point } = await openPresses(browser, files, look, width);
        const press = () => (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
        try {
          const seen = asks(files);
          if (!phone) await tab.mouse.move(...point);
          let early = false;
          // One folder is enough, unless the machine is so slow that the press leaves this test too late.
          for (let level = 1; level <= 3 && !early; level++) {
            const wait = Promise.withResolvers<void>();
            seen.slow = wait.promise;
            await follow(tab, folder(level));
            await Bun.sleep(550);
            await keepBusy(tab, "moved");
            changed.clear();
            seen.asked = [];
            wait.resolve();
            // settled: the press comes while the page is busy with what has just changed
            await until("the change", () => changed.has("place"));
            await press();
            const { at, since } = await tab.evaluate(() => window.__press);
            const stood = at - since.place;
            console.info(`${form} ${width} busy | pressed ${Math.round(stood)} ms after the change`);
            early = stood < STOOD_MS;
            await Bun.sleep(700);
            await settled(tab);
            if (early) expect(seen.asked).toEqual([]);
          }
          expect(early).toBe(true);
          const hit = await under(tab, point);
          await press();
          await until("the next press", () => seen.asked.length > 0);
          expect(seen.asked).toEqual([hit!]);
        } finally {
          await context.close();
        }
      },
    );

    test("on a busy page a press counts for what stayed where it was", async () => {
      const files = chain();
      const { tab, context, changed, point } = await openPresses(browser, files, look, width);
      try {
        const seen = asks(files);
        if (!phone) await tab.mouse.move(...point);
        await Bun.sleep(550);
        const hit = await under(tab, point);
        await keepBusy(tab, "elsewhere");
        await until("the busy page", () => changed.has("busy"));
        await (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
        await until("the press", () => seen.asked.length > 0);
        expect(seen.asked).toEqual([hit!]);
      } finally {
        await context.close();
      }
    });

    test("an entry that stays where it was counts at once", async () => {
      const files = chain();
      const { tab, context } = await openFiles(browser, files, { path: `${garden}${look}`, width });
      try {
        const area = (await tab.locator('[data-scroll-preserve="files"]').boundingBox())!;
        const point = [area.x + 70, area.y + Math.round(area.height * 0.55)] as const;
        const hit = await under(tab, point);
        const asked: string[] = [];
        files.before = ({ method, path }) => void (method === "GET" && /^\/entries\/[^/]+$/.test(path) && asked.push(path.split("/")[2]!));
        await Bun.sleep(400);
        const count = files.items(GARDEN, { sort: "name", direction: "asc" }).length;
        files.add(GARDEN, "Zz danach.txt", 5);
        files.tell(GARDEN);
        if (phone) await until("the change", () => files.reads.length > 0);
        else await tab.getByText(`${count + 1} Einträge`).waitFor();
        await (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
        await until("the press", () => asked.length > 0);
        expect(asked).toEqual([hit!]);
      } finally {
        await context.close();
      }
    });
  });
