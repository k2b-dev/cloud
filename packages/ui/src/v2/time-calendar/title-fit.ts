import type { TitleForm } from "./title";

/**
 * Chooses the fullest form of a title that fits, measured on a canvas: the title changes while weeks roll past, and
 * measuring the document would make the browser lay out the page again each time.
 */
export const createTitleFit = (element: HTMLElement) => {
  const context = document.createElement("canvas").getContext("2d");
  const known = new Map<string, number>();
  let fonts: { title: string; aside: string } | undefined;
  const readFonts = () => {
    const family = getComputedStyle(element).fontFamily;
    return { title: `600 18px ${family}`, aside: `400 13px ${family}` };
  };
  const width = (text: string, kind: "title" | "aside"): number => {
    if (!context || !text) return 0;
    const key = `${kind} ${text}`;
    let found = known.get(key);
    if (found === undefined) {
      fonts ??= readFonts();
      context.font = fonts[kind];
      found = context.measureText(text).width - (kind === "title" ? 0.2 * text.length : 0);
      if (known.size > 500) known.clear();
      known.set(key, found);
    }
    return found;
  };
  return {
    /** Another font arrived, so every width is a new one. */
    forget: () => {
      known.clear();
      fonts = undefined;
    },
    fit: (forms: readonly TitleForm[], room: number): TitleForm =>
      forms.find(([title, aside]) => Math.ceil(width(title, "title") + (aside ? 10 + width(aside, "aside") : 0)) <= room) ?? forms.at(-1)!,
  };
};
