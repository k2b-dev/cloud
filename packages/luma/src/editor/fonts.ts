import { createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import { isFontReady, loadFont } from "../fonts";
import type { TextFont } from "../state";

/** What waits for a font: text that a person begins, or another font that they chose. Of each, only the last one counts. */
type Purpose = "writing" | "choice";

/** Loads a font before the editor goes on with it, and keeps what a person has to know when that is slow or fails. */
export const createFonts = () => {
  const [waiting, setWaiting] = createSignal<Partial<Record<Purpose, TextFont>>>({});
  const [missing, setMissing] = createSignal<{ font: TextFont; again: () => void }>();
  const newest = { writing: 0, choice: 0 };
  const stop = (purpose: Purpose) => {
    newest[purpose]++;
    setWaiting((waiting) => ({ ...waiting, [purpose]: undefined }));
    setMissing(undefined);
  };
  onCleanup(() => {
    stop("writing");
    stop("choice");
  });

  /** Goes on at once when the font is there, because a phone opens its keyboard only within the tap itself. */
  const need = (purpose: Purpose, font: TextFont, then: () => void) => {
    stop(purpose);
    if (isFontReady(font)) return then();
    const run = newest[purpose];
    setWaiting((waiting) => ({ ...waiting, [purpose]: font }));
    loadFont(font).then(
      () => {
        if (run !== newest[purpose]) return;
        stop(purpose);
        then();
      },
      (error: unknown) => {
        if (!(error instanceof LumaError)) throw error;
        if (run !== newest[purpose]) return;
        stop(purpose);
        setMissing({ font, again: () => need(purpose, font, then) });
      },
    );
  };
  return {
    need,
    stop,
    /** The fonts that are still on their way, by what waits for them. */
    waiting,
    /** The font that could not be loaded, and another try of what the person wanted. */
    missing,
    dismiss: () => setMissing(undefined),
  };
};
