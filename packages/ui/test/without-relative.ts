/**
 * The sheet as a browser without relative colours reads it: it skips every `@supports (color: oklch(from …))` block.
 * `blocks` are the ones it skips.
 */
export const withoutRelativeColours = (css: string): { sheet: string; blocks: readonly string[] } => {
  const blocks: string[] = [];
  let sheet = css;
  for (let start = sheet.indexOf("@supports (color: oklch(from "); start >= 0; start = sheet.indexOf("@supports (color: oklch(from ")) {
    let depth = 0;
    let end = start;
    for (; end < sheet.length; end++) {
      if (sheet[end] === "{") depth++;
      if (sheet[end] === "}" && --depth === 0) break;
    }
    blocks.push(sheet.slice(start, end + 1));
    sheet = sheet.slice(0, start) + sheet.slice(end + 1);
  }
  return { sheet, blocks };
};
