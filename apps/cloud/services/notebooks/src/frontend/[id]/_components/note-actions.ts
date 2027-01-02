import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { swapPage } from "@k2b/ssr/nav";
import { clipboard, files } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { type MenuEntry, useToast } from "@k2b/ui/v2";
import { type Accessor, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { notebookCommandMessages } from "../../../commands";
import type { PresentationMode } from "../../../lib/presentation-mode";
import { buildGraphUrl, buildVersionsUrl } from "../../params";
import { notebookWorkspaceMessages } from "../messages";
import { useDuplicateNote } from "./detail/duplicate-note";
import {
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  EDITOR_PDF_EVENT,
  type EditorPdfEventDetail,
  NOTE_SOFT_NAVIGATED_EVENT,
  NOTE_TITLE_CHANGED_EVENT,
  SYNC_STATE_EVENT,
  type SyncStateEventDetail,
} from "./detail/events";
import { openNotePdfDialog } from "./detail/NotePdfDialog";
import { launchNotebookNoteAssistant } from "./detail/notebook-assistant-launch";
import { useSaveAsTemplate } from "./detail/save-as-template";
import { printEntry } from "./NoteViewMenu";
import { useCopyNoteLink } from "./note-link";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "./sidebar/workspace-events";

/** The open note, as far as its actions need it. */
type ActionNote = { noteId: string; noteTitle: string; contentMd: string | null; lockedAt: string | null; historyIncomplete: boolean };

/**
 * What a person can do with the open note, for the bar's "⋯" and the command search. It follows the note the editor
 * opens in place. In Bearbeiten the running editor answers with the text as it stands; while it loads, or could not
 * load, the saved text serves.
 */
export const createNoteActions = (options: {
  notebookId: string;
  note: ActionNote;
  mode: Accessor<"edit" | "read">;
  canWrite: boolean;
  presentationMode?: PresentationMode;
  /** The note is a template: it stands in no graph and no list, and the assistant and a copy take notes only. */
  template?: boolean;
  favorite: Accessor<boolean>;
  toggleFavorite: () => void;
  /** Deletes the open note after a question; none where the person may not. */
  deleteNote: () => (() => void) | undefined;
}) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const copyNoteLink = useCopyNoteLink();
  const duplicateNote = useDuplicateNote(options.notebookId);
  const saveAsTemplate = useSaveAsTemplate(options.notebookId);
  const cloudId = useCloudIdCopy();
  const [note, setNote] = createSignal(options.note);
  const [connected, setConnected] = createSignal(true);
  const writes = () => options.mode() === "edit" && options.canWrite && !note().lockedAt;
  const editWithAi = mutations.create<void, void>({
    mutation: async () => {
      const { noteId, noteTitle } = note();
      const launch = await launchNotebookNoteAssistant({ notebookId: options.notebookId, noteId, noteTitle });
      void swapPage(launch.href);
    },
    // one sentence: the outcome and, when the server gives one, its reason
    onError: (error) =>
      void toast(error.message ? t().assistantLaunchFailedBecause({ reason: error.message }) : t().assistantLaunchFailed, {
        status: "bad",
      }),
  });

  const savedText = () =>
    note().historyIncomplete
      ? `> **${t().historyIncompleteTitle}** ${t().historyIncompleteDetail}\n\n${note().contentMd ?? ""}`
      : (note().contentMd ?? "");
  const editorTakes = (name: string, detail?: EditorPdfEventDetail) =>
    options.mode() === "edit" && !window.dispatchEvent(new CustomEvent(name, { cancelable: true, detail }));
  const copyText = () => {
    if (editorTakes(EDITOR_COPY_EVENT)) return;
    void clipboard.copy(savedText()).then(
      () => void toast(t().contentCopied, { status: "ok" }),
      () => void toast(t().contentCopyFailed, { status: "bad" }),
    );
  };
  const downloadMarkdown = () => {
    if (editorTakes(EDITOR_DOWNLOAD_EVENT)) return;
    files.downloadFileFromContent(savedText(), `${note().noteTitle.trim() || "note"}.md`, "text/markdown");
  };
  const openPdf = (markdown: string) => {
    const { noteId, noteTitle } = note();
    void openNotePdfDialog({ notebookId: options.notebookId, noteId, noteTitle, markdown });
  };
  const exportPdf = () => {
    if (!editorTakes(EDITOR_PDF_EVENT, { open: openPdf })) openPdf(savedText());
  };
  const offline = () => options.mode() === "edit" && !connected();

  createEffect(() => {
    const { noteId, noteTitle } = note();
    const title = noteTitle || t().untitled;
    const copy = notebookCommandMessages.resolve([locale()]).t;
    const offer = (id: string, words: { title: string; description: string; icon: string }, action: () => void | Promise<void>) =>
      onCleanup(registerContextAwareCommand({ scope: "selection", id: `notebooks.${noteId}.${id}`, ...words, action }));
    offer(
      "markdown",
      { title: t().downloadNoteMarkdown, description: copy.markdownDescription({ title }), icon: "ti ti-markdown" },
      downloadMarkdown,
    );
    offer("pdf", { title: t().downloadNotePdf, description: copy.pdfDescription({ title }), icon: "ti ti-file-type-pdf" }, exportPdf);
    if (writes() && !options.template && !offline() && !editWithAi.loading())
      offer("ai", { title: t().editWithAi, description: copy.aiDescription({ title }), icon: "ti ti-sparkles" }, async () => {
        await editWithAi.mutate();
      });
  });

  onMount(() => {
    const onNote = (event: Event) => setNote((event as CustomEvent<ActionNote>).detail);
    const onTitle = (event: Event) => {
      const { noteId, title } = (event as CustomEvent<{ noteId: string; title: string }>).detail;
      if (noteId === note().noteId && title) setNote((open) => ({ ...open, noteTitle: title }));
    };
    const onSync = (event: Event) => setConnected((event as CustomEvent<SyncStateEventDetail>).detail.connected);
    const onWorkspace = (event: Event) => {
      const { event: change } = (event as CustomEvent<WorkspaceEventDetail>).detail;
      if (change.type === "note.updated" && change.note.id === note().noteId && change.note.historyIncomplete)
        setNote((open) => ({ ...open, historyIncomplete: true }));
    };
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    window.addEventListener(NOTE_TITLE_CHANGED_EVENT, onTitle);
    window.addEventListener(SYNC_STATE_EVENT, onSync);
    window.addEventListener(WORKSPACE_EVENT, onWorkspace);
    onCleanup(() => {
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
      window.removeEventListener(NOTE_TITLE_CHANGED_EVENT, onTitle);
      window.removeEventListener(SYNC_STATE_EVENT, onSync);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspace);
    });
  });

  /** Every entry acts during the tap: a phone's clipboard and a download take the request only then. */
  const menu = (): MenuEntry[] => {
    const { noteId } = note();
    const { notebookId, canWrite, template } = options;
    return [
      ...(template
        ? []
        : [
            {
              label: options.favorite() ? t().removeFavorite : t().addFavorite,
              icon: options.favorite() ? "star-off" : "star",
              danger: false, // the note stays, and the same entry brings the favorite back
              onClick: options.toggleFavorite,
            },
          ]),
      { label: t().copyNoteLink, icon: "link", onClick: () => copyNoteLink(notebookId, noteId) },
      ...(writes() && !template
        ? [
            {
              label: t().editWithAi,
              icon: "sparkles",
              disabled: offline() || editWithAi.loading(),
              onClick: () => void editWithAi.mutate(),
            },
          ]
        : []),
      // the server opens versions only for those who may write
      ...(canWrite ? [{ label: t().versionHistory, icon: "history", href: buildVersionsUrl(notebookId, noteId) }] : []),
      ...(template
        ? []
        : [{ label: t().showInGraph, icon: "affiliate", href: buildGraphUrl(notebookId, noteId, options.presentationMode) }]),
      "separator",
      { label: t().copyAsText, icon: "copy", onClick: copyText },
      ...cloudId.items({ type: "notebooks.note", id: noteId }).map((item) => ({ label: item.label, icon: "id", onClick: item.action })),
      {
        label: t().exportNote,
        icon: "download",
        submenuBelow: true,
        items: [
          { label: t().downloadAsMarkdown, icon: "markdown", onClick: downloadMarkdown },
          { label: t().exportAsPdf, icon: "file-type-pdf", onClick: exportPdf },
        ],
      },
      // the note prints its own copy (editor/note-print-copy.ts)
      printEntry(t().print),
      ...(canWrite && !template
        ? [
            "separator" as const,
            { label: t().duplicate, icon: "copy-plus", onClick: () => void duplicateNote.duplicate(noteId) },
            {
              label: t().saveAsTemplate,
              icon: "template",
              disabled: saveAsTemplate.loading(),
              onClick: () => saveAsTemplate.save(noteId),
            },
          ]
        : []),
    ];
  };
  const removal = (): MenuEntry[] => {
    const remove = options.deleteNote();
    return remove ? [{ label: t().delete, icon: "trash", danger: true, onClick: remove }] : [];
  };
  return { menu, removal, locked: () => !!note().lockedAt };
};
export type NoteActions = ReturnType<typeof createNoteActions>;
