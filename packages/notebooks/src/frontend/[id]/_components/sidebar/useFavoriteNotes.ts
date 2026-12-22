import { toast, useLocale } from "@k2b/ui";
import { createEffect, createSignal, on } from "solid-js";
import { apiClient } from "@/api/client";
import type { SidebarNote } from "../../../../lib/sidebar-tree";
import { notebookWorkspaceMessages } from "../../messages";

type FavoriteNote = Pick<SidebarNote, "id" | "favorite">;

export function useFavoriteNotes(params: { notebookId: string; snapshot: () => { ids: ReadonlySet<string>; complete: boolean } }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [changes, setChanges] = createSignal(new Map<string, boolean>());
  const pendingNoteIds = new Set<string>();
  createEffect(on(params.snapshot, () => setChanges(new Map()), { defer: true }));

  const isFavorite = (note: FavoriteNote) => {
    const snapshot = params.snapshot();
    return changes().get(note.id) ?? (snapshot.ids.has(note.id) || (!snapshot.complete && note.favorite === true));
  };

  const toggleFavorite = async (note: FavoriteNote, event?: MouseEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (pendingNoteIds.has(note.id)) return;
    pendingNoteIds.add(note.id);
    const next = !isFavorite(note);
    setChanges((current) => new Map(current).set(note.id, next));

    try {
      const response = await apiClient[":id"].notes[":noteId"].favorite.$put({
        param: { id: params.notebookId, noteId: note.id },
        json: { favorite: next },
      });
      if (response.ok) return;
      throw new Error("Favorite request failed");
    } catch {
      setChanges((current) => (current.has(note.id) ? new Map(current).set(note.id, !next) : current));
      toast.error(t().favoriteUpdateFailed);
    } finally {
      pendingNoteIds.delete(note.id);
    }
  };

  return { isFavorite, toggleFavorite };
}
