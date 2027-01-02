import type { PublicNotebookWorkspaceEvent } from "../../../../lib/workspace-events";

export const WORKSPACE_EVENT = "notebooks.workspace.event";

export type WorkspaceEventDetail = {
  cursor: string | null;
  event: PublicNotebookWorkspaceEvent;
  cover: (coverage: Promise<void>) => void;
};

/**
 * Whether notes may have left the notebook or come back. A deletion names only the note somebody deleted; the notes
 * below it, and every restored note, come as a changed tree. A list must ask the server again which notes it has.
 */
export const changesNoteSet = (event: PublicNotebookWorkspaceEvent): boolean =>
  event.type === "note.deleted" || (event.type === "workspace.invalidated" && event.scopes.includes("tree"));

export const dispatchWorkspaceEvent = async (event: PublicNotebookWorkspaceEvent, cursor: string | null): Promise<void> => {
  const coverages: Promise<void>[] = [];
  window.dispatchEvent(
    new CustomEvent<WorkspaceEventDetail>(WORKSPACE_EVENT, {
      detail: {
        cursor,
        event,
        cover: (coverage) => coverages.push(coverage),
      },
    }),
  );
  if (coverages.length === 0) throw new Error("No mounted workspace query covered the event");
  await Promise.all(coverages);
};
