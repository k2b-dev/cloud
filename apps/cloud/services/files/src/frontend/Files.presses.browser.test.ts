import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { GARDEN, usual } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { openFiles, prepareShell } from "./files-shell.fixture";

// A press counts only for something that has stood at its place, or had the focus, for 300 ms. Each way in which the
// rows can change, against a press right after the change, 200 ms and 400 ms later: by mouse, finger and key.

setDefaultTimeout(120_000);
let browser: Browser;
beforeAll(async () => {
  [browser] = await Promise.all([launchBrowser(), prepareShell()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const STOOD_MS = 300;
const DOUBLE_CLICK_MS = 500;
/** Well before a finger that is held opens the menu of its row. */
const MENU_MS = 450;
/** A browser tells of a scroll a frame after it has moved the rows, so the page notes them that much later than this test. */
const FRAME_MS = 50;
const DELAYS = [0, 200, 400];
const folder = (number: number) => idOf(0x30000 + number);
const garden = `/app/files/${GARDEN}`;

/** A chain of folders with many files each, so every press lands on a file, and its download tells what it hit. */
const chain = () => {
  const files = usual();
  for (let level = 0; level <= DELAYS.length; level++) {
    const parent = level === 0 ? GARDEN : folder(level);
    if (level < DELAYS.length) files.add(parent, "Weiter", null, { id: folder(level + 1) });
    // Long enough that the list draws only a part of it, and an entry can come far outside of that.
    for (let index = 0; index < 150; index++)
      files.add(parent, `Blatt ${level}-${index}.txt`, 100 + ((index * 37) % 61), { id: idOf(0x40000 + level * 0x100 + index) });
  }
  return files;
};

declare global {
  interface Window {
    __point: { x: number; y: number };
    /** When something else came to stand at the point, or the focus came to another entry. */
    __since: { place: number; focus: number };
    /** The end of the frame after that. By then the page has noted it too, however busy it is. */
    __noted: { place: number; focus: number };
    /** The last press as it reached the page: what it was on, and when that had come there. */
    __press: {
      at: number;
      on: { place: string | null; focus: string | null };
      button: boolean;
      since: Window["__since"];
      noted: Window["__since"];
    };
    __note?: (at: number) => void;
    /** Tells the test of a change in the frame it shows, also when the page is busy after that. */
    __tell: (what: string) => void;
  }
}
/** Notes from outside, frame by frame, since when the same entry stands at the point and has the focus. */
const watch = (tab: Page, x: number, y: number) =>
  tab.evaluate(
    ([left, top]) => {
      const idIn = (element: Element | null) => {
        const row = element?.closest("tbody tr, .k2-tile, .k2-row");
        return row ? (row.querySelector("a[href]")?.getAttribute("href") ?? null) : (element?.closest("a, button")?.textContent ?? null);
      };
      window.__point = { x: left!, y: top! };
      window.__since = { place: performance.now(), focus: performance.now() };
      window.__noted = { ...window.__since };
      const seen = () => ({
        place: idIn(document.elementFromPoint(window.__point.x, window.__point.y)),
        focus: idIn(document.activeElement),
      });
      window.__note = (at) => {
        const button = !!document.elementFromPoint(window.__point.x, window.__point.y)?.closest("button");
        window.__press = { at, on: seen(), button, since: { ...window.__since }, noted: { ...window.__noted } };
      };
      let before = seen();
      const look = () => {
        const now = seen();
        // On its way from one entry to the next the focus stands on none.
        now.focus ??= before.focus;
        for (const what of ["place", "focus"] as const)
          if (now[what] !== before[what]) {
            window.__since[what] = performance.now();
            window.__noted[what] = Number.POSITIVE_INFINITY;
            window.__tell(what);
            requestAnimationFrame(() => setTimeout(() => (window.__noted[what] = performance.now())));
          }
        before = now;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    [x, y],
  );
const until = async (what: string, check: () => Promise<boolean> | boolean) => {
  const end = performance.now() + 8_000;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Waited in vain: ${what}`);
    await Bun.sleep(5);
  }
};

type Turn = { tab: Page; files: FakeFiles; point: readonly [number, number]; round: number; key: boolean };
/** Prepares the change and returns what lets it happen. */
type Change = (turn: Turn) => Promise<() => unknown>;

const under = (tab: Page, [x, y]: readonly [number, number]) =>
  tab.evaluate(
    ([left, top]) =>
      document
        .elementFromPoint(left!, top!)
        ?.closest("tr, .k2-tile, .k2-row")
        ?.querySelector("a[href]")
        ?.getAttribute("href")
        ?.match(/[0-9a-f-]{36}/)?.[0] ?? null,
    [x, y],
  );
/** Follows a link without a pointer, so nothing but the change comes to the point. */
const follow = (tab: Page, id: string) =>
  tab.evaluate((wanted) => {
    const links = [...document.querySelectorAll<HTMLElement>(`[data-scroll-preserve="files"] a[href^="/app/files/${wanted}"]`)];
    links.find((link) => link.getClientRects().length)!.click();
  }, id);
const holdViews = (files: FakeFiles) => {
  const wait = Promise.withResolvers<void>();
  files.before = ({ path }) => (path.endsWith("/view") ? wait.promise : undefined);
  return () => {
    files.before = () => {};
    wait.resolve();
  };
};
const order = async (tab: Page, label: string) => {
  await tab.getByRole("button", { name: "Mehr", exact: true }).press("Enter");
  await tab.getByRole("menuitemradio", { name: label }).press("Enter");
  await tab.getByRole("menu").waitFor({ state: "detached" });
};
const drop = (tab: Page, name: string) =>
  tab.evaluate((fileName) => {
    const data = new DataTransfer();
    data.items.add(new File(["text"], fileName));
    for (const type of ["dragenter", "dragover", "drop"])
      document
        .querySelector("[data-k2-workspace]")!
        .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  }, name);

const changes: Record<string, Change> = {
  async "a slow folder opens"({ tab, files, round }) {
    const arrive = holdViews(files);
    await follow(tab, folder(round + 1));
    return arrive;
  },
  async "another order arrives"({ tab, files, round }) {
    const arrive = holdViews(files);
    await order(tab, ["Größe", "Name", "Größe"][round]!);
    return arrive;
  },
  async "Back shows the folder before"({ tab, round }) {
    if (round === 0)
      for (let level = 1; level <= DELAYS.length; level++) {
        await follow(tab, folder(level));
        await tab.waitForURL(`**/app/files/${folder(level)}*`);
        await settled(tab);
      }
    return () => tab.evaluate(() => history.back());
  },
  async "somebody else adds a file above"({ files, round }) {
    return () => {
      files.add(GARDEN, `AA ${9 - round}.txt`, 5);
      files.tell(GARDEN);
    };
  },
  async "somebody else removes this file"({ tab, files, point, key }) {
    const focused = () => tab.evaluate(() => document.activeElement?.getAttribute("href")?.match(/[0-9a-f-]{36}/)?.[0]);
    const id = (key ? await focused() : await under(tab, point))!;
    return () => {
      files.entries.delete(id);
      files.tell(GARDEN);
    };
  },
  async "an upload ends, and Stop goes away"({ tab, files, round }) {
    const wait = Promise.withResolvers<void>();
    files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
    // At the end of the list, far below what a key press starts from.
    await drop(tab, `Zz ${round}.txt`);
    await tab.getByText(`„Zz ${round}.txt“ wird hochgeladen`).waitFor();
    return wait.resolve;
  },
  async "a failure goes away with its Retry"({ tab, files }) {
    files.before = ({ path }) => (path.endsWith("/view") ? "offline" : undefined);
    files.tell(GARDEN);
    await tab.locator('[data-slot="below"]').waitFor();
    return () => {
      files.before = () => {};
      files.tell(GARDEN);
    };
  },
  async "the view changes"({ tab }) {
    const view = tab.getByRole("button", { name: /^Als (Kacheln|Liste) zeigen$/ });
    await view.focus();
    return () => view.press("Enter");
  },
};
/** The changes that take the row under the list away: there the press is meant for its button. */
const BELOW = ["an upload ends, and Stop goes away", "a failure goes away with its Retry"];
/** What moves the focus by itself. */
const FOCUS = [
  "a slow folder opens",
  "Back shows the folder before",
  "somebody else removes this file",
  "an upload ends, and Stop goes away",
];

for (const [form, look, width] of [
  ["list", "", 1440],
  ["tiles", "?view=tiles", 1440],
  ["list", "", 390],
  ["tiles", "?view=tiles", 390],
] as const)
  describe(`A press after a change, ${form} at ${width} px`, () => {
    const phone = width < 600;
    /** Opens the folder and tells of each change at a point in the middle of the list, and of the last press there. */
    const open = async (files: FakeFiles) => {
      const page = await openFiles(browser, files, { path: `${garden}${look}`, width });
      const { tab } = page;
      const changed = new Set<string>();
      await tab.exposeFunction("__tell", (what: string) => void changed.add(what));
      // Before anything on the page listens: a press that does not count goes no further than the page's own rule.
      await tab.addInitScript(() => {
        for (const name of ["pointerdown", "keydown"] as const)
          window.addEventListener(name, ({ timeStamp }) => window.__note?.(timeStamp), { capture: true });
      });
      await tab.reload();
      await tab.waitForSelector("body[data-ready]", { state: "attached" });
      await settled(tab);
      const area = (await tab.locator('[data-scroll-preserve="files"]').boundingBox())!;
      const point: readonly [number, number] = [area.x + 70, area.y + Math.round(area.height * 0.55)];
      await watch(tab, ...point);
      return { ...page, changed, point };
    };
    const run = async (name: string, key: boolean) => {
      const files = chain();
      const page = await open(files);
      const { tab, changed } = page;
      let { point } = page;
      const lines: string[] = [];
      try {
        for (const [round, delay] of DELAYS.entries()) {
          if (key) {
            await tab.locator('[data-scroll-preserve="files"]').evaluate((column) => column.scrollTo(0, 0));
            await settled(tab);
            await tab.evaluate(() => {
              const links = [...document.querySelectorAll<HTMLElement>('[data-scroll-preserve="files"] a[href*="/content"]')];
              links.filter((link) => link.getClientRects().length)[2 + 1]!.focus();
            });
            await settled(tab);
          }
          const happen = await changes[name]!({ tab, files, point, round, key });
          if (!key && BELOW.includes(name)) {
            const box = (await tab.locator('[data-slot="below"] button').filter({ visible: true }).last().boundingBox())!;
            point = [box.x + box.width / 2, box.y + box.height / 2];
            await tab.evaluate(([x, y]) => Object.assign(window.__point, { x, y }), point);
          }
          if (!phone && !key) await tab.mouse.move(...point);
          await Bun.sleep(550);
          const what = key ? "focus" : "place";
          changed.clear();
          const happened = happen();
          // What the press is for shows itself by the request it makes.
          const seen: { id: string; view: boolean }[] = [];
          const answer = files.before;
          files.before = (request) => {
            const [, id, view] = (request.method === "GET" && request.path.match(/^\/entries\/([0-9a-f-]{36})(\/view)?$/)) || [];
            if (id) seen.push({ id, view: view !== undefined });
            return answer(request);
          };
          await until(`${name}: the change`, () => changed.has(what));
          await Bun.sleep(delay);
          if (key) await tab.keyboard.press("Enter");
          else if (phone) await tab.touchscreen.tap(...point);
          else await tab.mouse.click(...point);
          await happened;
          const { at, on, button, since, noted } = await tab.evaluate(() => window.__press);
          const stood = at - since[what];
          const hit = on[what]?.match(/[0-9a-f-]{36}/)?.[0];
          await Bun.sleep(150);
          // A folder counts when it is one of those in this list: the page reads its own folder again by itself.
          const list = files.entries.get(hit ?? "")?.parent;
          const asked = seen.filter(({ id, view }) => !view || (list && files.entries.get(id)?.parent === list)).map(({ id }) => id);
          lines.push(`${delay} ms: ${Math.round(stood)} ms after the change, ${asked.length ? "acts" : "nothing"}`);
          if (stood < STOOD_MS) expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [] });
          // On a phone the button of a row's menu stands where Stop stood: that one opens the menu.
          else if (at - noted[what] > STOOD_MS + FRAME_MS && hit && (key || !button))
            expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [hit] });
          files.before = answer;
          const opened = asked.find((id) => files.entries.get(id)?.size === null);
          if (opened) {
            await tab.waitForURL(`**/${opened}*`);
            await tab.evaluate(() => history.back());
            await until("the folder from before", () =>
              tab.evaluate((id) => !!document.querySelector(`:is(tbody, [role=listitem]) a[href*="${id}"]`), opened),
            );
            await settled(tab);
          }
        }
        console.info(`${form} ${width} ${key ? "key" : phone ? "finger" : "mouse"} | ${name} | ${lines.join(" | ")}`);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context.close();
      }
    };
    for (const name of Object.keys(changes)) test(`by ${phone ? "finger" : "mouse"}: ${name}`, () => run(name, false));
    for (const name of FOCUS) test(`by key: ${name}`, () => run(name, true));

    test("pressed again and again, a file counts soon; the second half of a double click never does", async () => {
      const files = chain();
      const { tab, context, changed, point } = await open(files);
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

    // Only Chromium lets a test hold a finger down. The click comes after the finger is up, and a change can come between.
    test.skipIf(!phone || browserName !== "chromium")(
      "a finger does something only to the file it went down on, whenever a change comes",
      async () => {
        const files = chain();
        const { tab, context, point } = await open(files);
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
                await Bun.sleep(550);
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
      const { tab, context, changed, point } = await open(files);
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
