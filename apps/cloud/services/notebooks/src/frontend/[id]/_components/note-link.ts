import { clipboard } from "@k2b/stdlib/browser";
import { useLocale, useToast } from "@k2b/ui/v2";
import { buildNoteUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";

/** Copies a note's address, without a view, so it opens as the person who follows it reads or writes, and says so. */
export const useCopyNoteLink = () => {
  const locale = useLocale();
  const toast = useToast();
  return (notebookId: string, noteId: string): void => {
    const t = notebookWorkspaceMessages.resolve([locale()]).t;
    void clipboard.copy(new URL(buildNoteUrl(notebookId, noteId), window.location.origin).href).then(
      () => void toast(t.noteLinkCopied, { status: "ok" }),
      () => void toast(t.noteLinkCopyFailed, { status: "bad" }),
    );
  };
};
