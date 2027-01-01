/** What a person does not read as text here: a picture with its initials or its type, and words for one sense alone. */
const WORDLESS = '[role="img"], [aria-hidden="true"], .k2-hidden-text';

/** The words that a text shows, with a space where its parts stand in boxes of their own, such as a label and a name. */
const wordsOf = (node: Node): string => {
  if (node instanceof Text) return node.data;
  if (!(node instanceof HTMLElement) || node.matches(WORDLESS)) return " ";
  const { display } = getComputedStyle(node);
  if (display === "none") return " ";
  const words = [...node.childNodes].map(wordsOf).join("");
  return display === "inline" || display === "contents" ? words : ` ${words} `;
};

/** Whether this box ends its words with "…" now: a line of the cell, or a part that cuts its own words, such as a label. */
const cuts = (element: HTMLElement) =>
  element.clientWidth > 0 &&
  element.scrollWidth > element.clientWidth + 1 &&
  getComputedStyle(element).textOverflow === "ellipsis" &&
  !element.closest(WORDLESS);

/**
 * What has words in its tip only while they are cut: two texts of a table's cell, the name of a group, the button that
 * folds the group and says that name, a sum in its head.
 */
export const CUT = ".k2-cell-lines[data-pair], .k2-group-label, .k2-group-toggle, .k2-group-sum";

/**
 * The tip of such a text: in full, two texts separated, while one of them is cut or has no room at all, else no words,
 * which opens no tip. Measured when the pointer comes, so a long table pays nothing for it.
 */
export function hintCut(cell: HTMLElement) {
  if (!cell.matches(".k2-cell-lines")) {
    const text = cell.matches(".k2-group-toggle") ? (cell.parentElement?.querySelector<HTMLElement>(".k2-group-label") ?? cell) : cell;
    cell.dataset.k2Tip = cuts(text) ? wordsOf(text).replace(/\s+/g, " ").trim() : "";
    return;
  }
  const texts = [...cell.children].filter((text): text is HTMLElement => text instanceof HTMLElement);
  const [first, second] = texts;
  // without room for some of its letters the second text falls under the first, out of sight
  const gone =
    first !== undefined &&
    second !== undefined &&
    getComputedStyle(cell).display === "flex" &&
    second.getBoundingClientRect().top >= first.getBoundingClientRect().bottom;
  const hidden = gone || texts.some((text) => [text, ...text.querySelectorAll<HTMLElement>("*")].some(cuts));
  const words = texts.map((text) => wordsOf(text).replace(/\s+/g, " ").trim()).filter(Boolean);
  cell.dataset.k2Tip = hidden ? words.join(" · ") : "";
}
