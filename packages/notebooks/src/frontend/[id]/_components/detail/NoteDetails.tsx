import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import type { AccessMember, NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import type { NamedBlockSummary } from "@k2b/editor/markdown";
import { navigateTo } from "@k2b/ssr/nav";
import { type DateContext, dates, fileIcons, type Paginated } from "@k2b/stdlib";
import { clipboard, files, isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  type DetailAccessEntry,
  type DetailPresencePerson,
  type DetailPresenceState,
  fileKindLabel,
  formatFileViewSize,
  useLocale,
} from "@k2b/ui";
import {
  Button,
  Canvas,
  type Fact,
  Facts,
  Failed,
  Input,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  type Person,
  phoneQuery,
  Row,
  Section,
  useToast,
  VirtualList,
  type VirtualPaging,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Index, Match, mapArray, onCleanup, onMount, Show, Switch } from "solid-js";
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
import { shortWhen } from "../../../lib/short-when";
import { buildGraphUrl, buildNoteUrl, buildTagPageUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { type Attachment, confirmAndDownload } from "../editor/attachments-client";
import { CONNECT_SETTLE_MS } from "../editor/sync-state";
import { NoteSymbolGlyph } from "../look/NoteLook";
import { NOTE_LOOK_EVENT } from "../look/note-look";
import { setDetailPanelOpen } from "../settings/NotebookSettingsStore";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import {
  CommentsPreview,
  type Face,
  FaceMark,
  type IndexRow,
  IndexSection,
  LinkEntryView,
  LinkList,
  type LinkRow,
  LinkRowLoading,
  LinkRowsLoading,
  linkEntries,
  type MapRow,
  OutlineMap,
  type PreviewComment,
  TasksOnly,
} from "./details-map";
import { useDuplicateNote } from "./duplicate-note";
import {
  ACTIVE_HEADING_EVENT,
  type ActiveHeadingEventDetail,
  ATTACHMENTS_UPDATE_EVENT,
  DETAIL_PANEL_STATE_EVENT,
  DETAIL_PANEL_TOGGLE_EVENT,
  DUPLICATE_NOTE_EVENT,
  EDITOR_ADD_TAG_EVENT,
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
  TAGS_UPDATE_EVENT,
  TASKS_UPDATE_EVENT,
  TOC_SCROLL_EVENT,
  TOC_UPDATE_EVENT,
  TOGGLE_RICH_MODE_EVENT,
} from "./events";
import NoteCommentsSection, { createNoteComments } from "./NoteCommentsSection";
import { openNotePdfDialog } from "./NotePdfDialog";
import { launchNotebookNoteAssistant } from "./notebook-assistant-launch";
import { useSaveAsTemplate } from "./save-as-template";
import type { TaskProgress } from "./tasks";
import { extractOutline, type OutlineItem, type TocItem } from "./toc";

/** An outline entry as the editor and the server send it: with its section's tasks and digest where they know them. */
type OutlineEntry = TocItem & Partial<Pick<OutlineItem, "tasks" | "digest">>;
/** What the panel shows: the note's map, or one of the lists it opens in place. */
type DetailView = "main" | "linkedBy" | "linksTo" | "attachments" | "comments" | "more";

export type NoteDetailsProps = {
  presentationMode?: PresentationMode;
  noteAuthors?: NoteAuthors;
  initialActivity?: NoteActivitySnapshot | null;
  mode: "edit" | "read";
  initiallyOpen: boolean;
  fullWidth: boolean;
  tocItems: OutlineEntry[];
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
  tocItems: OutlineEntry[];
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
/** The pause in typing after which the backlinks search asks the server. */
const SEARCH_PAUSE_MS = 250;
/** Headings the map shows before "n more headings" (mockup B3); the current one always stands. */
const OUTLINE_OPEN = 12;
/** The map's tree goes this many levels below its top level, as before (mockup B3: "bis Ebene 3"). */
const OUTLINE_DEPTH = 2;
/** "Changed since yesterday" compares with the newest version older than this. */
const CHANGED_SINCE_MS = 24 * 60 * 60 * 1000;
/** The newest comments the short list shows above its field. */
const PREVIEW_COMMENTS = 1;
/** Initials of a comment's author on one of these, by their id, as the mockup colours faces. */
const FACE_COLORS = ["#0369a1", "#15803d", "#be185d", "#c2410c", "#6d28d9", "#0f766e"];
const faceColor = (id: string) => FACE_COLORS[[...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % FACE_COLORS.length];
/** A comment's text in the short list: its words without Markdown's marks. */
const plainText = (markdown: string) =>
  markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
 * The rows of a list of links in the port's look (`LinkEntryView`, 32 px and 40 px on the phone): a notebook's header
 * is a row of its own. The list draws only the rows in view and, with `paging`, loads the next page before its end
 * (#5064).
 */
const LinkRows = (props: { label: string; rows: LinkRow[]; grouped: boolean; paging?: VirtualPaging; restoreKey?: string }) => {
  const entries = createMemo(() => linkEntries(props.rows, props.grouped));
  /** A row's time is told again when the list grows, as it is when the list opens. */
  const meta = (row: LinkRow) => {
    entries();
    return row.meta;
  };
  // false in the server's markup, then the window's own answer once the panel is live
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const media = window.matchMedia(phoneQuery);
    const follow = () => setPhone(media.matches);
    follow();
    media.addEventListener("change", follow);
    onCleanup(() => media.removeEventListener("change", follow));
  });
  return (
    <VirtualList
      items={entries()}
      rowKey={(entry) => entry.key}
      label={props.label}
      restoreKey={props.restoreKey}
      rowHeight={phone() ? 40 : 32}
      paging={props.paging}
      loadingRow={() => <LinkRowLoading />}
      row={(entry) => <LinkEntryView entry={entry()} meta={meta(entry().row)} />}
    />
  );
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
  const [tocItems, setTocItems] = createSignal<OutlineEntry[]>(props.tocItems);
  const [view, setView] = createSignal<DetailView>("main");
  const [outlineExpanded, setOutlineExpanded] = createSignal(false);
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
  /** The search the list answers ("" for all of them), and what is typed into its field. */
  const [backlinksQuery, setBacklinksQuery] = createSignal("");
  const [linkSearch, setLinkSearch] = createSignal("");
  const backlinksSource = createMemo(() => ({ ...backlinksSnapshot(), q: backlinksQuery() }));
  const firstBacklinksPage = (source: ReturnType<typeof backlinksSource>) => ({
    ...source,
    nextPage: source.data.length < source.total ? 2 : null,
  });
  // The server sent page 1 of all links; a search and every further page ask it, a page at a time.
  const backlinkPages = query.createInfinite<ReturnType<typeof backlinksSource>, ReturnType<typeof firstBacklinksPage>, number>({
    source: backlinksSource,
    initial: { source: backlinksSource(), pages: [firstBacklinksPage(backlinksSource())] },
    loadPage: async (source, { cursor, abortSignal }) => {
      if (cursor === undefined && !source.q) return firstBacklinksPage(source);
      const page = cursor ?? 1;
      const response = await apiClient[":id"].notes[":noteId"].backlinks.$get(
        {
          param: { id: props.notebookId, noteId: source.noteId },
          query: { page: String(page), per_page: String(BACKLINKS_PAGE), ...(source.q ? { q: source.q } : {}) },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().backlinksLoadShort);
      const result = await response.json();
      return {
        noteId: source.noteId,
        q: source.q,
        data: result.data,
        total: result.pagination.total,
        nextPage: result.pagination.has_next ? page + 1 : null,
      };
    },
    getNextCursor: (page) => page.nextPage,
  });
  const currentBacklinkPages = () => backlinkPages.pages().filter((page) => page.noteId === noteId() && page.q === backlinksQuery());
  /** The list answers its search: another search or note shows none of the old one's rows. */
  const backlinksLoaded = () => currentBacklinkPages().length > 0;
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
  /** How many the search found, and how many link here at all. */
  const backlinksFound = () => currentBacklinkPages().at(-1)?.total ?? backlinksSnapshot().total;
  const backlinksTotal = createMemo<number>((total) => (backlinksQuery() === "" ? backlinksFound() : total), props.backlinksTotal);
  /** The rows on screen when a search was asked: so many wait for its answer, so nothing moves more than it must. */
  const backlinksShown = createMemo<number>((shown) => (backlinksLoaded() ? backlinks().length : shown), props.backlinks.length);
  const backlinksFailed = createMemo<boolean>((failed) => Boolean(backlinkPages.error()) || (backlinkPages.loadingMore() && failed), false);
  // The search asks the server after a pause in typing, never on every key.
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const searchBacklinks = (value: string) => {
    setLinkSearch(value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setBacklinksQuery(value.trim()), SEARCH_PAUSE_MS);
  };
  onCleanup(() => clearTimeout(searchTimer));
  const [relations, setRelations] = createSignal<NoteDetailRelations>(props.relations);
  /** The tags of the note's text: the server's first, then the editor's after each pause, also after an undo. */
  const [tags, setTags] = createSignal(props.relations.tags);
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

  /** What the activity read last asked for: a failed refresh says so above the rows, a failed older page at their end. */
  const [activityRead, setActivityRead] = createSignal<"fresh" | "older">("fresh");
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
        setActivityRead("fresh");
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

  // The panel opens on the note's map, never on a list opened the last time.
  const toggleOpen = () => {
    const next = !open();
    setView("main");
    setOpen(next);
    setDetailPanelOpen(next);
  };

  const closePanel = () => {
    setView("main");
    setOpen(false);
    setDetailPanelOpen(false);
  };

  /** The head of the panel, to put the focus on its way back when a list opens in place. */
  let headElement: HTMLDivElement | undefined;
  /** A list opens in the panel's place with its way back focused; Back returns the focus to the row that opened it. */
  const openView = (next: DetailView) => {
    setView(next);
    queueMicrotask(() => headElement?.querySelector<HTMLButtonElement>("button")?.focus());
  };
  const backToMap = () => {
    const from = view();
    setView("main");
    queueMicrotask(() => document.querySelector<HTMLElement>(`.nb-details [data-view="${from}"]`)?.focus());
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

  const canEditText = () => props.mode === "edit" && props.canWrite && !lockedAt();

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
    if (canEditText() && !offline() && !editWithAi.loading())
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
      const detail = (event as CustomEvent<OutlineEntry[]>).detail;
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
    const onTagsUpdate = (event: Event) => {
      const detail = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(detail)) setTags(detail);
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
      clearTimeout(searchTimer);
      setBacklinksQuery("");
      setLinkSearch("");
      setBacklinksSnapshot({ noteId: detail.noteId, data: detail.backlinks, total: detail.backlinksTotal });
      setActivityRead("fresh");
      setActivitySnapshot({ noteId: detail.noteId, page: detail.initialActivity ?? null, retry: 0 });
      setView("main");
      setOutlineExpanded(false);
      setRelations(detail.relations);
      setTags(detail.relations.tags);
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
    window.addEventListener(TAGS_UPDATE_EVENT, onTagsUpdate);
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
      window.removeEventListener(TAGS_UPDATE_EVENT, onTagsUpdate);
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

  const relative = (value: string) => shortWhen(value, props.dateConfig);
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

  const words = () => countWords(contentMd());
  const cloudId = useCloudIdCopy();
  const activityHref = (item: NoteActivityItem): string | undefined =>
    item.action.startsWith("comment.") ? undefined : buildVersionsUrl(props.notebookId, noteId());
  const revealComment = (item: NoteActivityItem) => {
    const commentId = typeof item.metadata.commentId === "string" ? item.metadata.commentId : null;
    // the whole discussion opens in the panel, where the comment is found and focused
    setView("comments");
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
  /** The opened activity pages on at its end; an older page that fails says so there, with its retry. */
  const activityPaging: VirtualPaging = {
    hasMore: () => activityLoaded() && noteActivity.hasMore(),
    loadingMore: noteActivity.loadingMore,
    error: () => {
      const error = noteActivity.error();
      return activityRead() === "older" ? error : null;
    },
    loadMore: () => {
      setActivityRead("older");
      return noteActivity.loadMore();
    },
  };
  /** The shown entries, and the note's creation as the last row once the log reaches its start. */
  const activityRows = createMemo<(NoteActivityItem | "created")[]>(() =>
    activityComplete() ? [...visibleActivity(), "created"] : visibleActivity(),
  );
  const activityItem = (entry: NoteActivityItem | "created") => (entry === "created" ? undefined : entry);
  const retryActivity = () => {
    if (!activityLoaded()) setActivitySnapshot((snapshot) => ({ ...snapshot, retry: snapshot.retry + 1 }));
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
    // The head keeps two actions (mockup B); editing with AI leads the menu, where it waits for a connection.
    ...(canEditText()
      ? [
          {
            label: t().editWithAi,
            icon: "sparkles",
            disabled: offline() || editWithAi.loading(),
            onClick: () => void editWithAi.mutate(),
          },
          "separator" as const,
        ]
      : []),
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
  /** The others here, writers first: their faces stand in the head, at most three. */
  const others = createMemo(() => {
    const people = presencePeople().filter((entry) => !entry.self);
    return [...people.filter((entry) => entry.activity === "writing"), ...people.filter((entry) => entry.activity !== "writing")];
  });
  /**
   * Who is here, in one line beside the faces (mockup B: "Jonas schreibt, Mara liest"): up to two of the others by first
   * name and what they do, more as a count ("7 Personen hier"); alone, offline or without presence, what that means.
   */
  const presenceSentence = () => {
    const state = presenceState();
    if (state === "loading") return t().hereNow;
    if (state !== "live") return presenceText();
    const people = others();
    if (people.length === 0) return t().presenceAlone;
    if (people.length > 2) return t().peopleHere({ count: presencePeople().length });
    return people
      .map((entry) =>
        entry.activity === "writing"
          ? t().presenceWrites({ name: entry.shortName ?? entry.name })
          : t().presenceReads({ name: entry.shortName ?? entry.name }),
      )
      .join(", ");
  };
  const face = (entry: DetailPresencePerson): Face => ({
    id: entry.id,
    name: entry.name,
    color: entry.color ?? undefined,
    src: entry.src ?? undefined,
  });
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
  /** Tags are words of the note: the editor writes the `#` at its end and opens its list; the phone's sheet closes first. */
  const addTag = () => {
    const open = () => window.dispatchEvent(new CustomEvent(EDITOR_ADD_TAG_EVENT));
    if (!window.matchMedia(phoneQuery).matches) return open();
    closePanel();
    requestAnimationFrame(open);
  };
  const scrollToHeading = (id: string) => window.dispatchEvent(new CustomEvent(TOC_SCROLL_EVENT, { detail: { id } }));
  /** A heading of the map: on a wide screen the note scrolls there; on the phone the panel closes first (mockup B). */
  const openHeading = (id: string) => {
    if (!window.matchMedia(phoneQuery).matches) return scrollToHeading(id);
    closePanel();
    requestAnimationFrame(() => scrollToHeading(id));
  };

  // ── The note's map (mockup B) ─────────────────────────────────────────

  /** Which drawn heading stands for each one of the outline: itself, or the nearest one above it with a lower level. */
  const standIns = (drawn: ReadonlySet<string>) => {
    const standIn = new Map<string, string | undefined>();
    const above: { level: number; id: string | undefined }[] = [];
    for (const item of outline()) {
      while (above.length > 0 && above.at(-1)!.level >= item.level) above.pop();
      const id = drawn.has(item.id) ? item.id : above.at(-1)?.id;
      standIn.set(item.id, id);
      above.push({ level: item.level, id });
    }
    return standIn;
  };
  const idsOf = (items: OutlineEntry[]) => new Set(items.map((item) => item.id));
  /** The outline down to its third level (B3: "bis Ebene 3"); what is deeper counts for the heading that stands for it. */
  const drawnItems = createMemo(() => {
    const base = outlineBase();
    return outline().filter((item) => item.level - base <= OUTLINE_DEPTH);
  });
  const mapStandIns = createMemo(() => standIns(idsOf(drawnItems())));
  const mapItems = createMemo(() => {
    const tasks = new Map<string, TaskProgress>();
    for (const item of outline()) {
      const id = mapStandIns().get(item.id);
      if (!id || !item.tasks) continue;
      const sum = tasks.get(id) ?? { done: 0, total: 0 };
      tasks.set(id, { done: sum.done + item.tasks.done, total: sum.total + item.tasks.total });
    }
    return drawnItems().map((item) => ({ ...item, tasks: tasks.get(item.id) }));
  });
  const currentHeading = createMemo(() => mapStandIns().get(activeHeading() ?? "") ?? null);
  /** The open part of the map: its first headings, and the current one with the headings above it, never folded away. */
  const shownItems = createMemo(() => {
    const items = mapItems();
    if (outlineExpanded() || items.length <= OUTLINE_OPEN) return items;
    const keep = new Set(items.slice(0, OUTLINE_OPEN));
    const current = items.findIndex((item) => item.id === currentHeading());
    if (current >= OUTLINE_OPEN) {
      let level = items[current]!.level;
      keep.add(items[current]!);
      for (let index = current - 1; index >= 0; index--)
        if (items[index]!.level < level) {
          keep.add(items[index]!);
          level = items[index]!.level;
        }
    }
    return items.filter((item) => keep.has(item));
  });
  const hiddenHeadings = () => mapItems().length - shownItems().length;

  /**
   * "Changed since yesterday": the digests of the note's sections in its newest version older than a day, read once
   * when the panel opens for a note (one statement, `version-before`); the comparison runs here whenever the editor
   * sends a new outline after a pause. A note without such a version shows no dots; a failed read says so with Retry.
   */
  const baseline = query.create<string, { noteId: string; digests: Map<string, string> | null }>({
    source: noteId,
    enabled: open,
    load: async (id, { abortSignal }) => {
      const response = await apiClient[":id"].notes[":noteId"]["version-before"].$get(
        { param: { id: props.notebookId, noteId: id }, query: { before: new Date(Date.now() - CHANGED_SINCE_MS).toISOString() } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(`version-before ${response.status}`);
      const { version } = await response.json();
      return { noteId: id, digests: version ? new Map(extractOutline(version.contentMd).map((item) => [item.id, item.digest])) : null };
    },
  });
  /** The note whose comparison failed; it stays through the retry, so the message and the button stand until the answer. */
  const baselineFailedFor = createMemo<string | undefined>((failed) => {
    if (baseline.error()) return noteId();
    return (baseline.loading() || baseline.refreshing()) && failed === noteId() ? failed : undefined;
  });
  const changedHeadings = createMemo(() => {
    const changed = new Set<string>();
    const base = baseline.data();
    if (!base?.digests || base.noteId !== noteId()) return changed;
    for (const item of outline()) {
      const id = item.digest !== undefined && base.digests.get(item.id) !== item.digest && mapStandIns().get(item.id);
      if (id) changed.add(id);
    }
    return changed;
  });
  /** The open part of the map as a tree: each heading under the nearest one above it with a lower level. */
  const mapRows = createMemo<MapRow[]>(() => {
    const roots: MapRow[] = [];
    const stack: { level: number; row: MapRow }[] = [];
    const shown = standIns(idsOf(shownItems()));
    const writers = new Map<string, DetailPresencePerson[]>();
    for (const [headingId, people] of writersByHeading()) {
      const id = shown.get(headingId);
      if (id) writers.set(id, [...(writers.get(id) ?? []), ...people]);
    }
    for (const item of shownItems()) {
      const row: MapRow = {
        id: item.id,
        text: item.text || t().untitled,
        tasks: item.tasks,
        changed: changedHeadings().has(item.id),
        writers: (writers.get(item.id) ?? []).map(face),
        children: [],
      };
      while (stack.length > 0 && stack.at(-1)!.level >= item.level) stack.pop();
      (stack.at(-1)?.row.children ?? roots).push(row);
      stack.push({ level: item.level, row });
    }
    return roots;
  });

  // ── Comments: one list for the short view and the whole one ───────────

  const comments = createNoteComments({
    get notebookId() {
      return props.notebookId;
    },
    get noteId() {
      return noteId();
    },
    get currentUserId() {
      return props.currentUserId;
    },
    get canWrite() {
      return props.canWrite;
    },
    get initialCommentsPage() {
      return props.initialCommentsPage;
    },
    get dateConfig() {
      return props.dateConfig;
    },
    get offline() {
      return offline();
    },
    onTotal: setCommentTotal,
  });
  const previewComments = (): PreviewComment[] =>
    comments
      .commentsPage()
      .items.slice(-PREVIEW_COMMENTS)
      .reverse()
      .map((comment) => ({
        id: comment.id,
        author: {
          id: comment.authorUserId ?? comment.id,
          name: comment.authorDisplayName,
          color: faceColor(comment.authorUserId ?? comment.authorDisplayName),
          src: comments.person(comment).image,
        },
        name: comment.authorUserId === props.currentUserId ? t().you : comment.authorDisplayName,
        time: relative(comment.createdAt),
        text: plainText(comment.content),
      }));
  /** The short list's field: Enter sends the comment; the whole list's composer takes longer ones with lines. */
  const sendFromField = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
    event.preventDefault();
    void comments.submitDraft();
  };

  // ── The index and the lists it opens ──────────────────────────────────

  const indexRows = (): IndexRow[] => [
    {
      key: "comments",
      icon: "message-circle",
      label: t().comments,
      count: commentTotal() > 0 ? formatCount(commentTotal()) : undefined,
      onOpen: props.canWrite || commentTotal() > 0 ? () => openView("comments") : undefined,
      phone: true,
    },
    {
      key: "linkedBy",
      icon: "arrow-back-up",
      label: t().linkedBy,
      count: formatCount(backlinksTotal()),
      onOpen: backlinksTotal() > 0 ? () => openView("linkedBy") : undefined,
    },
    {
      key: "linksTo",
      icon: "arrow-forward-up",
      label: t().linksTo,
      count: formatCount(relations().outgoing.length),
      onOpen: relations().outgoing.length > 0 ? () => openView("linksTo") : undefined,
    },
    {
      key: "attachments",
      icon: "paperclip",
      label: t().attachments,
      count: formatCount(visibleAttachments().length),
      onOpen: visibleAttachments().length > 0 || attachmentMetadata.error() ? () => openView("attachments") : undefined,
    },
  ];
  const moreRow = (): IndexRow => ({
    key: "more",
    icon: "info-circle",
    label: t().moreAboutNote,
    count: t().moreAboutSummary({ access: props.accessVisible }),
    onOpen: () => openView("more"),
  });
  const linkRow = (link: Backlink, grouped: boolean): LinkRow => ({
    key: `${link.notebookId}:${link.noteId}`,
    title: link.title || t().untitled,
    href: `/app/notebooks/${link.notebookId}/notes/${link.noteId}`,
    // the row stays while the clock goes on: its time is told whenever it is shown
    get meta() {
      return grouped || link.notebookId === props.currentNotebookId ? relative(link.updatedAt) : link.notebookName;
    },
    group: link.notebookName,
    groupId: link.notebookId,
    groupCount: link.notebookTotal !== undefined ? formatCount(link.notebookTotal) : undefined,
  });
  // One row per link, kept while the list grows: a further page adds its rows and leaves the others alone.
  const backlinkRows = createMemo(mapArray(backlinks, (link) => linkRow(link, true)));
  const outgoingRows = createMemo(
    mapArray(
      () => relations().outgoing,
      (link) => linkRow(link, false),
    ),
  );
  /** The open list's head: its name, its count and the note it belongs to. */
  const viewTitle = () =>
    ({
      main: "",
      linkedBy: t().linkedBy,
      linksTo: t().linksTo,
      attachments: t().attachments,
      comments: t().comments,
      more: t().moreAboutNote,
    })[view()];
  const viewCount = () =>
    ({
      main: undefined,
      linkedBy: formatCount(backlinksTotal()),
      linksTo: formatCount(relations().outgoing.length),
      attachments: formatCount(visibleAttachments().length),
      comments: commentTotal() > 0 ? formatCount(commentTotal()) : undefined,
      more: undefined,
    })[view()];

  // The details stay mounted while closed, so they follow the note through soft navigation and the toggle.
  return (
    <Show when={open()}>
      <Pane
        detail
        // on the phone a sheet over the note, as the mockup's phone shows it (#4915); every way to close it takes `back`
        phone="sheet"
        label={t().noteDetails}
        width={{ min: 300, default: 360 }}
        // the head below names the note, so the way back says only where it leads, never the same name twice
        back={{
          label: t().note,
          href: buildNoteUrl(props.notebookId, noteId(), props.presentationMode),
          onNavigate: () => closePanel(),
        }}
        scrollKey="notebook-detail"
        // The note's tinted head as in cloud-dev/notebooks-details-v2 v1, direction B (note-details.port.css
        // `.nb-dhead`): its sign, its name as the pane's heading (h2: the note's own title is the page's h1), one meta
        // line, ⋯ and ×, then who is here with "Link kopieren". Offline the meta line says so and offers to reconnect
        // beside it; only a connection that will come back promises to resend, so an ended session leaves this to the
        // editor's own bar. A list opened in the panel heads it instead: Back, the list's name and count, the note.
        // The head keeps its height in every state, so nothing below moves.
        head={
          <Canvas label={t().noteKeyFacts}>
            <Show
              when={view() === "main"}
              fallback={
                <div class="nb-dhead" ref={headElement}>
                  <div class="nb-hrow">
                    <span class="nb-back">
                      <Button variant="ghost" icon="arrow-left" label={t().back} onClick={backToMap} />
                    </span>
                    <div class="nb-oname">
                      <h2>
                        {viewTitle()}
                        <Show when={viewCount()}>
                          {(count) => (
                            <>
                              {" "}
                              <span class="nb-hct">{count()}</span>
                            </>
                          )}
                        </Show>
                      </h2>
                      <p class="nb-ometa">
                        <span title={noteTitle() || t().untitled}>{noteTitle() || t().untitled}</span>
                      </p>
                    </div>
                    <Show when={view() === "comments" && props.canWrite}>
                      <span data-add-comment="">
                        <Button
                          variant="ghost"
                          icon="plus"
                          label={t().comment}
                          disabled={comments.composerOpen() || offline()}
                          onClick={() => comments.setComposerOpen(true)}
                        />
                      </span>
                    </Show>
                    <span class="nb-x">
                      <Button variant="ghost" icon="x" label={t().closeNoteDetails} closes onClick={closePanel} />
                    </span>
                  </div>
                </div>
              }
            >
              <div class="nb-dhead" ref={headElement}>
                <div class="nb-hrow">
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
                    <Menu label={t().moreActions} items={moreMenu()} />
                    <Button variant="ghost" icon="x" label={t().closeNoteDetails} closes onClick={closePanel} />
                  </span>
                </div>
                {/* Who is here, one row of fixed height whatever happens: faces (a writer's face goes to where they
                    write), one sentence, and the note's link. People coming and going never move what is below. */}
                <div class="nb-pres" role="group" aria-label={t().hereNow}>
                  <span class="nb-faces">
                    <For each={presenceState() === "live" || presenceState() === "offline" ? others().slice(0, 3) : []}>
                      {(entry) => (
                        <Show when={entry.onSelect} fallback={<FaceMark face={face(entry)} size={22} live={presenceState() === "live"} />}>
                          {(jump) => (
                            <button type="button" class="nb-face" aria-label={t().jumpTo({ name: entry.name })} onClick={() => jump()()}>
                              <FaceMark face={face(entry)} size={22} live />
                            </button>
                          )}
                        </Show>
                      )}
                    </For>
                  </span>
                  <span class="nb-nm" title={presenceSentence()}>
                    {presenceSentence()}
                  </span>
                  <Show when={presenceState() === "unavailable"}>
                    <Button variant="text" icon="refresh" onClick={() => window.dispatchEvent(new CustomEvent(PRESENCE_RETRY_EVENT))}>
                      {t().retry}
                    </Button>
                  </Show>
                  <button type="button" class="nb-lnk nb-plink" onClick={copyNoteLink}>
                    <i class="ti ti-link" aria-hidden="true" />
                    {t().copyNoteLink}
                  </button>
                </div>
              </div>
            </Show>
          </Canvas>
        }
      >
        {/* Ported from cloud-dev/notebooks-details-v2 v1, direction B "Gliederung als Rückgrat": the outline carries the
            panel (a note's outline is how people move through it, an approved exception to UI-27's order), then the
            newest comments with a field, then a short index whose lists open in the panel itself. */}
        <Switch>
          <Match when={view() === "main"}>
            <Show when={outline().length >= 2 || tasks().total > 0}>
              <Canvas label={t().contents}>
                <div class="nb-details">
                  <Show
                    when={outline().length >= 2}
                    fallback={
                      <TasksOnly
                        title={t().tasks}
                        tasks={tasks()}
                        tasksLabel={t().noteTasks({ done: tasks().done, total: tasks().total })}
                      />
                    }
                  >
                    <OutlineMap
                      title={t().contents}
                      count={outline().length}
                      tasks={tasks()}
                      tasksLabel={t().noteTasks({ done: tasks().done, total: tasks().total })}
                      rows={mapRows()}
                      current={currentHeading()}
                      words={{
                        tasks: (done, total) => t().tasksDone({ done, total }),
                        changed: t().changedSinceYesterday,
                        writes: (names) => t().writesHere({ names }),
                      }}
                      onOpen={openHeading}
                      more={
                        outlineExpanded() || hiddenHeadings() > 0
                          ? {
                              label: outlineExpanded() ? t().showLess : t().moreHeadings({ count: hiddenHeadings() }),
                              expanded: outlineExpanded(),
                              onToggle: () => setOutlineExpanded(!outlineExpanded()),
                            }
                          : undefined
                      }
                      anyChanged={changedHeadings().size > 0}
                      failed={
                        baselineFailedFor()
                          ? { label: t().compareFailed, retry: t().retry, onRetry: () => void baseline.refresh() }
                          : undefined
                      }
                      changes={{ label: t().viewChanges, href: buildVersionsUrl(props.notebookId, noteId()) }}
                    />
                  </Show>
                </div>
              </Canvas>
            </Show>
            {/* On a wide screen the newest comment and the field; on the phone a row of the index (`.nb-desk`). */}
            <Show when={props.canWrite || commentTotal() > 0}>
              <Canvas label={t().comments}>
                <div class="nb-details nb-desk">
                  <CommentsPreview
                    title={t().comments}
                    total={commentTotal()}
                    all={commentTotal() > 0 ? { label: t().allComments, onOpen: () => openView("comments") } : undefined}
                    comments={previewComments()}
                    state={
                      <Switch>
                        <Match when={comments.commentsQuery.error() && comments.commentsPage().items.length === 0}>
                          <Failed
                            text={comments.commentsQuery.error()?.message ?? t().loadCommentsFailed}
                            onRetry={() => void comments.commentsQuery.refresh()}
                          />
                        </Match>
                        <Match when={comments.commentsQuery.loading() && comments.commentsPage().items.length === 0}>
                          <Loading rows={1} lines={2} />
                        </Match>
                        <Match when={comments.commentsPage().items.length === 0}>
                          <p class="nb-quiet">{t().noneYet}</p>
                        </Match>
                      </Switch>
                    }
                    field={
                      props.canWrite ? (
                        <>
                          <Input
                            label={t().writeComment}
                            placeholder={t().writeCommentPlaceholder}
                            value={comments.draft()}
                            disabled={offline() || comments.createMutation.loading()}
                            onInput={comments.setDraft}
                            onKeyDown={sendFromField}
                          />
                          <Show when={comments.createMutation.error()}>
                            {(error) => (
                              <p class="nb-cerr" role="alert">
                                {error().message}
                              </p>
                            )}
                          </Show>
                        </>
                      ) : undefined
                    }
                  />
                </div>
              </Canvas>
            </Show>
            <Canvas label={t().noteLinks}>
              <div class="nb-details">
                <IndexSection
                  label={t().noteLinks}
                  rows={indexRows()}
                  tagsLabel={t().tags}
                  tags={
                    <Show
                      when={tags().length > 0 || canEditText()}
                      fallback={<span class="nb-quiet">{props.canWrite ? t().tagsHint : t().noneYet}</span>}
                    >
                      <span class="nb-chips">
                        <For each={tags()}>
                          {(tag) => (
                            <a class="nb-chip" href={buildTagPageUrl(props.notebookId, tag, props.presentationMode)}>
                              {tag}
                            </a>
                          )}
                        </For>
                        <Show when={canEditText()}>
                          <button type="button" class="nb-chip nb-chip-add" onClick={addTag}>
                            {t().addTag}
                          </button>
                        </Show>
                      </span>
                    </Show>
                  }
                  more={moreRow()}
                />
              </div>
            </Canvas>
          </Match>

          <Match when={view() === "comments"}>
            <NoteCommentsSection
              notebookId={props.notebookId}
              noteId={noteId()}
              currentUserId={props.currentUserId}
              canWrite={props.canWrite}
              initialCommentsPage={props.initialCommentsPage}
              dateConfig={props.dateConfig}
              offline={offline()}
              comments={comments}
            />
          </Match>

          {/* B2: the notes that link here, in the panel, with a search on the server and a page of 100 at a time. */}
          <Match when={view() === "linkedBy"}>
            <Canvas label={t().linkedBy}>
              <div class="nb-details">
                <LinkList
                  label={t().linkedBy}
                  search={
                    <Input
                      type="search"
                      icon="search"
                      label={t().searchBacklinksLabel}
                      placeholder={t().searchBacklinks({ count: formatCount(backlinksTotal()) })}
                      value={linkSearch()}
                      onInput={searchBacklinks}
                    />
                  }
                  list={
                    <LinkRows
                      label={t().linkedBy}
                      grouped
                      rows={backlinkRows()}
                      // another search's rows wait for its answer: only the loaded list pages on
                      paging={backlinksLoaded() ? backlinkPages : undefined}
                      restoreKey={`notebook-backlinks:${props.notebookId}:${noteId()}:${backlinksQuery()}`}
                    />
                  }
                  end={
                    <>
                      {/* Another search: rows in the shape of the answer, as many as stood there; none found keeps saying so. */}
                      <Show when={!backlinksLoaded() && !backlinksFailed() && backlinksShown() > 0}>
                        <LinkRowsLoading rows={Math.min(backlinksShown(), BACKLINKS_PAGE)} label={t().loadingMore} />
                      </Show>
                      <Show when={(backlinksLoaded() ? backlinks().length : !backlinksFailed() ? backlinksShown() : 1) === 0}>
                        <p class="nb-quiet nb-none">{t().noBacklinkMatches}</p>
                      </Show>
                      <Show when={!backlinksLoaded() && backlinksFailed()}>
                        <div class="nb-notice-frame">
                          <Failed text={t().backlinksSearchFailed} onRetry={() => setBacklinksSnapshot((snapshot) => ({ ...snapshot }))} />
                        </div>
                      </Show>
                    </>
                  }
                />
              </div>
            </Canvas>
          </Match>

          <Match when={view() === "linksTo"}>
            <Canvas label={t().linksTo}>
              <div class="nb-details">
                <LinkList label={t().linksTo} list={<LinkRows label={t().linksTo} grouped={false} rows={outgoingRows()} />} />
              </div>
            </Canvas>
          </Match>

          <Match when={view() === "attachments"}>
            <List label={t().attachments}>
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
            </List>
          </Match>

          {/* "Mehr zu dieser Notiz": who may see it, the named blocks, its properties and its activity, as v2 sections. */}
          <Match when={view() === "more"}>
            {/* Read-only for everyone with access of their own; public-link readers never get the list. */}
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
                        <Row
                          avatar={accessPerson(entry)}
                          lines={[entry.name, entry.detail ? `${entry.role} · ${entry.detail}` : entry.role]}
                        />
                      )}
                    </For>
                  </Match>
                </Switch>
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
                // the opened activity loads its older pages at its end; closed, it shows the newest entries
                activityExpanded()
                  ? { label: t().showLess, onClick: () => setActivityExpanded(false) }
                  : hiddenActivity() > 0 || (activityLoaded() && !activityRefreshFailed() && noteActivity.hasMore())
                    ? {
                        label: hiddenActivity() > 0 ? t().showMore({ count: hiddenActivity() }) : t().showOlder,
                        onClick: () => setActivityExpanded(true),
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
                <VirtualList
                  items={activityRows()}
                  rowKey={(entry) => (entry === "created" ? "created" : entry.id)}
                  lines={2}
                  loadingShape={{ lead: "avatar", time: true }}
                  label={t().activity}
                  paging={activityExpanded() ? activityPaging : undefined}
                  row={(entry) => (
                    <Show
                      when={activityItem(entry())}
                      fallback={
                        <Row
                          avatar={person(authors().createdBy)}
                          lines={[person(authors().createdBy).name, t().createdNote]}
                          time={relative(createdAt())}
                          href={buildVersionsUrl(props.notebookId, noteId())}
                        />
                      }
                    >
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
                    </Show>
                  )}
                />
              </Show>
              <Show when={activityRefreshFailed() && activityRead() === "fresh" && activityItems().length > 0}>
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
          </Match>
        </Switch>
      </Pane>
    </Show>
  );
}
