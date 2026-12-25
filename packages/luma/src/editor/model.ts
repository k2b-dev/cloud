import { createContext, createMemo, createSignal, useContext } from "solid-js";
import { outputSize, turnedSize } from "../geometry";
import type { Photo } from "../photo";
import { createSaving, type OutputSettings, type SaveHandler } from "./saving";
import { createSession } from "./session";
import { createView } from "./view";

export type EditorArea = "crop" | "adjust";
const whole = { x: 0, y: 0, width: 1, height: 1 };

/** Everything that the parts of the editor share about one open photo. The parts only show it and call it. */
export const createModel = (photo: Photo, options: { onSave: SaveHandler; close?: () => void }) => {
  const session = createSession(photo);
  const [area, setArea] = createSignal<EditorArea>("adjust");
  const [settings, setSettings] = createSignal<OutputSettings>({ quality: 0.9 });
  /** Where the line between before and after stands, as a share of the picture, while the person compares. */
  const [split, setSplit] = createSignal<number>();
  const [before, setBefore] = createSignal(false);
  const [keysShown, showKeys] = createSignal(false);
  /** While a person crops, the picture is the whole photo, and the frame of the crop stands over it. */
  const shown = createMemo(() => (area() === "crop" ? { ...session.state(), crop: whole } : session.state()));
  const picture = createMemo(() => outputSize(photo, shown()), undefined, {
    equals: (a, b) => a.width === b.width && a.height === b.height,
  });
  const view = createView(picture);
  const saving = createSaving(photo, session, settings, options.onSave);

  return {
    photo,
    session,
    view,
    saving,
    close: options.close,
    area,
    setArea: (next: EditorArea) => {
      session.settle();
      setArea(next);
    },
    shown,
    /** Size of the shown picture in pixels of the photo. */
    picture,
    /** Size of the photo with its quarter turns, which a crop has shares of. */
    turned: () => turnedSize(photo, session.state()),
    settings,
    change: (next: Partial<OutputSettings>) => setSettings((settings) => ({ ...settings, ...next })),
    /** Size of the file that is saved now. */
    result: () => outputSize(photo, session.state(), settings().maxEdge),
    /** The format that is saved now, as far as it is known before saving. */
    format: () => settings().format ?? photo.type,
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
