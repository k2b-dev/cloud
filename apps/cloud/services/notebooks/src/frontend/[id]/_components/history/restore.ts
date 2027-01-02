import { toast } from "@k2b/ui";
import { apiClient } from "@/api/client";
import { readErrorMessage } from "../settings/utils";

type Place = { notebookId: string; noteId: string };
type Messages = { versionRestored: string; undo: string; restoreUndone: string; undoRestoreFailed: string; undoRestoreFailedHint: string };

const words = (error: unknown, otherwise: string) => (error instanceof Error && error.message ? error.message : otherwise);

/** Restores a version as the note's current text, for everyone who has it open; the text until now stays a version of its own. */
export const restoreVersion = async (place: Place, versionId: string, failed: string): Promise<{ previousVersionId: string | null }> => {
  const response = await apiClient[":id"].notes[":noteId"].versions[":versionId"].restore.$post({
    param: { id: place.notebookId, noteId: place.noteId, versionId },
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, failed));
  const { previousVersionId } = await response.json();
  return { previousVersionId };
};

/** Makes a new note of a version, next to the note. */
export const noteFromVersion = async (place: Place, versionId: string, failed: string): Promise<{ id: string }> => {
  const response = await apiClient[":id"].notes[":noteId"].versions[":versionId"].copy.$post({
    param: { id: place.notebookId, noteId: place.noteId, versionId },
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, failed));
  return response.json();
};

/** Says that a version is restored, with Undo back to the text it replaced. `refresh` shows the note where nothing arrives live. */
export const sayRestored = (place: Place, undoVersionId: string | null, t: Messages, refresh?: () => void): void => {
  // Undo runs once: the notice closes on the first press, so a second one cannot restore the version again.
  let undoing = false;
  const undo = async (versionId: string) => {
    try {
      await restoreVersion(place, versionId, t.undoRestoreFailedHint);
      refresh?.();
      toast.success(t.restoreUndone);
    } catch (error) {
      toast.error(words(error, t.undoRestoreFailedHint), { title: t.undoRestoreFailed });
    }
  };
  const notice = toast.success(t.versionRestored, {
    action: undoVersionId
      ? {
          label: t.undo,
          variant: "ghost",
          onClick: () => {
            if (undoing) return;
            undoing = true;
            notice.dismiss();
            void undo(undoVersionId);
          },
        }
      : null,
  });
};
