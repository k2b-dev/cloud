import { createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import { isFontReady, loadFont } from "../fonts";
import type { TextFont } from "../state";

/** Changes when a font has arrived, whoever asked for it, so that every photo that waits for it goes on. */
const [arrivals, setArrivals] = createSignal(0);

export { arrivals };
/** Loads a font for the editor. It resolves to false when the file could not be loaded. */
export const fetchFont = async (font: TextFont): Promise<boolean> => {
  try {
    await loadFont(font);
  } catch (error) {
    if (error instanceof LumaError) return false;
    throw error;
  }
  setArrivals((count) => count + 1);
  return true;
};

/** Loads the font of the next text before a person writes in it. Only what they wanted last counts. */
export const createFonts = () => {
  const [waiting, setWaiting] = createSignal(false);
  const [missing, setMissing] = createSignal<{ font: TextFont; again: () => void }>();
  let newest = 0;
  const stop = () => {
    newest++;
    setWaiting(false);
    setMissing(undefined);
  };
  onCleanup(stop);

  /** Goes on at once when the font is there, because a phone opens its keyboard only within the tap itself. */
  const need = async (font: TextFont, then: () => void) => {
    stop();
    if (isFontReady(font)) return then();
    const run = newest;
    setWaiting(true);
    const isThere = await fetchFont(font);
    if (run !== newest) return;
    stop();
    if (isThere) then();
    else setMissing({ font, again: () => void need(font, then) });
  };
  return {
    need: (font: TextFont, then: () => void) => void need(font, then),
    stop,
    waiting,
    /** The font that could not be loaded, and another try of what the person wanted. */
    missing,
  };
};
