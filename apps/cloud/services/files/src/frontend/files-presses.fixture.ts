import type { Browser, Page } from "playwright";
import { GARDEN, usual } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { openFiles } from "./files-shell.fixture";

// What the tests of `Files.presses*` share: a list full of files, and a page that notes since when what stands at the
// point they press.

export const STOOD_MS = 300;
export const DOUBLE_CLICK_MS = 500;
/** The page counts from a little after the frame that draws the rows, when their picture is on the screen. */
export const FRAME_MS = 50;
export const DELAYS = [0, 200, 400];
export const FORMS = [
  ["list", "", 1440],
  ["tiles", "?view=tiles", 1440],
  ["list", "", 390],
  ["tiles", "?view=tiles", 390],
] as const;
export const folder = (number: number) => idOf(0x30000 + number);
export const garden = `/app/files/${GARDEN}`;

/** A chain of folders with many files each, so every press lands on a file, and its download tells what it hit. */
export const chain = () => {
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
    /** The second frame after that. By then the page has noted it too, however slowly the machine draws. */
    __noted: { place: number; focus: number };
    /** The last press as it reached the page: what it was on, and when that had come there. */
    __press: {
      at: number;
      on: { place: string | null; focus: string | null };
      button: boolean;
      since: Window["__since"];
      noted: Window["__since"];
    };
    /** When the page began to be busy, in the test that keeps it so. */
    __busy: number;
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
        const row = element?.closest("tbody tr, [role=listitem]");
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
            requestAnimationFrame(() => requestAnimationFrame(() => (window.__noted[what] = performance.now())));
          }
        before = now;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    [x, y],
  );
export const until = async (what: string, check: () => Promise<boolean> | boolean) => {
  const end = performance.now() + 8_000;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Waited in vain: ${what}`);
    await Bun.sleep(5);
  }
};

export const under = (tab: Page, [x, y]: readonly [number, number]) =>
  tab.evaluate(
    ([left, top]) =>
      document
        .elementFromPoint(left!, top!)
        ?.closest("tbody tr, [role=listitem]")
        ?.querySelector("a[href]")
        ?.getAttribute("href")
        ?.match(/[0-9a-f-]{36}/)?.[0] ?? null,
    [x, y],
  );
/** Follows a link without a pointer, so nothing but the change comes to the point. */
export const follow = (tab: Page, id: string) =>
  tab.evaluate((wanted) => {
    const links = [...document.querySelectorAll<HTMLElement>(`[data-scroll-preserve="files"] a[href^="/app/files/${wanted}"]`)];
    links.find((link) => link.getClientRects().length)!.click();
  }, id);

/** Drops a file into the window, which uploads it. */
export const drop = (tab: Page, name: string) =>
  tab.evaluate((fileName) => {
    const data = new DataTransfer();
    data.items.add(new File(["text"], fileName));
    for (const type of ["dragenter", "dragover", "drop"])
      document
        .querySelector("[data-k2-workspace]")!
        .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  }, name);

/** Opens the folder and tells of each change at a point in the middle of the list, and of the last press there. */
export const openPresses = async (browser: Browser, files: FakeFiles, look: string, width: number) => {
  const changed = new Set<string>();
  const page = await openFiles(browser, files, {
    path: `${garden}${look}`,
    width,
    async before(tab) {
      await tab.exposeFunction("__tell", (what: string) => void changed.add(what));
      // Before anything on the page listens: a press that does not count goes no further than the page's own rule.
      await tab.addInitScript(() => {
        for (const name of ["pointerdown", "keydown"] as const)
          window.addEventListener(name, ({ timeStamp }) => window.__note?.(timeStamp), { capture: true });
      });
    },
  });
  const { tab } = page;
  const area = (await tab.locator('[data-scroll-preserve="files"]').boundingBox())!;
  const point: readonly [number, number] = [area.x + 70, area.y + Math.round(area.height * 0.55)];
  await watch(tab, ...point);
  return { ...page, changed, point };
};
