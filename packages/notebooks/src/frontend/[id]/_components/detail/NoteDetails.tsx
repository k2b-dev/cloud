import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import type { AccessMember, NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import type { NamedBlockSummary } from "@k2b/editor/markdown";
import { navigateTo } from "@k2b/ssr/nav";
import { type DateContext, dates, fileIcons, type Paginated } from "@k2b/stdlib";
import { clipboard, files } from "@k2b/stdlib/browser";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  type DetailAccessEntry,
  type DetailLinkItem,
  type DetailPresencePerson,
  type DetailPresenceState,
  fileKindLabel,
  formatFileViewSize,
  useLocale,
} from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  type Fact,
  Facts,
  Failed,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  type Person,
  Row,
  Section,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Index, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { apiClient } from "@/api/client";
import type { PublicNoteComment } from "@/api/public-resources";
import { notebookCommandMessages } from "../../../../commands";
import type { NoteAuthors, NotebookActivityActor } from "../../../../lib/activity-actions";
import type { NoteLook } from "../../../../lib/note-appearance";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import type { Backlink } from "../../../../service/links";
import type { NoteActivitySnapshot, NoteDetailRelations } from "../../../../service/route-state";
import { describeNoteActivity, describeNoteActivityEntry } from "../../../activity-messages";
import { attachmentPreviewKind, openAttachment } from "../../../lib/attachment-preview";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { buildGraphUrl, buildNoteUrl, buildTagPageUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { type Attachment, confirmAndDownload } from "../editor/attachments-client";
import { CONNECT_SETTLE_MS } from "../editor/sync-state";
import { NoteSymbolGlyph } from "../look/NoteLook";
import { NOTE_LOOK_EVENT } from "../look/note-look";
import { setDetailPanelOpen } from "../settings/NotebookSettingsStore";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { useDuplicateNote } from "./duplicate-note";
import {
  ACTIVE_HEADING_EVENT,
  type ActiveHeadingEventDetail,
  ATTACHMENTS_UPDATE_EVENT,
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  DUPLICATE_NOTE_EVENT,
  EDITOR_COPY_EVENT,
  EDITOR_DOWNLOAD_EVENT,
  EDITOR_PDF_EVENT,
  JUMP_TO_PARTICIPANT_EVENT,
  NAMED_BLOCK_SCROLL_EVENT,
  NAMED_BLOCKS_UPDATE_EVENT,
  NOTE_SOFT_NAVIGATED_EVENT,
  NOTE_TITLE_CHANGED_EVENT,
  OPEN_NOTEBOOK_SETTINGS_EVENT,
  type OpenNotebookSettingsEventDetail,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_RETRY_EVENT,
  PRESENCE_STATUS_EVENT,
  type PresenceLocationsEventDetail,
  type PresenceStatusEventDetail,
  RECONNECT_EVENT,
  REVEAL_COMMENT_EVENT,
  RICH_MODE_CHANGED_EVENT,
  SYNC_STATE_EVENT,
  SYNC_STATE_REQUEST_EVENT,
  type SyncStateEventDetail,
  TASKS_UPDATE_EVENT,
  TOC_SCROLL_EVENT,
  TOC_UPDATE_EVENT,
  TOGGLE_RICH_MODE_EVENT,
} from "./events";
import NoteCommentsSection from "./NoteCommentsSection";
import { openNotePdfDialog } from "./NotePdfDialog";
import { launchNotebookNoteAssistant } from "./notebook-assistant-launch";
import { useSaveAsTemplate } from "./save-as-template";
import type { TaskProgress } from "./tasks";
import type { TocItem } from "./toc";

export type NoteDetailsProps = {
  presentationMode?: PresentationMode;
  noteAuthors?: NoteAuthors;
  initialActivity?: NoteActivitySnapshot | null;
  mode: "edit" | "read";
  initiallyOpen: boolean;
  fullWidth: boolean;
  tocItems: TocItem[];
  taskProgress: TaskProgress;
  /** Attachments referenced from the current note's markdown — initial SSR
   *  hydration. Live updates flow through `ATTACHMENTS_UPDATE_EVENT`. */
  attachments: Attachment[];
  /** The first page of the notes that link here; `backlinksTotal` counts them all, and the rest load on demand. */
  backlinks: Backlink[];
  backlinksTotal: number;
  /** What the note links to and its tags. */
  relations: NoteDetailRelations;
  /** Whether this person may see who else has access: everyone with access of their own, never public access alone. */
  accessVisible: boolean;
  /** Whether "Manage access" leads to the notebook's access settings. */
  canManageAccess: boolean;
  currentNotebookId: string;
  notebookId: string;
  noteId: string;
  noteTitle: string;
  /** The note's symbol, shown in the head's sign. */
  noteIcon?: string | null;
  contentMd: string | null;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  historyIncomplete: boolean;
  isLocked: boolean;
  canWrite: boolean;
  currentUserId: string;
  initialCommentsPage?: Paginated<PublicNoteComment>;
  dateConfig: DateContext;
  namedBlocks: NamedBlockSummary[];
  /** The server's time, so the server and the first browser render show the same activity times. */
  now: string;
};

type SoftNavigatedDetail = {
  noteAuthors: NoteAuthors;
  initialActivity?: NoteActivitySnapshot | null;
  noteId: string;
  noteTitle: string;
  contentMd: string | null;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  historyIncomplete: boolean;
  isLocked: boolean;
  tocItems: TocItem[];
  taskProgress: TaskProgress;
  attachments: Attachment[];
  backlinks: Backlink[];
  backlinksTotal: number;
  relations: NoteDetailRelations;
  namedBlocks: NamedBlockSummary[];
  look?: NoteLook;
};

type NoteActivityItem = {
  id: string;
  actor: NotebookActivityActor;
  action: string;
  metadata: Record<string, unknown>;
  occurrenceCount: number;
  lastOccurredAt: string;
};

/** `noteId` is the note the page was read for: while another note loads, the old note's pages are still shown. */
type ActivityPage = { data: NoteActivityItem[]; nextCursor: string | null; noteId: string };
/** The actions that change a note's text, as the server's last-editor query counts them. */
const EDIT_ACTIONS = new Set(["note.edited", "note.restored", "note.created"]);

/** Activity rows before "n more": enough to see what happened lately without pushing the panel's end away. */
const NEWEST_ACTIVITY = 4;
const ACTIVITY_PAGE_SIZE = 10;
/** Backlinks per page: the server's first page (`NOTE_LINKS_PAGE`) and the API's `per_page` maximum. */
const BACKLINKS_PAGE = 100;
const NO_AUTHORS: NoteAuthors = { createdBy: null, lastEditedBy: null };
const isImage = (attachment: Attachment) => attachmentPreviewKind(attachment) === "image";
/** Words read per minute for the reading time in the properties. */
const WORDS_PER_MINUTE = 200;
/** Words of the text: Markdown marks such as "#", "-" or "|" between spaces are no words. */
const countWords = (markdown: string | null) => (markdown ?? "").split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const REFERENCE_ICONS: Partial<Record<NamedBlockSummary["type"], string>> = {
  table: "ti-table",
  list: "ti-list",
  data: "ti-database",
  section: "ti-section",
};

/**
 * The note's side panel in the shared details outline: one header with who changed the note and who is here, one
 * action row, then the sections in the order people need them (comments, tasks, contents, references, attachments,
 * links), and the activity under "More about this note". `DetailPanel.Body` remains the only scroll owner.
 *
 * Event flow (all through window CustomEvents, see `events.ts`):
 *  - editor toolbar / readonly footer → DETAIL_PANEL_TOGGLE_EVENT → toggles open
 *  - editor → TOC_UPDATE_EVENT / ACTIVE_HEADING_EVENT → outline and its current section
 *  - workspace socket → PRESENCE_EVENT → people here; editor → PRESENCE_LOCATIONS_EVENT → where they are
 *  - editor → SYNC_STATE_EVENT → offline state; panel → RECONNECT_EVENT retries
 *  - panel → TOC_SCROLL_EVENT / JUMP_TO_PARTICIPANT_EVENT → editor scrolls
 *  - panel → TOGGLE_RICH_MODE_EVENT → editor flips its `richMode` signal
 *  - panel → EDITOR_COPY_EVENT / EDITOR_DOWNLOAD_EVENT → editor uses its
 *    current `ytext` rather than the SSR-time `contentMd` snapshot
 *  - readonly rendering falls back to `contentMd` prop directly (no editor present)
 */
export default function NoteDetails(props: NoteDetailsProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const formatCount = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const duplicateNote = useDuplicateNote(props.notebookId);
  const saveAsTemplate = useSaveAsTemplate(props.notebookId);
  const [open, setOpen] = createSignal(props.initiallyOpen);
  const [tocItems, setTocItems] = createSignal<TocItem[]>(props.tocItems);
  const [activeHeading, setActiveHeading] = createSignal<string | null>(null);
  const [tasks, setTasks] = createSignal<TaskProgress>(props.taskProgress);
  const [noteId, setNoteId] = createSignal(props.noteId);
  const [noteTitle, setNoteTitle] = createSignal(props.noteTitle);
  const [noteIcon, setNoteIcon] = createSignal(props.noteIcon ?? null);
  const [contentMd, setContentMd] = createSignal(props.contentMd);
  const [historyIncomplete, setHistoryIncomplete] = createSignal(props.historyIncomplete);
  const [backlinksSnapshot, setBacklinksSnapshot] = createSignal({
    noteId: props.noteId,
    data: props.backlinks,
    total: props.backlinksTotal,
  });
  const firstBacklinksPage = (snapshot: ReturnType<typeof backlinksSnapshot>) => ({
    ...snapshot,
    nextPage: snapshot.data.length < snapshot.total ? 2 : null,
  });
  const backlinkPages = query.createInfinite<ReturnType<typeof backlinksSnapshot>, ReturnType<typeof firstBacklinksPage>, number>({
    source: backlinksSnapshot,
    initial: { source: backlinksSnapshot(), pages: [firstBacklinksPage(backlinksSnapshot())] },
    loadPage: async (snapshot, { cursor, abortSignal }) => {
      if (cursor === undefined) return firstBacklinksPage(snapshot);
      const response = await apiClient[":id"].notes[":noteId"].backlinks.$get(
        { param: { id: props.notebookId, noteId: snapshot.noteId }, query: { page: String(cursor), per_page: String(BACKLINKS_PAGE) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().backlinksLoadShort);
      const page = await response.json();
      return {
        noteId: snapshot.noteId,
        data: page.data,
        total: page.pagination.total,
        nextPage: page.pagination.has_next ? cursor + 1 : null,
      };
    },
    getNextCursor: (page) => page.nextPage,
  });
  const currentBacklinkPages = () => backlinkPages.pages().filter((page) => page.noteId === noteId());
  const backlinks = createMemo(() => {
    const seen = new Set<string>();
    return currentBacklinkPages()
      .flatMap((page) => page.data)
      .filter((link) => {
        if (seen.has(link.noteId)) return false;
        seen.add(link.noteId);
        return true;
      });
  });
  const backlinksTotal = () => currentBacklinkPages().at(-1)?.total ?? backlinksSnapshot().total;
  const backlinksLoading = () => backlinkPages.loadingMore();
  const backlinksFailed = createMemo<boolean>((failed) => Boolean(backlinkPages.error()) || (backlinkPages.loadingMore() && failed), false);
  const backlinksHasNext = () => backlinkPages.hasMore();
  const loadMoreBacklinks = () => backlinkPages.loadMore();
  const [relations, setRelations] = createSignal<NoteDetailRelations>(props.relations);
  const [createdAt, setCreatedAt] = createSignal(props.createdAt);
  const [updatedAt, setUpdatedAt] = createSignal(props.updatedAt);
  const [lockedAt, setLockedAt] = createSignal(props.lockedAt);
  const [authors, setAuthors] = createSignal<NoteAuthors>(props.noteAuthors ?? NO_AUTHORS);
  const [, setIsLocked] = createSignal(props.isLocked);
  const [namedBlocks, setNamedBlocks] = createSignal<NamedBlockSummary[]>(props.namedBlocks);
  // Online until the editor says otherwise: the server rendered a connected page, and Read has no live connection.
  const [sync, setSync] = createSignal<SyncStateEventDetail>({ connected: true, lastSavedAt: null });
  const offline = () => props.mode === "edit" && !sync().connected;
  const [reconnecting, setReconnecting] = createSignal(false);
  const [activityExpanded, setActivityExpanded] = createSignal(false);
  // The comment section reports its count; until it does, the server's first page has it.
  const [commentTotal, setCommentTotal] = createSignal(props.initialCommentsPage?.total ?? 0);

  /** What the activity read last asked for, so Retry repeats a failed refresh or a failed older page. */
  let activityRead: "fresh" | "older" = "fresh";
  const [activitySnapshot, setActivitySnapshot] = createSignal({ noteId: props.noteId, page: props.initialActivity ?? null, retry: 0 });
  const noteActivity = query.createInfinite<ReturnType<typeof activitySnapshot>, ActivityPage | null, string>({
    source: activitySnapshot,
    enabled: () => activitySnapshot().page !== null || activitySnapshot().retry > 0,
    initial: { source: activitySnapshot(), pages: [props.initialActivity ? { ...props.initialActivity, noteId: props.noteId } : null] },
    loadPage: async (snapshot, { cursor, abortSignal, cause }): Promise<ActivityPage | null> => {
      const currentNoteId = snapshot.noteId;
      if (cause.type === "source" && snapshot.retry === 0 && cursor === undefined)
        return snapshot.page ? { ...snapshot.page, noteId: currentNoteId } : null;
      const response = await apiClient.overview.activity.$get(
        {
          query: {
            notebook: props.notebookId,
            note: currentNoteId,
            limit: String(ACTIVITY_PAGE_SIZE),
            ...(cursor ? { cursor } : {}),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadActivityFailed);
      const page = (await response.json()) as Omit<ActivityPage, "noteId">;
      return { ...page, noteId: currentNoteId };
    },
    getNextCursor: (page) => page?.nextCursor,
    // A comment or a saved change of this note adds to its log, so the log reads again, like the comments do.
    subscribe: ({ invalidate }) => {
      const onWorkspaceEvent = (raw: Event) => {
        const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        const changed =
          (event.type === "note.comments.changed" && event.noteId === noteId()) ||
          (event.type === "note.updated" && event.note.id === noteId());
        if (!changed || event.notebookId !== props.notebookId) return;
        activityRead = "fresh";
        cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      return () => window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    },
  });
  const activityLoaded = () => noteActivity.pages()[0]?.noteId === noteId();
  // Creation is always the last row and comes from the note itself, so it is not repeated from the log.
  const activityItems = createMemo(() =>
    noteActivity
      .pages()
      .flatMap((page) => (page?.noteId === noteId() ? page.data : []))
      .filter((item) => item.action !== "note.created"),
  );
  /**
   * The newest edit seen in the log for this note, which a refresh keeps current when someone else saves. It stays
   * when later comments push it off the first page; the server's snapshot covers the time before the log loads.
   */
  const seenEdit = createMemo<{ noteId: string; item: NoteActivityItem | undefined }>(
    (previous) => {
      const id = noteId();
      const kept = previous.noteId === id ? previous.item : undefined;
      const first = noteActivity.pages()[0];
      const onPage = first?.noteId === id ? first.data.find((item) => EDIT_ACTIONS.has(item.action)) : undefined;
      const newer = onPage && (!kept || Date.parse(onPage.lastOccurredAt) >= Date.parse(kept.lastOccurredAt));
      return { noteId: id, item: newer ? onPage : kept };
    },
    { noteId: noteId(), item: undefined },
  );
  const newestEdit = () => seenEdit().item;
  const lastEditor = () => newestEdit()?.actor ?? authors().lastEditedBy;
  const editedAt = () => {
    const logged = newestEdit()?.lastOccurredAt;
    return logged && Date.parse(logged) > Date.parse(updatedAt()) ? logged : updatedAt();
  };
  const visibleActivity = () => (activityExpanded() ? activityItems() : activityItems().slice(0, NEWEST_ACTIVITY));
  const hiddenActivity = () => Math.max(0, activityItems().length - NEWEST_ACTIVITY);

  const buildAttachmentSource = (currentNoteId: string, ids: string[]) => `${props.notebookId}:${currentNoteId}:${ids.join(",")}`;
  const initialAttachmentIds = props.attachments.map((attachment) => attachment.id);
  const [attachmentRoute, setAttachmentRoute] = createSignal({ noteId: props.noteId, ids: initialAttachmentIds });
  const initialAttachmentSource = buildAttachmentSource(props.noteId, initialAttachmentIds);
  const [attachmentSnapshot, setAttachmentSnapshot] = createSignal<{ source: string; attachments: Attachment[] } | null>({
    source: initialAttachmentSource,
    attachments: props.attachments,
  });
  const attachmentSource = createMemo(() => buildAttachmentSource(attachmentRoute().noteId, attachmentRoute().ids));
  const attachmentMetadata = query.create<string, { source: string; attachments: Attachment[] }>({
    source: attachmentSource,
    initial: {
      source: initialAttachmentSource,
      data: {
        source: initialAttachmentSource,
        attachments: props.attachments,
      },
    },
    load: async (source, { abortSignal }) => {
      const exactSnapshot = attachmentSnapshot();
      if (exactSnapshot?.source === source) return exactSnapshot;
      const ids = source.split(":").at(-1)?.split(",").filter(Boolean) ?? [];
      if (ids.length === 0) return { source, attachments: [] };
      const response = await apiClient[":id"].attachments.$get({ param: { id: props.notebookId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().loadAttachmentsFailed({ status: response.status }));
      const byId = new Map((await response.json()).map((attachment) => [attachment.id, attachment]));
      return { source, attachments: ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])) };
    },
  });
  // The short and the full list keep one order: files first, then images.
  const visibleAttachments = createMemo(() => {
    const loaded = attachmentMetadata.data();
    const attachments = loaded?.source === attachmentSource() ? loaded.attachments : [];
    return [...attachments.filter((attachment) => !isImage(attachment)), ...attachments.filter(isImage)];
  });
  const [participants, setParticipants] = createSignal<NotebookPresenceParticipant[]>([]);
  const [locations, setLocations] = createSignal<PresenceLocationsEventDetail>({});
  // Unknown until the workspace socket reports, so the server render and the first client render both show loading.
  const [presenceStatus, setPresenceStatus] = createSignal<PresenceStatusEventDetail["status"]>("connecting");
  /** The people last seen live and when, shown pale while offline. */
  const [lastLive, setLastLive] = createSignal<{ participants: NotebookPresenceParticipant[]; at: string | null }>({
    participants: [],
    at: null,
  });
  // Mirrors the editor's richMode signal — kept in sync via window events.
  // Default `true` matches the editor's initial state, so SSR and the first
  // client render agree even if the editor's broadcast hasn't arrived yet.
  const [_isRich, setIsRich] = createSignal(true);
  const editWithAi = mutations.create<void, void>({
    mutation: async () => {
      const launch = await launchNotebookNoteAssistant({
        notebookId: props.notebookId,
        noteId: noteId(),
        noteTitle: noteTitle(),
      });
      navigateTo(launch.href);
    },
    // one sentence: the outcome and, when the server gives one, its reason
    onError: (error) =>
      void toast(error.message ? t().assistantLaunchFailedBecause({ reason: error.message }) : t().assistantLaunchFailed, {
        status: "bad",
      }),
  });

  const downloadFilename = () => `${(noteTitle() || "note").trim() || "note"}.md`;

  const toggleOpen = () => {
    const next = !open();
    setOpen(next);
    setDetailPanelOpen(next);
  };

  const closePanel = () => {
    setOpen(false);
    setDetailPanelOpen(false);
  };

  // Broadcast open state so the editor toolbar's toggle button can flip its
  // expand/collapse icon. Fires once on hydration with the initial value, then
  // on every toggle.
  createEffect(() => {
    window.dispatchEvent(new CustomEvent(DETAIL_PANEL_STATE_EVENT, { detail: { isOpen: open() } }));
  });

  const _toggleRichMode = () => {
    window.dispatchEvent(new CustomEvent(TOGGLE_RICH_MODE_EVENT));
  };

  const exportContent = () =>
    historyIncomplete()
      ? `> **${t().historyIncompleteTitle}** ${t().historyIncompleteDetail}\n\n${contentMd() ?? ""}`
      : (contentMd() ?? "");

  const copyContent = () => {
    if (props.mode === "edit") {
      window.dispatchEvent(new CustomEvent(EDITOR_COPY_EVENT));
    } else {
      void clipboard.copy(exportContent()).then(
        () => void toast(t().contentCopied, { status: "ok" }),
        () => void toast(t().contentCopyFailed, { status: "bad" }),
      );
    }
  };

  const downloadContent = () => {
    if (props.mode === "edit") {
      window.dispatchEvent(new CustomEvent(EDITOR_DOWNLOAD_EVENT));
    } else {
      files.downloadFileFromContent(exportContent(), downloadFilename(), "text/markdown");
    }
  };

  const openPdf = (markdown: string) => {
    void openNotePdfDialog({
      notebookId: props.notebookId,
      noteId: noteId(),
      noteTitle: noteTitle(),
      markdown,
    });
  };

  const downloadPdf = () => {
    if (props.mode === "edit") {
      window.dispatchEvent(new CustomEvent(EDITOR_PDF_EVENT, { detail: { open: openPdf } }));
    } else {
      openPdf(exportContent());
    }
  };

  const canEditWithAi = () => props.mode === "edit" && props.canWrite && !lockedAt();

  createEffect(() => {
    const id = noteId();
    if (!id) return;
    const title = noteTitle() || t().untitled;
    const copy = notebookCommandMessages.resolve([locale()]).t;
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `notebooks.${id}.markdown`,
        title: t().downloadNoteMarkdown,
        description: copy.markdownDescription({ title }),
        icon: "ti ti-markdown",
        action: downloadContent,
      }),
    );
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `notebooks.${id}.pdf`,
        title: t().downloadNotePdf,
        description: copy.pdfDescription({ title }),
        icon: "ti ti-file-type-pdf",
        action: downloadPdf,
      }),
    );
    if (canEditWithAi() && !offline() && !editWithAi.loading())
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `notebooks.${id}.ai`,
          title: t().editWithAi,
          description: copy.aiDescription({ title }),
          icon: "ti ti-sparkles",
          action: async () => {
            await editWithAi.mutate();
          },
        }),
      );
  });

  const _onTocItemClick = (event: MouseEvent, id: string) => {
    if (props.mode === "read") return;
    event.preventDefault();
    window.dispatchEvent(new CustomEvent(TOC_SCROLL_EVENT, { detail: { id } }));
  };

  const scrollToNamedBlock = (block: NamedBlockSummary) => {
    window.dispatchEvent(new CustomEvent(NAMED_BLOCK_SCROLL_EVENT, { detail: block }));
  };

  // A manual attempt shows its progress until the connection is back or the attempt had time to fail, so the
  // button never stays busy after a failed try.
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  const reconnect = () => {
    setReconnecting(true);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => setReconnecting(false), CONNECT_SETTLE_MS);
    window.dispatchEvent(new CustomEvent(RECONNECT_EVENT));
  };
  createEffect(() => {
    if (sync().connected) {
      clearTimeout(reconnectTimer);
      setReconnecting(false);
    }
  });
  onCleanup(() => clearTimeout(reconnectTimer));

  onMount(() => {
    const onDuplicate = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId: string }>).detail;
      if (props.canWrite && detail?.noteId === noteId()) void duplicateNote.duplicate(detail.noteId);
    };
    window.addEventListener(DUPLICATE_NOTE_EVENT, onDuplicate);
    onCleanup(() => window.removeEventListener(DUPLICATE_NOTE_EVENT, onDuplicate));
    const onTocUpdate = (event: Event) => {
      const detail = (event as CustomEvent<TocItem[]>).detail;
      if (Array.isArray(detail)) setTocItems(detail);
    };
    const onActiveHeading = (event: Event) => {
      const detail = (event as CustomEvent<ActiveHeadingEventDetail>).detail;
      if (detail && "id" in detail) setActiveHeading(detail.id);
    };
    const onTasksUpdate = (event: Event) => {
      const detail = (event as CustomEvent<TaskProgress>).detail;
      if (detail && typeof detail.done === "number" && typeof detail.total === "number") {
        setTasks(detail);
      }
    };
    const onPresenceUpdate = (event: Event) => {
      const detail = (event as CustomEvent<NotebookPresenceParticipant[]>).detail;
      if (!Array.isArray(detail)) return;
      setParticipants(detail);
      if (presenceStatus() === "live") setLastLive({ participants: detail, at: new Date().toISOString() });
    };
    const onPresenceStatus = (event: Event) => {
      const status = (event as CustomEvent<PresenceStatusEventDetail>).detail?.status;
      if (status === "connecting" || status === "live" || status === "down") setPresenceStatus(status);
    };
    const onLocations = (event: Event) => {
      const detail = (event as CustomEvent<PresenceLocationsEventDetail>).detail;
      if (detail && typeof detail === "object") setLocations(detail);
    };
    const onSyncState = (event: Event) => {
      const detail = (event as CustomEvent<SyncStateEventDetail>).detail;
      if (detail && typeof detail.connected === "boolean") setSync(detail);
    };
    const onToggle = () => toggleOpen();
    const onRichChange = (event: Event) => {
      const detail = (event as CustomEvent<{ isRich: boolean }>).detail;
      if (typeof detail?.isRich === "boolean") setIsRich(detail.isRich);
    };

    const onAttachmentsUpdate = (event: Event) => {
      const ids = (event as CustomEvent<string[]>).detail ?? [];
      const nextRoute = { noteId: noteId(), ids };
      const nextSource = buildAttachmentSource(nextRoute.noteId, nextRoute.ids);
      if (attachmentSnapshot()?.source !== nextSource) setAttachmentSnapshot(null);
      setAttachmentRoute(nextRoute);
    };
    const onNamedBlocksUpdate = (event: Event) => {
      const detail = (event as CustomEvent<NamedBlockSummary[]>).detail;
      if (Array.isArray(detail)) setNamedBlocks(detail);
    };
    const onSoftNavigated = (event: Event) => {
      const detail = (event as CustomEvent<SoftNavigatedDetail>).detail;
      if (!detail?.noteId) return;
      // The people of the previous note are not here; the new note's connection reports its own.
      if (detail.noteId !== noteId()) {
        setParticipants([]);
        setLocations({});
        setLastLive({ participants: [], at: null });
      }
      setNoteId(detail.noteId);
      setNoteTitle(detail.noteTitle);
      setNoteIcon(detail.look?.icon ?? null);
      setContentMd(detail.contentMd);
      setHistoryIncomplete(detail.historyIncomplete);
      setCreatedAt(detail.createdAt);
      setUpdatedAt(detail.updatedAt);
      setLockedAt(detail.lockedAt);
      setIsLocked(detail.isLocked);
      setAuthors(detail.noteAuthors ?? NO_AUTHORS);
      setTocItems(detail.tocItems);
      setActiveHeading(null);
      setTasks(detail.taskProgress);
      setBacklinksSnapshot({ noteId: detail.noteId, data: detail.backlinks, total: detail.backlinksTotal });
      activityRead = "fresh";
      setActivitySnapshot({ noteId: detail.noteId, page: detail.initialActivity ?? null, retry: 0 });
      setRelations(detail.relations);
      setActivityExpanded(false);
      const ids = detail.attachments.map((attachment) => attachment.id);
      setAttachmentSnapshot({ source: buildAttachmentSource(detail.noteId, ids), attachments: detail.attachments });
      setAttachmentRoute({ noteId: detail.noteId, ids });
      setNamedBlocks(detail.namedBlocks);
    };
    const onTitleChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; title?: string }>).detail;
      if (detail?.noteId === noteId() && detail.title) setNoteTitle(detail.title);
    };
    const onLook = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; look?: NoteLook }>).detail;
      if (detail?.noteId === noteId() && detail.look) setNoteIcon(detail.look.icon);
    };
    window.addEventListener(NOTE_LOOK_EVENT, onLook);
    onCleanup(() => window.removeEventListener(NOTE_LOOK_EVENT, onLook));
    const onWorkspaceEvent = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceEventDetail>).detail?.event;
      if (detail?.type === "note.updated" && detail.note.id === noteId() && detail.note.historyIncomplete === true) {
        setHistoryIncomplete(true);
      }
    };

    window.addEventListener(TOC_UPDATE_EVENT, onTocUpdate);
    window.addEventListener(ACTIVE_HEADING_EVENT, onActiveHeading);
    window.addEventListener(TASKS_UPDATE_EVENT, onTasksUpdate);
    window.addEventListener(ATTACHMENTS_UPDATE_EVENT, onAttachmentsUpdate);
    window.addEventListener(NAMED_BLOCKS_UPDATE_EVENT, onNamedBlocksUpdate);
    window.addEventListener(PRESENCE_EVENT, onPresenceUpdate);
    window.addEventListener(PRESENCE_STATUS_EVENT, onPresenceStatus);
    window.addEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
    window.addEventListener(SYNC_STATE_EVENT, onSyncState);
    window.addEventListener(DETAIL_PANEL_TOGGLE_EVENT, onToggle);
    window.addEventListener(RICH_MODE_CHANGED_EVENT, onRichChange);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
    window.addEventListener(NOTE_TITLE_CHANGED_EVENT, onTitleChanged);
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    // The editor may have mounted first; ask it for the current state.
    window.dispatchEvent(new CustomEvent(SYNC_STATE_REQUEST_EVENT));

    onCleanup(() => {
      window.removeEventListener(TOC_UPDATE_EVENT, onTocUpdate);
      window.removeEventListener(ACTIVE_HEADING_EVENT, onActiveHeading);
      window.removeEventListener(TASKS_UPDATE_EVENT, onTasksUpdate);
      window.removeEventListener(ATTACHMENTS_UPDATE_EVENT, onAttachmentsUpdate);
      window.removeEventListener(NAMED_BLOCKS_UPDATE_EVENT, onNamedBlocksUpdate);
      window.removeEventListener(PRESENCE_EVENT, onPresenceUpdate);
      window.removeEventListener(PRESENCE_STATUS_EVENT, onPresenceStatus);
      window.removeEventListener(PRESENCE_LOCATIONS_EVENT, onLocations);
      window.removeEventListener(SYNC_STATE_EVENT, onSyncState);
      window.removeEventListener(DETAIL_PANEL_TOGGLE_EVENT, onToggle);
      window.removeEventListener(RICH_MODE_CHANGED_EVENT, onRichChange);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
      window.removeEventListener(NOTE_TITLE_CHANGED_EVENT, onTitleChanged);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    });
  });

  // ── Derived view state ────────────────────────────────────────────────

  /** The note's title is its first H1 and already heads the panel; the outline lists what comes below it. */
  const outline = createMemo(() => {
    const items = tocItems();
    return items[0]?.level === 1 ? items.slice(1) : items;
  });
  const outlineBase = () => Math.min(...outline().map((item) => item.level));

  const relative = (value: string) => dates.formatDateTimeRelative(value, props.dateConfig);
  const isSelf = (actor: NotebookActivityActor | null | undefined) => actor?.kind === "user" && actor.id === props.currentUserId;
  const actorName = (actor: NotebookActivityActor | null | undefined) => (isSelf(actor) ? t().you : (actor?.displayName ?? ""));

  const presenceState = (): DetailPresenceState => {
    if (offline()) return "offline";
    const status = presenceStatus();
    return status === "live" ? "live" : status === "down" ? "unavailable" : "loading";
  };
  const shownParticipants = () => (presenceState() === "offline" ? lastLive().participants : participants());
  const presencePeople = createMemo<DetailPresencePerson[]>(() =>
    shownParticipants().map((participant) => {
      const self = participant.userId === props.currentUserId;
      const location = locations()[participant.userId];
      const writing = !self && location?.writing === true;
      const place = self ? outline().find((item) => item.id === activeHeading())?.text : location?.headingText;
      return {
        id: participant.userId,
        name: participant.displayName,
        shortName: firstName(participant.displayName),
        src: cloudAvatarSource(participant.userId, participant.avatarHash),
        color: participant.color,
        activity: writing ? "writing" : "reading",
        place: place ?? undefined,
        self,
        trailing: participant.peerCount > 1 ? t().tabs({ count: participant.peerCount }) : undefined,
        onSelect: writing
          ? () => window.dispatchEvent(new CustomEvent(JUMP_TO_PARTICIPANT_EVENT, { detail: { userId: participant.userId } }))
          : undefined,
      };
    }),
  );
  /** Who writes under each heading, for the outline's fixed presence slot. */
  const writersByHeading = createMemo(() => {
    const byHeading = new Map<string, DetailPresencePerson[]>();
    if (presenceState() !== "live") return byHeading;
    for (const person of presencePeople()) {
      const headingId = locations()[person.id]?.headingId;
      if (person.self || person.activity !== "writing" || !headingId) continue;
      byHeading.set(headingId, [...(byHeading.get(headingId) ?? []), person]);
    }
    return byHeading;
  });
  const copyNoteLink = () =>
    void clipboard.copy(new URL(buildNoteUrl(props.notebookId, noteId()), window.location.origin).href).then(
      () => void toast(t().noteLinkCopied, { status: "ok" }),
      () => void toast(t().noteLinkCopyFailed, { status: "bad" }),
    );

  // Who has access loads after the first paint, once per page: it covers the whole notebook, not one note, and its
  // closed summary names the first people.
  const [access, setAccess] = createSignal<{ state: "idle" | "loading" | "ready" | "error"; members: AccessMember[] }>({
    state: "idle",
    members: [],
  });
  let accessAbort: AbortController | undefined;
  const loadAccess = async () => {
    accessAbort?.abort();
    const request = new AbortController();
    accessAbort = request;
    setAccess((previous) => ({ state: "loading", members: previous.members }));
    try {
      const response = await apiClient[":id"].access.members.$get(
        { param: { id: props.notebookId } },
        { init: { signal: request.signal } },
      );
      if (!response.ok) throw new Error(String(response.status));
      const members = await response.json();
      if (!request.signal.aborted) setAccess({ state: "ready", members });
    } catch {
      if (!request.signal.aborted) setAccess((previous) => ({ state: "error", members: previous.members }));
    }
  };
  onMount(() => {
    if (props.accessVisible) void loadAccess();
  });
  onCleanup(() => accessAbort?.abort());
  const roleLabel = (permission: AccessMember["permission"]) =>
    permission === "admin" ? t().roleAdmin : permission === "write" ? t().roleWrite : t().roleRead;
  const accessEntries = createMemo<DetailAccessEntry[]>(() =>
    access()
      .members.filter((member) => member.permission !== "none")
      .map((member, index) => {
        const principal = member.principal;
        const role = roleLabel(member.permission);
        if (principal.type === "user")
          return {
            id: `user:${principal.userId}`,
            name: member.displayName ?? "?",
            kind: "person",
            src: cloudAvatarSource(principal.userId, member.avatarHash),
            role,
            self: principal.userId === props.currentUserId,
          };
        if (principal.type === "group") return { id: `group:${principal.groupId}`, name: member.displayName ?? "?", kind: "group", role };
        if (principal.type === "service_account")
          return {
            id: `service:${principal.serviceAccountId}`,
            name: member.displayName ?? "?",
            kind: "service",
            detail: t().serviceAccount,
            role,
          };
        if (principal.type === "authenticated") return { id: `everyone:${index}`, name: t().everyoneSignedIn, kind: "everyone", role };
        return { id: `public:${index}`, name: t().publicAccess, kind: "public", role };
      }),
  );

  const linkItem = (link: Backlink): DetailLinkItem => ({
    id: `${link.notebookId}:${link.noteId}`,
    title: link.title || t().untitled,
    href: `/app/notebooks/${link.notebookId}/notes/${link.noteId}`,
    trailing: link.notebookId !== props.currentNotebookId ? link.notebookName : undefined,
  });

  const words = () => countWords(contentMd());
  const cloudId = useCloudIdCopy();
  const activityHref = (item: NoteActivityItem): string | undefined =>
    item.action.startsWith("comment.") ? undefined : buildVersionsUrl(props.notebookId, noteId());
  const revealComment = (item: NoteActivityItem) => {
    const commentId = typeof item.metadata.commentId === "string" ? item.metadata.commentId : null;
    window.dispatchEvent(
      new CustomEvent(REVEAL_COMMENT_EVENT, { detail: { commentId: item.action === "comment.deleted" ? null : commentId } }),
    );
  };

  const attachmentHref = (attachment: Attachment) => buildAttachmentContentUrl(props.notebookId, attachment.id);

  /** The closed activity's one line: its newest entry, the note's creation, or why new entries are missing. */
  const _activitySummary = () => {
    if (activityFailed() && activityItems().length === 0) return t().activityLoadShort;
    const newest = activityItems()[0];
    if (newest)
      return `${actorName(newest.actor)} ${describeNoteActivity(newest.action, { self: isSelf(newest.actor), locale: locale() })}`;
    if (noteActivity.loading()) return undefined;
    const creator = authors().createdBy;
    return creator
      ? `${actorName(creator)} ${describeNoteActivity("note.created", { self: isSelf(creator), locale: locale() })}`
      : t().createdNote;
  };

  /** Every entry is loaded and shown, so the timeline reaches its start: the note's creation. */
  const activityFailed = () => !!noteActivity.error() || !activityLoaded();
  const activityRefreshFailed = createMemo<boolean>(
    (failed) => activityFailed() || ((noteActivity.loadingMore() || noteActivity.refreshing()) && failed),
    false,
  );
  const activityComplete = () =>
    activityLoaded() && !activityFailed() && !noteActivity.hasMore() && (activityExpanded() || hiddenActivity() === 0);
  const retryActivity = () => {
    if (activityRead === "older") void noteActivity.loadMore();
    else if (!activityLoaded()) setActivitySnapshot((snapshot) => ({ ...snapshot, retry: snapshot.retry + 1 }));
    else void noteActivity.refresh();
  };

  // ── Drawing (v2) ──────────────────────────────────────────────────────

  /**
   * The head's one meta line, who changed the note last and when, as the mockup says it: "Jana Berger · zuletzt vor 12
   * Minuten", after the state that matters more (locked, read only); offline it is the problem itself, in its colour.
   */
  const metaText = (): string => {
    if (offline()) {
      const savedAt = sync().lastSavedAt;
      return savedAt ? `${t().offline} · ${t().lastSaved} ${dates.formatTime(savedAt, props.dateConfig)}` : t().offline;
    }
    const editor = lastEditor();
    const edited = t().editedMeta({ time: relative(editedAt()), name: editor ? actorName(editor) : "", self: isSelf(editor) });
    if (lockedAt()) return `${t().locked} · ${edited}`;
    if (!props.canWrite) return `${t().readOnlyShort} · ${edited}`;
    return edited;
  };
  const person = (actor: NotebookActivityActor | null | undefined): Person => ({
    name: actor?.kind === "system" || !actor ? t().automatic : actor.displayName,
    image:
      actor?.kind === "user" && actor.id && actor.avatarHash
        ? `/api/accounts/users/${encodeURIComponent(actor.id)}/avatar?rev=${encodeURIComponent(actor.avatarHash)}`
        : undefined,
  });
  const moreMenu = (): MenuEntry[] => [
    // Immediate: on a phone the clipboard and a download accept the request only during the tap.
    { label: t().copyContent, icon: "copy", onClick: copyContent },
    { label: t().downloadAsMarkdown, icon: "download", onClick: downloadContent },
    { label: t().exportAsPdf, icon: "file-type-pdf", onClick: downloadPdf },
    "separator",
    { label: t().versionHistory, icon: "history", href: buildVersionsUrl(props.notebookId, noteId()) },
    { label: t().showInGraph, icon: "affiliate", href: buildGraphUrl(props.notebookId, noteId(), props.presentationMode) },
    ...(props.canWrite
      ? [
          "separator" as const,
          {
            label: t().duplicate,
            icon: "copy-plus",
            onClick: () => window.dispatchEvent(new CustomEvent(DUPLICATE_NOTE_EVENT, { detail: { noteId: noteId() } })),
          },
          { label: t().saveAsTemplate, icon: "template", onClick: () => void saveAsTemplate.save({ id: noteId(), title: noteTitle() }) },
        ]
      : []),
    ...cloudId
      .section({ type: "notebooks.note", id: noteId() })
      .flatMap((group): MenuEntry[] => [
        "separator",
        ...("items" in group ? group.items : [group]).map((item) => ({ label: item.label, icon: "id", onClick: () => item.action?.() })),
      ]),
  ];
  const presenceText = () => {
    if (presenceState() === "unavailable") return t().presenceKeepsSaving;
    if (presenceState() === "offline") {
      const at = lastLive().at ?? sync().lastSavedAt;
      return at ? t().presenceOffline({ time: dates.formatTime(at, props.dateConfig) }) : t().offline;
    }
    return t().presenceAlone;
  };
  /** Who is here, in one line: the others first, then you; at most three names and the rest as a count. */
  const presenceNames = () => {
    const people = presencePeople();
    if (presenceState() === "loading") return t().hereNow;
    if (people.length === 0) return t().hereNow;
    const names = [...people.filter((entry) => !entry.self), ...people.filter((entry) => entry.self)].map((entry) =>
      entry.self ? t().you : entry.name,
    );
    return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
  };
  /** Where the others write: "Jana Berger schreibt · Mengen erfassen"; otherwise that they read. */
  const presenceWriting = () => {
    const others = presencePeople().filter((entry) => !entry.self);
    const writing = others.filter((entry) => entry.activity === "writing");
    return (writing.length > 0 ? writing : others)
      .slice(0, 2)
      .map((entry) => `${entry.shortName} ${presenceLine(entry)}`)
      .join("; ");
  };
  const presenceMenu = (): MenuEntry[] =>
    presenceState() === "unavailable"
      ? [{ label: t().retry, icon: "refresh", onClick: () => window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT)) }]
      : jumpEntries();
  /** Jumping to where someone writes, one entry per writing person. */
  const jumpEntries = (): MenuEntry[] =>
    presencePeople()
      .filter((entry) => entry.onSelect)
      .map((entry) => ({
        label: entry.place ? `${entry.name} · ${entry.place}` : entry.name,
        icon: "pencil",
        onClick: () => entry.onSelect?.(),
      }));
  const presenceLine = (entry: DetailPresencePerson) =>
    [entry.activity === "writing" ? t().presenceWriting : t().presenceReading, entry.place, entry.trailing].filter(Boolean).join(" · ");
  const accessPerson = (entry: DetailAccessEntry): Person => ({ name: entry.name, image: entry.src ?? undefined });
  /** The three key facts of the open note, first in its properties: who made it and when, its length, its comments. */
  // One list for the page's life whose labels and values follow the note: typing, saving and presence never draw its
  // rows anew.
  const keyFacts: Fact[] = [
    {
      get label() {
        return t().created;
      },
      // plain words, so a long name wraps and the date after it is never cut
      get value() {
        const creator = authors().createdBy;
        const date = dates.formatDate(createdAt(), props.dateConfig);
        return creator ? `${actorName(creator)} · ${date}` : date;
      },
    },
    {
      get label() {
        return t().extent;
      },
      get value() {
        return `${t().words({ count: words() })} · ${t().readingMinutes({ count: Math.max(1, Math.round(words() / WORDS_PER_MINUTE)) })}`;
      },
    },
    {
      get label() {
        return t().comments;
      },
      get value() {
        return commentTotal() > 0 ? new Intl.NumberFormat(locale()).format(commentTotal()) : t().noneYet;
      },
    },
  ];
  /** The note's properties: the three key facts, then its size with its attachments (its last edit is in the head). */
  const propertyFacts: Fact[] = [
    ...keyFacts,
    {
      get label() {
        return t().size;
      },
      get value() {
        const textBytes = new TextEncoder().encode(contentMd() ?? "").length;
        const attachmentBytes = visibleAttachments().reduce((sum, attachment) => sum + attachment.sizeBytes, 0);
        return t().sizeWithAttachments({
          text: formatFileViewSize(textBytes, locale()),
          count: visibleAttachments().length,
          attachments: formatFileViewSize(attachmentBytes, locale()),
        });
      },
    },
  ];
  const attachmentMenu = (attachment: Attachment): MenuEntry[] => [
    {
      label: t().downloadNamedAttachment({ filename: attachment.filename }),
      icon: "download",
      onClick: () => void confirmAndDownload(attachment.filename, attachmentHref(attachment)),
    },
    {
      label: saveFilesLabel(locale(), { name: attachment.filename }),
      icon: "cloud-upload",
      onClick: () => void saveFiles([{ name: attachment.filename, content: attachmentHref(attachment) }]),
    },
  ];
  const attachmentIcon = (attachment: Attachment) =>
    isImage(attachment)
      ? "photo"
      : fileIcons.getFileIcon({ name: attachment.filename, type: "file", mimeType: attachment.mimeType }).replace(/^ti-/, "");
  const scrollToHeading = (id: string) => window.dispatchEvent(new CustomEvent(TOC_SCROLL_EVENT, { detail: { id } }));

  // The details stay mounted while closed, so they follow the note through soft navigation and the toggle.
  return (
    <Show when={open()}>
      <Pane
        detail
        label={t().noteDetails}
        width={{ min: 300, default: 360 }}
        // the head below names the note, so the way back says only where it leads, never the same name twice
        back={{
          label: t().note,
          href: buildNoteUrl(props.notebookId, noteId(), props.presentationMode),
          onNavigate: () => closePanel(),
        }}
        scrollKey="notebook-detail"
        // The note's tinted object head as in notebooks-v2-mockup v1, screen 2 (note-details.port.css `.nb-dhead`): its
        // sign, its name as the pane's heading (h2: the note's own title is the page's h1, so no RecordHead here), one
        // meta line, and the actions. Offline the meta line says so and offers to reconnect beside it; only a
        // connection that will come back promises to resend, so an ended session leaves this to the editor's own bar.
        // The head keeps its height in every state, so nothing below moves.
        head={
          <Canvas label={t().noteKeyFacts}>
            <div class="nb-dhead">
              <span class="nb-sign" aria-hidden="true">
                <NoteSymbolGlyph icon={noteIcon()} fallback="ti ti-file-text" />
              </span>
              <div class="nb-oname">
                <h2 title={noteTitle() || t().untitled}>{noteTitle() || t().untitled}</h2>
                <p class="nb-ometa" data-tone={offline() ? "bad" : undefined}>
                  {/* a cut line shows its whole words under the pointer */}
                  <span title={metaText()}>{metaText()}</span>
                  <Show when={offline() && !sync().ended}>
                    <Button
                      variant="text"
                      icon="refresh"
                      busy={reconnecting()}
                      disabled={reconnecting()}
                      title={`${t().offlineTitle}. ${t().offlineDetail}`}
                      onClick={reconnect}
                    >
                      {t().reconnect}
                    </Button>
                  </Show>
                </p>
              </div>
              <span class="nb-x">
                {/* the note's one action stands with the head's actions, so the head stays one block */}
                <Show when={canEditWithAi()}>
                  <Button
                    variant="ghost"
                    icon="sparkles"
                    label={t().editWithAi}
                    busy={editWithAi.loading()}
                    disabled={offline()}
                    title={offline() ? t().needsConnection : t().editWithAi}
                    onClick={() => void editWithAi.mutate()}
                  />
                </Show>
                <Menu label={t().moreActions} items={moreMenu()} />
                <Button variant="ghost" icon="x" label={t().closeNoteDetails} closes onClick={closePanel} />
              </span>
            </div>
          </Canvas>
        }
      >
        {/* Ported from cloud-dev/notebooks-v2-mockup v1, screen 2: what the note holds and how it is linked, as the
            mockup draws it, calmer (note-details.port.css: no lines between the rows of a section). The outline comes
            last, after Tags, at every width: the phone mockup has none, and it must not push tasks and links below
            the fold (decision 29.11.). Then who may see it, and the sections the mockup does not draw, in v2. */}
        <Canvas label={t().noteKeyFacts}>
          <div class="nb-details">
            <Show when={tasks().total > 0}>
              <section class="nb-dsec" aria-labelledby="nb-details-tasks">
                <h3 id="nb-details-tasks">
                  {t().tasks} <em>{t().tasksDone({ done: tasks().done, total: tasks().total })}</em>
                </h3>
                <div
                  class="nb-prog"
                  role="progressbar"
                  aria-label={t().tasks}
                  aria-valuemin={0}
                  aria-valuemax={tasks().total}
                  aria-valuenow={tasks().done}
                >
                  <i style={{ width: `${Math.round((tasks().done / Math.max(1, tasks().total)) * 100)}%` }} />
                </div>
              </section>
            </Show>

            {/* Each direction names itself once in its head; without any link one section says so. */}
            <Show
              when={backlinksTotal() > 0 || relations().outgoing.length > 0}
              fallback={
                <section class="nb-dsec" aria-labelledby="nb-details-links">
                  <h3 id="nb-details-links">{t().noteLinks}</h3>
                  <p class="nb-quiet">{t().noneYet}</p>
                </section>
              }
            >
              {/* A note linked from many holds one page; the rest load at the section's end, a page at a time (#4417). */}
              <Show when={backlinksTotal() > 0}>
                <section class="nb-dsec" aria-labelledby="nb-details-linked-by">
                  <h3 id="nb-details-linked-by">
                    {t().linkedBy} <em>{formatCount(backlinksTotal())}</em>
                  </h3>
                  <div class="nb-lrows">
                    <For each={backlinks()}>
                      {(link) => (
                        <a class="nb-lrow" href={linkItem(link).href}>
                          <span class="nb-nm">{linkItem(link).title}</span>
                          <span class="nb-meta">{linkItem(link).trailing ?? relative(link.updatedAt)}</span>
                        </a>
                      )}
                    </For>
                  </div>
                  <Show when={backlinksLoading()}>
                    <div class="nb-backlinks-loading">
                      <span class="sr-only" role="status" aria-live="polite">
                        {t().loadingMore}
                      </span>
                      <div aria-hidden="true">
                        <For each={Array.from({ length: Math.max(1, Math.min(BACKLINKS_PAGE, backlinksTotal() - backlinks().length)) })}>
                          {() => (
                            <div class="nb-lrow nb-lrow-loading">
                              <span class="nb-nm">
                                <span class="nb-link-bar" />
                              </span>
                              <span class="nb-meta">
                                <span class="nb-link-bar" />
                              </span>
                            </div>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                  {/* A failed page keeps the loaded rows and says so with Retry. */}
                  <Show when={backlinksFailed()}>
                    <div class="nb-notice-frame">
                      <Notice inset tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void loadMoreBacklinks() }]}>
                        {t().backlinksLoadShort}
                      </Notice>
                    </div>
                  </Show>
                  <Show when={backlinksHasNext() && !backlinksFailed() && !backlinksLoading()}>
                    <div class="nb-secend">
                      <Button onClick={() => void loadMoreBacklinks()}>
                        {t().moreBacklinks({ shown: formatCount(backlinks().length), total: formatCount(backlinksTotal()) })}
                      </Button>
                    </div>
                  </Show>
                </section>
              </Show>
              <Show when={relations().outgoing.length > 0}>
                <section class="nb-dsec" aria-labelledby="nb-details-links-to">
                  <h3 id="nb-details-links-to">
                    {t().linksTo} <em>{relations().outgoing.length}</em>
                  </h3>
                  <div class="nb-lrows">
                    <For each={relations().outgoing}>
                      {(link) => (
                        <a class="nb-lrow" href={linkItem(link).href}>
                          <span class="nb-nm">{linkItem(link).title}</span>
                          <span class="nb-meta">{linkItem(link).trailing ?? relative(link.updatedAt)}</span>
                        </a>
                      )}
                    </For>
                  </div>
                </section>
              </Show>
            </Show>

            <section class="nb-dsec" aria-labelledby="nb-details-tags">
              <h3 id="nb-details-tags">
                {t().tags}
                <Show when={relations().tags.length > 0}>
                  {" "}
                  <em>{relations().tags.length}</em>
                </Show>
              </h3>
              <Show
                when={relations().tags.length > 0}
                fallback={
                  <Show when={props.canWrite}>
                    <p class="nb-quiet">{t().tagsHint}</p>
                  </Show>
                }
              >
                <div class="nb-chips">
                  <For each={relations().tags}>
                    {(tag) => (
                      <a class="nb-chip" href={buildTagPageUrl(props.notebookId, tag, props.presentationMode)}>
                        {tag}
                      </a>
                    )}
                  </For>
                </div>
              </Show>
            </section>

            <Show when={outline().length >= 2}>
              <section class="nb-dsec" aria-labelledby="nb-details-contents">
                <h3 id="nb-details-contents">
                  {t().contents} <em>{outline().length}</em>
                </h3>
                {/* The note's headings as a tree (#4759): each level steps in, lines join it to the level above. The editor
                    sends a new outline after each pause in typing; rows keep their elements and take new values. */}
                <div class="nb-tree">
                  <List label={t().contents} treeLines>
                    <Index each={outline()}>
                      {(item) => (
                        <Row
                          lines={[item().text || t().untitled]}
                          level={Math.min(6, Math.max(1, item().level - outlineBase() + 1)) as 1 | 2 | 3 | 4 | 5 | 6}
                          current={activeHeading() === item().id}
                          // who writes here, on the same line: presence never makes a heading's row taller
                          meta={(writersByHeading().get(item().id) ?? []).map((writer) => writer.shortName).join(", ") || undefined}
                          onOpen={() => scrollToHeading(item().id)}
                        />
                      )}
                    </Index>
                  </List>
                </div>
              </section>
            </Show>
          </div>
        </Canvas>

        {/* Who may see it follows how it is linked, as in the mockup. Read-only for everyone with access of their own;
            public-link readers never get the list. */}
        <Show when={props.accessVisible}>
          <Section
            level={3}
            title={t().access}
            summary={t().accessWholeNotebook}
            actions={
              props.canManageAccess
                ? [
                    {
                      label: t().manageAccess,
                      onClick: () =>
                        window.dispatchEvent(
                          new CustomEvent<OpenNotebookSettingsEventDetail>(OPEN_NOTEBOOK_SETTINGS_EVENT, { detail: { tab: "access" } }),
                        ),
                    },
                  ]
                : undefined
            }
          >
            <Switch>
              <Match when={access().state === "error"}>
                <Failed text={t().accessLoadFailed} onRetry={() => void loadAccess()} />
              </Match>
              <Match when={access().state !== "ready"}>
                <Loading rows={2} lines={2} />
              </Match>
              <Match when={true}>
                <For each={accessEntries()}>
                  {(entry) => (
                    <Row avatar={accessPerson(entry)} lines={[entry.name, entry.detail ? `${entry.role} · ${entry.detail}` : entry.role]} />
                  )}
                </For>
              </Match>
            </Switch>
          </Section>
        </Show>

        <Show when={visibleAttachments().length > 0 || attachmentMetadata.error()}>
          <Section level={3} title={t().attachments} count={visibleAttachments().length || undefined}>
            <Show
              when={!attachmentMetadata.error()}
              fallback={<Failed text={t().attachmentsLoadDescription} onRetry={() => void attachmentMetadata.refresh()} />}
            >
              {/* k2b-ui gap: a Row has no image thumbnail (Mark thumbnail #4208); an image shows its kind's symbol. */}
              <For each={visibleAttachments()}>
                {(attachment) => (
                  <Menu.Context items={attachmentMenu(attachment)}>
                    <Row
                      icon={attachmentIcon(attachment)}
                      lines={[
                        attachment.filename,
                        `${fileKindLabel({ name: attachment.filename, mediaType: attachment.mimeType }, locale())} · ${formatFileViewSize(attachment.sizeBytes, locale())}`,
                      ]}
                      onOpen={() => openAttachment(props.notebookId, attachment, visibleAttachments())}
                      end={<Menu label={t().attachmentActions({ filename: attachment.filename })} items={attachmentMenu(attachment)} />}
                    />
                  </Menu.Context>
                )}
              </For>
            </Show>
          </Section>
        </Show>

        <Show when={namedBlocks().length > 0}>
          <Section level={3} title={t().references} count={namedBlocks().length}>
            <Index each={namedBlocks()}>
              {(block) => (
                <Row
                  icon={(REFERENCE_ICONS[block().type] ?? "ti-at").replace(/^ti-/, "")}
                  lines={[`@${block().name}`]}
                  meta={t().referenceType({ type: block().type })}
                  onOpen={() => scrollToNamedBlock(block())}
                />
              )}
            </Index>
          </Section>
        </Show>

        <NoteCommentsSection
          notebookId={props.notebookId}
          noteId={noteId()}
          currentUserId={props.currentUserId}
          canWrite={props.canWrite}
          initialCommentsPage={props.initialCommentsPage}
          dateConfig={props.dateConfig}
          offline={offline()}
          onTotal={setCommentTotal}
        />

        <Section
          level={3}
          title={t().hereNow}
          count={presencePeople().length || undefined}
          actions={[{ label: t().copyNoteLink, icon: "link", onClick: copyNoteLink }]}
        >
          {/* One row whatever happens: people coming and going, or the connection failing, never move what is below. */}
          <Row
            icon={presenceState() === "live" ? "users" : presenceState() === "loading" ? "loader-2" : "wifi-off"}
            // Three lines, each cut with "…": long names never wrap and the row never grows (the marks share the third).
            lines={[
              presenceNames(),
              presenceState() === "live" && presencePeople().length > 1 ? presenceWriting() : presenceText(),
              // a no-break space keeps the third line as high as when it holds the hint
              jumpEntries().length > 0 ? t().hereNowHint : "\u00a0",
            ]}
            // Marks are always there (also empty), so the row keeps its three-line height when people come and go.
            marks={
              <For each={presencePeople().slice(0, 5)}>
                {(entry) => <Avatar name={entry.name} image={entry.src ?? undefined} color={entry.color ?? undefined} />}
              </For>
            }
            // Always the same "…": the jumps to where people write, or a retry while presence is unavailable; with nothing
            // to offer it is disabled, so the row keeps its shape.
            end={
              <Menu
                label={t().hereNowHint}
                icon="map-pin"
                disabled={presenceMenu().length === 0}
                items={presenceMenu().length > 0 ? presenceMenu() : [{ label: t().retry, disabled: true }]}
              />
            }
          />
        </Section>

        <Section
          level={3}
          title={t().properties}
          more={{ label: t().openVersionHistory, href: buildVersionsUrl(props.notebookId, noteId()) }}
        >
          <Facts items={propertyFacts} />
        </Section>

        {/* The first activity page comes from the same authorized server snapshot as the note. */}
        <Section
          level={3}
          title={t().activity}
          more={
            activityLoaded() &&
            !activityRefreshFailed() &&
            !noteActivity.loadingMore() &&
            noteActivity.hasMore() &&
            (activityExpanded() || hiddenActivity() === 0)
              ? {
                  label: t().loadOlder,
                  onClick: () => {
                    setActivityExpanded(true);
                    activityRead = "older";
                    void noteActivity.loadMore();
                  },
                }
              : // Keep Show less mounted during a read: removing it while inserting loading rows moves the Notice and loses focus.
                activityExpanded() || hiddenActivity() > 0
                ? {
                    label: activityExpanded() ? t().showLess : t().showMore({ count: hiddenActivity() }),
                    onClick: () => setActivityExpanded(!activityExpanded()),
                  }
                : undefined
          }
        >
          <Show when={activityFailed() && !noteActivity.loading() && !noteActivity.refreshing() && activityItems().length === 0}>
            <Failed text={t().activityLoadShort} onRetry={retryActivity} />
          </Show>
          <Show
            when={!noteActivity.loading() && !(noteActivity.refreshing() && !activityLoaded())}
            fallback={<Loading rows={Math.max(1, visibleActivity().length)} lines={2} lead="avatar" time />}
          >
            <Index each={visibleActivity()}>
              {(item) => (
                <Row
                  avatar={person(item().actor)}
                  lines={[
                    person(item().actor).name,
                    `${describeNoteActivityEntry(item().action, locale())}${item().occurrenceCount > 1 ? ` ${t().times({ count: item().occurrenceCount })}` : ""}`,
                  ]}
                  time={relative(item().lastOccurredAt)}
                  href={activityHref(item())}
                  onOpen={activityHref(item()) ? undefined : () => revealComment(item())}
                />
              )}
            </Index>
            <Show when={noteActivity.loadingMore()}>
              <Loading rows={Math.max(1, noteActivity.pages().at(-1)?.data.length ?? 1)} lines={2} lead="avatar" time />
            </Show>
            <Show when={activityComplete()}>
              <Row
                avatar={person(authors().createdBy)}
                lines={[person(authors().createdBy).name, t().createdNote]}
                time={relative(createdAt())}
                href={buildVersionsUrl(props.notebookId, noteId())}
              />
            </Show>
          </Show>
          <Show when={activityRefreshFailed() && activityItems().length > 0}>
            <Notice
              tone="bad"
              actions={[
                {
                  label: t().reload,
                  icon: "refresh",
                  onClick: retryActivity,
                },
              ]}
            >
              {t().activityLoadShort}
            </Notice>
          </Show>
        </Section>
      </Pane>
    </Show>
  );
}
