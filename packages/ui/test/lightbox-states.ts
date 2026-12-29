import type { Page } from "playwright";
import { browserName } from "./browser";
import { pdfFixture } from "./pdf-fixture";

/**
 * A style for the page of a test: WebKit draws the blur of the floating bars there without a graphics card, which takes
 * 70 ms a frame instead of 16. The bars keep their place, their size, their ground and a layer of their own.
 */
export const quickBars =
  browserName === "webkit"
    ? "<style>.k2-lightbox[data-floating] :is(.k2-lightbox-leave, .k2-lightbox-name, .k2-lightbox-actions, .k2-lightbox-tools, .k2-lightbox-strip, .k2-lightbox-search, .k2-lightbox-arrow, .k2-lightbox-panel) { -webkit-backdrop-filter: none !important; will-change: transform }</style>"
    : "";

/** The mark of a state in its text: "V07". */
export const stateMark = (state: number) => `V${String(state).padStart(2, "0")}`;

/** The document of `pdfFixture`, whose pages say which state they belong to: "V07 p3" instead of "Page 3". */
export const statePdf = (state: number, pages: number, landscapeEvery?: number, lines?: number) =>
  // as many characters as before, so every offset in the file stays right
  Buffer.from(
    Buffer.from(pdfFixture(pages, landscapeEvery, lines))
      .toString("latin1")
      .replaceAll("(Page ", `(${stateMark(state)} p`),
    "latin1",
  );

/** What a person saw in every frame between `watchPages` and `watchedPages`. */
export type Watched = {
  frames: number;
  /** Frames in which a page in view was not drawn, no page was in view, or a loading state or a notice showed. */
  bare: string[];
  /** Frames in which pages of two states stood in view together. */
  mixed: string[];
  /** The page at the upper edge, how far it lies above the edge and beside the left one in pixels, and the scale. */
  places: { page: number; above: number; beside: number; scale: string; jump: string }[];
  /** The states that showed, in their order. */
  states: string[];
};

/** Looks at the pages of the viewer `selector` in every frame until `watchedPages` ends it. */
export const watchPages = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const seen: Watched = { frames: 0, bare: [], mixed: [], places: [], states: [] };
    let frame = 0;
    const look = () => {
      frame = requestAnimationFrame(look);
      seen.frames++;
      const root = document.querySelector(selector);
      const area = root?.querySelector(".k2-lightbox-pdf");
      if (!root || !area) return void seen.bare.push(`${seen.frames}: no pages`);
      if (root.querySelector(".k2-lightbox-notice, .k2-lightbox-content:not([data-state=ready])"))
        return void seen.bare.push(`${seen.frames}: loading or failed`);
      const view = area.getBoundingClientRect();
      const inView = [...area.querySelectorAll<HTMLElement>("[data-pdf-page]")].filter((sheet) => {
        const box = sheet.getBoundingClientRect();
        return box.bottom > view.top + 1 && box.top < view.bottom - 1;
      });
      const first = inView[0];
      if (!first) return void seen.bare.push(`${seen.frames}: no page in view`);
      for (const sheet of inView) {
        const image = sheet.querySelector("img");
        if (!image?.complete || !image.naturalWidth || image.getBoundingClientRect().width < 2)
          seen.bare.push(`${seen.frames}: page ${Number(sheet.dataset.pdfPage) + 1} is not drawn`);
      }
      const marks = new Set(inView.map((sheet) => /V\d\d/.exec(sheet.querySelector(".k2-lightbox-pdf-text")?.textContent ?? "")?.[0]));
      if (marks.size > 1) seen.mixed.push(`${seen.frames}: ${[...marks].join(" and ")}`);
      const mark = [...marks][0] ?? "no text";
      if (seen.states.at(-1) !== mark) seen.states.push(mark);
      const box = first.getBoundingClientRect();
      const now = {
        page: Number(first.dataset.pdfPage) + 1,
        above: Math.round(view.top - box.top),
        beside: Math.round(view.left - box.left),
        scale: root.querySelector(".k2-lightbox-percent")?.textContent?.replace(/\s/g, "") ?? "",
        jump: root.querySelector<HTMLInputElement>(".k2-lightbox-jump")?.value ?? "",
      };
      const last = seen.places.at(-1);
      if (JSON.stringify(last) !== JSON.stringify(now)) seen.places.push(now);
    };
    look();
    Object.assign(window, {
      endWatch: () => {
        cancelAnimationFrame(frame);
        return seen;
      },
    });
  }, selector);

export const watchedPages = (page: Page) => page.evaluate(() => (window as unknown as { endWatch: () => Watched }).endWatch());

/**
 * Resolves once this state is drawn and nothing else shows: its text can stand on a page before the page itself, and the
 * placeholder of a first opening stays for its shortest time over the drawn pages.
 */
export const stateShows = (page: Page, selector: string, state: number) =>
  page.waitForFunction(
    ([selector, mark]) => {
      const area = document.querySelector(
        `${selector} .k2-lightbox-content[data-state=ready]:not(:has(.k2-lightbox-notice)) .k2-lightbox-pdf`,
      );
      const view = area?.getBoundingClientRect();
      if (!area || !view) return false;
      const inView = [...area.querySelectorAll("[data-pdf-page]")].filter((sheet) => {
        const box = sheet.getBoundingClientRect();
        return box.bottom > view.top + 1 && box.top < view.bottom - 1;
      });
      return inView.length > 0 && inView.every((sheet) => sheet.querySelector("img") && sheet.textContent?.includes(`${mark} p`));
    },
    [selector, stateMark(state)] as const,
  );

/** Enlarges the pages and scrolls into the middle of page `number`, a little to the right; resolves once all in view is sharp. */
export const readInside = async (page: Page, selector: string, number: number) => {
  const viewer = page.locator(selector);
  // on a phone the scale has no button of its own
  const larger = viewer.getByRole("button", { name: /^(Zoom in|Vergrößern)$/ });
  for (let press = 0; press < 4; press++) await ((await larger.count()) ? larger.click() : page.keyboard.press("+"));
  await viewer.locator(".k2-lightbox-pdf").evaluate((area, number) => {
    const sheet = area.querySelector(`[data-pdf-page="${number - 1}"]`)!.getBoundingClientRect();
    area.scrollTop += sheet.top - area.getBoundingClientRect().top + sheet.height * 0.4;
    area.scrollLeft += 40;
  }, number);
  await page.waitForFunction(
    ([selector, number]) => {
      const area = document.querySelector(`${selector} .k2-lightbox-pdf`)!;
      const view = area.getBoundingClientRect();
      const inView = [...area.querySelectorAll<HTMLElement>("[data-pdf-page]")].filter((sheet) => {
        const box = sheet.getBoundingClientRect();
        return box.bottom > view.top + 1 && box.top < view.bottom - 1;
      });
      return (
        inView[0]?.dataset.pdfPage === String(number - 1) &&
        inView.every((sheet) => {
          const image = sheet.querySelector("img");
          const width = image?.getBoundingClientRect().width ?? 0;
          return width > 0 && image!.naturalWidth >= Math.floor(width) && /V\d\d/.test(sheet.textContent ?? "");
        })
      );
    },
    [selector, number] as const,
  );
};
