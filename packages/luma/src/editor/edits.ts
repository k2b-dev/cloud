import type { Photo } from "../photo";
import type { SavedPhoto, SaveFormat } from "../save";
import { createChosenFonts } from "./chosenFonts";
import { downloadFile } from "./download";
import type { EditorMessages } from "./messages";
import { createOutput } from "./outputSettings";
import { createHandover } from "./saving";
import { createSession } from "./session";

/**
 * Everything about one photo that stays while another one is open: its steps to undo, the settings for an export, the fonts
 * that its texts wait for, and a save or an export on its way. Only its pixels go, because the photo is closed then. A save needs
 * no more than the file.
 */
export const createEdits = (
  photo: Photo,
  options: {
    format: SaveFormat;
    /** The name of the photo, to begin with in "Export". */
    name: () => string;
    /** Whether the caller can store the photo. */
    canSave: () => boolean;
    /** Stores the photo. It has this format, which is another one than that of the photo where no browser can write that. */
    store: (picture: SavedPhoto, options: { isConverted: boolean; signal: AbortSignal }) => unknown;
    /** Whether the person sees the settings for an export of this photo. */
    isExporting: () => boolean;
  },
  t: () => EditorMessages,
) => {
  const { format, canSave } = options;
  const session = createSession(photo);
  const output = createOutput(photo, session, { own: format, photoName: options.name, isShown: options.isExporting });
  const fonts = createChosenFonts(photo, session);
  /** The photo as it is, for the caller. No setting of "Export" counts here. */
  const saving = createHandover(
    photo,
    { session, fonts },
    {
      plan: () => ({
        options: { format },
        hand: async (picture, signal) => {
          await options.store(picture, { isConverted: format !== photo.type, signal });
          return "arrived";
        },
      }),
      file: () => "",
      ready: session.unsaved,
      isUsual: () => true,
      isSave: () => true,
    },
  );
  /** A new file for the person. Where the caller cannot save, it is the way to save. */
  const exporting = createHandover(
    photo,
    { session, fonts },
    {
      plan: () => {
        const name = output.name.full();
        return {
          options: { ...output.settings(), format: output.format() },
          hand: async (picture, signal) => {
            const outcome = await downloadFile(picture.blob, name, signal).catch((error: unknown) => {
              if (!signal.aborted) reportError(error);
              throw new Error(t().notWritten);
            });
            if (outcome === "cancelled") throw new Error(canSave() ? t().noFileExported : t().noFileChosen);
            return outcome === "started" ? "started" : "arrived";
          },
        };
      },
      file: output.file,
      ready: output.ready,
      isUsual: output.isUsual,
      isSave: () => !canSave(),
    },
  );
  return {
    photo,
    session,
    output,
    fonts,
    canSave,
    saving,
    exporting,
    /** What Ctrl+S does. */
    main: () => (canSave() ? saving : exporting),
  };
};
export type Edits = ReturnType<typeof createEdits>;
