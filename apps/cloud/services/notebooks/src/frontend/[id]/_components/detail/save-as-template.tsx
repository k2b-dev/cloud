import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { useToast } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import { navigateToNotebookNote } from "../../../lib/soft-navigation";
import { buildNoteUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { readErrorMessage } from "../settings/utils";
import { noteIsSent } from "./events";

/** "Save as template" of the tree and the note's menu: copies the note into a new template and opens that. */
export function useSaveAsTemplate(notebookId: string) {
  const locale = useLocale();
  const toast = useToast();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const save = mutation.create<void, string>({
    mutation: async (noteId) => {
      if (!(await noteIsSent())) throw new Error(t().templateNotSavedYet);
      const response = await apiClient[":id"]["page-templates"].$post({ param: { id: notebookId }, json: { noteId } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().failedSaveTemplate));
      const template = await response.json();
      await navigateToNotebookNote(buildNoteUrl(notebookId, template.id, "write"));
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  return { save: (noteId: string) => void save.mutate(noteId), loading: save.loading };
}
