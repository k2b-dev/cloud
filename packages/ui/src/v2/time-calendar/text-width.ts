/** Widths of words on a canvas, because measuring the document would make the browser lay out the page each time. */
export type TextWidth = {
  measure: (text: string) => number;
  /** Another font arrived, so every width is a new one. */
  forget: () => void;
};

/** Letters of 12 px in the font of the interface that are not as wide as most of them. */
const LETTERS: readonly (readonly [string, number])[] = [
  ["ijlI .,:", 3],
  ["ft1r()", 4.3],
  ["ABCDEFGHJKLNOPQRSTUVXYZÄÖÜ", 8.3],
  ["mwMW", 10],
];
const WIDTHS = new Map(LETTERS.flatMap(([letters, width]) => [...letters].map((letter) => [letter, width] as const)));
/** Roughly the width of a text, for the server, which has no font. */
export const guessWidth = (text: string): number => {
  let width = 0;
  for (const letter of text) width += WIDTHS.get(letter) ?? 6.8;
  return width;
};

export const createTextWidth = (element: HTMLElement, font: string): TextWidth => {
  const context = document.createElement("canvas").getContext("2d");
  const known = new Map<string, number>();
  let family: string | undefined;
  return {
    measure(text) {
      if (!context) return guessWidth(text);
      let width = known.get(text);
      if (width === undefined) {
        family ??= getComputedStyle(element).fontFamily;
        context.font = `${font} ${family}`;
        width = context.measureText(text).width;
        if (known.size > 3000) known.clear();
        known.set(text, width);
      }
      return width;
    },
    forget() {
      known.clear();
      family = undefined;
    },
  };
};
