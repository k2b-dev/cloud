import { createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js";
import { isFontReady } from "../fonts";
import type { Size } from "../geometry";
import { fitText } from "../layers";
import type { EditState, Mark, TextFont, TextMark } from "../state";
import { arrivals, fetchFont } from "./fonts";
import type { Session } from "./session";

/**
 * A text whose chosen font is not there yet. The choice is an edit like any other: it is a step to undo, and it is unsaved.
 * Until the file has arrived, the text is measured and drawn in the font that it had before. A text that never had one has the
 * wanted font already, and the device writes in one of its own meanwhile.
 */
type WaitingText = TextMark & { wanted: TextFont };
const isWaiting = (mark: Mark): mark is WaitingText => mark.tool === "text" && "wanted" in mark;

const withoutWish = (mark: TextMark): TextMark => {
  if (!isWaiting(mark)) return mark;
  const { wanted: _, ...text } = mark;
  return text;
};
/** The font that a person chose for a text, whether it is there or not. */
export const chosenFont = (mark: TextMark): TextFont => (isWaiting(mark) ? mark.wanted : mark.font);
export const chooseFont = (mark: TextMark, font: TextFont): TextMark => {
  const text = withoutWish(mark);
  if (isFontReady(font)) return { ...text, font };
  const waiting: WaitingText = { ...text, font: isFontReady(text.font) ? text.font : font, wanted: font };
  return waiting;
};
/** A text as it is now, with its chosen font if this one has arrived. It changes when a font arrives. */
export const withArrived = <T extends Mark>(mark: T): T | TextMark => {
  arrivals();
  return isWaiting(mark) && isFontReady(mark.wanted) ? { ...withoutWish(mark), font: mark.wanted } : mark;
};
const changeWaiting = (fonts: readonly TextFont[], change: (mark: WaitingText, state: EditState) => Mark) => (state: EditState) => {
  const isMeant = (mark: Mark): mark is WaitingText => isWaiting(mark) && fonts.includes(mark.wanted);
  return state.marks.some(isMeant) ? { ...state, marks: state.marks.map((mark) => (isMeant(mark) ? change(mark, state) : mark)) } : state;
};

/** Loads the fonts that a person chose for the texts of one photo, also while another photo is open. */
export const createChosenFonts = (photo: Size, session: Session) => {
  const [failed, setFailed] = createSignal<readonly TextFont[]>([]);
  /** Whether the person has put the message away that stands on the other photos. */
  const [read, setRead] = createSignal(false);
  // While the field of a text is empty, only the last edit has this text.
  const texts = createMemo(() => [...session.committed().marks, ...session.state().marks].filter(isWaiting));
  const wanted = createMemo(() => [...new Set(texts().map((mark) => mark.wanted))], undefined, {
    equals: (a, b) => a.join() === b.join(),
  });
  const missing = createMemo(() => wanted().filter((font) => failed().includes(font)));
  const underway = new Set<TextFont>();

  const load = async (font: TextFont) => {
    if (underway.has(font)) return;
    underway.add(font);
    const isThere = await fetchFont(font).finally(() => underway.delete(font));
    if (isThere) return;
    setRead(false);
    setFailed((failed) => [...failed, font]);
  };
  createEffect(() => {
    arrivals();
    const ready = wanted().filter(isFontReady);
    // Not a new step: the person chose the font before, and undo takes this choice back.
    if (ready.length)
      untrack(() =>
        session.amend(changeWaiting(ready, (mark, state) => fitText(state, { ...withoutWish(mark), font: mark.wanted }, photo))),
      );
    for (const font of wanted()) if (!isFontReady(font) && !failed().includes(font)) void load(font);
  });
  const retry = () => setFailed([]);

  return {
    waiting: () => wanted().length > missing().length,
    /** The chosen fonts that could not be loaded. */
    missing,
    /** Whether all texts with such a font still have one from before, to which they can go back. */
    canGiveUp: () => texts().every(({ font, wanted }) => font !== wanted || !missing().includes(wanted)),
    retry,
    /** Leaves the texts in the fonts that they have. */
    giveUp: () => session.edit(changeWaiting(missing(), withoutWish)),
    /** Resolves when every text has its chosen font, or to false when one cannot be loaded, also not by another try. */
    arrived: () => {
      retry();
      return new Promise<boolean>((resolve) =>
        createRoot((dispose) =>
          createEffect(() => {
            if (wanted().length && !missing().length) return;
            resolve(!wanted().length);
            dispose();
          }),
        ),
      );
    },
    read,
    dismiss: () => setRead(true),
  };
};
export type ChosenFonts = ReturnType<typeof createChosenFonts>;
