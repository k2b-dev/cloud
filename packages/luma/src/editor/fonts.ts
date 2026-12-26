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

/** Loads the font of the next text while a person looks for a place to write. Only what they wanted last counts. */
export const createFonts = () => {
  const [waiting, setWaiting] = createSignal(false);
  const [missing, setMissing] = createSignal<TextFont>();
  let newest = 0;
  const stop = () => {
    newest++;
    setWaiting(false);
    setMissing(undefined);
  };
  onCleanup(stop);

  const need = async (font: TextFont) => {
    stop();
    if (isFontReady(font)) return;
    const run = newest;
    setWaiting(true);
    const isThere = await fetchFont(font);
    if (run !== newest) return;
    stop();
    if (!isThere) setMissing(font);
  };
  return {
    need: (font: TextFont) => void need(font),
    stop,
    waiting,
    /** The font that could not be loaded, until someone else gets it. */
    missing: () => {
      arrivals();
      const font = missing();
      return font && !isFontReady(font) ? font : undefined;
    },
  };
};
