import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import {
  chain,
  DELAYS,
  DOUBLE_CLICK_MS,
  drop,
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
import { comeBack, prepareShell, stand } from "./files-shell.fixture";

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

/** How long the page is busy in these tests: longer than it takes to press twice, and than new rows must have stood. */
const BUSY_MS = 1_500;
/** Keeps the page busy from the frame that writes other rows, before any picture of them, and tells as that begins. */
const keepBusy = (tab: Page) =>
  tab.evaluate((long) => {
    const { place } = window.__since;
    let begun = false;
    const rows = new MutationObserver(() =>
      requestAnimationFrame(() => {
        // Several changes in one frame ask several times.
        if (begun || window.__since.place === place) return;
        begun = true;
        rows.disconnect();
        window.__busy = performance.now();
        window.__tell("busy");
        const end = window.__busy + long;
        while (performance.now() < end);
      }),
    );
    rows.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }, BUSY_MS);

/** Which files the page asks for, so what a press did something to. Each folder waits for `slow`, each upload for `stored`. */
const asks = (files: FakeFiles) => {
  const seen: { asked: string[]; slow?: Promise<void>; stored?: Promise<void> } = { asked: [] };
  files.before = ({ method, path }) => {
    const id = method === "GET" && path.match(/^\/entries\/([^/]+)$/)?.[1];
    // One that somebody deleted counts too, because the page may still ask for it.
    if (id && files.entries.get(id)?.size !== null) seen.asked.push(id);
    return path.endsWith("/view") ? seen.slow : path.endsWith("/files") ? seen.stored : undefined;
  };
  return seen;
};
/** The file under the last press, and whether it had stood there for long enough. */
const pressedFile = (tab: Page) =>
  tab.evaluate(
    (stood) => {
      const { at, on, noted } = window.__press;
      return { aimed: on.place?.match(/[0-9a-f-]{36}/)?.[0] ?? null, counts: at - noted.place > stood };
    },
    STOOD_MS + 2 * FRAME_MS,
  );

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
          await comeBack(tab);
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
            const drawn = (await tab.evaluate(() => window.__press.noted.place)) - since;
            if (now < STOOD_MS) expect({ pace, stood, asked }).toEqual({ pace, stood, asked: [] });
            else if (now > STOOD_MS + 2 * FRAME_MS + drawn && (now === first || now - first > DOUBLE_CLICK_MS))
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
            "coming back: somebody has added a file": async () => () => {
              files.add(GARDEN, `AA ${99 - above++}.txt`, 5);
              return comeBack(tab);
            },
            "coming back: somebody has deleted this file": async () => {
              const id = (await under(tab, point))!;
              return () => {
                files.entries.delete(id);
                return comeBack(tab);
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
          await comeBack(tab);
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

    test.skipIf(phone)("F2 right after a folder opens does nothing, and works once its entries have stood", async () => {
      const files = chain();
      const { tab, context, changed } = await openPresses(browser, files, look, width);
      try {
        const lines: string[] = [];
        for (const [index, delay] of DELAYS.entries()) {
          changed.clear();
          await follow(tab, folder(index + 1));
          await tab.waitForURL(`**/app/files/${folder(index + 1)}*`);
          // settled: the key comes right after the focus has come to the first entry
          await until("the focus", () => changed.has("focus"));
          await Bun.sleep(delay);
          await tab.keyboard.press("F2");
          const stood = await tab.evaluate(() => window.__press.at - window.__since.focus);
          await Bun.sleep(200);
          const opened = (await tab.getByRole("dialog").count()) > 0;
          lines.push(`${Math.round(stood)} ms after the focus, ${opened ? "opens" : "nothing"}`);
          if (stood < STOOD_MS) expect({ delay, stood, opened }).toEqual({ delay, stood, opened: false });
          if (!opened) {
            await Bun.sleep(400);
            await tab.keyboard.press("F2");
          }
          await tab.getByRole("dialog").waitFor();
          await tab.keyboard.press("Escape");
          await tab.getByRole("dialog").waitFor({ state: "detached" });
        }
        console.info(`${form} ${width} F2 | ${lines.join(" | ")}`);
      } finally {
        await context.close();
      }
    });

    test.skipIf(phone)("after a drag, the next click counts for what it is on, and not before that has stood", async () => {
      const files = chain();
      const { tab, context, changed, point } = await openPresses(browser, files, look, width);
      try {
        // Safari tells of the click after a drag without a `pointerdown`.
        await tab.evaluate(() => window.addEventListener("mousedown", ({ timeStamp }) => window.__note?.(timeStamp), { capture: true }));
        const seen = asks(files);
        /** The middle of the entry before the one under the pointer. */
        const [x, y] = await tab.evaluate(([left, top]) => {
          const links = [...document.querySelectorAll('[data-scroll-preserve="files"] :is(tbody tr, [role=listitem])')];
          const at = links.indexOf(document.elementFromPoint(left!, top!)!.closest("tbody tr, [role=listitem]")!);
          const box = links[at - 1]!.getBoundingClientRect();
          return [box.x + 70, box.y + box.height / 2] as const;
        }, point);
        const drag = async (fromX: number, fromY: number) => {
          await tab.mouse.move(fromX, fromY);
          await tab.mouse.down();
          for (const step of [15, 30, 45]) await tab.mouse.move(fromX + step, fromY + step);
          await tab.mouse.up();
          await Bun.sleep(700);
          await stand(tab);
          seen.asked = [];
        };
        const counts = async (what: string, at: readonly [number, number]) => {
          const aimed = await under(tab, at);
          await tab.mouse.click(...at);
          await until(what, () => seen.asked.length > 0);
          expect({ what, asked: seen.asked }).toEqual({ what, asked: [aimed!] });
          await Bun.sleep(600);
        };
        await drag(...point);
        await counts("another file", [x, y]);
        await settled(tab);
        const storage = (await tab.locator("nav a[href^='/app/files/']").last().boundingBox())!;
        await drag(storage.x + 30, storage.y + storage.height / 2);
        await counts("a file after a storage", point);
        await drag(...point);
        await tab.getByRole("button", { name: "Neu", exact: true }).click();
        await tab.getByRole("menuitem", { name: "Neuer Ordner" }).waitFor();
        await tab.keyboard.press("Escape");
        await tab.getByRole("menu").waitFor({ state: "detached" });
        // What was dragged comes to lie under the pointer.
        let early = 0;
        for (let round = 0; round < 6 && early < 2; round++) {
          await drag(x, y);
          await tab.mouse.move(...point);
          changed.clear();
          files.add(GARDEN, `AA ${9 - round}.txt`, 5);
          await comeBack(tab);
          // settled: the press comes right after the change
          await until("the change", () => changed.has("place"));
          await tab.mouse.click(...point);
          await Bun.sleep(200);
          const stood = await tab.evaluate(() => window.__press.at - window.__since.place);
          if (stood >= STOOD_MS) continue;
          early++;
          expect({ stood, asked: seen.asked }).toEqual({ stood, asked: [] });
          await stand(tab);
          await Bun.sleep(400);
          await counts("the dragged file, once it has stood", point);
        }
        expect(early).toBeGreaterThan(0);
        await drag(...point);
        await tab.locator("nav a[href^='/app/files/']").last().click();
        await tab.waitForURL((url) => !url.pathname.includes(GARDEN));
      } finally {
        await context.close();
      }
    });

    // In WebKit a tap of Playwright gets its time only when the page hears of it, so there it never comes too early.
    test.skipIf(phone && browserName === "webkit")(
      "while the page is busy with new rows, a press at what the screen still shows does nothing, and the next one counts",
      async () => {
        const files = chain();
        const { tab, context, changed, point } = await openPresses(browser, files, look, width);
        const press = () => (phone ? tab.touchscreen.tap(...point) : tab.mouse.click(...point));
        try {
          const seen = asks(files);
          for (const [what, delay] of [
            ["an upload ends", 350],
            ["an upload ends", 800],
            ["a folder opens", 350],
            ["a folder opens", 800],
          ] as const) {
            const wait = Promise.withResolvers<void>();
            if (what === "a folder opens") {
              seen.slow = wait.promise;
              await follow(tab, folder(delay === 350 ? 1 : 2));
            } else {
              seen.stored = wait.promise;
              await drop(tab, `AA ${delay}.txt`);
              await tab.getByText(`„AA ${delay}.txt“ wird hochgeladen`).waitFor();
            }
            if (!phone) await tab.mouse.move(...point);
            await Bun.sleep(550);
            await keepBusy(tab);
            changed.clear();
            seen.asked = [];
            wait.resolve();
            // settled: the press comes while the page is busy with what has just changed
            await until(`${what}: the change`, () => changed.has("busy"));
            await Bun.sleep(delay);
            await press();
            const busy = await tab.evaluate(() => window.__press.at - window.__busy);
            console.info(`${form} ${width} busy | ${what} | pressed after ${Math.round(busy)} ms of it`);
            // Later than that the picture may be there, and the press would test nothing.
            expect(busy).toBeGreaterThan(0);
            expect(busy).toBeLessThan(BUSY_MS);
            await Bun.sleep(700);
            await settled(tab);
            await stand(tab);
            expect({ what, delay, asked: seen.asked }).toEqual({ what, delay, asked: [] });
            const hit = await under(tab, point);
            await press();
            await until("the next press", () => seen.asked.length > 0);
            expect({ what, delay, asked: seen.asked }).toEqual({ what, delay, asked: [hit!] });
            await Bun.sleep(600);
          }
        } finally {
          await context.close();
        }
      },
    );
  });
