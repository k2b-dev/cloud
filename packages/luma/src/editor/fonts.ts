import { createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import { isFontReady, loadFont } from "../fonts";
import type { TextFont } from "../state";

/**
 * What waits for a font: text that a person begins, or another font that they chose, for the text with this id or for the
 * next one. Of each, only the last one counts.
 */
type Purpose = "writing" | "choice";
type Wish = { purpose: Purpose; id?: number; font: TextFont };

/** Loads a font before the editor goes on with it, and keeps what a person has to know when that is slow or fails. */
export const createFonts = () => {
  const [wishes, setWishes] = createSignal<readonly Wish[]>([]);
  const [missing, setMissing] = createSignal<{ font: TextFont; again: () => void }>();
  const stop = (purpose: Purpose, id?: number) => {
    setWishes((wishes) => wishes.filter((wish) => wish.purpose !== purpose || wish.id !== id));
    setMissing(undefined);
  };
  onCleanup(() => setWishes([]));

  /** Goes on at once when the font is there, because a phone opens its keyboard only within the tap itself. */
  const need = (purpose: Purpose, font: TextFont, then: () => void, id?: number) => {
    stop(purpose, id);
    if (isFontReady(font)) return then();
    const wish = { purpose, id, font };
    setWishes((wishes) => [...wishes, wish]);
    loadFont(font).then(
      () => {
        if (!wishes().includes(wish)) return;
        stop(purpose, id);
        then();
      },
      (error: unknown) => {
        if (!(error instanceof LumaError)) throw error;
        if (!wishes().includes(wish)) return;
        stop(purpose, id);
        setMissing({ font, again: () => need(purpose, font, then, id) });
      },
    );
  };
  return {
    need,
    stop,
    /** Whether anything waits for a font. */
    waiting: () => wishes().length > 0,
    /** The font that the person chose last, while it is still on its way. */
    chosen: () => wishes().findLast(({ purpose }) => purpose === "choice")?.font,
    /** The font that could not be loaded, and another try of what the person wanted. */
    missing,
    dismiss: () => setMissing(undefined),
  };
};
