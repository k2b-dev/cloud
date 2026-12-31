/**
 * The room of a settings row. Its error and its previous value lie in a place the row keeps for them (v2.css), so they
 * never push the next row away. A text longer than its place ends in "…": the pointer reads it whole in the browser's
 * hint, the keyboard and a tap reach it and it opens over the rows below. All its words stay in the page for assistive
 * technology. A field of several lines keeps the height it starts with, so typing never makes the row taller.
 */
const texts = ":scope > .k2-field-message[data-error] > span, :scope > .k2-field-was > span";

/** Gives a row's texts as many whole lines as their place has, and makes those that are cut readable. */
export const fitRoom = (row: HTMLElement) => {
  const field = row.querySelector("textarea");
  if (field?.offsetHeight && !row.style.getPropertyValue("--k2-text-height"))
    row.style.setProperty("--k2-text-height", `${field.offsetHeight}px`);
  const found = row.querySelectorAll<HTMLElement>(texts);
  if (!found.length || !row.clientWidth) return;
  const style = getComputedStyle(row);
  const line = Number.parseFloat(getComputedStyle(found[0]!).lineHeight) || 16;
  const place = row.querySelector<HTMLElement>(":scope > .k2-field-message")?.clientHeight ?? 0;
  const spare = Number.parseFloat(style.getPropertyValue("--k2-spare")) || 0;
  row.style.setProperty("--k2-lines", String(Math.max(1, Math.floor((place + spare) / line + 0.1))));
  for (const text of found) {
    // the one being read is open: it is measured again when it closes
    if (text === document.activeElement) continue;
    if (text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1) {
      text.tabIndex = 0;
      text.title = text.textContent ?? "";
    } else {
      text.removeAttribute("tabindex");
      text.removeAttribute("title");
    }
  }
};
