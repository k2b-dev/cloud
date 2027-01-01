import type { Frame, Page } from "playwright";

/** Icons of four files of the font. None of them is in the file with the most common icons. */
export const lateIcons = ["cat", "soup", "brand-gitlab", "ball-football"];

/** The address of a font file that an update replaces. The complete font beside them keeps its address. */
export const versionedIconFont = /\/public\/fonts\/tabler-icons-[0-9a-f]{64}\.woff2$/;

/** Puts icons on an open page and says, once their fonts are settled, which of them have ink. */
export const showIcons = (page: Page | Frame, names: string[]): Promise<boolean[]> =>
  page.evaluate(async (names) => {
    const row = document.createElement("p");
    row.innerHTML = names.map((name) => `<i class="ti ti-${name}"></i>`).join(" ");
    document.body.append(row);
    const signs = [...row.children].map((icon) => getComputedStyle(icon, "::before").content.slice(1, -1));
    // Asks for the font of each sign as drawing it does, and is done when a source has loaded or every source has failed.
    await Promise.allSettled(signs.map((sign) => document.fonts.load("30px tabler-icons", sign)));
    // The empty font behind the parts draws nothing, so an icon without its font leaves the canvas blank.
    return signs.map((sign) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 60, height: 60 });
      const context = canvas.getContext("2d")!;
      context.font = "30px tabler-icons";
      context.fillText(sign, 10, 40);
      return context.getImageData(0, 0, 60, 60).data.some((value) => value > 0);
    });
  }, names);
