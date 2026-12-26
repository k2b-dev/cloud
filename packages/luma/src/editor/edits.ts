import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import { createOutput } from "./outputSettings";
import { createSaving, type SaveHandler } from "./saving";
import { createSession } from "./session";

/**
 * Everything about one photo that stays while another one is open: its steps to undo, the settings for its file, and a save
 * on its way. Only its pixels go, because the photo is closed then. A save needs no more than the file.
 */
export const createEdits = (
  photo: Photo,
  options: {
    format: SaveFormat;
    onSave: SaveHandler;
    /** Whether the person sees the settings for the file of this photo. */
    isExporting: () => boolean;
  },
) => {
  const session = createSession(photo);
  const output = createOutput(photo, session, options.format, options.isExporting);
  return { photo, session, output, saving: createSaving(photo, session, output, options.onSave) };
};
export type Edits = ReturnType<typeof createEdits>;
