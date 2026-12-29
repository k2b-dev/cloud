import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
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
    __press: { at: number; on: { place: string | null; focus: string | null }; since: Window["__since"]; noted: Window["__since"] };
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
        window.__press = { at, on: seen(), since: { ...window.__since }, noted: { ...window.__noted } };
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
  async "an upload ends, and Stop goes away"({ tab, files, round, key }) {
    const wait = Promise.withResolvers<void>();
    files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
    // The focus follows the new file, each time to the other end of the list.
    const name = key && round === 1 ? "AA 1.txt" : `Zz ${round}.txt`;
    await drop(tab, name);
    await tab.getByText(`„${name}“ wird hochgeladen`).waitFor();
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
  async "a dialog closes"({ tab }) {
    await tab.keyboard.press("F2");
    const cancel = tab.getByRole("dialog").getByRole("button", { name: "Abbrechen" });
    await cancel.focus();
    return () => cancel.press("Enter");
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
  "a dialog closes",
];
/** The dialog covers the rows, so only the focus comes to one of them. */
const BY_KEY_ONLY = ["a dialog closes"];

for (const [form, look, width] of [
  ["list", "", 1440],
  ["tiles", "?view=tiles", 1440],
  ["list", "", 390],
  ["tiles", "?view=tiles", 390],
] as const)
  describe(`A press after a change, ${form} at ${width} px`, () => {
    const phone = width < 600;
    const run = async (name: string, key: boolean) => {
      const files = chain();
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
      const lines: string[] = [];
      try {
        const area = (await tab.locator('[data-scroll-preserve="files"]').boundingBox())!;
        let point: readonly [number, number] = [area.x + 70, area.y + Math.round(area.height * 0.55)];
        await watch(tab, ...point);
        for (const [round, delay] of DELAYS.entries()) {
          if (key)
            await tab.evaluate(() => {
              const links = [...document.querySelectorAll<HTMLElement>('[data-scroll-preserve="files"] a[href*="/content"]')];
              links.filter((link) => link.getClientRects().length)[2 + 1]!.focus();
            });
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
          const { at, on, since, noted } = await tab.evaluate(() => window.__press);
          const stood = at - since[what];
          const hit = on[what]?.match(/[0-9a-f-]{36}/)?.[0];
          await Bun.sleep(150);
          // A folder counts when it is one of those in this list: the page reads its own folder again by itself.
          const list = files.entries.get(hit ?? "")?.parent;
          const asked = seen.filter(({ id, view }) => !view || (list && files.entries.get(id)?.parent === list)).map(({ id }) => id);
          lines.push(`${delay} ms: ${Math.round(stood)} ms after the change, ${asked.length ? "acts" : "nothing"}`);
          if (stood < STOOD_MS) expect({ name, delay, stood, asked }).toEqual({ name, delay, stood, asked: [] });
          else if (at - noted[what] > STOOD_MS + FRAME_MS && hit)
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
    for (const name of Object.keys(changes).filter((name) => !BY_KEY_ONLY.includes(name)))
      test(`by ${phone ? "finger" : "mouse"}: ${name}`, () => run(name, false));
    for (const name of FOCUS) test(`by key: ${name}`, () => run(name, true));

    test("pressed again and again, a file counts soon; the second half of a double click never does", async () => {
      const files = chain();
      const { tab, context } = await openFiles(browser, files, { path: `${garden}${look}`, width });
      try {
        const area = (await tab.locator('[data-scroll-preserve="files"]').boundingBox())!;
        const point = [area.x + 70, area.y + Math.round(area.height * 0.55)] as const;
        const changed = new Set<string>();
        await tab.exposeFunction("__tell", (what: string) => void changed.add(what));
        await watch(tab, ...point);
        await tab.evaluate(() => window.addEventListener("pointerdown", ({ timeStamp }) => window.__note?.(timeStamp), { capture: true }));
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
        const { since } = await change();
        const [first, second] = [await pressAt(since, 220), await pressAt(since, 370)];
        await Bun.sleep(150);
        if (first < STOOD_MS && second - first < DOUBLE_CLICK_MS) expect({ first, second, asked }).toEqual({ first, second, asked: [] });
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
