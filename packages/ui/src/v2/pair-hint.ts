/**
 * The tip of a cell with two texts: both in full, separated, while one of them is cut or has no room at all, else no words,
 * which opens no tip. Measured when the pointer comes, so a long table pays nothing for it.
 */
export function hintPair(cell: HTMLElement) {
  const texts = [...cell.children].filter((text): text is HTMLElement => text instanceof HTMLElement);
  const cut = (element: HTMLElement) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1;
  const [first, second] = texts;
  // without room for some of its letters the second text falls under the first, out of sight
  const gone =
    first !== undefined &&
    second !== undefined &&
    getComputedStyle(cell).display === "flex" &&
    second.getBoundingClientRect().top >= first.getBoundingClientRect().bottom;
  const hidden = gone || texts.some((text) => cut(text) || [...text.querySelectorAll<HTMLElement>(".k2-row-open, .k2-text")].some(cut));
  const words = texts.map((text) => text.textContent?.trim()).filter(Boolean);
  cell.dataset.k2Tip = hidden ? words.join(" · ") : "";
}
