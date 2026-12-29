import { createContext, createEffect, createMemo, createSignal, untrack, useContext } from "solid-js";
import { outputSize, turnedSize } from "../geometry";
import type { Edits } from "./edits";
import { createMarking } from "./marking";
import type { Pictures } from "./pictures";
import { createPlace } from "./place";
import type { StandIn } from "./standIn";
import type { StripRoom } from "./stripRoom";
import { createView } from "./view";

export type EditorArea = "crop" | "adjust" | "mark" | "export";
const whole = { x: 0, y: 0, width: 1, height: 1 };

/** Everything that the parts of the editor share about one open photo. The parts only show it and call it. */
export const createModel = (
  edits: Edits,
  options: {
    pictures: Pictures;
    room: StripRoom;
    /** What stands in the place of the photo, as long as that one loads. */
    standIn?: StandIn;
    close?: () => void;
  },
) => {
  const { photo, session, output } = edits;
  const [area, setArea] = options.pictures.area;
  /** Where the line between before and after stands, as a share of the picture, while the person compares. */
  const [split, setSplit] = createSignal<number>();
  const [before, setBefore] = createSignal(false);
  const [keysShown, showKeys] = createSignal(false);
  /** While a person crops, the picture is the whole photo, and the frame of the crop stands over it. */
  const framed = createMemo(() => (area() === "crop" ? { ...session.state(), crop: whole } : session.state()));
  const picture = createMemo(() => outputSize(photo, framed()), undefined, {
    equals: (a, b) => a.width === b.width && a.height === b.height,
  });
  const view = createView(picture);
  const place = createPlace(photo, framed, picture, view);
  const marking = createMarking(photo, edits, place, view);
  /** Text that a person writes stands in its field, so the picture leaves it out. */
  const shown = createMemo(() => {
    const id = marking.writing()?.id;
    return id === undefined ? framed() : { ...framed(), marks: framed().marks.filter((mark) => mark.id !== id) };
  });
  const goTo = (next: EditorArea) => {
    marking.finish();
    if (next !== area()) marking.rest();
    session.settle();
    setArea(next);
  };
  // An export found a wrong number. Its field is in "Export" and takes the focus there.
  createEffect(() => {
    if (output.size.pointedAt()) untrack(() => goTo("export"));
  });

  return {
    photo,
    session,
    view,
    /** From a place on the photo to one on the stage, and back. */
    place,
    /** The tool, the selected mark, and what a person does with marks. */
    marking,
    /** Whether the caller can store the photo. */
    canSave: edits.canSave,
    /** Stores the photo, and gives the person a file. Ctrl+S does the main one. */
    saving: edits.saving,
    exporting: edits.exporting,
    main: edits.main,
    /** The fonts that the texts of this photo wait for. */
    fonts: edits.fonts,
    pictures: options.pictures,
    room: options.room,
    standIn: options.standIn,
    close: options.close,
    area,
    setArea: goTo,
    shown,
    /** Size of the shown picture in pixels of the photo. */
    picture,
    /** Size of the photo with its quarter turns, which a crop has shares of. */
    turned: () => turnedSize(photo, session.state()),
    /** Format, quality and size of the file. */
    output,
    /** Whether the file will lack a mark, because the person hid it. */
    lacksMarks: () => session.state().marks.some((mark) => mark.hidden),
    split: () => (area() === "crop" ? undefined : split()),
    setSplit,
    compare: () => setSplit((split) => (split === undefined ? 0.5 : undefined)),
    before: () => area() !== "crop" && before(),
    setBefore,
    keysShown,
    showKeys,
  };
};
export type EditorModel = ReturnType<typeof createModel>;

export const ModelContext = createContext<EditorModel>();
export const useModel = (): EditorModel => {
  const model = useContext(ModelContext);
  if (!model) throw new Error("This part belongs inside the photo editor");
  return model;
};
