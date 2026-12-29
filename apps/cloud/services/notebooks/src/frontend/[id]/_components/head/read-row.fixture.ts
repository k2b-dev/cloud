import type { Page } from "playwright";

const paragraph = "The crew keeps the paths free and tells the office about changes before leaving. ".repeat(6);
const paragraphs = (count: number) => Array(count).fill(paragraph).join("\n\n");
/** The row in the middle of the note that somebody reads while others write. */
export const READ_ROW = "Here is what I read.";
export const READ_NOTE = [
  "# Plan",
  "Everyone who helps is on the list.",
  `## One\n\n${paragraphs(7)}`,
  `## Two\n\n${paragraphs(5)}`,
  READ_ROW,
  paragraphs(5),
  `## Three\n\n${paragraphs(9)}`,
].join("\n\n");

const LONG = "One that got so many words from somebody else that it takes a second line on every page, also on a very wide one "
  .repeat(2)
  .trim();
/** What the other person does, one after the other: the words that go, and the words that come in their place. */
export const WRITTEN_BY_OTHERS = [
  { does: "a heading at the end", old: /$/, now: "\n\n## Four\n\nText.", shows: "Four" },
  { does: "a heading above", old: "## One", now: "## Zero\n\n## One", shows: "Zero" },
  { does: "a heading below", old: "## Three", now: "## Between\n\n## Three", shows: "Between" },
  { does: "removes one", old: "## Zero\n\n", now: "", shows: null },
  { does: "one gets two lines", old: "## One", now: `## ${LONG}`, shows: "One that got" },
  { does: "the title gets two lines", old: "# Plan", now: `# Plan ${LONG}`, shows: null },
] as const;

type Watched = Window & { readRow?: { tops: number[]; stop: () => void } };

/**
 * Notes where the row stands in every picture the browser paints: a box that changes its size in each frame has its
 * observer run after the frame's own code, right before the paint.
 */
export const watchReadRow = (page: Page, rows: string) =>
  page.evaluate(
    ({ rows, words }) => {
      const tops: number[] = [];
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;left:0;top:0;height:1px;width:1px;visibility:hidden";
      document.body.append(box);
      const row = () => [...document.querySelectorAll(rows)].find((element) => element.textContent === words);
      const sizes = new ResizeObserver(() => {
        const top = row()?.getBoundingClientRect().top;
        tops.push(top === undefined ? Number.NaN : Math.round(top));
      });
      sizes.observe(box);
      let frame = 0;
      const next = () => {
        box.style.width = box.style.width === "1px" ? "2px" : "1px";
        frame = requestAnimationFrame(next);
      };
      next();
      (window as Watched).readRow = {
        tops,
        stop: () => {
          cancelAnimationFrame(frame);
          sizes.disconnect();
          box.remove();
        },
      };
    },
    { rows, words: READ_ROW },
  );

/** The places of the row since the last call, each one once, in their order. */
export const readRowPlaces = (page: Page) =>
  page.evaluate(() => {
    const { tops } = (window as Watched).readRow!;
    return tops.splice(0).filter((top, index, all) => index === 0 || top !== all[index - 1]);
  });

/** A scroll counts as the person's own move for a moment; after it, the page is at rest. */
export const atRest = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));
