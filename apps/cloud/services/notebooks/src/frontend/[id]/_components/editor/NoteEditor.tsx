import { autocompletion } from "@codemirror/autocomplete";
import { history, historyKeymap, isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { Annotation, Compartment, EditorState, MapMode, Transaction } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { createLiveDictationSource } from "@k2b/cloud/ai/browser";
import { registerSearchNavigation } from "@k2b/cloud/browser/search";
import { listSharedTextOfflineGenerations } from "@k2b/cloud/browser/shared-text";
import { layout } from "@k2b/cloud/ssr/layout-runtime";
import { caretIntoTableCell, createEditor, tableCellCompletions } from "@k2b/editor";
import { isolateYjsHistory, remoteCursors, withoutUndoStep } from "@k2b/editor/collab";
import {
  createNotebookTablePresentation,
  fadeScrollMarginsExtension,
  keepPlaceFromHere,
  listCommandsExtension,
  notebookSourceFormulasExtension,
  pressMissedEditor,
} from "@k2b/editor/markdown";
import { renderedHeadingLine } from "@k2b/editor/markdown/lib/heading-anchors";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import {
  changeMembers,
  changeProperty,
  type MemberChange,
  readProperties,
  sameMember,
  settleProperties,
  type TextChange,
  writtenMembers,
  writtenProperty,
} from "@k2b/editor/markdown/lib/property-block";
import {
  linkClick,
  listenPopState,
  navigate,
  onBeforeLeave,
  protectUnsavedInput,
  refreshCurrentPath,
  swapPage,
  trackNavigation,
} from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { clipboard, files } from "@k2b/stdlib/browser";
import { query } from "@k2b/stdlib/solid";
import { announce, prompts, ScrollArea, TextInput, toast, useLocale } from "@k2b/ui";
import { TextEditor, tablesIn } from "@k2b/ui/text-editor";
import { gridLine } from "@k2b/ui/text-editor/model";
import { type Accessor, createEffect, createSignal, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { yCollab, ySyncAnnotation } from "y-codemirror.next";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { apiClient } from "@/api/client";
import type { AnnotationProjection } from "../../../../lib/annotation-contracts";
import { drawnInEditor, partsOf } from "../../../../lib/drawn-parts";
import type { NoteLook } from "../../../../lib/note-appearance";
import { countWords, extractHeadingLines, hasOwnContents, headingAtLine, outlineSections } from "../../../../lib/note-insights";
import { type NoteProperty, withHistoryWarning } from "../../../../lib/note-properties";
import { deriveNoteTitle } from "../../../../lib/note-title";
import type { PageTemplateSummary } from "../../../../lib/page-templates";
import { inheritPresentationMode, requestedPresentationMode } from "../../../../lib/presentation-url";
import { notebookTableOptions } from "../../../../lib/table-options";
import type { NoteHeadData } from "../../../../service/note-head";
import { editor } from "../../../lib/editor";
import { cloudLinkPasteExtension } from "../../../lib/editor/cloud-link-paste";
import { editorNoteBlocks } from "../../../lib/editor/note-blocks";
import { noteLinkPreview } from "../../../lib/editor/note-link-autocomplete";
import { notebookListOptions, notebookUrlOptions } from "../../../lib/editor/notebook-options";
import { queryBlockMessages } from "../../../lib/editor/query-block-messages";
import { type BlockPreviewResult, createQueryBlockPreviews } from "../../../lib/editor/query-blocks";
import { openSectionsAt } from "../../../lib/editor/section-folding";
import { cellFormattingKeys, tableCellPresence, tableCellSearch } from "../../../lib/editor/shared-editor";
import { taggedCells } from "../../../lib/editor/tag-inline";
import { openTagAt } from "../../../lib/editor/tag-press";
import {
  consumeInitialTitleSelection,
  handleSoftNoteNavigationRequests,
  type SoftNavigationResult,
  stayOnNotebookPage,
} from "../../../lib/soft-navigation";
import { holdsUnsent, whileUnsent } from "../../../lib/unsent-words";
import type { YjsProviderOptions } from "../../../lib/yjs";
import { readDocumentAhead } from "../../../lib/yjs/document-read";
import { applyToYText, changesBetween, rebaseOnto } from "../../../lib/yjs/lazy-collab";
import {
  NotebookAuthorizationError,
  type NotebookDeviceState,
  type NotebookDocumentClient,
  openNotebookDocument,
} from "../../../lib/yjs/offline";
import { notebookWorkspaceMessages } from "../../messages";
import { createEditorComments } from "../comments/EditorComments";
import {
  ACTIVE_HEADING_EVENT,
  type ActiveHeadingEventDetail,
  EDITOR_ADD_TAG_EVENT,
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  EDITOR_INSERT_ATTACHMENT_EVENT,
  EDITOR_PDF_EVENT,
  type EditorPdfEventDetail,
  JUMP_TO_PARTICIPANT_EVENT,
  type JumpToParticipantEventDetail,
  NOTE_SOFT_NAVIGATED_EVENT,
  NOTE_TITLE_CHANGED_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  RICH_MODE_CHANGED_EVENT,
  SIDEBAR_FILTER_CHANGED_EVENT,
  SYNC_STATE_EVENT,
  SYNC_STATE_REQUEST_EVENT,
  type SyncStateEventDetail,
  TOC_SCROLL_EVENT,
  TOGGLE_RICH_MODE_EVENT,
} from "../detail/events";
import {
  HEAD_HISTORY_EVENT,
  type HeadHistoryEventDetail,
  NOTE_HEAD_EVENT,
  type NoteHeadEventDetail,
  PROPERTIES_LEFT_EVENT,
  PROPERTY_WRITE_EVENT,
  type PropertiesLeftEventDetail,
  type PropertyWriteEventDetail,
  SHOW_FILE_EVENT,
  type ShowFileEventDetail,
  TASK_TOGGLE_EVENT,
  type TaskToggleEventDetail,
} from "../head/head-events";
import type { PrintedValues } from "../head/note-head";
import { markFile } from "../head/show-file";
import type { NoteComments } from "../NotePageControls";
import { writeSettings } from "../settings/NotebookSettingsStore";
import {
  NAVIGATION_FOCUS_EVENT,
  NAVIGATION_VISIBILITY_EVENT,
  NAVIGATION_VISIBILITY_WILL_CHANGE_EVENT,
} from "../sidebar/navigation-visibility";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { openAttachmentPicker } from "./AttachmentPicker";
import type { AttachmentRef } from "./attachments-client";
import { formatBytes, insertAttachment, MAX_ATTACHMENT_SIZE_BYTES, maybeShrinkOversizeImage, uploadAndInsert } from "./attachments-client";
import EditorToolbar, { formattingKeymap, pillScrollPadding } from "./EditorToolbar";
import { EmptyNoteTemplates } from "./EmptyNoteTemplates";
import { earlyFocus } from "./early-focus";
import { earlyChangeWaits, followEarlyPresses, holdEarlyPresses, takeEarlySelection } from "./early-input";
import { caretFormat, sameCaretFormat, startTagAtEnd } from "./editor-actions";
import { DeviceNotice, EditorNotice, NoteDropTarget } from "./editor-controls";
import { entryPlace, entryVisit, keepEntryPlace, markEntry, openingPlace } from "./entry-position";
import { createLinkedHeadingJump, type LinkedHeading } from "./linked-heading";
import { prepareNote, takePicture } from "./next-note";
import {
  createNoteNavigationCoordinator,
  type HistoryWrite,
  headingFromHash,
  type NoteNavigationTarget,
  resolveSameNotebookNoteTarget,
} from "./note-navigation";
import { editorText, NOTE_PREVIEW_ID } from "./note-preview";
import { createNotePrintCopy } from "./note-print-copy";
import { isBlankNoteText, loadPageTemplates } from "./page-templates";
import { participantCursors, presenceLocations } from "./presence-locations";
import { propertiesEnd, propertyLinesExtension, propertyWrite } from "./property-lines";
import { propertyRowKeys } from "./property-row-keys";
import {
  drawFirstScreen,
  drawnAt,
  editorReadingPosition,
  keepReadingPosition,
  type ReadingPlace,
  scrollToReadingPosition,
} from "./reading-position";
import { slashCommandsExtension } from "./slash-commands";
import { createSyncEnded, SyncEndedBar } from "./sync-ended";
import { createSyncStateBridge } from "./sync-state";
import { createTabKeyPreference } from "./tab-key-preference";
import {
  createNotebookTableStructure,
  NOTE_EDITOR_MAX_LENGTH,
  type TableStructureProvider,
  type UnknownTableAction,
} from "./table-structure";
import { showNoteHead, titleLineEnd, titleLineExtension } from "./title-line";

const TOC_DEBOUNCE_MS = 300;
/** A heading this close to the top of the page is the one the reader is at, also right after a press on it. */
const HEADING_REACHED = 60;
/** Marks the editor's own catch-up with the live document, which is no edit of the person's. */
const firstEditsSettled = Annotation.define<boolean>();
/** How long leaving the note waits for the first edits to reach the live note before it asks. */
const FIRST_EDITS_LEAVE_WAIT_MS = 5_000;
/** How often a note that is only read tries again to load a newer saved text, waiting 1, 2, then 4 s. */
const SAVED_TEXT_RETRIES = 3;
/** After it, a request for the next note counts as failed, and the open note offers to try again. */
const REQUEST_LIMIT_MS = 30_000;
/** How long the next note waits for the templates it offers when it is blank. */
const TEMPLATES_WAIT_MS = 4_000;
/** So long after the last scroll or change of height the history entry keeps the place; browsers limit how often it may be written. */
const KEEP_PLACE_MS = 200;
type LeaveGuard = Pick<ReturnType<typeof createSyncEnded>, "confirmLeave" | "releaseLeave">;
type EditorInstanceProps = {
  noteId: string;
  noteTitle: string;
  notebookId: string;
  noteLockedAt: string | null;
  historyIncomplete: boolean;
  notebookName: string;
  appUrl: string;
  userId: string;
  displayName: string;
  dateConfig: DateContext;
  /** The saved Markdown the note opens with; editing text or focusing an editable table cell starts collaboration. */
  initialContent: string | null;
  initialRichMode: "rich" | "source";
  readOnly?: boolean;
  /** Write access to the note: commenting needs it, also where the editor only shows the text. */
  canWrite: boolean;
  /** Live dictation is set up and allowed for this person; the toolbar then shows Dictate. */
  liveDictation?: boolean;
  /** The page half of the tool bar; the workspace draws it (NotePageControls). */
  pagePill?: (comments: NoteComments) => JSX.Element;
  /** The note's symbol and cover above its title (look/NoteLook.tsx); the workspace draws it, as it draws the preview's. */
  lookHead?: () => JSX.Element;
  /** What stands under the title of that note (`noteHeadHtml`), as the workspace knows it now; none for another note. */
  noteHead?: (noteId: string) => string | null;
  /** The properties of the notebook as the workspace knows them now, for the printed note. */
  noteProperties?: () => readonly NoteProperty[];
  /** What the text does not say about them, for the printed note. */
  printedValues?: () => PrintedValues;
  /** The note's comments from the server response; a note opened in the page loads its own. */
  initialAnnotations?: AnnotationProjection | null;
  /** What the page drew the note's first view from (`early-view.ts`): the editor starts with the same. */
  early?: EarlyBlocks | null;
  /** The templates a blank note offers, where they came with it. */
  templates?: PageTemplateSummary[] | null;
};

/** The drawings of a note's blocks and the sizes of its images, as far as its first view shows them. */
export type EarlyBlocks = {
  blocks: BlockPreviewResult | null;
  /** No block of the note is missing in `blocks`, so the editor asks for none. */
  complete: boolean;
  /** By the image's address. */
  imageSizes: Record<string, { width: number; height: number }>;
};

/** Comes with the editor's own code file, see `load-editor.ts`. */
export { loadCodeLanguages } from "@k2b/editor/markdown";

const CURSOR_IDLE_TIMEOUT_MS = 8_000;
const liveDictationSource = createLiveDictationSource({ app: "notebooks" });

type SoftNavigatedDetail = {
  noteId: string;
  noteTitle: string;
  contentMd: string | null;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  historyIncomplete: boolean;
  isLocked: boolean;
  /** What stands under the title and in its panels. */
  head: NoteHeadData;
  /** The note's symbol and cover. */
  look?: NoteLook;
};

type LoadedNote = {
  source: string;
  href: string;
  props: EditorInstanceProps;
  eventDetail: SoftNavigatedDetail;
};

/** `place`: where the person reads, or null while nobody has scrolled. `show` goes to a place of the open note. */
type OpenEditor = { place: () => ReadingPlace | null; show: (place: ReadingPlace) => void };

export type NoteEditorProps = EditorInstanceProps & {
  initialHref: string;
  initialDetail: SoftNavigatedDetail;
};

export default function NoteEditor(props: NoteEditorProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const { initialHref, initialDetail, ...initialEditorProps } = props;
  const [current, setCurrent] = createSignal<EditorInstanceProps>(initialEditorProps);
  // Read before anything mounts: the first editor opens where the reader scrolled the server preview.
  const preview = document.getElementById(NOTE_PREVIEW_ID);
  let openedAt = openingPlace(preview, initialEditorProps.noteId);
  let previewFocus: ReturnType<typeof earlyFocus> | null = earlyFocus(preview);
  const [routeSource, setRouteSource] = createSignal(initialHref);
  const [failedSource, setFailedSource] = createSignal<string | null>(null);
  const initialHeading = openedAt ? null : headingFromHash(window.location.hash);
  /** Where the note that opens next begins: at the place it was read, else at the heading its link names, else at the top. */
  let arrival: { hash: string; place: ReadingPlace | null } = { hash: "", place: null };
  const [linkedHeading, setLinkedHeading] = createSignal<LinkedHeading | null>(
    initialHeading ? { noteId: initialEditorProps.noteId, id: initialHeading } : null,
  );
  let shownHref = window.location.href;
  let leaveGuard: LeaveGuard | undefined;
  let pendingGuardedNavigations = 0;
  const registerLeaveGuard = (guard: LeaveGuard) => {
    leaveGuard = guard;
    return () => {
      if (leaveGuard === guard) leaveGuard = undefined;
    };
  };
  const navigation = createNoteNavigationCoordinator({
    initialSource: initialHref,
    currentNoteShortId: () => current().noteId,
    currentHref: () => `${window.location.pathname}${window.location.search}${window.location.hash}`,
    setSource: setRouteSource,
    writeHistory: (href, write) => navigate(href, { replace: write === "replace", scroll: "manual", viewTransition: false }),
    showHeading: (noteId, id) => setLinkedHeading(id && !arrival.place ? { noteId, id } : null),
  });
  /** Leaving waits for the last words to be stored. */
  const [storing, setStoring] = createSignal(false);

  let openEditor: OpenEditor | undefined;
  let placeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The mark of the entry that the open note stands on; null until it has marked it. */
  let visit: string | null = null;
  /** Another entry than the open note's. Its address tells nothing: two entries may show the same note. */
  const onOtherEntry = () => {
    const other = entryVisit();
    return other !== null && other !== visit;
  };
  /** The current entry shows the open note from now on, and holds its place: null for one that nobody scrolled. */
  const takeEntry = (place: ReadingPlace | null) => {
    clearTimeout(placeTimer);
    visit = markEntry();
    keepEntryPlace(current().noteId, place);
  };
  const placeNow = () => openEditor?.place() ?? null;
  /** Back and Forward move the history before the note, so its entry may already belong to the next one. */
  const keepPlace = () => {
    clearTimeout(placeTimer);
    if (window.location.href !== shownHref || (visit && onOtherEntry())) return;
    visit = markEntry();
    const place = placeNow();
    if (place) keepEntryPlace(current().noteId, place);
  };
  /** Back or Forward led to another entry with the address of the open note. */
  const showEntry = () => {
    const { noteId } = current();
    const place = entryPlace(noteId);
    const heading = place ? null : headingFromHash(window.location.hash);
    setLinkedHeading(heading ? { noteId, id: heading } : null);
    if (!heading) openEditor?.show(place ?? "top");
    takeEntry(place);
  };
  /** An entry that Back or Forward arrived on goes to the open note, which stays. */
  const keepOnEntry = () => {
    navigate(shownHref, { replace: true, scroll: "manual", viewTransition: false });
    takeEntry(placeNow());
  };
  /** The history entry of the open note keeps where the person reads. Returns what to call when they scrolled or the note moved. */
  const followPlace = (editor: OpenEditor) => {
    openEditor = editor;
    onCleanup(() => {
      clearTimeout(placeTimer);
      if (openEditor === editor) openEditor = undefined;
    });
    return () => {
      clearTimeout(placeTimer);
      placeTimer = setTimeout(keepPlace, KEEP_PLACE_MS);
    };
  };

  // A page swap owns the next URL, even while the last note request is still in flight.
  onBeforeLeave(() => {
    keepPlace();
    navigation.cancel();
  });
  /**
   * The note that failed to load for now, and where it was read. A failed Back or Forward leaves its entry to the open
   * note, so its retry replaces it.
   */
  const [retry, setRetry] = createSignal<{ href: string; write: HistoryWrite; place: ReadingPlace | null }>();
  const requestNote = async (href: string, abortSignal: AbortSignal): Promise<LoadedNote> => {
    const formatted = current().initialRichMode !== "source";
    const { hash, place } = arrival;
    // Offline, cut off or too slow: the open note stays and offers to try again.
    const failedForNow = (error: unknown) => {
      if (!abortSignal.aborted) setRetry({ href, write: "push", place });
      throw error;
    };
    const res = await apiClient[":id"]["route-state"]
      .$get(
        {
          param: { id: props.notebookId },
          query: { href, ...(formatted ? { draw: hash ? "headings" : place && place !== "top" ? "whole" : "top" } : {}) },
        },
        // A request that never ends would leave the press without an answer.
        { init: { signal: AbortSignal.any([abortSignal, AbortSignal.timeout(REQUEST_LIMIT_MS)]) } },
      )
      .catch(failedForNow);
    if (!res.ok) {
      if (res.status >= 500 && !abortSignal.aborted) setRetry({ href, write: "push", place });
      throw new Error(`Request failed: ${res.status}`);
    }
    const payload = await res.json().catch(failedForNow);
    if (payload.kind !== "ok") throw new Error(`Navigation requires document fallback: ${payload.reason}`);
    const { note, detail, firstView, href: canonicalHref } = payload.state;
    const { early, annotations } = firstView;
    const { userId, canWrite } = current();
    if (canWrite) readDocumentAhead({ notebookId: props.notebookId, noteId: note.id, userId });
    const text = editorText(note.contentMd ?? "", false);
    const heading = headingFromHash(hash);
    const [templates] = await Promise.all([
      isBlankNoteText(text)
        ? loadPageTemplates(props.notebookId, AbortSignal.any([abortSignal, AbortSignal.timeout(TEMPLATES_WAIT_MS)])).catch(() => null)
        : null,
      prepareNote(
        {
          notebookId: props.notebookId,
          text,
          line:
            (place && place !== "top" ? place.line : null) ??
            (heading && early?.blocks ? renderedHeadingLine(early.blocks, heading, text) : null) ??
            1,
          formatted,
          look: detail.look,
        },
        abortSignal,
      ),
    ]);
    abortSignal.throwIfAborted();

    return {
      source: href,
      href: canonicalHref,
      props: {
        ...current(),
        noteId: note.id,
        noteTitle: note.title,
        noteLockedAt: note.lockedAt,
        historyIncomplete: note.historyIncomplete,
        initialContent: note.contentMd,
        initialAnnotations: annotations && { ...annotations, text: annotations.text ?? note.contentMd ?? "" },
        early,
        templates,
      },
      eventDetail: detail,
    };
  };

  const loadNote = async (href: string, abortSignal: AbortSignal): Promise<LoadedNote> => {
    setFailedSource(null);
    try {
      return await requestNote(href, abortSignal);
    } catch (error) {
      if (!abortSignal.aborted) setFailedSource(href);
      throw error;
    }
  };

  const routeState = query.create<string, LoadedNote>({
    source: routeSource,
    // Returning to the committed note after an abort or failure needs no server read.
    enabled: () => resolveSameNotebookNoteTarget(routeSource(), window.location.href, props.notebookId)?.noteShortId !== current().noteId,
    initial: {
      source: initialHref,
      data: {
        source: initialHref,
        href: initialHref,
        props: initialEditorProps,
        eventDetail: initialDetail,
      },
    },
    load: (href, { abortSignal }) => loadNote(href, abortSignal),
  });
  // Another note loads under the page's own progress line; the open note stays as it is until then.
  trackNavigation(() => routeState.loading() || routeState.refreshing() || storing());

  createEffect(() => {
    const loaded = routeState.data();
    if (loaded && routeSource() === loaded.source) {
      const applied = navigation.apply(loaded.source, loaded.href, () => {
        keepPlace();
        openedAt = arrival.place;
        leavePressedLink(loaded.props.noteId);
        setCurrent(loaded.props);
        layout.update({
          breadcrumbs: [
            { title: t().start, href: "/" },
            { title: t().notebooks },
            { title: loaded.props.notebookName, href: `/app/notebooks/${props.notebookId}` },
            { title: loaded.props.noteTitle },
          ],
          title: loaded.props.noteTitle,
        });
        // The page navigation says the title of a page it opens; this one opens a note without it.
        announce(loaded.props.noteTitle || t().untitled);
        window.dispatchEvent(new CustomEvent(NOTE_SOFT_NAVIGATED_EVENT, { detail: { ...loaded.eventDetail, href: loaded.href } }));
      });
      if (applied) return;
    }
    const failed = failedSource();
    if (routeState.error() && failed && routeSource() === failed) {
      navigation.fail(failed);
      return;
    }
  });

  const modeOf = (target: NoteNavigationTarget | null) =>
    target ? requestedPresentationMode(new URL(target.canonicalHref, window.location.href).searchParams) : undefined;
  /** The open editor stays for its own note in the same mode, such as a link to one of its headings. */
  const keepsEditor = (target: NoteNavigationTarget | null) => {
    const mode = modeOf(target);
    return target?.noteShortId === current().noteId && (!mode || mode === (props.readOnly ? "readonly" : "write"));
  };
  /** Back or Forward to this address replaces the open editor, so its unsent text asks first. */
  const leavesNote = (url: URL) =>
    url.href !== shownHref && !keepsEditor(resolveSameNotebookNoteTarget(url.href, url.href, props.notebookId));

  /** The open note takes the focus from the link that opened it. On a touch screen that would open the keyboard. */
  const leavePressedLink = (noteId: string) => {
    const link = document.activeElement;
    if (!(link instanceof HTMLAnchorElement) || window.matchMedia("(pointer: coarse)").matches) return;
    if (resolveSameNotebookNoteTarget(link.href, window.location.href, props.notebookId)?.noteShortId === noteId) link.blur();
  };

  /**
   * `traversal`: Back or Forward already moved the history, and the page navigation asked before it let them through.
   * `place`: where the note was read, for the retry of a Back or Forward that failed.
   */
  const navigateSoft = async (
    href: string,
    write?: HistoryWrite,
    { traversal = false, place = null }: { traversal?: boolean; place?: ReadingPlace | null } = {},
  ): Promise<SoftNavigationResult> => {
    setRetry(undefined);
    const target = resolveSameNotebookNoteTarget(href, window.location.href, props.notebookId);
    const mode = modeOf(target);
    const guard = keepsEditor(target) ? undefined : leaveGuard;
    if (guard && !traversal && !(await guard.confirmLeave())) return { kind: "superseded" };
    if (!target) return { kind: "fallback" };
    if (props.readOnly) {
      // Read-only opens another note through the shell; the open note stays, so a link to its heading opens in place.
      if (target.noteShortId !== current().noteId || (mode && mode !== "readonly")) return { kind: "fallback" };
    } else if (mode && mode !== "write") return { kind: "fallback" };
    if (!traversal && stayOnNotebookPage(shownHref)) takeEntry(placeNow());
    const stays = target.noteShortId === current().noteId;
    if (stays && !traversal) keepPlace();
    const returnsTo = traversal ? entryPlace(target.noteShortId) : place;
    arrival = { hash: returnsTo ? "" : target.hash, place: returnsTo };
    if (guard) pendingGuardedNavigations++;
    const result = await navigation.navigate(target, write);
    if (guard) pendingGuardedNavigations--;
    if (result.kind === "fallback" && retry()?.href === target.canonicalHref) {
      guard?.releaseLeave();
      setRetry({
        href: target.canonicalHref + target.hash,
        write: traversal || write === "replace" ? "replace" : "push",
        place: returnsTo,
      });
      if (traversal) keepOnEntry();
      return { kind: "superseded" };
    }
    if (result.kind === "applied") {
      shownHref = new URL(result.href, window.location.href).href;
      const heading = headingFromHash(target.hash);
      if (stays && traversal && (returnsTo || !heading)) openEditor?.show(returnsTo ?? "top");
      if (window.location.href === shownHref) takeEntry(returnsTo ?? (stays && !heading ? placeNow() : null));
      // The caller adds the entry in a moment; the note marks it when it first keeps its place.
      else visit = null;
    } else if (result.kind === "superseded" && pendingGuardedNavigations === 0) guard?.releaseLeave();
    return result;
  };

  // A fresh edit belongs to the note still on screen. Never replace it with a response to an earlier click.
  let shell: Element | null = null;
  const keepEditing = () => {
    if (pendingGuardedNavigations) {
      navigation.cancel();
      if (window.location.href !== shownHref) keepOnEntry();
    }
    if (stayOnNotebookPage(shownHref, shell)) takeEntry(placeNow());
  };

  onMount(() => {
    shell = document.querySelector("[data-nav-shell]");
    // Solid creates the editor and removes the preview in the same flush, before the next frame.
    document.getElementById(NOTE_PREVIEW_ID)?.remove();
    const onClick = (event: MouseEvent) => {
      const link = linkClick(event);
      if (!link) return;
      const href = link.href;
      const target = resolveSameNotebookNoteTarget(href, window.location.href, props.notebookId);
      if (!target) {
        // Keep an explicitly selected presentation mode on routes handled by the shell.
        const inherited = inheritPresentationMode(href, window.location.href);
        if (inherited !== href) {
          event.preventDefault();
          void swapPage(inherited);
        }
        return;
      }
      event.preventDefault();
      void navigateSoft(href, "push").then((result) => {
        if (result.kind === "fallback") void swapPage(`${target.canonicalHref}${target.hash}`);
      });
    };

    const onPopState = () => {
      // The open note has this address, so nothing loads, and a note still loading from an earlier Back is dropped. A
      // closing sheet that leaves its history entry moves nothing; another visit of the note has a place of its own.
      if (window.location.href === shownHref) {
        navigation.cancel();
        // The entry a failed Back or Forward arrived on is left behind: its retry adds one here.
        setRetry((failed) => failed && { ...failed, write: "push" });
        if (onOtherEntry()) showEntry();
        else keepPlace();
        return;
      }
      void navigateSoft(window.location.href, undefined, { traversal: true }).then((result) => {
        if (result.kind === "fallback") window.location.reload();
      });
    };

    const onFilterChanged = () => {
      shownHref = window.location.href;
    };

    document.addEventListener("click", onClick);
    const stopFollowing = listenPopState(onPopState);
    window.addEventListener(SIDEBAR_FILTER_CHANGED_EVENT, onFilterChanged);
    onCleanup(
      registerSearchNavigation(async ({ href }) => {
        const target = inheritPresentationMode(href, window.location.href);
        const noteTarget = resolveSameNotebookNoteTarget(target, window.location.href, props.notebookId);
        const mode = requestedPresentationMode(new URL(target, window.location.href).searchParams);
        if (noteTarget && !props.readOnly && (!mode || mode === "write")) {
          const result = await navigateSoft(target, "push");
          if (result.kind === "fallback" || retry()?.href === target) {
            // Search reports the failure and the note stays open, so a confirmed leave must not outlive it.
            leaveGuard?.releaseLeave();
            throw new Error("Note navigation failed");
          }
          return true;
        }
        if (target !== href) {
          void swapPage(target);
          return true;
        }
        return false;
      }),
    );
    const offSoftRequests = handleSoftNoteNavigationRequests((href, options) => navigateSoft(href, options.push ? "push" : undefined));
    onCleanup(() => {
      document.removeEventListener("click", onClick);
      stopFollowing();
      window.removeEventListener(SIDEBAR_FILTER_CHANGED_EVENT, onFilterChanged);
      offSoftRequests();
      navigation.dispose();
    });
  });

  return (
    <div class="relative flex-1 min-w-0 flex flex-col overflow-hidden">
      <Show when={current()} keyed>
        {(note) => {
          const startPosition = openedAt;
          openedAt = null;
          const startFocus = previewFocus;
          previewFocus = null;
          return (
            <EditorInstance
              {...note}
              linkedHeading={linkedHeading}
              startPosition={startPosition}
              startFocus={startFocus}
              registerLeaveGuard={registerLeaveGuard}
              leavesNote={leavesNote}
              keepEditing={keepEditing}
              onStoring={setStoring}
              followPlace={followPlace}
            />
          );
        }}
      </Show>
      <Show when={retry()}>
        {(failed) => (
          <EditorNotice
            tone="bad"
            title={t().loadNoteFailed}
            action={{
              label: t().retry,
              onClick: () => {
                const { href, write, place } = failed();
                void navigateSoft(href, write, { place }).then((result) => {
                  if (result.kind !== "fallback") return;
                  if (write === "push") return void swapPage(href);
                  // As Back does where the editor cannot open the note: the entry keeps its place through the reload.
                  navigate(href, { replace: true, scroll: "manual", viewTransition: false });
                  window.location.reload();
                });
              },
            }}
          >
            {t().retryNote}
          </EditorNotice>
        )}
      </Show>
    </div>
  );
}

function EditorInstance(
  props: EditorInstanceProps & {
    linkedHeading: Accessor<LinkedHeading | null>;
    startPosition: ReadingPlace | null;
    /** Gives the focus back that the server preview had. */
    startFocus: ReturnType<typeof earlyFocus> | null;
    registerLeaveGuard: (guard: LeaveGuard) => () => void;
    leavesNote: (url: URL) => boolean;
    keepEditing: () => void;
    onStoring: (storing: boolean) => void;
    followPlace: (editor: OpenEditor) => () => void;
  },
) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [connected, setConnected] = createSignal(false);
  const [device, setDevice] = createSignal<NotebookDeviceState>({ pending: false, saved: false, failed: false, recovery: false });
  const [deviceReady, setDeviceReady] = createSignal(false);
  const [deviceOpening, setDeviceOpening] = createSignal(false);
  const [tabOnly, setTabOnly] = createSignal(false);
  const [deviceKept, setDeviceKept] = createSignal(false);
  const [deviceOpenError, setDeviceOpenError] = createSignal<"access" | "network" | null>(null);
  let documentClient: NotebookDocumentClient | undefined;
  let provider: NotebookDocumentClient["provider"] | undefined;
  const documentAbort = new AbortController();
  const [historyIncomplete, setHistoryIncomplete] = createSignal(props.historyIncomplete);
  const [storageExhausted, setStorageExhausted] = createSignal(false);
  createEffect(() => {
    if (props.historyIncomplete) setHistoryIncomplete(true);
  });
  const [isDark, setIsDark] = createSignal(document.documentElement.classList.contains("dark"));
  const [richMode, setRichMode] = createSignal(props.initialRichMode !== "source");
  const syncEnded = createSyncEnded({
    messages: t,
    hasUnsentChanges: () => hasUnsentChanges(),
    resume: () => provider?.resume(),
    focusEditor: () => editorView()?.focus(),
  });
  // Edits the server has not confirmed yet, also those typed before the live note arrived, hold leaving until it does.
  const sentWaiters = new Set<() => void>();
  const notifySent = () => {
    if (hasUnsentChanges() || earlyChangeWaits(props.noteId)) return;
    for (const resolve of sentWaiters) resolve();
    sentWaiters.clear();
  };
  let leaving: Promise<boolean> | undefined;
  /** One wait and one question at a time, whether a note link or the page navigation asks. */
  const confirmLeave = (): Promise<boolean> => {
    leaving ??= (holdsLeave() || holdsUnsent() ? leaveAfterSent() : syncEnded.confirmLeave()).finally(() => {
      leaving = undefined;
    });
    return leaving;
  };
  onCleanup(props.registerLeaveGuard({ confirmLeave, releaseLeave: syncEnded.releaseLeave }));
  const tabKeys = createTabKeyPreference(() => !!props.readOnly || !!syncEnded.ended());

  // The authorized snapshot initializes Yjs before editing. SSR text is presentation only,
  // so the saved base is never inserted into the document a second time.
  const doc = new Y.Doc({ gc: true });
  const ytext = doc.getText("codemirror");
  /** The saved text the editor shows until collaboration starts; a newer save by someone else replaces it. */
  const baseText = editorText(props.initialContent ?? "", !!props.readOnly);
  const awareness = new Awareness(doc);

  // The websocket supplies the authenticated identity for remote cursor presence.
  awareness.setLocalStateField("cursor", null);

  // One shared editor view; Notebook extensions reconfigure their own compartments of it.
  // Reactive extensions are slots of the one shared view; the toolbar formats the same editor.
  const editorState = createEditor();
  const addExtension = editorState.use;
  const editorView = editorState.view;
  const tableControls = editorState.controls;
  let openTablePicker = () => {};
  const tablePresentation = createNotebookTablePresentation({
    ...notebookTableOptions(props.notebookId),
    locale,
    openLink: notebookUrlOptions(props.notebookId).openLink,
  });
  const comments = createEditorComments({
    notebookId: props.notebookId,
    noteId: props.noteId,
    me: { id: props.userId, name: props.displayName },
    canWrite: props.canWrite,
    editable: () => !props.readOnly && !syncEnded.ended(),
    readOnly: !!props.readOnly,
    initial: props.initialAnnotations,
    view: editorView,
  });
  addExtension(comments.extension);
  /** What the page half of the bar needs, beside the writing tools and beside the bar of a stopped sync. */
  const pageComments: NoteComments = {
    get open() {
      return comments.openCount();
    },
    onOpen: comments.ui.requestList,
  };
  let commentsHost: HTMLDivElement | undefined;
  const [commentsExtent, setCommentsExtent] = createSignal(0);
  /** The visible saved text, then the live collaborative text after replay. */
  const currentText = () => editorView()?.state.doc.toString() ?? baseText;

  // Book's rendering of the draft, or of the saved note in read-only mode: block previews and heading lines.
  const loadBlockPreview = async (markdown: string | undefined, abortSignal: AbortSignal, pages?: ReadonlyMap<number, number>) => {
    const json = {
      ...(markdown === undefined ? {} : { markdown }),
      ...(pages?.size ? { pages: Object.fromEntries([...pages].map(([line, page]) => [String(line), page])) } : {}),
    };
    const response = await apiClient[":id"].notes[":noteId"]["block-preview"].$post(
      { param: { id: props.notebookId, noteId: props.noteId }, json },
      { init: { signal: abortSignal } },
    );
    if (!response.ok) throw new Error(queryBlockMessages.resolve([locale()]).t.failed);
    return response.json();
  };
  const blockPreviews = createQueryBlockPreviews({
    notebookId: props.notebookId,
    noteId: props.noteId,
    readOnly: !!props.readOnly,
    initialMarkdown: baseText,
    initial: props.early?.blocks ? { result: props.early.blocks, complete: props.early.complete } : undefined,
    view: editorView,
    enabled: richMode,
    locale,
    load: (markdown, pages, abortSignal) => loadBlockPreview(markdown, abortSignal, pages),
  });
  addExtension(cellFormattingKeys(tableControls));
  addExtension(tableCellSearch);
  addExtension(blockPreviews.listener);

  const undoManager = props.readOnly ? null : new Y.UndoManager(ytext);
  const collab = new Compartment();
  const [collabStarted, setCollabStarted] = createSignal(false);
  const [collabActive, setCollabActive] = createSignal(false);
  const startCollaboration = () => {
    if (props.readOnly || !deviceReady() || syncEnded.ended() || collabStarted()) return;
    setCollabStarted(true);
    syncState.start();
    provider?.connect();
  };
  if (!props.readOnly && undoManager) {
    addExtension(collab.of([history(), keymap.of(historyKeymap)]));
    addExtension(() => isolateYjsHistory(undoManager));
    addExtension(cloudLinkPasteExtension());
    // Reading or switching notes needs no collaboration; text edits and editable table focus start it.
    addExtension(
      EditorView.updateListener.of((update) => {
        if (
          !update.docChanged ||
          update.transactions.every(
            (tr) => tr.annotation(firstEditsSettled) || tr.annotation(Transaction.remote) || tr.annotation(ySyncAnnotation),
          )
        )
          return;
        props.keepEditing();
        startCollaboration();
        structureChanged();
        // The typed words are unsent until the live note confirms them; leaving asks first.
        syncEnded.refresh();
        notifySent();
      }),
    );
  }
  /** Edits get a moment to arrive; words in a field that nobody has sent are asked about, with the edits or alone. */
  const leaveAfterSent = async (): Promise<boolean> => {
    if (holdsLeave()) {
      props.onStoring(true);
      await Promise.race([
        new Promise<void>((resolve) => sentWaiters.add(resolve)),
        new Promise((resolve) => setTimeout(resolve, FIRST_EDITS_LEAVE_WAIT_MS)),
      ]);
      props.onStoring(false);
    }
    if (!holdsLeave() && !holdsUnsent()) return syncEnded.confirmLeave();
    const text = t();
    return (
      (await prompts.confirm(text.leaveUnsavedConfirm, {
        title: text.leaveNote,
        icon: "ti ti-logout",
        variant: "danger",
        confirmText: text.leaveNote,
      })) === true
    );
  };
  // Words begun in a field while another note loads belong to this note, like an edit.
  createEffect(on(holdsUnsent, (unsent) => unsent && props.keepEditing(), { defer: true }));
  /** Edits not yet confirmed by the server, including those typed before the live document arrived. */
  const hasUnsentChanges = () =>
    (tabOnly() && !collabActive() && currentText() !== baseText) ||
    (device().pending && !device().saved) ||
    (provider?.hasUnsentChanges() ?? false);
  /**
   * Leaving waits only while this editor's own edits are on their way, or a change pressed in the early view is still to
   * be done; an ended session has its own bar and prompt.
   */
  const holdsLeave = () => earlyChangeWaits(props.noteId) || (collabStarted() && !syncEnded.ended() && hasUnsentChanges());
  /** Whether edits are on their way, as a signal for the pill's "Saving …" (EditorToolbar); set where the sync reports a change. */
  const [unsent, setUnsent] = createSignal(false);
  const followUnsent = () => setUnsent(hasUnsentChanges());
  createEffect(on(device, followUnsent));

  // Normally the authorized Y.Doc loads before typing and the first keystroke is device-backed.
  // Explicit tab-only input during an outage stays in the editor until an authorized read succeeds.
  const settleFirstEdits = () => {
    const view = editorView();
    if (!view || !undoManager || collabActive()) return;
    const edited = view.state.doc.toString();
    const text = ytext.toString();
    if (text !== edited)
      view.dispatch({
        changes: changesBetween(edited, text) ?? { from: 0, to: edited.length, insert: text },
        annotations: [firstEditsSettled.of(true), Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      });
    view.dispatch({
      effects: collab.reconfigure([
        yCollab(ytext, null, { undoManager }),
        remoteCursors(ytext, awareness),
        tableCellPresence(ytext, awareness),
      ]),
    });
    undoManager?.stopCapturing();
    setCollabActive(true);
    syncState.unsentChanged();
    followUnsent();
    syncEnded.refresh();
    notifySent();
  };

  let cursorIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let cursorHiddenByIdle = false;

  const publishCurrentCursor = (view: EditorView) => {
    if (!collabActive()) return;
    const selection = view.state.selection.main;
    awareness.setLocalStateField("cursor", {
      anchor: Y.createRelativePositionFromTypeIndex(ytext, selection.anchor),
      head: Y.createRelativePositionFromTypeIndex(ytext, selection.head),
    });
    cursorHiddenByIdle = false;
  };

  const hideCursorForIdle = () => {
    awareness.setLocalStateField("cursor", null);
    cursorHiddenByIdle = true;
  };

  const scheduleCursorIdleHide = () => {
    if (cursorIdleTimer) {
      clearTimeout(cursorIdleTimer);
    }
    cursorIdleTimer = setTimeout(() => {
      hideCursorForIdle();
    }, CURSOR_IDLE_TIMEOUT_MS);
  };

  // A focused table cell is inside the view but is not CodeMirror's own focus.
  const editorFocused = () => {
    const view = editorView();
    return !!view && (view.hasFocus || view.contentDOM.contains(document.activeElement));
  };

  const publishCellSelection = (selection: { anchor: number; head: number } | null) => {
    if (!selection || props.readOnly || syncEnded.ended()) return;
    // Table structure needs replayed identities before its first mutation, even when no text was typed.
    startCollaboration();
    if (!collabActive()) return;
    awareness.setLocalStateField("cursor", {
      anchor: Y.createRelativePositionFromTypeIndex(ytext, selection.anchor),
      head: Y.createRelativePositionFromTypeIndex(ytext, selection.head),
    });
    cursorHiddenByIdle = false;
    scheduleCursorIdleHide();
  };

  const markCursorActivity = (view?: EditorView) => {
    scheduleCursorIdleHide();
    if (cursorHiddenByIdle && view) {
      publishCurrentCursor(view);
    }
  };

  addExtension(
    EditorView.updateListener.of((update) => {
      if (!update.view.hasFocus) return;
      if (update.docChanged || update.selectionSet) {
        markCursorActivity(update.view);
      }
    }),
  );

  /** Whether anybody has scrolled this note since it opened, or it opened where they had read it. */
  let scrolled = !!props.startPosition;
  const linkedHeadingJump = createLinkedHeadingJump({
    noteId: props.noteId,
    linkedHeading: props.linkedHeading,
    view: editorView,
    drawn: props.early?.blocks,
    loadHeadings: (abortSignal) => loadBlockPreview(props.readOnly ? undefined : currentText(), abortSignal),
    scrolled: () => scrolled,
    focus: !props.readOnly,
  });
  addExtension(linkedHeadingJump.extension);

  // A note that holds at most its title offers templates below it; the offer follows the title line.
  const [blankNote, setBlankNote] = createSignal(isBlankNoteText(baseText));
  const [layoutTick, setLayoutTick] = createSignal(0);
  addExtension(
    EditorView.updateListener.of((update) => {
      if (update.docChanged) setBlankNote(isBlankNoteText(update.state.doc));
      if (update.docChanged || update.geometryChanged || update.viewportChanged) setLayoutTick((tick) => tick + 1);
    }),
  );

  addExtension(editor.basicExtensions());
  // Custom formatting commands dispatch changes even in a read-only state.
  addExtension(() => (syncEnded.ended() ? [] : formattingKeymap({ notebookId: props.notebookId })));
  // Pending completion callbacks still read their state after sync ends.
  // Keep that state installed while removing every source from the read-only note.
  addExtension(() =>
    syncEnded.ended()
      ? autocompletion({ override: [] })
      : slashCommandsExtension({
          notebookId: props.notebookId,
          notebookName: props.notebookName,
          locale: locale(),
          openTablePicker: () => openTablePicker(),
        }),
  );
  addExtension(editor.markdownExtension());
  addExtension(editor.searchTheme());
  let scrollPort: HTMLDivElement | undefined;
  addExtension(fadeScrollMarginsExtension(() => scrollPort));
  addExtension(syncEnded.extension);
  addExtension(() => (!props.readOnly && !deviceReady() ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []));
  /** Read-only only until the note's document has opened: what needs writing keeps its place, so nothing moves then. */
  const settling = () => !props.readOnly && !deviceReady() && !syncEnded.ended();
  // Tab indents unless the person prefers focus movement; Esc, then Tab always leaves the editor.
  addExtension(tabKeys.extension);
  let earlyPresses: ReturnType<typeof followEarlyPresses> | undefined;
  addExtension(
    EditorView.updateListener.of((update) => {
      // A saved text that replaces the shown one brings no edits, only the difference (`settleFirstEdits`, and the
      // comments of a note that is read); edits of other people come one by one.
      for (const tr of update.transactions)
        if (tr.docChanged) earlyPresses?.moved(tr, tr.annotation(Transaction.remote) === true && !tr.annotation(ySyncAnnotation));
    }),
  );
  /** Something put the caret into the text since the editor came: a link to a heading, a selection, a press. */
  let caretPlaced = false;
  addExtension(
    EditorView.updateListener.of((update) => {
      if (update.selectionSet) caretPlaced = true;
    }),
  );
  // List keys work whatever the Tab preference; toolbar formats follow the caret.
  const [format, setFormat] = createSignal(caretFormat(EditorState.create()), { equals: sameCaretFormat });
  addExtension(() =>
    props.readOnly
      ? []
      : [
          listCommandsExtension(notebookListOptions),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) setFormat(caretFormat(update.state));
          }),
        ],
  );

  createEffect(() => {
    const view = editorView();
    if (view) setFormat(caretFormat(view.state));
  });
  // An editor starts with its caret at 0, which are the hidden lines of the properties; nobody put it there.
  createEffect(() => {
    const view = editorView();
    if (!view || !richMode()) return;
    const start = propertiesEnd(view.state.doc);
    if (view.state.selection.main.from >= start) return;
    const placed = caretPlaced;
    view.dispatch({ selection: { anchor: start } });
    caretPlaced = placed;
  });

  addExtension(() => {
    if (richMode()) return isDark() ? editor.customDarkInit() : editor.customLightInit();
    return isDark() ? editor.rawDarkInit() : editor.rawLightInit();
  });

  addExtension(editor.noteScroller);
  // What stands under the title, as the preview and Book draw it. A newer one is written into what is drawn.
  const noteHead = () => props.noteHead?.(props.noteId) ?? null;
  addExtension(() => (richMode() ? [propertyLinesExtension, propertyRowKeys] : []));
  addExtension(() => titleLineExtension(untrack(noteHead), { rich: richMode() }));
  createEffect(() => {
    const head = noteHead();
    const view = editorView();
    if (!view) return;
    // A third heading brings the contents in above the text; the row that is written or read stays (`noteScroller`).
    showNoteHead(view, head);
  });

  // Markdown shows formula results beside the raw table cells; the formatted grid renders them in the cells.
  addExtension(() => (richMode() ? [] : [lineNumbers(), notebookSourceFormulasExtension({ locale })]));

  addExtension(() =>
    richMode()
      ? [
          caretIntoTableCell,
          tableCellCompletions,
          editorNoteBlocks({
            notebookId: props.notebookId,
            locale: locale(),
            labels: t(),
            tables: tablePresentation,
            imageSize: (url) => props.early?.imageSizes[url],
            loadedImage: takePicture,
            previews: blockPreviews.extension,
            settling,
          }),
          noteLinkPreview(props.notebookId, locale()),
          editor.initialMarkdownDecorationRefreshExtension(),
          editor.pointerSelectionMarkdownRefreshExtension(),
        ]
      : [],
  );

  const [syncDetail, setSyncDetail] = createSignal<SyncStateEventDetail>({ connected: true, lastSavedAt: null });
  const syncState = createSyncStateBridge({
    hasUnsentChanges: () => hasUnsentChanges(),
    emit: (detail) => {
      setSyncDetail(detail);
      if (!props.readOnly) window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail }));
    },
  });
  const providerOptions: Omit<YjsProviderOptions, "doc" | "awareness" | "noteId" | "appUrl"> = {
    undoManager: undoManager ?? undefined,
    onConnectionChange: (value) => {
      setConnected(value);
      syncState.connectionChanged(value);
      followUnsent();
      structureChanged();
    },
    onHistoryIncomplete: () => setHistoryIncomplete(true),
    onRetainedColumn: () => tableControls()?.notify(t().tableColumnRetained),
    onError: (error) => {
      if (error.code === "STORAGE_EXHAUSTED") setStorageExhausted(true);
    },
    onReady: () => {
      settleFirstEdits();
      if (!provider?.hasUnsentChanges()) setStorageExhausted(false);
      syncState.ready();
      followUnsent();
      syncEnded.ready();
      structureChanged();
    },
    onFatal: (error) => {
      syncState.end();
      syncEnded.end(error);
      structureChanged();
    },
    onUnsentChange: () => {
      if (!provider?.hasUnsentChanges()) setStorageExhausted(false);
      syncState.unsentChanged();
      followUnsent();
      syncEnded.refresh();
      structureChanged();
      notifySent();
    },
  };

  // F3 A: inserting in the middle, columns, deleting and alignment run on the server. The menu re-reads availability
  // whenever the provider's replay, connection or unsent state changes.
  const [structureRevision, setStructureRevision] = createSignal(0);
  const structureChanged = () => setStructureRevision((revision) => revision + 1);
  const runHistory = (direction: "undo" | "redo") => {
    if (props.readOnly || syncEnded.ended()) return;
    const view = editorView();
    if (!collabActive()) {
      if (tabOnly() && view) (direction === "undo" ? undo : redo)(view);
      return;
    }
    if (!provider) return;
    void provider[direction]().catch(() => tableControls()?.notify(t().tableActionFailed));
  };
  const canHistory = (direction: "canUndo" | "canRedo") => {
    structureRevision();
    if (syncEnded.ended()) return false;
    if (collabActive()) return !!provider?.[direction]();
    const view = editorView();
    return tabOnly() && !!view && (direction === "canUndo" ? undoDepth(view.state) : redoDepth(view.state)) > 0;
  };
  const [unknownTableAction, setUnknownTableAction] = createSignal<UnknownTableAction | null>(null);
  let inverseHandler: Parameters<TableStructureProvider["setInverseHandler"]>[0] | undefined;
  // TextEditor captures its host at mount, so this adapter must exist before async authorization.
  const tableStructure = createNotebookTableStructure({
    ytext,
    provider: {
      canStructure: () => provider?.canStructure() ?? false,
      restoreRevision: () => provider?.restoreRevision() ?? null,
      beginAction: (actionId) => {
        if (!provider) throw new Error("Notebook document is not ready");
        return provider.beginAction(actionId);
      },
      setInverseHandler: (handler) => {
        inverseHandler = handler;
        provider?.setInverseHandler(handler);
      },
    },
    track: structureRevision,
    post: (json) =>
      apiClient[":id"].notes[":noteId"]["table-action"].$post({ param: { id: props.notebookId, noteId: props.noteId }, json }),
    notify: (message) => tableControls()?.notify(message),
    fallback: () => t().tableActionFailed,
    onUnknown: (action) => setUnknownTableAction(action),
  });
  let initialization: Promise<void> | undefined;
  const initializeDevice = (memoryOnly = tabOnly()): Promise<void> => {
    if (!props.canWrite || documentAbort.signal.aborted || documentClient) return Promise.resolve();
    if (initialization) return initialization;
    setDeviceOpening(true);
    initialization = (async () => {
      try {
        setDeviceOpenError(null);
        // Read mode still offers an authorized pending copy (including a note locked
        // after typing). Ordinary readers do not open storage or a live socket.
        if (
          props.readOnly &&
          !(await listSharedTextOfflineGenerations({ userId: props.userId, draftId: `notebooks:${props.noteId}` })).length
        )
          return;
        const client = await openNotebookDocument({
          ...providerOptions,
          doc,
          awareness,
          noteId: props.noteId,
          appUrl: props.appUrl,
          notebookId: props.notebookId,
          userId: props.userId,
          signal: documentAbort.signal,
          recoveryOnly: props.readOnly,
          memoryOnly,
          onDeviceState: (state) => {
            setDevice(state);
            // the server's answer comes before the device lets go of its copy: only now nothing is unsaved
            syncState.unsentChanged();
            syncEnded.refresh();
            notifySent();
          },
        });
        if (documentAbort.signal.aborted) {
          client.dispose();
          return;
        }
        documentClient = client;
        provider = client.provider;
        if (inverseHandler) provider.setInverseHandler(inverseHandler);
        // During a server outage tab-only input stays in CodeMirror, without invented Yjs identities.
        // Carry it onto the committed document only after a fresh authorized read succeeds.
        if (tabOnly() && currentText() !== baseText) {
          const rebased = rebaseOnto(baseText, currentText(), ytext.toString());
          if (!rebased) {
            syncEnded.end({ code: "RESYNC_REQUIRED", message: "Tab input needs recovery", reopen: true });
            return;
          }
          applyToYText(ytext, rebased.changes, undoManager);
        }
        settleFirstEdits();
        setDeviceReady(true);
        if (collabStarted()) provider.connect();
        if (client.recovery) syncEnded.end({ code: "RESYNC_REQUIRED", message: "Device input needs recovery" });
        else if (client.pending) startCollaboration();
        structureChanged();
      } catch (error) {
        if (!documentAbort.signal.aborted) {
          const accessDenied = error instanceof NotebookAuthorizationError && [401, 403, 404].includes(error.status);
          if (accessDenied) setDeviceReady(false);
          setDeviceOpenError(accessDenied ? "access" : error instanceof NotebookAuthorizationError ? "network" : null);
          setDevice((previous) => ({ ...previous, failed: true }));
        }
      }
    })().finally(() => {
      initialization = undefined;
      setDeviceOpening(false);
    });
    return initialization;
  };
  onMount(() => void initializeDevice());
  const editInTab = async () => {
    // Access failures never offer this action. A failed server read can keep input
    // in this tab, but neither reads stored private bytes nor publishes it.
    if (props.readOnly || !props.canWrite || deviceOpening() || deviceOpenError() === "access") return;
    setTabOnly(true);
    // A server retry may wait on an unavailable proxy. The explicit choice lets
    // typing start now; initializeDevice rebases it when authorization returns.
    if (deviceOpenError() === "network") {
      setDeviceReady(true);
      editorView()?.focus();
    }
    await initializeDevice(true);
    if (documentAbort.signal.aborted || deviceOpenError() === "access") return;
    setDeviceReady(true);
    editorView()?.focus();
  };
  const discardDeviceInput = async () => {
    if (
      (await prompts.confirm(t().deviceDiscardConfirm, { title: t().deviceDiscard, variant: "danger", confirmText: t().deviceDiscard })) !==
      true
    )
      return;
    try {
      await documentClient?.discard();
      syncEnded.allowLeave();
      window.location.reload();
    } catch {
      setDevice((previous) => ({ ...previous, failed: true }));
    }
  };

  let disposed = false;
  const [headingLines, setHeadingLines] = createSignal(extractHeadingLines(baseText));
  let panelFrame: number | undefined;
  let lastActiveHeading: string | null | undefined;
  let askedHeading: string | undefined;
  let presencePending = false;
  let forcePresence = false;
  let lastPresence: string | undefined;
  const emitPanelLocations = () => {
    panelFrame = undefined;
    if (disposed) return;
    const view = editorView();
    if (view && scrollPort) {
      const height = Math.max(0, scrollPort.getBoundingClientRect().top + HEADING_REACHED - view.documentTop);
      const block = view.lineBlockAtHeight(height);
      const line = view.state.doc.lineAt(block.from).number;
      // The last sections may be too short to reach the top: at the note's end the reader is in the last one, or in the
      // one asked for while it is in view.
      const atEnd = scrollPort.scrollTop > 0 && scrollPort.scrollTop + scrollPort.clientHeight >= scrollPort.scrollHeight - 2;
      const asked = atEnd ? headingLines().find((heading) => heading.id === askedHeading) : undefined;
      const askedInView =
        asked !== undefined &&
        asked.line <= view.state.doc.lines &&
        view.documentTop + view.lineBlockAt(view.state.doc.line(asked.line).from).top >= scrollPort.getBoundingClientRect().top;
      const id = (askedInView ? asked : atEnd ? headingLines().at(-1) : headingAtLine(headingLines(), line))?.id ?? null;
      if (id !== lastActiveHeading) {
        lastActiveHeading = id;
        window.dispatchEvent(new CustomEvent<ActiveHeadingEventDetail>(ACTIVE_HEADING_EVENT, { detail: { id } }));
      }
    }
    if (presencePending && view) {
      const detail = presenceLocations(
        participantCursors(awareness, ytext),
        (position) => view.state.doc.lineAt(Math.min(position, view.state.doc.length)).number,
        headingLines(),
      );
      const serialized = JSON.stringify(Object.entries(detail).sort(([a], [b]) => a.localeCompare(b)));
      if (forcePresence || serialized !== lastPresence) {
        lastPresence = serialized;
        window.dispatchEvent(new CustomEvent(PRESENCE_LOCATIONS_EVENT, { detail }));
      }
      presencePending = false;
      forcePresence = false;
    }
    // Without a view yet, the request stays pending; the view's first geometry update sends it.
  };
  const schedulePanelLocations = () => {
    if (disposed) return;
    if (panelFrame === undefined) panelFrame = requestAnimationFrame(emitPanelLocations);
  };
  const schedulePresenceLocations = () => {
    presencePending = true;
    schedulePanelLocations();
  };
  awareness.on("change", schedulePresenceLocations);
  addExtension(
    EditorView.updateListener.of((update) => {
      if (update.geometryChanged || update.viewportChanged) schedulePanelLocations();
    }),
  );
  // A bar that mounts after the editor asks once for everything it mirrors, the text mode included.
  const onSyncStateRequest = () => {
    if (provider) syncState.request();
    window.dispatchEvent(new CustomEvent(RICH_MODE_CHANGED_EVENT, { detail: { isRich: richMode() } }));
    lastActiveHeading = undefined;
    forcePresence = true;
    schedulePresenceLocations();
  };
  const onJumpToParticipant = (event: Event) => {
    const detail = (event as CustomEvent<JumpToParticipantEventDetail>).detail;
    const view = editorView();
    if (!view || typeof detail?.userId !== "string") return;
    const position = participantCursors(awareness, ytext).get(detail.userId)?.position;
    if (position === null || position === undefined) return;
    view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) });
  };

  let themeObserver: MutationObserver | undefined;
  let tocDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingFocusFrames = new Set<number>();
  let lastDerivedTitle = props.noteTitle;

  /** Where the "[ ]" of each task the panel shows stands now; -1 once it is gone. */
  let taskMarks: number[] = [];
  /** What the line, the contents and the panels say about the text; the note is read once for all of them. */
  const emitDerivedDocState = () => {
    const md = currentText();
    setHeadingLines(extractHeadingLines(md));
    schedulePresenceLocations();
    const title = deriveNoteTitle(md);
    if (title !== lastDerivedTitle) {
      lastDerivedTitle = title;
      layout.update({
        breadcrumbs: [
          { title: t().start, href: "/" },
          { title: t().notebooks },
          { title: props.notebookName, href: `/app/notebooks/${props.notebookId}` },
          { title },
        ],
        title,
      });
      window.dispatchEvent(new CustomEvent(NOTE_TITLE_CHANGED_EVENT, { detail: { noteId: props.noteId, title } }));
    }
    // The headings parsed above are the outline too, with each section's tasks and digest for the contents; a second parse
    // would double the cost on long notes.
    const drawn = drawnInEditor(md);
    const { files, links, tasks } = partsOf(drawn);
    taskMarks = editorView() ? drawn.tasks.map(({ at }) => at) : [];
    window.dispatchEvent(
      new CustomEvent<NoteHeadEventDetail>(NOTE_HEAD_EVENT, {
        detail: {
          noteId: props.noteId,
          outline: outlineSections(md, headingLines(), tasks),
          ownContents: hasOwnContents(md),
          tasks,
          tags: noteTags(md),
          properties: readProperties(md),
          words: countWords(md),
          textBytes: new TextEncoder().encode(md).length,
          files,
          links,
          writable: writable() || (props.readOnly || syncEnded.ended() ? false : null),
        },
      }),
    );
  };

  const writable = () => !!editorView() && deviceReady() && !props.readOnly && !syncEnded.ended();
  // The tasks can be checked in their panel from here on, and no more once the sync ended.
  createEffect(on(writable, () => queueMicrotask(() => !disposed && emitDerivedDocState()), { defer: true }));

  /** The same change a press on the box in the text makes, and one step for undo. */
  const onToggleTask = (event: Event) => {
    const view = editorView();
    const at = taskMarks[(event as CustomEvent<TaskToggleEventDetail>).detail.index];
    if (!view || at === undefined || !writable()) return;
    event.preventDefault();
    const mark = at < 0 ? "" : view.state.sliceDoc(at, at + 3);
    if (/^\[[ xX]\]$/.test(mark)) {
      undoManager?.stopCapturing();
      view.dispatch({ changes: { from: at, to: at + 3, insert: mark === "[ ]" ? "[x]" : "[ ]" }, annotations: isolateHistory.of("full") });
      undoManager?.stopCapturing();
    }
    // Also after someone else took the task away: the panel shows the text as it is.
    if (tocDebounceTimer) clearTimeout(tocDebounceTimer);
    emitDerivedDocState();
  };

  /** What this person wrote last in each property, to put their own lines right after two people wrote at once. */
  const ownProperties = new Map<string, string | Set<string>>();
  const changeTextProperties = (view: EditorView, changes: readonly TextChange[]) => {
    const change = () =>
      view.dispatch({ changes, annotations: [propertyWrite.of(true), ...(collabActive() ? [] : [isolateHistory.of("full")])] });
    if (collabActive() && undoManager) withoutUndoStep(undoManager, change);
    else change();
  };
  const putChanges = (view: EditorView, changes: readonly TextChange[]): boolean => {
    if (changes.length > 0) changeTextProperties(view, changes);
    if (tocDebounceTimer) clearTimeout(tocDebounceTimer);
    emitDerivedDocState();
    return changes.length > 0;
  };
  const putProperty = (key: string, written: string): boolean => {
    const view = editorView();
    if (!view || !writable()) return false;
    const changes = changeProperty(view.state.doc.toString(), key, written);
    ownProperties.set(key, written);
    return putChanges(view, changes);
  };
  const putMembers = (key: string, change: MemberChange): boolean => {
    const view = editorView();
    if (!view || !writable()) return false;
    const changes = changeMembers(view.state.doc.toString(), key, change);
    const own = ownProperties.get(key);
    const mine = new Set(typeof own === "object" ? own : []);
    for (const member of change.add ?? []) mine.add(member);
    for (const member of change.remove ?? []) for (const other of mine) if (sameMember(other, member)) mine.delete(other);
    ownProperties.set(key, mine);
    return putChanges(view, changes);
  };
  /** One step for each person, tag or link, so an undo leaves all others where they are. */
  const writeMembers = (key: string, { add = [], remove = [] }: MemberChange) => {
    const stand = () => writtenMembers(editorView()?.state.doc.toString() ?? "", key);
    const stands = (member: string) => stand().some((other) => sameMember(other, member));
    const step = (member: string, adds: boolean) => {
      if (stands(member) === adds) return;
      const before = stand();
      const at = before.findIndex((other) => sameMember(other, member));
      const after = at < 0 ? undefined : (before[at - 1] ?? null);
      const insert = () => !stands(member) && putMembers(key, { add: [member], after });
      const take = () => stands(member) && putMembers(key, { remove: [member] });
      if (!(adds ? insert() : take()) || !collabActive()) return;
      provider?.addUndoStep(adds ? { undo: take, redo: insert } : { undo: insert, redo: take });
      structureChanged();
    };
    for (const member of remove) step(member, false);
    for (const member of add) step(member, true);
  };
  /** One step for undo, which takes back only this person's value: one that somebody else wrote since stays. */
  const onWriteProperty = (event: Event) => {
    const view = editorView();
    if (!view || !writable()) return;
    event.preventDefault();
    const detail = (event as CustomEvent<PropertyWriteEventDetail>).detail;
    if (!("written" in detail)) return writeMembers(detail.key, detail);
    const { key, written } = detail;
    const stands = () => writtenProperty(editorView()?.state.doc.toString() ?? "", key);
    const before = stands();
    if (!putProperty(key, written) || !collabActive()) return;
    const after = stands();
    const turn = (from: string, to: string) => () => stands() === from && putProperty(key, to);
    provider?.addUndoStep({ undo: turn(after, before), redo: turn(before, after) });
    structureChanged();
  };
  // Two people who write at once can leave a second block or a line beside it. Whoever wrote the line puts it right.
  addExtension(
    EditorView.updateListener.of((update) => {
      if (ownProperties.size === 0 || !update.docChanged || !update.transactions.some((tr) => tr.annotation(ySyncAnnotation))) return;
      queueMicrotask(() => {
        const view = editorView();
        if (disposed || !view || !writable()) return;
        const changes = settleProperties(view.state.doc.toString(), ownProperties);
        if (changes.length > 0) changeTextProperties(view, changes);
      });
    }),
  );
  const onHeadHistory = (event: Event) => runHistory((event as CustomEvent<HeadHistoryEventDetail>).detail.direction);
  /** From the rows under the title back into the text. */
  const onPropertiesLeft = (event: Event) => {
    const view = editorView();
    if (!view) return;
    event.preventDefault();
    const { to } = (event as CustomEvent<PropertiesLeftEventDetail>).detail;
    const title = titleLineEnd(view.state);
    const at = to === "title" ? title : Math.min(title + 1, view.state.doc.length);
    view.focus();
    view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
  };

  const onShowFile = (event: Event) => {
    const { id } = (event as CustomEvent<ShowFileEventDetail>).detail;
    const view = editorView();
    if (!view) return;
    event.preventDefault();
    const at = drawnInEditor(view.state.doc.toString()).files.get(id);
    if (at === undefined) return;
    view.dispatch({ effects: [...openSectionsAt(view.state, at), EditorView.scrollIntoView(at, { y: "center" })] });
    // Drawn only once the text has moved there.
    const line = () => {
      const { children } = view.contentDOM;
      // The last one that begins there or above: a line, or a notice or table that stands for several.
      const shown = [...children].findLast((child) => view.posAtDOM(child) <= at);
      return shown instanceof HTMLElement ? shown : null;
    };
    requestAnimationFrame(() => requestAnimationFrame(() => !disposed && markFile(view.contentDOM, id, line)));
  };

  const scheduleDerivedEmit = () => {
    if (tocDebounceTimer) clearTimeout(tocDebounceTimer);
    tocDebounceTimer = setTimeout(emitDerivedDocState, TOC_DEBOUNCE_MS);
  };

  // Typing only restarts the debounce; the heading index and the people's sections follow with the outline, so a
  // long note is not parsed again on every keystroke or remote update.
  const onTextUpdate = () => {
    scheduleDerivedEmit();
    printCopy?.changed();
  };
  // Local and remote edits both reach the editor's document, before and after collaboration starts.
  addExtension(
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      taskMarks = taskMarks.map((at) => (at < 0 ? at : (update.changes.mapPos(at, 1, MapMode.TrackDel) ?? -1)));
      onTextUpdate();
    }),
  );

  const changeRichMode = (next: boolean) => {
    const view = editorView();
    const restore = view && scrollPort ? keepReadingPosition(view, scrollPort, { selection: true }) : null;
    setRichMode(next);
    // Reactive presentation compartments settle before the next paint. The
    // outer scroll area must follow the same text as tables change height.
    if (restore) queueMicrotask(() => !disposed && restore());
    writeSettings(props.notebookId, { richMode: next ? "rich" : "source" });
  };
  const onToggleRich = () => changeRichMode(!richMode());

  // Tells the bar's "⋯" which view the text stands in: once on mount, then on every toggle.
  createEffect(() => {
    window.dispatchEvent(new CustomEvent(RICH_MODE_CHANGED_EVENT, { detail: { isRich: richMode() } }));
  });

  const exportContent = () =>
    historyIncomplete()
      ? withHistoryWarning(currentText(), `**${t().historyIncompleteTitle}** ${t().historyIncompleteDetail}`)
      : currentText();

  let printArticle!: HTMLElement;
  let printCopy: ReturnType<typeof createNotePrintCopy> | undefined;
  createEffect(() => {
    historyIncomplete();
    locale();
    printCopy?.changed();
  });

  // each takes the request, so the page does not answer it with the saved text
  const onCopy = (event: Event) => {
    event.preventDefault();
    void clipboard.copy(exportContent()).then(
      () => toast.success(t().contentCopied, { title: t().copiedTitle }),
      () => toast.error(t().contentCopyFailed, { title: t().copyFailedTitle }),
    );
  };

  const onDownload = (event: Event) => {
    event.preventDefault();
    const filename = `${deriveNoteTitle(currentText())}.md`;
    files.downloadFileFromContent(exportContent(), filename, "text/markdown");
  };

  const onPdf = (event: Event) => {
    event.preventDefault();
    const detail = (event as CustomEvent<EditorPdfEventDetail>).detail;
    if (typeof detail?.open === "function") detail.open(exportContent());
  };

  const onScrollToHeading = (event: Event) => {
    const detail = (event as CustomEvent<{ id: string }>).detail;
    if (!detail?.id) return;
    const view = editorView();
    if (!view) return;
    event.preventDefault();

    // Against the document as it is now: the cached index may lag an edit by the debounce.
    const target = extractHeadingLines(view.state.doc.toString()).find((heading) => heading.id === detail.id);
    if (!target || target.line > view.state.doc.lines) return;
    const lineFrom = view.state.doc.line(target.line).from;
    askedHeading = target.id;
    view.dispatch({ selection: { anchor: lineFrom }, effects: EditorView.scrollIntoView(lineFrom, { y: "start", yMargin: 20 }) });
    schedulePanelLocations();
    // The caret stands at the heading, so writing goes on there; a finger's press opens no keyboard.
    if (!props.readOnly && !window.matchMedia("(pointer: coarse)").matches) view.focus();
  };

  const focusEditor = (attempts = 0, target: "start" | "end" = "start", scroll = true): boolean => {
    if (disposed) return false;
    const view = editorView();
    if (!view) {
      if (attempts < 8) {
        const frame = requestAnimationFrame(() => {
          pendingFocusFrames.delete(frame);
          focusEditor(attempts + 1, target, scroll);
        });
        pendingFocusFrames.add(frame);
      }
      return false;
    }

    // Behind the lines of the properties, which the formatted text does not show.
    const at = target === "end" ? view.state.doc.length : propertiesEnd(view.state.doc);
    // Record focus in the selection transaction. A later focus-only update can
    // otherwise clear Android's deferred first Enter before it is applied.
    view.focus();
    view.dispatch({
      selection: { anchor: at },
      scrollIntoView: scroll,
    });
    return true;
  };

  const selectInitialTitle = (attempts = 0): boolean => {
    if (disposed) return false;
    const view = editorView();
    if (!view) {
      if (attempts < 8) {
        const frame = requestAnimationFrame(() => {
          pendingFocusFrames.delete(frame);
          selectInitialTitle(attempts + 1);
        });
        pendingFocusFrames.add(frame);
      }
      return false;
    }
    const firstLine = view.state.doc.lineAt(propertiesEnd(view.state.doc));
    const marker = /^#\s+/.exec(firstLine.text);
    const from = firstLine.from + (marker?.[0].length ?? 0);
    view.focus();
    view.dispatch({ selection: { anchor: from, head: firstLine.to }, scrollIntoView: true });
    return true;
  };

  // ── Attachment upload pipeline ───────────────────────────────────────
  // Three trigger paths converge on the same `uploadAndInsert`:
  //   1. Picker modal (slash /file, footer button) — dispatches
  //      EDITOR_INSERT_ATTACHMENT_EVENT after upload-or-pick.
  //   2. Drag-drop anywhere on the note's workspace area.
  //   3. Paste of clipboard files (e.g. screenshots).
  const uploadFiles = (fileList: File[]) => {
    const view = editorView();
    if (view && deviceReady() && !props.readOnly && !syncEnded.ended() && fileList.length) void whileUnsent(uploadInOrder(view, fileList));
  };
  const uploadInOrder = async (view: EditorView, fileList: File[]) => {
    for (const file of fileList) {
      try {
        // Try to bring oversize images under the limit by scaling
        // their longer side. Returns null when no shrinking happened
        // (small enough already, non-image, or pipeline error) — we
        // upload the original and let the server enforce the limit.
        const shrunk = await maybeShrinkOversizeImage(file);
        const finalFile = shrunk ?? file;
        if (shrunk) {
          toast.success(
            t().imageResizedDescription({
              name: file.name,
              before: formatBytes(file.size, locale()),
              after: formatBytes(shrunk.size, locale()),
              limit: formatBytes(MAX_ATTACHMENT_SIZE_BYTES, locale()),
            }),
            { title: t().imageResized, iconClass: "ti ti-photo-edit" },
          );
        }
        await uploadAndInsert(view, props.notebookId, finalFile);
      } catch (error) {
        await prompts.error(error instanceof Error ? error.message : t().uploadFailed);
        return;
      }
    }
  };

  const onInsertAttachment = (event: Event) => {
    const view = editorView();
    const detail = (event as CustomEvent<AttachmentRef>).detail;
    if (!view || !detail || !deviceReady() || props.readOnly || syncEnded.ended()) return;
    insertAttachment(view, detail);
  };
  const onAddTag = (event: Event) => {
    const view = editorView();
    if (!view || !writable()) return;
    event.preventDefault();
    startTagAtEnd(view);
  };

  const onPaste = (event: ClipboardEvent) => {
    if (!deviceReady() || syncEnded.ended()) return;
    const fileList = Array.from(event.clipboardData?.files ?? []);
    if (fileList.length === 0) return;
    event.preventDefault();
    uploadFiles(fileList);
  };

  onMount(() => {
    printCopy = createNotePrintCopy(printArticle, {
      notebookId: props.notebookId,
      noteId: props.noteId,
      markdown: exportContent,
      locale,
      properties: props.noteProperties,
      printedValues: props.printedValues,
    });
    writeSettings(props.notebookId, { lastNoteId: props.noteId });
    const opensHeading = linkedHeadingJump.open();
    const startPosition = props.startPosition;
    // The editor view arrives later in this flush; the microtask still runs before the next paint.
    queueMicrotask(() => {
      const view = editorView();
      if (disposed || !view) return;
      if (startPosition && scrollPort) scrollToReadingPosition(view, scrollPort, startPosition);
      else drawFirstScreen(view);
      props.startFocus?.(view, baseText);
    });
    // What the reader pressed or selected before the note could be written in (early-input.ts).
    const presses = followEarlyPresses({
      noteId: props.noteId,
      text: baseText,
      view: editorView,
      writing: () => (settling() ? "soon" : props.readOnly || syncEnded.ended() ? "never" : "now"),
      headingLine: (id) => (props.early?.blocks ? renderedHeadingLine(props.early.blocks, id, currentText()) : null),
      tableLine: (view, from, row) => {
        const table = tablesIn(view.state).find((table) => table.from <= from && from <= table.to);
        const line = table && gridLine(table, row);
        return line ? view.state.doc.lineAt(line.from).number : null;
      },
      openComment: comments.open,
      openTag: openTagAt,
      drawnAt: (view, pos, act) => {
        if (!scrollPort) return act();
        const done = drawnAt(view, scrollPort, pos, act);
        // The page was at `pos` for a moment: that is not the place to keep.
        keepPlaceFromHere(view);
        return done;
      },
      notDone: (why) => toast(why === "changed" ? t().pressAgain : t().pressAgainLate, { title: t().pressAgainTitle }),
    });
    earlyPresses = presses;
    onCleanup(presses.stop);
    holdEarlyPresses(props.noteId);
    if (!props.readOnly) {
      // Initial device authorization can finish after mount. Focus once editing is enabled,
      // preserving both focus elsewhere and the reader's position in the preview.
      let initialFocusHandled = false;
      createEffect(
        on(deviceReady, (ready) => {
          if (!ready || initialFocusHandled) return;
          initialFocusHandled = true;
          queueMicrotask(() => {
            if (disposed || document.activeElement !== document.body) return;
            const newNote = consumeInitialTitleSelection(props.noteId);
            // Where the reader went before stays: a heading they opened, or what they selected.
            if (caretPlaced) editorView()?.focus();
            else if (newNote) selectInitialTitle();
            // A reader who scrolled keeps reading there; the caret still starts the note.
            else if (!opensHeading) focusEditor(0, "start", !startPosition && !scrollPort?.scrollTop);
          });
        }),
      );
      scheduleCursorIdleHide();
    }
    createEffect(() => {
      const view = editorView();
      if (!view) return;
      deviceReady();
      syncEnded.ended();
      // After the first scroll position and the first focus (above), so that neither undoes what a press opened, and before
      // the next paint.
      queueMicrotask(() => {
        if (disposed) return;
        takeEarlySelection(view, props.noteId, baseText);
        presses.replay();
      });
    });
    // First emit so the panel reflects the current doc immediately on mount,
    // not only after the first keystroke.
    emitDerivedDocState();
    schedulePanelLocations();
    scrollPort?.addEventListener("scroll", schedulePanelLocations, { passive: true });
    const placeMoved = props.followPlace({
      place: () => {
        const view = editorView();
        const place = view && scrollPort ? editorReadingPosition(view, scrollPort) : null;
        return place === "top" && !scrolled ? null : place;
      },
      show: (place) => {
        const view = editorView();
        if (view && scrollPort) scrollToReadingPosition(view, scrollPort, place);
      },
    });
    scrollPort?.addEventListener(
      "scroll",
      () => {
        scrolled = true;
        placeMoved();
      },
      { passive: true },
    );
    // Rows above the place may also grow without a scroll, for example with a font that comes late.
    createEffect(() => {
      const view = editorView();
      if (!view) return;
      const grown = new ResizeObserver(placeMoved);
      grown.observe(view.contentDOM);
      onCleanup(() => grown.disconnect());
    });
    window.addEventListener(SYNC_STATE_REQUEST_EVENT, onSyncStateRequest);
    window.addEventListener(JUMP_TO_PARTICIPANT_EVENT, onJumpToParticipant);

    // Showing or hiding the navigation rewraps the note; the same text stays at the top.
    let restoreReadingPosition: (() => void) | null = null;
    const onNavigationWillChange = () => {
      const view = editorView();
      restoreReadingPosition = view && scrollPort ? keepReadingPosition(view, scrollPort) : null;
    };
    const onNavigationChanged = () => {
      const restore = restoreReadingPosition;
      restoreReadingPosition = null;
      // After every listener of this event, so the navigation has already changed.
      if (restore) queueMicrotask(restore);
    };
    // Hiding the navigation while a tree row had focus hands focus to the note, with its caret.
    const onNavigationFocusLost = (event: Event) => {
      const view = editorView();
      if (!view || props.readOnly) return;
      event.preventDefault();
      view.focus();
    };
    window.addEventListener(NAVIGATION_VISIBILITY_WILL_CHANGE_EVENT, onNavigationWillChange);
    window.addEventListener(NAVIGATION_VISIBILITY_EVENT, onNavigationChanged);
    window.addEventListener(NAVIGATION_FOCUS_EVENT, onNavigationFocusLost);
    onCleanup(() => {
      window.removeEventListener(NAVIGATION_VISIBILITY_WILL_CHANGE_EVENT, onNavigationWillChange);
      window.removeEventListener(NAVIGATION_VISIBILITY_EVENT, onNavigationChanged);
      window.removeEventListener(NAVIGATION_FOCUS_EVENT, onNavigationFocusLost);
    });

    let savedTextRequest: AbortController | undefined;
    const readSavedText = async (request: AbortController, attempt = 0): Promise<void> => {
      try {
        await initializeDevice();
        if (request.signal.aborted || documentAbort.signal.aborted || collabStarted()) return;
        if (!documentClient) throw new Error("Notebook document is not ready");
        await documentClient.refresh(request.signal);
      } catch (error) {
        if (request.signal.aborted || documentAbort.signal.aborted) return;
        if (error instanceof NotebookAuthorizationError || attempt >= SAVED_TEXT_RETRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
        return readSavedText(request, attempt + 1);
      }
    };
    const onWorkspaceEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      const { event } = detail;
      if (props.readOnly || collabStarted() || event.notebookId !== props.notebookId) return;
      // A note deleted elsewhere before anyone typed here reopens as the server now shows it.
      if (event.type === "note.deleted" && event.noteId === props.noteId) {
        void refreshCurrentPath();
        return;
      }
      if (event.type === "note.updated") {
        if (event.note.id !== props.noteId) return;
        if (event.note.historyIncomplete) setHistoryIncomplete(true);
      } else if (event.type !== "workspace.invalidated") return;
      savedTextRequest?.abort();
      const request = new AbortController();
      savedTextRequest = request;
      detail.cover(readSavedText(request));
    };
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    onCleanup(() => {
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      savedTextRequest?.abort();
    });
    protectUnsavedInput({
      dirty: () => holdsLeave() || holdsUnsent() || syncEnded.shouldConfirmLeave(),
      leaves: props.leavesNote,
      confirm: confirmLeave,
    });
    window.addEventListener(TOC_SCROLL_EVENT, onScrollToHeading);
    window.addEventListener(TOGGLE_RICH_MODE_EVENT, onToggleRich);
    window.addEventListener(EDITOR_COPY_EVENT, onCopy);
    window.addEventListener(EDITOR_DOWNLOAD_EVENT, onDownload);
    window.addEventListener(EDITOR_PDF_EVENT, onPdf);
    window.addEventListener(EDITOR_INSERT_ATTACHMENT_EVENT, onInsertAttachment);
    window.addEventListener(EDITOR_ADD_TAG_EVENT, onAddTag);
    window.addEventListener(TASK_TOGGLE_EVENT, onToggleTask);
    window.addEventListener(SHOW_FILE_EVENT, onShowFile);
    window.addEventListener(PROPERTY_WRITE_EVENT, onWriteProperty);
    window.addEventListener(PROPERTIES_LEFT_EVENT, onPropertiesLeft);
    window.addEventListener(HEAD_HISTORY_EVENT, onHeadHistory);

    themeObserver = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });

    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  });

  onCleanup(() => {
    disposed = true;
    printCopy?.dispose();
    syncState.dispose();
    if (panelFrame !== undefined) cancelAnimationFrame(panelFrame);
    awareness.off("change", schedulePresenceLocations);
    scrollPort?.removeEventListener("scroll", schedulePanelLocations);
    window.removeEventListener(SYNC_STATE_REQUEST_EVENT, onSyncStateRequest);
    window.removeEventListener(JUMP_TO_PARTICIPANT_EVENT, onJumpToParticipant);
    for (const frame of pendingFocusFrames) cancelAnimationFrame(frame);
    pendingFocusFrames.clear();
    if (cursorIdleTimer) {
      clearTimeout(cursorIdleTimer);
    }
    if (tocDebounceTimer) {
      clearTimeout(tocDebounceTimer);
    }
    window.removeEventListener(TOC_SCROLL_EVENT, onScrollToHeading);
    window.removeEventListener(TOGGLE_RICH_MODE_EVENT, onToggleRich);
    window.removeEventListener(EDITOR_COPY_EVENT, onCopy);
    window.removeEventListener(EDITOR_DOWNLOAD_EVENT, onDownload);
    window.removeEventListener(EDITOR_PDF_EVENT, onPdf);
    window.removeEventListener(EDITOR_INSERT_ATTACHMENT_EVENT, onInsertAttachment);
    window.removeEventListener(EDITOR_ADD_TAG_EVENT, onAddTag);
    window.removeEventListener(TASK_TOGGLE_EVENT, onToggleTask);
    window.removeEventListener(SHOW_FILE_EVENT, onShowFile);
    window.removeEventListener(PROPERTY_WRITE_EVENT, onWriteProperty);
    window.removeEventListener(PROPERTIES_LEFT_EVENT, onPropertiesLeft);
    window.removeEventListener(HEAD_HISTORY_EVENT, onHeadHistory);
    themeObserver?.disconnect();
    documentAbort.abort();
    documentClient?.dispose();
    undoManager?.destroy();
    awareness.destroy();
    doc.destroy();
  });

  return (
    // The tool pill floats over the bottom edge of the note in Write and in Read (layers and shadows).
    <div class="notebook-editor-frame relative flex-1 min-w-0 flex flex-col overflow-hidden" data-notebook-pills="">
      <article ref={printArticle} class="notebook-book-content notebook-note-print" />
      {/* Once retries stop, the sync-ended bar owns the message; this notice promises retries. */}
      <Show when={storageExhausted() && !syncEnded.ended()}>
        <EditorNotice tone="bad" title={t().storageExhaustedTitle}>
          {t().storageExhaustedDetail}
        </EditorNotice>
      </Show>
      <Show when={historyIncomplete()}>
        {/* The server's page showed it already when the note opened so; said only when it comes later. */}
        <EditorNotice tone="warn" title={t().historyIncompleteTitle} announce={!props.historyIncomplete}>
          {t().historyIncompleteDetail}
        </EditorNotice>
      </Show>
      {/* Never resubmitted automatically: the change may still arrive. Stopping only re-enables table actions. */}
      <Show when={unknownTableAction()}>
        {(action) => (
          <EditorNotice
            tone="warn"
            announce
            title={t().tableActionUnknownTitle}
            action={{ label: t().tableActionStopWaiting, onClick: () => action().stopWaiting() }}
          >
            {action().message ?? t().tableActionUnknownDetail}
          </EditorNotice>
        )}
      </Show>
      {/* k2b-ui gap: no v2 scroll area. The comments margin, the reading position, presence and Book measure this
          scroller (`.k2b-scroll-area`), and the server's preview draws the same one, so it stays v1. */}
      <ScrollArea
        ref={scrollPort}
        style={{ "scroll-padding-block": pillScrollPadding }}
        class="relative min-h-0 flex-1 cursor-text"
        onMouseDown={(event) => {
          if (props.readOnly || !pressMissedEditor(event)) return;
          event.preventDefault();
          if (focusEditor(0, "end")) {
            const view = editorView();
            if (view) {
              markCursorActivity(view);
            }
          }
        }}
        onMouseMove={() => {
          if (editorFocused()) {
            scheduleCursorIdleHide();
          }
        }}
        onKeyDown={() => {
          if (editorFocused()) {
            scheduleCursorIdleHide();
          }
        }}
        onPaste={props.readOnly ? undefined : onPaste}
        role="textbox"
        tabIndex={-1}
        aria-label={props.readOnly || syncEnded.ended() ? t().readonlySurface : t().editorSurface}
      >
        {/* The note's symbol and cover stand above its text, outside the document; they scroll away with it. */}
        {props.lookHead?.()}
        <div ref={commentsHost} class="notebook-comments-host" style={{ "min-height": `${commentsExtent()}px` }}>
          <TextEditor
            label={props.readOnly || syncEnded.ended() ? t().readonlySurface : t().editorSurface}
            initialValue={baseText}
            mode={richMode() ? "formatted" : "source"}
            onModeChange={(mode) => changeRichMode(mode === "formatted")}
            readOnly={!!props.readOnly || !deviceReady() || !!syncEnded.ended()}
            // Notebook keeps its own Markdown presentation, toolbar and view menu; the engine adds the shared table grid.
            presentation={() => []}
            toolbar={false}
            extensions={editorState.extension()}
            maxLength={NOTE_EDITOR_MAX_LENGTH}
            host={{
              undo: () => runHistory("undo"),
              redo: () => runHistory("redo"),
              boundary: () => undoManager?.stopCapturing(),
              isUndoing: () => provider?.isUndoing() ?? false,
              groupUndo: () => provider?.groupUndo() ?? (() => {}),
              withoutUndo: (change) => (undoManager ? withoutUndoStep(undoManager, change) : change()),
              structure: tableStructure,
              tabMovesFocus: () => !tabKeys.indents(),
              renderCell: taggedCells(locale, tablePresentation).renderCell,
              settling,
              formulas: tablePresentation.formulas,
              onCellSelection: publishCellSelection,
            }}
            // Clipboard image files upload through the surface's paste handler; only images without a file need the hint.
            onDroppedImages={(count, files) => files.length >= count}
            onAttachImages={() => openAttachmentPicker(props.notebookId, locale())}
            onReady={(controller, controls) => {
              editorState.attach(controller.view, { controller, controls });
            }}
          />
          <Show when={!props.readOnly && props.canWrite && (deviceReady() || props.templates) && !syncEnded.ended() && blankNote()}>
            <EmptyNoteTemplates
              view={editorView}
              host={() => commentsHost}
              notebookId={props.notebookId}
              initial={props.templates}
              inert={!deviceReady()}
              layout={layoutTick}
            />
          </Show>
          {comments.margin(
            () => commentsHost,
            () => commentsHost?.closest<HTMLElement>(".notebook-document-surface") ?? undefined,
            setCommentsExtent,
          )}
        </div>
      </ScrollArea>
      {comments.toolbar(() => scrollPort)}
      {/* Files dropped anywhere on the note's page upload and land at the cursor; while they are dragged, the note's
          frame shows where they go. */}
      <NoteDropTarget label={t().dropToInsert} disabled={props.readOnly || !deviceReady() || !!syncEnded.ended()} onFiles={uploadFiles} />
      <Show when={tabKeys.indents()}>
        <p id={tabKeys.hintId} class="sr-only">
          {t().tabIndentHint}
        </p>
      </Show>
      <Show when={!props.readOnly || device().failed || device().recovery}>
        <Show when={deviceReady() && device().recovery && (props.readOnly || provider?.recoveryInput().text !== currentText())}>
          <TextInput multiline readOnly label={t().deviceCopyLabel} value={deviceReady() ? (provider?.recoveryInput().text ?? "") : ""} />
        </Show>
        {/* Once sync ended, the red pill holds the device copy's actions; only a failing device store keeps this notice.
            k2b-ui gap: v2 Input has no read-only mode for the device copy above, which must stay selectable, so its
            field stays v1. */}
        <Show when={device().failed || (!syncEnded.ended() && (tabOnly() || device().recovery))}>
          <div data-notebook-device-state>
            <DeviceNotice
              bad={device().failed}
              text={
                deviceOpenError() === "access"
                  ? t().deviceAccessChanged
                  : tabOnly()
                    ? t().deviceTabOnly
                    : device().failed
                      ? deviceOpenError() === "network"
                        ? t().deviceOffline
                        : deviceReady()
                          ? t().deviceFailed
                          : t().deviceOpeningFailed
                      : deviceKept()
                        ? t().deviceKept
                        : t().deviceRecovery
              }
              note={tabOnly() && device().failed && deviceOpenError() !== "access" ? t().deviceTabRetryFailed : undefined}
              deeds={[
                ...(device().failed
                  ? [
                      {
                        label: t().deviceRetry,
                        disabled: deviceOpening(),
                        onClick: () => void (documentClient ? documentClient.retry() : initializeDevice()),
                      },
                    ]
                  : []),
                ...(device().failed && !deviceReady() && !props.readOnly && props.canWrite && deviceOpenError() !== "access"
                  ? [{ label: t().deviceEditInTab, disabled: deviceOpening(), onClick: () => void editInTab() }]
                  : []),
                ...(device().recovery
                  ? [
                      {
                        label: t().deviceKeep,
                        disabled: deviceKept() || !device().saved,
                        onClick: () =>
                          void documentClient?.flush().then((saved) => {
                            if (saved) setDeviceKept(true);
                          }),
                      },
                    ]
                  : []),
                ...(!syncEnded.ended() && (tabOnly() || (deviceReady() && (device().pending || device().failed)))
                  ? [
                      {
                        label: t().copyText,
                        onClick: () => void clipboard.copy((collabActive() ? provider?.recoveryInput().text : undefined) ?? currentText()),
                      },
                    ]
                  : []),
                ...(device().recovery ? [{ label: t().deviceDiscard, danger: true, onClick: () => void discardDeviceInput() }] : []),
              ]}
            />
          </div>
        </Show>
        <Show
          when={syncEnded.ended()}
          fallback={
            <Show when={!props.readOnly}>
              <EditorToolbar
                connected={!collabStarted() || connected()}
                unsent={unsent()}
                sync={{ state: syncDetail(), dateConfig: props.dateConfig, onReconnect: () => provider?.reconnectNow() }}
                editor={editorState}
                notebookId={props.notebookId}
                noteId={props.noteId}
                format={format()}
                onUndo={() => runHistory("undo")}
                canUndo={canHistory("canUndo")}
                onRedo={() => runHistory("redo")}
                canRedo={canHistory("canRedo")}
                table={tableControls()}
                onTablePickerReady={(open) => {
                  openTablePicker = open;
                }}
                comments={{ open: comments.openCount(), onOpen: comments.ui.requestList, start: comments.startFromSelection }}
                dictation={props.liveDictation ? liveDictationSource : undefined}
                page={props.pagePill?.(pageComments)}
              />
            </Show>
          }
        >
          {(ended) => (
            <SyncEndedBar
              ended={ended()}
              sync={syncEnded}
              // a note that is only shown keeps the workspace's own bar below this one (NoteWorkspace)
              page={props.readOnly ? undefined : props.pagePill?.(pageComments)}
              markdown={() => (collabActive() ? provider?.recoveryInput().text : undefined) ?? currentText()}
              noteHref={() => window.location.pathname + window.location.search}
              lastSavedAt={syncDetail().lastSavedAt}
              dateConfig={props.dateConfig}
              recovery={
                device().recovery
                  ? {
                      kept: deviceKept(),
                      canKeep: device().saved,
                      keep: () =>
                        void documentClient?.flush().then((saved) => {
                          if (saved) setDeviceKept(true);
                        }),
                      discard: () => void discardDeviceInput(),
                    }
                  : undefined
              }
            />
          )}
        </Show>
      </Show>
    </div>
  );
}
