import type { Page } from "playwright";
import { pdfFixture } from "./pdf-fixture";

/** The mark of a state in its text: "V07". */
export const stateMark = (state: number) => `V${String(state).padStart(2, "0")}`;

/** The document of `pdfFixture`, whose pages say which state they belong to: "V07 p3" instead of "Page 3". */
export const statePdf = (state: number, pages: number, landscapeEvery = 0) =>
  // as many characters as before, so every offset in the file stays right
  Buffer.from(
    Buffer.from(pdfFixture(pages, landscapeEvery))
      .toString("latin1")
      .replaceAll("(Page ", `(${stateMark(state)} p`),
    "latin1",
  );

/** What a person saw in every frame between `watchPages` and `watched`. */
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

/** Looks at the pages of the viewer `selector` in every frame until `watched` ends it. */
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
        scale: root.querySelector(".k2-lightbox-percent")?.textContent ?? "",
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

export const watched = (page: Page) => page.evaluate(() => (window as unknown as { endWatch: () => Watched }).endWatch());

/** Resolves once the pages in view belong to this state. */
export const stateShows = (page: Page, selector: string, state: number) =>
  page.waitForFunction(
    ([selector, mark]) => {
      const area = document.querySelector(`${selector} .k2-lightbox-pdf`);
      const view = area?.getBoundingClientRect();
      return (
        view &&
        [...area!.querySelectorAll("[data-pdf-page]")].some((sheet) => {
          const box = sheet.getBoundingClientRect();
          return box.bottom > view.top + 1 && box.top < view.bottom - 1 && sheet.textContent?.includes(`${mark} p`);
        })
      );
    },
    [selector, stateMark(state)] as const,
  );

/** Enlarges the pages and scrolls into the middle of page `number`, a little to the right; resolves once that is drawn. */
export const readInside = async (page: Page, selector: string, number: number) => {
  const viewer = page.locator(selector);
  for (let press = 0; press < 3; press++) await viewer.getByRole("button", { name: /^(Zoom in|Vergrößern)$/ }).click();
  await viewer.locator(".k2-lightbox-pdf").evaluate((area, number) => {
    const sheet = area.querySelector(`[data-pdf-page="${number - 1}"]`)!.getBoundingClientRect();
    area.scrollTop += sheet.top - area.getBoundingClientRect().top + sheet.height * 0.4;
    area.scrollLeft += 40;
  }, number);
  await page.waitForFunction(
    ([selector, number]) => {
      const sheet = document.querySelector(`${selector} [data-pdf-page="${Number(number) - 1}"]`);
      const image = sheet?.querySelector("img");
      const width = image?.getBoundingClientRect().width ?? 0;
      return width > 0 && image!.naturalWidth >= Math.floor(width) && sheet!.textContent?.includes(`p${number}`);
    },
    [selector, String(number)] as const,
  );
};
