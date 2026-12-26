import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import { createOutput } from "./outputSettings";
import { createSaving, type SaveHandler } from "./saving";
import { createSession } from "./session";

/**
 * Everything about one photo that stays while another one is open: its steps to undo, the settings for its file, and a save
 * on its way. Only its pixels go, because the photo is closed then. A save needs no more than the file.
 */
export const createEdits = (photo: Photo, format: SaveFormat, onSave: SaveHandler) => {
  const session = createSession(photo);
  const output = createOutput(photo, session, format);
  return { photo, session, output, saving: createSaving(photo, session, output, onSave) };
};
export type Edits = ReturnType<typeof createEdits>;
