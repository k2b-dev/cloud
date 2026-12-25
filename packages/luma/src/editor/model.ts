import { createContext, createMemo, createSignal, useContext } from "solid-js";
import { outputSize, turnedSize } from "../geometry";
import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import { createMarking } from "./marking";
import { createOutput } from "./outputSettings";
import { createPlace } from "./place";
import { createSaving, type SaveHandler } from "./saving";
import { createSession } from "./session";
import { createView } from "./view";

export type EditorArea = "crop" | "adjust" | "mark" | "export";
const whole = { x: 0, y: 0, width: 1, height: 1 };

/** Everything that the parts of the editor share about one open photo. The parts only show it and call it. */
export const createModel = (photo: Photo, options: { format: SaveFormat; onSave: SaveHandler; close?: () => void }) => {
  const session = createSession(photo);
  const [area, setArea] = createSignal<EditorArea>("adjust");
  const output = createOutput(photo, session, options.format, {
    shown: () => area() === "export",
    show: () => goTo("export"),
  });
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
  const marking = createMarking(photo, session, place, view);
  /** Text that a person writes stands in its field, so the picture leaves it out. */
  const shown = createMemo(() => {
    const id = marking.writing()?.id;
    return id === undefined ? framed() : { ...framed(), marks: framed().marks.filter((mark) => mark.id !== id) };
  });
  const saving = createSaving(photo, session, output, options.onSave);
  const goTo = (next: EditorArea) => {
    marking.finish();
    session.settle();
    setArea(next);
  };

  return {
    photo,
    session,
    view,
    /** From a place on the photo to one on the stage, and back. */
    place,
    /** The tool, the selected mark, and what a person does with marks. */
    marking,
    saving,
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
