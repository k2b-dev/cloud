import type { Page } from "playwright";

const places = '[data-k2-part="Empty"], [data-k2-part="Failed"], .k2b-placeholder';

/**
 * What a person sees where a place is empty, failed or not chosen yet: how many motifs, the words (a heading and one
 * sentence, or one line alone), and whether the group stands in the middle of the place that is free under the head.
 * One quiet line beside other content has no motif and is left out.
 */
export const statePlaces = (page: Page) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((state) => state.getClientRects().length > 0 && !state.matches('[data-quiet], [data-variant="inline"]'))
        .map((state) => {
          let port: HTMLElement = state;
          while (port.parentElement && !/auto|scroll/.test(getComputedStyle(port).overflowY)) port = port.parentElement;
          const free = port.getBoundingClientRect();
          const top = state.getBoundingClientRect().top;
          const motifs = [...state.querySelectorAll<SVGElement>('[data-k2-part="Illustration"]')];
          const drawing = motifs[0]?.getBoundingClientRect();
          // everything under the motif: a second sentence or a row of buttons shows here as well
          const words = [...state.querySelectorAll<HTMLElement>(":scope > :not(svg)")];
          const last = words.at(-1)?.getBoundingClientRect();
          const across = drawing ? drawing.x + drawing.width / 2 - (free.x + free.width / 2) : Number.NaN;
          const down = drawing && last ? (drawing.top + last.bottom) / 2 - (top + Math.min(free.bottom, innerHeight)) / 2 : Number.NaN;
          return {
            motifs: motifs.length,
            motif: motifs[0]?.dataset.name,
            words: words.map((element) => element.textContent?.replace(/\s+/g, " ").trim()),
            // on the phone the group stands higher: the page and the state leave room for the floating button
            centred: Math.abs(across) <= 1 && Math.abs(down) <= 64,
          };
        }),
    places,
  );
