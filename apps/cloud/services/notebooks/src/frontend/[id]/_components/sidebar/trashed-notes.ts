import { swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import type { SidebarNote } from "../../../../lib/sidebar-tree";
import type { RestoredNote } from "../../../../lib/trash";
import { navigateToNotebookNote } from "../../../lib/soft-navigation";
import { buildNoteUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { readErrorMessage } from "../settings/utils";

const NOTICE_KEY = "notebooks.trashNotice";

type Notice =
  /** `reopen`: the page that showed the note, or a note below it, when it was deleted. */
  | { kind: "trashed"; notebookId: string; id: string; title: string; subnotes: number; reopen: string | null }
  | {
      kind: "restored";
      notebookId: string;
      title: string;
      movedToTop: boolean;
    };

/** A browser may refuse the session storage. Then only the message on the next page is missing. */
const storedNotice = (change?: string | null): string | null => {
  try {
    const stored = sessionStorage.getItem(NOTICE_KEY);
    if (change) sessionStorage.setItem(NOTICE_KEY, change);
    else if (change === null) sessionStorage.removeItem(NOTICE_KEY);
    return stored;
  } catch {
    return null;
  }
};

let leaving = false;
/**
 * This page deletes the note it shows and goes to another one. The news of the deletion can arrive before the answer to
 * the request, and must not open the page again meanwhile.
 */
export const leavesForTrash = (): boolean => leaving || storedNotice() !== null;

/** Deletes the template this page shows and goes to another page; `run` does both. */
export const leaveForDeletion = async (run: () => Promise<void>): Promise<void> => {
  leaving = true;
  try {
    await run();
  } finally {
    leaving = false;
  }
};

/** Puts a deleted note back. Throws with the reason when the server refuses. */
export const restoreTrashedNote = async (params: { notebookId: string; noteId: string; failed: string }): Promise<RestoredNote> => {
  const response = await apiClient[":id"].trash[":noteId"].restore.$post({ param: { id: params.notebookId, noteId: params.noteId } });
  if (!response.ok) throw new Error(await readErrorMessage(response, params.failed));
  return response.json();
};

/**
 * Deletes notes into the trash and takes that back. Where the deleted note was open, another page follows, so the
 * message waits in the session until that page shows it.
 */
export function useTrashedNotes(
  notebookId: string,
  options: {
    /** The note this page shows, if any. */
    openNoteId?: () => string | null;
    findNote?: (id: string) => SidebarNote | undefined;
    onChanged?: () => Promise<void> | void;
  },
) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const [loading, setLoading] = createSignal(false);
  const report = (error: unknown, fallback: string) =>
    toast(error instanceof Error && error.message ? error.message : fallback, { status: "bad" });

  const remember = (notice: Notice) => {
    storedNotice(JSON.stringify(notice));
  };
  const say = (notice: Notice) => {
    if (notice.kind === "trashed") toast(t().noteTrashed(notice), { undo: () => void undo(notice) });
    else toast(notice.movedToTop ? t().noteRestoredToTop(notice) : t().noteRestored(notice), { status: "ok" });
  };
  const showNotice = () => {
    const stored = storedNotice(null);
    if (!stored) return;
    const notice = JSON.parse(stored) as Notice;
    if (notice.notebookId === notebookId) say(notice);
  };
  /** The next page says where a note that was restored here stands now. */
  const rememberRestored = ({ title, movedToTop }: Pick<RestoredNote, "title" | "movedToTop">) =>
    remember({ kind: "restored", notebookId, title, movedToTop });
  /** Opens a page that shows the notice, whether it replaces this one or only changes the note. */
  const openWith = async (notice: Notice, open: () => Promise<unknown>) => {
    remember(notice);
    await open();
    showNotice();
  };

  const undo = async (deletion: Extract<Notice, { kind: "trashed" }>) => {
    try {
      const restored = await restoreTrashedNote({ notebookId, noteId: deletion.id, failed: t().failedRestoreNote });
      const notice: Notice = { kind: "restored", notebookId, title: restored.title, movedToTop: restored.movedToTop };
      const { reopen } = deletion;
      if (reopen) return await openWith(notice, () => navigateToNotebookNote(reopen));
      await options.onChanged?.();
      say(notice);
    } catch (error) {
      report(error, t().failedRestoreNote);
    }
  };

  /** Whether this page shows the note or one below it. */
  const showsBranch = (id: string) => {
    const seen = new Set<string>();
    for (let current = options.openNoteId?.() ?? null; current && !seen.has(current); ) {
      if (current === id) return true;
      seen.add(current);
      current = options.findNote?.(current)?.parentId ?? null;
    }
    return false;
  };

  const moveToTrash = async (node: SidebarNote) => {
    if (loading()) return;
    setLoading(true);
    const open = showsBranch(node.id);
    leaving = open;
    try {
      const response = await apiClient[":id"].notes[":noteId"].$delete({ param: { id: notebookId, noteId: node.id } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().failedDeleteNote));
      const { notes } = await response.json();
      const notice: Notice = {
        kind: "trashed",
        notebookId,
        id: node.id,
        title: node.title || t().untitled,
        subnotes: notes - 1,
        reopen: open ? window.location.pathname + window.location.search : null,
      };
      if (open) {
        const { parentId } = node;
        await openWith(notice, () =>
          parentId ? navigateToNotebookNote(buildNoteUrl(notebookId, parentId)) : swapPage(`/app/notebooks/${notebookId}`),
        );
        return;
      }
      say(notice);
      await options.onChanged?.();
    } catch (error) {
      report(error, t().failedDeleteNote);
    } finally {
      leaving = false;
      setLoading(false);
    }
  };

  return { moveToTrash, rememberRestored, showNotice, loading };
}
