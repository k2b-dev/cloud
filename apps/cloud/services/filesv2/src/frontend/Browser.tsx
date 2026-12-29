import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { navigate as commitHistory, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { cookies } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import {
  AppWorkspace,
  Button,
  ButtonLink,
  Checkbox,
  ContextMenu,
  createCollectionSelection,
  type DropdownItem,
  FileDropTarget,
  FileGrid,
  FilterChip,
  fileDropTarget,
  formatFileViewSize,
  Illustration,
  InlineGuidance,
  Placeholder,
  prompts,
  ScrollArea,
  Skeleton,
  TextInput,
  Toolbar,
  toast,
  useLocale,
} from "@k2b/ui";
import type { MenuEntry } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "../api/client";
import type { BaseSummary, BasesResult, BrowseOptions, EditorInfo, EntryResult, FileEntry } from "../contracts";
import { isMarkdown } from "../document-assets";
import { type DocumentKind, documentExtension, editableExtension } from "../documents";
import { ENTRY_TYPE, entryRefId } from "../resource-ref";
import type { FileTemplate } from "../template-contracts";
import { useAssetMessages } from "./asset-messages";
import { baseLabel } from "./base-label";
import { useBrowserMessages } from "./browser-messages";
import {
  browseOptions,
  folderKey,
  parsePreferences,
  preferencesCookie,
  SORT_KEYS,
  type SortKey,
  type ViewPreference,
  viewFor,
  withView,
} from "./browser-preferences";
import { directoryContext } from "./directory-pages";
import { startArchiveDownload, startFileDownload } from "./downloads";
import { readDroppedEntries, uploadRelativePath } from "./dropped-files";
import { createInspector } from "./FileInspector";
import FileList, { type FileOperationView, type FileRow, type RowAttributes } from "./FileList";
import { FolderReadme } from "./FilePreview";
import { TagSearch } from "./FileTags";
import FileThumbnail from "./FileThumbnail";
import FolderPreview from "./FolderPreview";
import { issueMessage } from "./feedback";
import { apiFailure, contentLease } from "./file-preview";
import {
  askReplace,
  type FilesUploadGroup,
  type FilesUploads,
  keepAnswer,
  makeFolders,
  namesTaken,
  replaceQuestion,
  toastNotFolders,
} from "./files-uploads";
import type { HistoryActions, HistoryEnvironment } from "./history-actions";
import { useHistoryMessages } from "./history-messages";
import { openDestinationDialog } from "./MoveDialog";
import { useFilesMessages } from "./messages";
import { openNewFolderDialog } from "./NewFolderDialog";
import { openPdfExtractDialog, openPdfMergeDialog, PdfOperationError, type PdfOperationRequest, runPdfOperation } from "./pdf-actions";
import { prefetchPreview, previewSource } from "./preview-client";
import {
  effectiveSort,
  SEARCH_KINDS,
  SEARCH_MODIFIED,
  SEARCH_SIZES,
  type SearchKind,
  type SearchModified,
  type SearchSize,
  type SearchState,
  searchEntries,
  searchFiltered,
  searchState,
} from "./search-state";
import { useStateMessages } from "./state-messages";
import { systemEntry, systemEntryLabel } from "./system-files";
import { TemplatePicker } from "./Templates";
import { useUploadMessages } from "./upload-messages";
import { UploadConflict, uploadFile } from "./uploads";
import { filesUrl } from "./urls";
import { FilesColumns } from "./v2/FilesFrame";
import type { DropZone, FolderHeadProps, FolderLevel } from "./v2/FolderHead.port";
import { fileMenu, menuEntries } from "./v2/menu-entries";
import type { DirectoryView, WorkspaceSnapshot } from "./workspace-state";

type Directory = DirectoryView;
export type InspectorHistory = {
  env: HistoryEnvironment;
  initial?: WorkspaceSnapshot["history"];
  actions: HistoryActions;
  activityHref: (baseId: string, path: string, scope: "folder" | "item") => string;
};
/** Placeholder rows while a search runs; as many as fit a phone screen. */
const SEARCH_SKELETON_ROWS = 8;
const nameValid = (value: string | undefined) =>
  !!value && !value.includes("/") && value.trim() === value && value !== "." && value !== "..";
const parentPath = (path: string) => path.split("/").slice(0, -1).join("/");
const relativeName = uploadRelativePath;

/** The list's scroll position, by the folder and view it belongs to. */
export type ListPlace = { key: string; top: number };
/** In the history entry of a list: where it stood when a document was opened from it. */
export const LIST_PLACE = "filesv2ListPlace";
/** In the history entry of a document opened from a list: the list, and where it stood. */
export const OPENED_HERE = "filesv2Document";

export default function Browser(props: {
  directory: Directory;
  bases: readonly BaseSummary[];
  after?: string;
  source?: string;
  detail?: EntryResult | null;
  preferences?: Record<string, ViewPreference>;
  pending?: boolean;
  preserveSelection?: boolean;
  error?: string;
  notice?: string;
  issues?: BasesResult["issues"];
  onLoadMore?: () => Promise<void>;
  onSelectionSource?: (source: string) => void;
  /** The person marked an entry as a favorite, or took the mark away. */
  onMarksChanged?: (entry: FileEntry, favorite: boolean) => void;
  /** Whether the mark of this path was taken away in the sidebar. */
  unmarked?: (path: string) => boolean;
  /** These paths were renamed, moved or deleted: what pointed at them or below them leads nowhere. */
  onPathsLeft?: (baseId: string, paths: readonly string[]) => void;
  /** Reads the open folder again in place: loaded pages, scroll, the selection and open details stay. */
  onReread?: () => void;
  onRetry?: () => void;
  onOpenDirectory?: (path: string) => void;
  /** The complete next search, or null to show the folder again; settles when that navigation commits, fails or is replaced. */
  onSearch?: (search: SearchState | null) => void | Promise<void>;
  /** A search is loading: the results area waits for it instead of showing the previous page. */
  pendingSearch?: boolean;
  /** Offered when an ordinary search finds nothing: the same words in the history, which knows old names and places. */
  onSearchHistory?: (query: string) => void;
  /** History in the detail: request context, SSR first page and existing actions; absent hides it. */
  history?: InspectorHistory;
  onBrowseChange?: (options: BrowseOptions) => void;
  onChanged?: (selectPath?: string | null) => void | Promise<void>;
  onShare?: (entries: readonly FileEntry[]) => void;
  /** Collabora is configured: office files open in the editor and the plus menu offers new documents. */
  editor?: EditorInfo | null;
  onEdit?: (entry: FileEntry) => void;
  /** Where the list was last scrolled to; it outlives this view, which an open document replaces. */
  listPlace?: ListPlace;
  onNavigate: (event: LinkNavigateEvent) => Promise<void>;
  /** The workspace's upload queue; it outlives this view, so leaving the folder does not stop an upload. */
  uploads: FilesUploads;
  /** The server shows, once, where the header's Actions menu went: to the selection pill at the bottom. */
}) {
  const t = useFilesMessages();
  const b = useBrowserMessages();
  const u = useUploadMessages();
  const h = useHistoryMessages();
  const s = useStateMessages();
  const locale = useLocale();
  const assets = useAssetMessages();
  const baseId = () => props.directory.base.id;
  const listKey = () => `filesv2:${folderKey(baseIdentity(), folder())}:${props.after ?? ""}:${view().view}`;
  /**
   * A list that returns from a document takes the place its history entry holds, which a reload keeps. It is set once
   * the list is there, so a click on the way back cannot drop it; on a phone, where the file's details hide the list
   * and a hidden list takes no scroll position, once it is shown.
   */
  const keepListPlace = (list: HTMLElement, key: string) => {
    let top: number | undefined;
    const observer = new ResizeObserver(() => {
      if (top === undefined) {
        // WebKit, after a reload: Back shows the list's address while the page still reports the document's entry
        const kept: unknown = window.history.state?.[LIST_PLACE] ?? window.history.state?.[OPENED_HERE]?.place;
        top = typeof kept === "number" ? kept : 0;
        if (props.listPlace) Object.assign(props.listPlace, { key, top });
        if (!top) return observer.disconnect();
      }
      if (!list.clientHeight) return;
      observer.disconnect();
      list.scrollTop = top;
      const { [LIST_PLACE]: _used, ...rest } = window.history.state ?? {};
      if (LIST_PLACE in (window.history.state ?? {})) window.history.replaceState(rest, "");
    });
    observer.observe(list);
    onCleanup(() => observer.disconnect());
  };
  const baseIdentity = () => JSON.stringify([baseId(), props.directory.base.locationKey]);
  const folder = () => props.directory.path;
  const searching = () => props.directory.query !== undefined;
  /** The search the address asks for; the directory's own query is the fallback for a host without a source. */
  const search = createMemo<SearchState | null>(() => {
    if (!searching()) return null;
    return (
      searchState(new URL(props.source ?? "", "https://files.invalid").searchParams) ?? {
        q: props.directory.query ?? "",
        scope: props.directory.scope ?? "tree",
        exact: false,
        order: "asc",
      }
    );
  });
  const changeSearch = (next: Partial<SearchState>) => {
    const current = search();
    if (!current) return;
    const merged: SearchState = { ...current, ...next };
    if (!merged.q && merged.sort === "relevance") merged.sort = undefined;
    const asked = merged.q || searchFiltered(merged) ? merged : null;
    return { asked, navigation: props.onSearch?.(asked) };
  };
  // View settings belong to one storage base; a cookie remembers the latest bases.
  const [preferences, setPreferences] = createSignal(props.preferences ?? {});
  const activeBrowse = createMemo(() =>
    browseOptions(new URL(props.source ?? "", "https://files.invalid").searchParams, viewFor(preferences(), baseId())),
  );
  const [choosingTemplate, setChoosingTemplate] = createSignal(false);
  const [requestedBrowse, setRequestedBrowse] = createSignal<BrowseOptions | null>(null);
  const view = createMemo(() => {
    const browse = requestedBrowse() ?? activeBrowse();
    return { ...viewFor(preferences(), baseId()), ...browse, direction: browse.order, ...(searching() ? { view: "list" as const } : {}) };
  });
  createEffect(
    on(
      () => props.source,
      () => setRequestedBrowse(null),
      { defer: true },
    ),
  );
  createEffect(() => {
    if (props.error) setRequestedBrowse(null);
  });
  const updateView = (next: Partial<ViewPreference>) => {
    const updated = { ...view(), ...next };
    const value = withView(preferences(), baseId(), updated);
    setPreferences(value);
    cookies.writeJsonCookie(preferencesCookie, value);
    if (next.sort !== undefined || next.direction !== undefined || next.type !== undefined || next.groupFolders !== undefined) {
      const browse = { sort: updated.sort, order: updated.direction, type: updated.type, groupFolders: updated.groupFolders };
      setRequestedBrowse(browse);
      props.onBrowseChange?.(browse);
    }
  };
  const TYPE_FILTERS = ["all", "directories", "files"] as const;
  /** While many files go up, the folder is read again at most this often. */
  const UPLOAD_REFRESH_MS = 2_000;
  const TILE_SIZES = ["sm", "md", "lg"] as const;
  type TypeFilter = (typeof TYPE_FILTERS)[number];
  const typeFilter = () => view().type;
  // The server orders and filters the complete observation before paging. Never rearrange a page.
  const visibleItems = () => props.directory.items;
  /** A running or failed search stands where the list was. */
  const listShown = () => !props.pendingSearch && !(searching() && props.directory.failure);
  // The filter of the list on screen: a reset that is still on its way does not make the folder look empty.
  const filtered = () => activeBrowse().type !== "all" && !visibleItems().length;
  const folderState = () => (
    <Show
      when={filtered()}
      fallback={
        <Show when={canCreate()} fallback={<Placeholder illustration={<Illustration name="folder" />} description={b().emptyFolder} />}>
          <Placeholder
            illustration={<Illustration name="folder" />}
            description={b().emptyAdd}
            inlineAction={{ label: b().emptyChoose, onClick: () => filePicker?.click() }}
          />
        </Show>
      }
    >
      <Placeholder
        illustration={<Illustration name="filter" />}
        state="no-results"
        description={b().noMatches}
        inlineAction={{ label: b().resetFilters, onClick: () => updateView({ type: "all" }) }}
      />
    </Show>
  );
  const requestedFile = () => (props.source ? new URL(props.source, "https://files.invalid").searchParams.get("file") : null);
  const [externalPath, setExternalPath] = createSignal(requestedFile());
  // Checkboxes appear only while selecting; a plain click then toggles instead of opening.
  const [selecting, setSelecting] = createSignal(false);
  // The folder being opened shows a spinner in place of its icon; nothing else moves.
  const [opening, setOpening] = createSignal<string | null>(null);
  let mounted = false;
  let syncing = false;
  const locationKey = () => JSON.stringify([baseIdentity(), folder(), props.after ?? "", search(), activeBrowse()]);
  let location = locationKey();
  let lastSource = props.source;

  const ids = () => [...new Set([...visibleItems().map((row) => row.path), ...(externalPath() ? [externalPath()!] : [])])];
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [moreError, setMoreError] = createSignal(false);
  const loadMore = async () => {
    if (loadingMore() || !props.onLoadMore) return;
    const known = new Set(props.directory.items.map((item) => item.path));
    const context = locationKey();
    setLoadingMore(true);
    try {
      await props.onLoadMore();
      if (locationKey() !== context) return;
      setMoreError(false);
      const first = props.directory.items.find((item) => !known.has(item.path));
      if (first) requestAnimationFrame(() => selection.focus(first.path));
    } catch {
      if (locationKey() === context) setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };
  createEffect(on(locationKey, () => setMoreError(false), { defer: true }));
  const selection = createCollectionSelection({
    ids,
    initial: requestedFile() ? [requestedFile()!] : [],
    onChange: (paths) => {
      if (!mounted || syncing || location !== locationKey()) return;
      if (externalPath() && !paths.includes(externalPath()!)) setExternalPath(null);
      const url = new URL(
        filesUrl(baseId(), folder(), props.after, paths.length === 1 ? paths[0] : null, search(), activeBrowse()),
        "https://files.invalid",
      );
      if ((props.directory.loadedPages ?? 1) > 1) url.searchParams.set("pages", String(props.directory.loadedPages));
      const source = `${url.pathname}${url.search}`;
      commitHistory(source, { replace: true, scroll: "manual", viewTransition: false });
      props.onSelectionSource?.(source);
    },
  });
  onCleanup(() => {
    mounted = false;
  });
  onMount(() => {
    mounted = true;
    // The SSR seed may be older than a view change made before visiting trash or shares.
    setPreferences(parsePreferences(document.cookie));
  });
  createEffect(() => {
    const next = locationKey();
    const source = props.source;
    if (next !== location || source !== lastSource) {
      syncing = true;
      setExternalPath(requestedFile());
      if (!props.preserveSelection || next !== location) selection.replace(requestedFile() ? [requestedFile()!] : []);
      syncing = false;
      if (next !== location) {
        setChoosingTemplate(false);
        setOpening(null);
        setSelecting(false);
      }
      location = next;
      lastSource = source;
    }
  });
  // A settled navigation leaves no row opening, also when it failed or ended on the folder already shown.
  createEffect(() => {
    if (!props.pending) setOpening(null);
  });
  const canCreate = () => props.directory.actions?.create !== false;
  const movable = (items: readonly FileEntry[]) => items.every((item) => item.actions?.move !== false);
  const shareable = (items: readonly FileEntry[]) => items.every((item) => item.actions?.share !== false);
  const selectedPaths = createMemo(() => [...selection.selected()]);
  const selected = createMemo(() => visibleItems().filter((row) => selection.selected().has(row.path)));
  let actionLocation: string | null = null;
  const busy = () => !!props.pending || download.loading() || action.loading();
  const refresh = async (selectPath?: string | null) => {
    if (!mounted || (actionLocation && actionLocation !== locationKey())) return;
    await props.onChanged?.(selectPath);
  };
  const openFolder = (path: string) => {
    setOpening(path);
    selection.clear();
    props.onOpenDirectory?.(path);
  };

  // Downloads: one file through its lease, anything else as a signed archive.
  const download = mutation.create({
    mutation: async (items: readonly FileEntry[], { abortSignal }) => {
      if (items.length === 1 && !items[0]!.directory) {
        const lease = await contentLease(baseId(), items[0]!.path, abortSignal, t().downloadFailed, "download");
        startFileDownload(lease.url, items[0]!.name);
        return;
      }
      const response = await apiClient.bases[":baseId"].archive.$post(
        { param: { baseId: baseId() }, json: { paths: normalizedPaths(items.map((item) => item.path)) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) return apiFailure(response, t().downloadFailed);
      startArchiveDownload(await response.json());
    },
    onError: (error) => toast.error(error.message),
  });
  onCleanup(() => download.abort());
  const startDownload = (items: readonly FileEntry[]) => {
    if (items.length && !busy()) void download.mutate(items);
  };

  // One question per folder upload that carries system files; skipping is the primary answer.
  const askSystemFiles = (entries: readonly string[], signal: AbortSignal) =>
    prompts.dialog<"skip" | "all">(
      (close) => (
        <>
          <div class="flex flex-col gap-3 text-sm">
            <p>
              {b().systemFilesQuestion({
                count: entries.length,
                examples: [...new Set(entries.map(systemEntryLabel))].slice(0, 2).join(", "),
              })}
            </p>
            <InlineGuidance icon="ti ti-info-circle">{b().systemFilesHint}</InlineGuidance>
          </div>
          <div class="filesv2-system-files__actions flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => close()}>
              {b().cancel}
            </Button>
            <Button variant="secondary" onClick={() => close("all")}>
              {b().uploadAll}
            </Button>
            <Button onClick={() => close("skip")}>{b().uploadWithoutSystemFiles}</Button>
          </div>
        </>
      ),
      { title: b().systemFilesTitle, icon: "ti ti-eye-off", signal },
    );

  /*
   * Uploads: the workspace's queue opens a Filegate session per file, after recreating dropped folders. This view
   * only decides what to send: hidden system files inside uploaded folders and names the listing already holds
   * are each asked about once, before the files join the queue. Files picked while a batch runs join it.
   */
  // Questions still open when this view leaves are closed; files already queued keep uploading.
  const questions = new AbortController();
  onCleanup(() => questions.abort());
  const prepareUpload = async (input: { files: readonly File[]; directories: readonly string[]; hidden: number; root: string }) => {
    // The target is where the files were dropped or picked; navigating while a question is open does not move it.
    const signal = questions.signal;
    const base = baseId();
    const versioned = props.directory.base.versioningEnabled;
    const root = input.root;
    const label = folderLabel(root);
    // Names in a folder dropped onto from its parent are not listed here; the upload asks when one already exists.
    const items = root === folder() ? props.directory.items : [];
    const known = new Set(items.filter((item) => !item.directory).map((item) => item.name));
    let { files, directories } = input;
    const system = new Set<string>();
    for (const path of [...files.map(relativeName), ...directories]) {
      const entry = systemEntry(path);
      if (entry) system.add(entry);
    }
    if (system.size) {
      const choice = await askSystemFiles([...system], signal);
      if (!choice || signal.aborted) return;
      if (choice === "skip") {
        files = files.filter((file) => !systemEntry(relativeName(file)));
        // A skipped entry never creates a folder, but the folder it sat in is still part of the upload.
        directories = [...directories.filter((path) => !systemEntry(path)), ...[...system].map(parentPath)];
      }
    }
    const folders = new Set<string>(directories.filter(Boolean));
    for (const file of files) {
      const parts = relativeName(file).split("/").slice(0, -1);
      for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    }
    const group: FilesUploadGroup = {
      baseId: base,
      root,
      folders: [...folders].sort(),
      notFolders: new Set(),
      files: files.map(relativeName),
      versioned,
      existing: "ask",
      replace: new Set(),
      stored: new Set(),
    };
    const listed = new Set(group.files.filter((path) => known.has(path)));
    if (listed.size) {
      // The page may hold a part of the folder or an old state of it: the question counts what the storage holds now.
      const shown = (paths: readonly string[]) => ({
        files: new Set(paths.filter((path) => known.has(path))),
        folders: new Set(items.filter((item) => item.directory && paths.includes(item.name)).map((item) => item.name)),
      });
      const now = (paths: readonly string[]) => namesTaken(base, root, paths, t().unavailable, signal).catch(() => shown(paths));
      const [taken, places] = await Promise.all([now(group.files), now(group.folders)]);
      if (signal.aborted) return;
      group.notFolders = places.files;
      if (taken.files.size) {
        const decided = await askReplace(replaceQuestion(group, taken, signal));
        if (!decided || signal.aborted) return;
        keepAnswer(group, taken.files, decided);
      }
    }
    if (input.hidden) toast(b().hiddenLeftOut(input.hidden), { duration: 8000 });
    // Only empty folders: nothing to transfer, so they are created like a new folder.
    if (!files.length) {
      if (folders.size)
        runAction(async () => {
          // like every action, it goes on when the person opens another folder
          await makeFolders(group, group.folders, t().unavailable, new AbortController().signal);
          if (group.notFolders.size) toastNotFolders([...group.notFolders], u());
          await refresh();
        });
      return;
    }
    props.uploads.add(
      group,
      { key: JSON.stringify([base, root]), label, href: filesUrl(base, root) },
      files.map((file) => ({ file, path: relativeName(file) })),
    );
  };
  // Uploads into the folder on screen appear while the queue still runs, a few at a time; the end highlights the last file.
  onMount(() => {
    const here = (group: { baseId: string; root: string }) => group.baseId === baseId() && group.root === folder() && !searching();
    let next: ReturnType<typeof setTimeout> | undefined;
    const stored = props.uploads.onStored((group) => {
      if (!here(group)) return;
      next ??= setTimeout(() => {
        next = undefined;
        if (here(group) && props.uploads.batch.phase === "running") props.onReread?.();
      }, UPLOAD_REFRESH_MS);
    });
    const settled = props.uploads.onSettled((group, last) => {
      if (here(group)) void refresh(last);
    });
    onCleanup(() => {
      clearTimeout(next);
      stored();
      settled();
    });
  });
  const folderLabel = (path: string) => path.split("/").at(-1) || baseLabel(props.directory.base, b(), locale());
  // `hidden` counts dropped dot-files the browser refused to hand over; a note names them instead of an error.
  const startUpload = (files: readonly File[], directories: readonly string[] = [], hidden = 0, root = folder()) => {
    if (!files.length && !directories.length) return;
    if (busy() || searching() || !canCreate()) {
      toast(b().uploadUnavailable);
      return;
    }
    void prepareUpload({ files, directories, hidden, root });
  };
  let filePicker: HTMLInputElement | undefined;
  let folderPicker: HTMLInputElement | undefined;
  let dropPreparation: AbortController | undefined;
  onCleanup(() => dropPreparation?.abort());
  /** Files dropped on the folder view or onto a folder row; folder entries are read while the drop is still running. */
  const dropFiles = (files: readonly File[], dataTransfer: DataTransfer, root: string) => {
    const entries = Array.from(dataTransfer.items ?? [])
      .map((item) => item.webkitGetAsEntry?.())
      .filter((entry): entry is FileSystemEntry => !!entry);
    if (!entries.some((entry) => entry.isDirectory)) {
      startUpload(files, [], 0, root);
      return;
    }
    dropPreparation?.abort();
    const request = new AbortController();
    dropPreparation = request;
    const source = locationKey();
    const timer = setTimeout(() => request.abort(), 30_000);
    const notice = toast(b().readingDrop, {
      duration: 0,
      progress: "indeterminate",
      action: { label: b().cancel, onClick: () => request.abort() },
    });
    // The reading toast turns into an error in place, or a new one when the person closed it; otherwise the upload
    // takes over and it leaves.
    const fail = (message: string) => {
      if (notice.update(message, { variant: "error", progress: null, duration: undefined, action: null }) === false) toast.error(message);
    };
    void readDroppedEntries(entries, request.signal)
      .then((result) => {
        if (request.signal.aborted || source !== locationKey()) return notice.dismiss();
        if (result.errors.length) fail(result.errors.join("\n"));
        else notice.dismiss();
        startUpload(result.files, result.directories, result.hidden.length, root);
      })
      .catch((error) => {
        if (request.signal.aborted) notice.dismiss();
        else fail(error instanceof Error && error.message === "drop_too_large" ? b().dropTooLarge : b().loadFailed);
      })
      .finally(() => clearTimeout(timer));
  };

  // Mutations on the selection run through one loading state and one error surface.
  const action = mutation.create({
    mutation: async (run: () => Promise<void>) => {
      actionLocation = locationKey();
      try {
        await run();
      } finally {
        actionLocation = null;
      }
    },
    onError: (error) => toast.error(error.message),
  });
  const runAction = (run: () => Promise<void>) => {
    if (!busy()) void action.mutate(run);
  };
  // Every name prompt says where the entry will live.
  const askName = (title: string, label: string, initial = "") => {
    const source = locationKey();
    return prompts
      .form({
        title,
        fields: {
          location: {
            type: "info",
            content: () => (
              <InlineGuidance icon="ti ti-folder">
                <span class="break-all">{`${baseLabel(props.directory.base, b(), locale())} / ${folder()}`.replace(/ \/ $/, "")}</span>
              </InlineGuidance>
            ),
          },
          name: {
            type: "text",
            label,
            required: true,
            maxLength: 255,
            default: initial,
            validate: (value) => (nameValid(value) ? null : b().newFolderInvalid),
          },
        },
      })
      .then((values) => (values && source === locationKey() ? String(values.name) : null));
  };
  const createFolder = async () => {
    const source = locationKey();
    const result = await openNewFolderDialog({
      title: b().newFolder,
      baseId: baseId(),
      parent: folder(),
      location: baseLabel(props.directory.base, b(), locale()),
      onPartial: () => void refresh(),
    });
    if (!result || source !== locationKey()) return;
    const created = result.results.flatMap((item) => (item.state === "created" && item.entry ? [item.entry] : []));
    const [first] = created;
    if (first)
      toast.success(created.length === 1 ? b().folderCreated(first.path) : b().foldersCreated({ count: created.length, name: first.path }));
    // The first path is the folder typed directly into this one; it holds everything else that was created.
    await refresh(result.results[0]?.path);
  };
  // An empty file has nothing to transfer, so it is created at once like a folder instead of waiting behind an upload.
  const createFile = async () => {
    const name = await askName(b().newFile, b().newFileName);
    if (!name) return;
    const base = baseId();
    const path = folder() ? `${folder()}/${name}` : name;
    const versioned = props.directory.base.versioningEnabled;
    runAction(async () => {
      let onConflict: "error" | "overwrite" = "error";
      for (;;) {
        try {
          const result = await uploadFile(base, path, new File([], name), {
            onConflict,
            signal: questions.signal,
            fallback: t().unavailable,
          });
          toast.success(b().documentCreated(name));
          refresh(result.entry.path);
          return;
        } catch (error) {
          if (!(error instanceof UploadConflict) || onConflict === "overwrite") throw error;
          const there = await namesTaken(base, "", [path], t().unavailable, questions.signal).catch(() => null);
          if (there?.folders.has(path)) throw new Error(b().newFileIsFolder);
          if ((await askReplace({ names: [name], total: 1, versioned, signal: questions.signal })) !== "overwrite") return;
          onConflict = "overwrite";
        }
      }
    });
  };
  const editable = (entry: FileEntry) =>
    !!props.onEdit && !entry.directory && (isMarkdown(entry.name) || (!!props.editor && !!editableExtension(entry.name)));
  const createMarkdown = async () => {
    const name = await askName(assets().markdown, assets().filename, assets().defaultMarkdown);
    if (!name) return;
    runAction(async () => {
      const path = [folder(), isMarkdown(name) ? name : `${name}.md`].filter(Boolean).join("/");
      const response = await apiClient.bases[":baseId"].markdown.$post({ param: { baseId: baseId() }, json: { path } });
      if (!response.ok) await apiFailure(response, assets().failed);
      const created = await response.json();
      if (mounted && actionLocation === locationKey()) props.onEdit?.(created.entry);
    });
  };
  const createFromTemplate = async (template: FileTemplate | null) => {
    setChoosingTemplate(false);
    if (!template) return;
    const source = locationKey();
    const name = await askName(assets().template, assets().filename, template.filename);
    if (!name || !mounted || source !== locationKey()) return;
    runAction(async () => {
      const response = await apiClient.templates[":id"].use.$post({
        param: { id: template.id },
        json: { baseId: baseId(), path: [folder(), name].filter(Boolean).join("/") },
      });
      if (!response.ok) await apiFailure(response, assets().failed);
      const created = await response.json();
      if (!mounted || actionLocation !== locationKey()) return;
      if (editable(created.entry)) props.onEdit?.(created.entry);
      else await refresh(created.entry.path);
    });
  };
  const createDocument = async (kind: DocumentKind, title: string) => {
    const extension = documentExtension(kind, props.editor?.documentFormat ?? "odf");
    const name = await askName(title, b().documentName(extension));
    if (!name) return;
    const path = folder() ? `${folder()}/${name}` : name;
    runAction(async () => {
      const response = await apiClient.bases[":baseId"].documents.$post({ param: { baseId: baseId() }, json: { path, kind } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      const created = await response.json();
      toast.success(b().documentCreated(created.entry.name));
      if (mounted && actionLocation === locationKey()) props.onEdit?.(created.entry);
    });
  };
  type BatchItem = { path: string; ok: boolean; error?: string };
  const normalizedPaths = (paths: readonly string[]) =>
    [...new Set(paths)].filter((path) => !paths.some((parent) => parent !== path && path.startsWith(`${parent}/`)));
  const runBatches = async (paths: readonly string[], send: (batch: string[]) => Promise<BatchItem[]>) => {
    const results: BatchItem[] = [];
    for (let index = 0; index < paths.length; index += 100) {
      const batch = paths.slice(index, index + 100);
      try {
        results.push(...(await send(batch)));
      } catch (error) {
        results.push(...batch.map((path) => ({ path, ok: false, error: error instanceof Error ? error.message : t().unavailable })));
      }
    }
    return results;
  };
  /** What a move or a delete took from its place; a copy leaves its source where it was. */
  const noteLeft = (base: string, results: readonly BatchItem[]) =>
    props.onPathsLeft?.(
      base,
      results.flatMap((result) => (result.ok ? [result.path] : [])),
    );
  const finishBatch = async (results: readonly BatchItem[], message: (count: number) => string, selectPath: string | null = null) => {
    const failures = results.filter((result) => !result.ok);
    const succeeded = results.length - failures.length;
    if (succeeded) toast.success(message(succeeded));
    if (failures.length) toast.error(failures.map((result) => `${result.path}: ${result.error ?? t().unavailable}`).join("\n"));
    await refresh(failures[0]?.path ?? selectPath);
    if (mounted && failures.length && actionLocation === locationKey()) {
      setSelecting(true);
      selection.replace(failures.map((result) => result.path));
    }
  };
  const moveIntoNewFolder = async (items: readonly FileEntry[]) => {
    const name = await askName(b().moveToNewFolder, b().newFolderName);
    if (!name) return;
    const path = folder() ? `${folder()}/${name}` : name;
    runAction(async () => {
      const made = await apiClient.bases[":baseId"].directories.$post({ param: { baseId: baseId() }, json: { path } });
      if (!made.ok) await apiFailure(made, t().unavailable);
      const base = baseId();
      const results = await runBatches(normalizedPaths(items.map((item) => item.path)), async (paths) => {
        const moved = await apiClient.bases[":baseId"].move.$post({ param: { baseId: base }, json: { paths, folder: path } });
        if (!moved.ok) await apiFailure(moved, t().unavailable);
        return (await moved.json()).results;
      });
      noteLeft(base, results);
      await finishBatch(results, b().moved, path);
    });
  };
  const moveOrCopy = async (items: readonly FileEntry[], copyOnly = false) => {
    const source = locationKey();
    const destination = await openDestinationDialog({
      bases: props.bases,
      sourceBaseId: baseId(),
      sourcePaths: items.map((item) => item.path),
      initialFolder: folder(),
      copyOnly,
    });
    if (!destination || source !== locationKey()) return;
    runAction(async () => {
      const base = baseId();
      const results = await runBatches(normalizedPaths(items.map((item) => item.path)), async (paths) => {
        const response = destination.copy
          ? await apiClient.bases[":baseId"].copy.$post({
              param: { baseId: base },
              json: { paths, targetBaseId: destination.baseId, folder: destination.folder },
            })
          : await apiClient.bases[":baseId"].move.$post({ param: { baseId: base }, json: { paths, folder: destination.folder } });
        if (!response.ok) await apiFailure(response, t().unavailable);
        return (await response.json()).results;
      });
      if (!destination.copy) noteLeft(base, results);
      await finishBatch(results, destination.copy ? b().copied : b().moved);
    });
  };
  const trashItems = async (items: readonly FileEntry[]) => {
    const source = locationKey();
    const confirmed = await prompts.confirm(b().moveTrashQuestion({ n: items.length, name: items[0]?.name ?? "" }), {
      title: b().moveTrashTitle,
      icon: "ti ti-trash",
      variant: "danger",
      confirmText: b().trashSelection,
    });
    if (!confirmed || source !== locationKey()) return;
    runAction(async () => {
      const base = baseId();
      const results = await runBatches(normalizedPaths(items.map((item) => item.path)), async (paths) => {
        const response = await apiClient.bases[":baseId"].delete.$post({ param: { baseId: base }, json: { paths } });
        if (!response.ok) await apiFailure(response, t().unavailable);
        return (await response.json()).results;
      });
      noteLeft(base, results);
      await finishBatch(results, b().trashed);
    });
  };
  const rename = async (item: FileEntry) => {
    const name = await askName(b().rename, b().newName, item.name);
    if (!name || name === item.name) return;
    runAction(async () => {
      const base = baseId();
      const response = await apiClient.bases[":baseId"].rename.$post({ param: { baseId: base }, json: { path: item.path, name } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      props.onPathsLeft?.(base, [item.path]);
      toast.success(b().renamed);
      refresh((await response.json()).entry.path);
    });
  };
  const duplicate = (item: FileEntry) =>
    runAction(async () => {
      const response = await apiClient.bases[":baseId"].copy.$post({
        param: { baseId: baseId() },
        json: { paths: [item.path], targetBaseId: baseId(), folder: parentPath(item.path) },
      });
      if (!response.ok) await apiFailure(response, t().unavailable);
      const result = await response.json();
      await finishBatch(result.results, () => b().duplicated, result.entries[0]?.path ?? null);
    });

  /*
   * Drag-and-drop moves inside the base: dragging a highlighted or checked entry takes the whole
   * selection along. Folders and the ".." row accept drops; resting on a folder opens it. The drag state lives here so it survives the navigation a hover triggers.
   */
  const HOVER_OPEN_MS = 900;
  const DRAG_TYPE = "application/x-filesv2-entries";
  const [dragging, setDragging] = createSignal<readonly string[] | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let lastDragSeen = 0;
  let dragWatch: ReturnType<typeof setInterval> | undefined;
  const clearHover = () => {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = undefined;
  };
  const endDrag = () => {
    setDragging(null);
    setDropTarget(null);
    clearHover();
    if (dragWatch) clearInterval(dragWatch);
    dragWatch = undefined;
  };
  onMount(() => {
    // A drag source that navigated away never fires dragend; the window stops seeing dragover instead.
    const seen = () => {
      lastDragSeen = Date.now();
    };
    window.addEventListener("dragover", seen);
    window.addEventListener("drop", endDrag);
    onCleanup(() => {
      window.removeEventListener("dragover", seen);
      window.removeEventListener("drop", endDrag);
      endDrag();
    });
  });
  const beginDrag = (paths: readonly string[]) => {
    setDragging(paths);
    lastDragSeen = Date.now();
    dragWatch = setInterval(() => {
      if (Date.now() - lastDragSeen > 400) endDrag();
    }, 200);
  };
  const draggedPaths = (row: FileEntry) => (selection.selected().has(row.path) ? selectedPaths() : [row.path]);
  const dragImage = (paths: readonly string[], name: string) => {
    const element = document.createElement("div");
    element.className = "filesv2-drag-image";
    element.textContent = paths.length > 1 ? b().dragCount(paths.length) : name;
    document.body.append(element);
    return element;
  };
  const dragProps = (row: FileEntry): RowAttributes =>
    searching() || row.actions?.move === false
      ? {}
      : {
          draggable: true,
          onDragStart: (event) => {
            const paths = draggedPaths(row);
            event.dataTransfer?.setData(DRAG_TYPE, JSON.stringify({ baseId: baseId(), paths }));
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              const image = dragImage(paths, row.name);
              event.dataTransfer.setDragImage(image, 12, 12);
              setTimeout(() => image.remove(), 0);
            }
            beginDrag(paths);
          },
          onDragEnd: endDrag,
          "data-dragging": dragging()?.includes(row.path) ? "true" : undefined,
        };
  const canDrop = (target: string) => {
    const paths = dragging();
    return (
      !!paths &&
      !paths.includes(target) &&
      !paths.some((path) => target.startsWith(`${path}/`)) &&
      !paths.every((path) => parentPath(path) === target)
    );
  };
  const dropProps = (target: string, hover?: () => void): DropZone => ({
    onDragOver: (event) => {
      if (!canDrop(target)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (dropTarget() !== target) {
        setDropTarget(target);
        clearHover();
        if (hover) hoverTimer = setTimeout(hover, HOVER_OPEN_MS);
      }
    },
    onDragLeave: (event) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      if (dropTarget() === target) {
        setDropTarget(null);
        clearHover();
      }
    },
    onDrop: (event) => {
      if (!canDrop(target)) return;
      event.preventDefault();
      const paths = dragging()!;
      endDrag();
      void movePaths(paths, target);
    },
    "data-drop-target": dropTarget() === target && dragging() ? "true" : undefined,
  });
  const folderDrop = (row: FileEntry): RowAttributes =>
    row.directory && !searching()
      ? {
          ...dropProps(row.path, () => openFolder(row.path)),
          // Files from outside dropped onto a folder row upload into that folder.
          ref: fileDropTarget({
            label: b().dropInto({ name: row.name }),
            disabled: !canCreate() || row.actions?.write === false,
            onDrop: (files, { dataTransfer }) => dropFiles(files, dataTransfer, row.path),
          }),
        }
      : {};
  const upDrop = (): DropZone => (folder() ? dropProps(parentPath(folder()), goUp) : {});
  const movePaths = (paths: readonly string[], target: string) =>
    runAction(async () => {
      const base = baseId();
      const results = await runBatches(normalizedPaths(paths), async (paths) => {
        const response = await apiClient.bases[":baseId"].move.$post({ param: { baseId: base }, json: { paths, folder: target } });
        if (!response.ok) await apiFailure(response, t().unavailable);
        return (await response.json()).results;
      });
      noteLeft(base, results);
      await finishBatch(results, b().moved);
    });

  const open = (entry: FileEntry) => {
    if (busy()) return;
    if (entry.directory) {
      openFolder(entry.path);
      return;
    }
    if (editable(entry)) {
      props.onEdit?.(entry);
      return;
    }
    void preview(entry);
  };
  /*
   * A file opens large in the Lightbox, with the folder's other files to step through; the highlight follows the
   * shown file, so its details are ready when the Lightbox closes. A Markdown file offers its editor as Open.
   */
  const [viewing, setViewing] = createSignal<{
    files: readonly FileEntry[];
    base: BaseSummary;
    start?: { path: string; page: number };
  } | null>(null);
  const [viewingIndex, setViewingIndex] = createSignal(0);
  const preview = (entry: FileEntry, page?: number) => {
    const files = visibleItems().filter((row) => !row.directory);
    const index = files.findIndex((row) => row.path === entry.path);
    setViewing({ files: index >= 0 ? files : [entry], base: props.directory.base, start: page ? { path: entry.path, page } : undefined });
    setViewingIndex(Math.max(0, index));
  };
  const showInLightbox = (index: number) => {
    setViewingIndex(index);
    const entry = viewing()?.files[index];
    if (entry && visibleItems().some((row) => row.path === entry.path)) selection.select(entry.path);
  };
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(prefetchTimer));
  /** Resting on a file loads its large preview into the cache, so its details show it without waiting. */
  const hoverProps = (entry: FileEntry) => ({
    onPointerEnter: (event: PointerEvent) => {
      clearTimeout(prefetchTimer);
      if (entry.directory || event.pointerType === "touch") return;
      prefetchTimer = setTimeout(() => prefetchPreview(baseId(), entry), 180);
    },
    onPointerLeave: () => clearTimeout(prefetchTimer),
  });
  // Entering or leaving select mode starts clean; outside it a click only highlights one entry for its details.
  const toggleSelecting = (on: boolean) => {
    selection.clear();
    setSelecting(on);
  };
  const rowClick = (row: FileRow, event: MouseEvent) => {
    // Shift+click takes the range from the last chosen entry, Ctrl or ⌘+click adds or removes one; both start
    // choosing several, as the Select button does, and keep what is already chosen.
    if (!selecting() && (event.shiftKey || event.ctrlKey || event.metaKey)) setSelecting(true);
    if (selecting()) {
      if (event.shiftKey) selection.select(row.path, event);
      else selection.toggle(row.path);
      return;
    }
    if (row.directory && !searching()) {
      open(row);
      return;
    }
    if (row.directory) {
      openFolder(row.path);
      return;
    }
    selection.select(row.path);
  };
  /** The row whose own "…" opened the menu: its commands act on it and leave the selection, and so the details, alone. */
  const [menuFor, setMenuFor] = createSignal<FileEntry | null>(null);
  const focusContext = (entry: FileEntry) => {
    if (menuFor()) return;
    if (!selection.selected().has(entry.path)) selection.select(entry.path);
  };
  /** The "…" of a row opens the menu a right-click opens, below the button. */
  const openRowMenu = (entry: FileEntry, button: HTMLElement) => {
    if (busy()) return;
    setMenuFor(entry);
    const box = button.getBoundingClientRect();
    button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom + 4 }));
  };
  const selectionItems = (items: readonly FileEntry[]): DropdownItem[] => {
    const item = items.length === 1 ? items[0] : undefined;
    return fileMenu(
      b(),
      [
        ...(item
          ? [
              { label: b().open, icon: item.directory ? "ti ti-folder-open" : "ti ti-eye", action: () => open(item) },
              { label: b().details, icon: "ti ti-info-circle", action: () => selection.select(item.path) },
              ...(searching()
                ? []
                : [
                    { disabled: item.actions?.move === false, label: b().rename, icon: "ti ti-pencil", action: () => void rename(item) },
                    { disabled: !canCreate(), label: b().duplicate, icon: "ti ti-copy", action: () => duplicate(item) },
                  ]),
            ]
          : []),
        { label: item && !item.directory ? t().download : b().downloadZip, icon: "ti ti-download", action: () => startDownload(items) },
        ...(menuFor() ? [] : [{ label: b().clear, icon: "ti ti-x", action: selection.clear }]),
      ],
      [
        ...(props.onShare && shareable(items)
          ? [{ label: b().shareSelection, icon: "ti ti-world-share", action: () => props.onShare?.(items) }]
          : []),
        ...cloudId.items(item && entryRef(item)),
      ],
      searching()
        ? []
        : [
            {
              disabled: !canCreate() || !movable(items),
              label: b().moveToNewFolder,
              icon: "ti ti-folder-plus",
              action: () => void moveIntoNewFolder(items),
            },
            { disabled: !movable(items), label: b().moveTo, icon: "ti ti-arrow-move-right", action: () => void moveOrCopy(items) },
            { label: b().copyTo, icon: "ti ti-copy", action: () => void moveOrCopy(items, true) },
          ],
      suggestions(items).map(({ label, icon, run }) => ({ label, icon, action: run })),
      {
        disabled: !movable(items),
        label: b().trashSelection,
        icon: "ti ti-trash",
        variant: "danger",
        action: () => void trashItems(items),
      },
    );
  };
  /*
   * The selection pill at the bottom, while choosing several: the count, what fits the selection (such as Merge for
   * several PDFs), then Download, Share and Move, and the rarer commands under More.
   */
  const isPdf = (entry: FileEntry) => !entry.directory && previewSource(entry) === "pdf";
  const pillKind = (items: readonly FileEntry[]) => (items.length && items.every(isPdf) ? "pdf" : "any");
  const suggestions = (items: readonly FileEntry[]) => {
    if (!items.length || searching() || !canCreate() || !items.every(isPdf)) return [];
    return [
      ...(items.length > 1 ? [{ label: b().pdfMerge, icon: "ti ti-stack-2", run: () => void mergePdfs(items) }] : []),
      { label: b().pdfExtract, icon: "ti ti-files", run: () => void extractPages(items) },
    ];
  };
  const chooseAll = () => selection.replace(visibleItems().map((row) => row.path));
  const pillMore = (): DropdownItem[] => {
    const items = selected();
    return [
      { label: b().selectAll, icon: "ti ti-checks", action: chooseAll },
      ...(searching()
        ? []
        : [
            {
              disabled: !canCreate() || !movable(items),
              label: b().moveToNewFolder,
              icon: "ti ti-folder-plus",
              action: () => void moveIntoNewFolder(items),
            },
            { label: b().copyTo, icon: "ti ti-copy", action: () => void moveOrCopy(items, true) },
            ...(items.length === 1
              ? [
                  {
                    disabled: items[0]!.actions?.move === false,
                    label: b().rename,
                    icon: "ti ti-pencil",
                    action: () => void rename(items[0]!),
                  },
                ]
              : []),
          ]),
      {
        items: [
          {
            disabled: !movable(items),
            label: b().trashSelection,
            icon: "ti ti-trash",
            variant: "danger" as const,
            action: () => void trashItems(items),
          },
        ],
      },
    ];
  };

  /*
   * PDF actions make a new file next to their sources. Until it exists, a row at that place shows the progress with
   * Cancel; a failure stays there with its reason and a way out. The originals never change.
   */
  type Operation = {
    id: string;
    request: PdfOperationRequest;
    verb: string;
    summary: string;
    location: string;
    /** The storage the action runs in, fixed when it starts. */
    base: string;
    afterPath: string;
    state: "running" | "failed";
    percent: number;
    error?: { code?: string; message: string; path?: string };
    controller: AbortController;
  };
  const [operations, setOperations] = createSignal<readonly Operation[]>([]);
  let operationCount = 0;
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set());
  onCleanup(() => {
    for (const operation of operations()) operation.controller.abort();
  });
  const patchOperation = (id: string, patch: Partial<Operation>) =>
    setOperations((all) => all.map((operation) => (operation.id === id ? { ...operation, ...patch } : operation)));
  const dropOperation = (id: string) => setOperations((all) => all.filter((operation) => operation.id !== id));
  const markFresh = (path: string) => {
    setFresh((all) => new Set(all).add(path));
    setTimeout(
      () =>
        setFresh((all) => {
          const next = new Set(all);
          next.delete(path);
          return next;
        }),
      10_000,
    );
  };
  /** Undo targets the storage the file was made in, also after the person moved on to another one. */
  const undoCreated = async (base: string, entry: FileEntry) => {
    try {
      const response = await apiClient.bases[":baseId"].delete.$post({ param: { baseId: base }, json: { paths: [entry.path] } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      // The route answers per entry: a refused or unfinished move to the trash is a failure, not a success.
      const failed = (await response.json()).results.find((result) => !result.ok);
      if (failed) throw new Error(failed.error ?? t().unavailable);
      toast.success(b().opUndone);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t().unavailable);
    }
    if (base === baseId()) await refresh();
  };
  const runOperation = (operation: Operation) => {
    const controller = new AbortController();
    patchOperation(operation.id, { controller, state: "running", percent: 0, error: undefined });
    void runPdfOperation(
      operation.base,
      operation.request,
      controller.signal,
      (done, total) => patchOperation(operation.id, { percent: total ? Math.round((done / total) * 100) : 0 }),
      t().unavailable,
    ).then(
      async (result) => {
        dropOperation(operation.id);
        if (operation.location === locationKey()) {
          markFresh(result.entry.path);
          await refresh();
        }
        // The new name leads; how it was made follows quietly, as "9 pages from 3 files". It also reaches a person who
        // moved on to another folder meanwhile, and its Undo still targets the folder the file was made in.
        toast.success([b().opCreated(result.entry.name), operation.summary].filter(Boolean).join(" · "), {
          celebrate: true,
          action: { label: b().opUndo, variant: "ghost", onClick: () => void undoCreated(operation.base, result.entry) },
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return dropOperation(operation.id);
        const code = error instanceof PdfOperationError ? error.code : undefined;
        patchOperation(operation.id, {
          state: "failed",
          error: {
            code,
            message: error instanceof Error ? error.message : t().unavailable,
            path: error instanceof PdfOperationError ? error.path : undefined,
          },
        });
        // A file that changed meanwhile shows its current version, so choosing again starts from what is there now.
        if (code === "pdf_changed" && operation.location === locationKey()) void refresh();
      },
    );
  };
  const startOperation = (request: PdfOperationRequest, verb: string, summary: string) => {
    const order = visibleItems().map((entry) => entry.path);
    const afterPath = [...request.paths].sort((a, z) => order.indexOf(z) - order.indexOf(a))[0] ?? request.paths[0]!;
    const operation: Operation = {
      id: String(++operationCount),
      request,
      verb,
      summary,
      location: locationKey(),
      base: baseId(),
      afterPath,
      state: "running",
      percent: 0,
      controller: new AbortController(),
    };
    selection.clear();
    setSelecting(false);
    setOperations((all) => [...all, operation]);
    runOperation(operation);
  };
  const mergePdfs = async (items: readonly FileEntry[]) => {
    const chosen = await openPdfMergeDialog({ baseId: baseId(), files: items, title: b().pdfMergeTitle(items.length) });
    if (!chosen) return;
    startOperation(chosen.request, b().opMerging, b().opMergeSummary({ pages: chosen.pages, files: chosen.request.paths.length }));
  };
  const extractPages = async (items: readonly FileEntry[]) => {
    const chosen = await openPdfExtractDialog({ baseId: baseId(), files: items, title: b().pdfExtract });
    if (!chosen) return;
    startOperation(chosen.request, b().opExtracting, b().opExtractSummary(chosen.pages));
  };
  const operationView = (operation: Operation): FileOperationView => {
    if (operation.state === "running")
      return {
        state: "running",
        text: b().opProgress({ verb: operation.verb, percent: operation.percent }),
        actions: [{ label: b().opCancel, onClick: () => operation.controller.abort() }],
      };
    const failedPath = operation.error?.path;
    const remaining = operation.request.paths.filter((path) => path !== failedPath);
    // A merge can go on without the file that failed while two files remain.
    const without =
      operation.request.operation === "merge" && failedPath && remaining.length >= 2
        ? [
            {
              label: b().opWithout,
              onClick: () => {
                // The page count of the first plan no longer holds, so the result names only the file.
                const next = { ...operation, summary: "", request: { ...operation.request, paths: remaining } };
                setOperations((all) => all.map((item) => (item.id === operation.id ? next : item)));
                runOperation(next);
              },
            },
          ]
        : // Pages chosen from an older version would not fit again; the person chooses anew from the refreshed list.
          operation.error?.code === "pdf_changed"
          ? []
          : [{ label: b().retry, onClick: () => runOperation(operation) }];
    return {
      state: "failed",
      text: operation.error?.message ?? t().unavailable,
      actions: [
        ...without,
        {
          label: b().opDiscard,
          danger: false, // only the notice goes: the files stay, and the new one was never made
          onClick: () => dropOperation(operation.id),
        },
      ],
    };
  };
  /** The list's rows with the files in the making at their place and the files made a moment ago marked. */
  /** The same files in the making and fresh marks in list and grid, so every view shows progress and recovery. */
  const withOperations = (source: readonly FileRow[]): FileRow[] => {
    const here = operations().filter((operation) => operation.location === locationKey());
    const marks = fresh();
    if (!here.length && !marks.size) return [...source];
    const out: FileRow[] = [];
    const pending = (operation: Operation): FileRow => ({
      name: operation.request.name,
      path: `\u0001operation:${operation.id}`,
      directory: false,
      size: 0,
      modified: "",
      operation: operationView(operation),
    });
    const placed = new Set<string>();
    for (const row of source) {
      out.push(marks.has(row.path) ? { ...row, fresh: b().justCreated } : row);
      for (const operation of here)
        if (operation.afterPath === row.path) {
          out.push(pending(operation));
          placed.add(operation.id);
        }
    }
    // A source no longer listed, such as after a sort, still shows its file in the making first.
    return [...here.filter((operation) => !placed.has(operation.id)).map(pending), ...out];
  };
  const listRows = createMemo<FileRow[]>(() => withOperations(visibleItems()));

  const cloudId = useCloudIdCopy();
  const entryRef = (item: FileEntry) => {
    const id = item.resourceId ?? entryRefId(baseId(), item.path);
    return id ? { type: ENTRY_TYPE, id } : null;
  };
  const contextItems = (): DropdownItem[] => {
    const own = menuFor();
    const items = own ? [own] : selected();
    return items.length ? selectionItems(items) : addItems();
  };

  const [searchText, setSearchText] = createSignal(props.directory.query ?? "");
  /** A list's address: its storage, its folder and the search fields as the address bar writes them (none for the folder). */
  const listAddress = (state: SearchState | null) => JSON.stringify([baseId(), folder(), state ? searchEntries(state) : null]);
  /** The list the field asked for with Enter, while that navigation runs; null when nothing of the field's is on its way. */
  let sent: { address: string } | null = null;
  // The field shows the search of the list on screen: each other list (a folder, a filter, Back) brings its own words,
  // also the same ones, and words not sent go. A refresh or a further page of the same list keeps them. The answer to
  // the field's own search is no newer intent than the words typed while it was on its way: they stay, and the caret.
  const shownSearch = createMemo(() => `${directoryContext(props.source ?? "")}\n${props.directory.query ?? ""}`);
  createEffect(
    on(
      shownSearch,
      () => {
        const own = sent !== null && listAddress(search()) === sent.address;
        sent = null;
        if (!own) setSearchText(props.directory.query ?? "");
      },
      { defer: true },
    ),
  );
  /** Remembers the list the field asked for until its navigation ends: committed, failed or replaced by another one. */
  const sendFromField = (asked: SearchState | null, navigation: void | Promise<void> | undefined) => {
    const request = { address: listAddress(asked) };
    sent = request;
    void Promise.resolve(navigation).finally(() => {
      if (sent === request) sent = null;
    });
  };
  // Enter searches below this folder; an emptied field keeps a search that still has filters.
  const submitSearch = () => {
    const value = searchText().trim();
    if (value === (props.directory.query ?? "") && searching()) return;
    if (search()) {
      const changed = changeSearch({ q: value });
      if (changed) sendFromField(changed.asked, changed.navigation);
    } else if (value) {
      const next: SearchState = { q: value, scope: "tree", exact: false, order: "asc" };
      sendFromField(next, props.onSearch?.(next));
    }
  };
  const kindLabel = (kind: SearchKind) =>
    ({
      folder: b().searchKindFolder,
      document: b().searchKindDocument,
      pdf: b().searchKindPdf,
      sheet: b().searchKindSheet,
      slides: b().searchKindSlides,
      image: b().searchKindImage,
      video: b().searchKindVideo,
      audio: b().searchKindAudio,
      archive: b().searchKindArchive,
    })[kind];
  const kindIcon = (kind: SearchKind) =>
    ({
      folder: "ti ti-folder",
      document: "ti ti-file-text",
      pdf: "ti ti-file-type-pdf",
      sheet: "ti ti-table",
      slides: "ti ti-presentation",
      image: "ti ti-photo",
      video: "ti ti-movie",
      audio: "ti ti-music",
      archive: "ti ti-file-zip",
    })[kind];
  const sizeLabel = (size: SearchSize) =>
    ({ small: b().searchSizeSmall, medium: b().searchSizeMedium, large: b().searchSizeLarge, huge: b().searchSizeHuge })[size];
  const modifiedLabel = (modified: SearchModified) =>
    ({
      day: b().searchModifiedDay,
      week: b().searchModifiedWeek,
      month: b().searchModifiedMonth,
      year: b().searchModifiedYear,
    })[modified];
  const searchCount = () =>
    typeof props.directory.total !== "number"
      ? b().searchResults(props.directory.items.length)
      : props.directory.truncated
        ? b().searchTruncated(props.directory.total)
        : b().searchTotal(props.directory.total);
  // While choosing several entries the list keeps its width and its columns: the pill says what to do with them.
  const detailOpen = () => selectedPaths().length > 0 && !selecting();
  const addItems = (): DropdownItem[] =>
    !canCreate()
      ? []
      : [
          { label: b().upload, icon: "ti ti-upload", action: () => filePicker?.click() },
          { label: b().uploadFolder, icon: "ti ti-folder-up", action: () => folderPicker?.click() },
          {
            sectionLabel: props.editor && props.onEdit ? b().createGroup : undefined,
            items: [
              { label: b().newFolder, icon: "ti ti-folder-plus", action: () => void createFolder() },
              { label: b().newFile, icon: "ti ti-file-plus", action: () => void createFile() },
              { label: assets().markdown, icon: "ti ti-markdown", action: () => void createMarkdown() },
              { label: assets().template, icon: "ti ti-file-description", action: () => setChoosingTemplate(true) },
            ],
          },
          ...(props.editor && props.onEdit
            ? [
                {
                  sectionLabel: b().documentsGroup,
                  items: [
                    { label: b().newDocument, icon: "ti ti-file-text", action: () => void createDocument("text", b().newDocument) },
                    {
                      label: b().newSpreadsheet,
                      icon: "ti ti-table",
                      action: () => void createDocument("spreadsheet", b().newSpreadsheet),
                    },
                    {
                      label: b().newPresentation,
                      icon: "ti ti-presentation",
                      action: () => void createDocument("presentation", b().newPresentation),
                    },
                  ],
                },
              ]
            : []),
        ];
  const goUp = () => {
    setOpening("up");
    selection.clear();
    props.onOpenDirectory?.(parentPath(folder()));
  };
  const parentName = () => folderLabel(parentPath(folder()));
  const up = () => {
    if (folder())
      return {
        label: b().parentRow,
        name: parentName(),
        ariaLabel: b().parentFolderUp(parentName()),
        icon: "ti ti-folder-up",
        action: goUp,
      };
    return null;
  };
  /** The folders above the open one, the storage first. */
  const levels = createMemo<FolderLevel[]>(() => {
    const parts = folder() ? folder().split("/") : [];
    return parts.map((_, index) => {
      const path = parts.slice(0, index).join("/");
      const open = path === parentPath(folder()) ? goUp : () => openFolder(path);
      return {
        name: folderLabel(path),
        href: filesUrl(baseId(), path, null, null, null, activeBrowse()),
        open,
        drop: () => dropProps(path, open),
      };
    });
  });
  // Alt+↑ follows the folder path even while a listing is loading.
  createEffect(() => {
    const target = up();
    if (!target) return;
    onCleanup(
      registerContextAwareCommand({
        id: "filesv2.parent-folder",
        title: target.label,
        description: target.ariaLabel,
        icon: target.icon,
        shortcut: "alt+arrowup",
        action: target.action,
      }),
    );
  });
  // Backspace does the same while the listing has the focus, never while someone types.
  const upOnBackspace = (event: KeyboardEvent) => {
    if (event.key !== "Backspace" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    const target = up();
    if (
      !target ||
      !(event.target instanceof Element) ||
      !event.target.closest(".filesv2-browser__collection, .filesv2-folder-path__target")
    )
      return;
    if (event.target.closest("input,textarea,select,[contenteditable]")) return;
    event.preventDefault();
    target.action();
  };
  let surface!: HTMLDivElement;
  onMount(() => {
    surface.addEventListener("keydown", upOnBackspace);
    onCleanup(() => surface.removeEventListener("keydown", upOnBackspace));
  });
  const gridCheck = (row: FileEntry) => (
    <Show when={selecting()}>
      <span class="filesv2-grid-check">
        <Checkbox
          value={selection.selected().has(row.path)}
          label={<span class="sr-only">{b().selectEntry(row.name)}</span>}
          onValueChange={() => selection.toggle(row.path)}
        />
      </span>
    </Show>
  );
  // Tiles select on click through the grid itself; while selecting, that click toggles instead of replacing.
  // Ranges, toggles and select-all exist only with checkboxes; otherwise clicks and keys move the single highlight.
  const interactiveSelection = {
    ...selection,
    select: (id: string, modifiers?: Parameters<typeof selection.select>[1]) => {
      // As in the list: Shift or Ctrl/⌘ on a tile starts choosing several and keeps what is already chosen.
      if (!selecting() && (modifiers?.shiftKey || modifiers?.ctrlKey || modifiers?.metaKey)) setSelecting(true);
      return selecting() ? (modifiers?.shiftKey ? selection.select(id, modifiers) : selection.toggle(id)) : selection.select(id);
    },
    keyDown: (event: KeyboardEvent, id: string, columns?: number) => {
      // Space shows the highlighted file large, as Quick Look does; Space in the Lightbox closes it again.
      if (event.key === " " && !selecting() && !event.ctrlKey && !event.metaKey) {
        const entry = visibleItems().find((row) => row.path === id);
        if (!entry || entry.directory) return false;
        event.preventDefault();
        void preview(entry);
        return true;
      }
      if (selecting()) return selection.keyDown(event, id, columns);
      const multi = event.key === " " || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a");
      if (multi) return false;
      if (!event.shiftKey) return selection.keyDown(event, id, columns);
      // Shift would extend a range from the anchor; without checkboxes it moves the highlight like the plain key.
      const plain = new KeyboardEvent(event.type, { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey });
      const handled = selection.keyDown(plain, id, columns);
      if (handled) event.preventDefault();
      return handled;
    },
  };
  const sortLabel = (key: SortKey) => (key === "modified" ? b().sortModified : key === "size" ? b().sortSize : b().sortName);
  const filterLabel = (key: TypeFilter) => (key === "directories" ? b().filterFolders : key === "files" ? b().filterFiles : b().filterAll);
  const listMessages = () => ({
    name: t().name,
    size: t().size,
    modified: t().modified,
    modifiedBy: b().modifiedBy,
    shared: b().shared,
    today: b().today,
    yesterday: b().yesterday,
    actions: b().actionsFor,
    select: b().selectEntry,
    selectSeveral: selecting() ? b().endSelect : b().select,
  });
  /** A running search keeps the rows' geometry; a failed one says why and offers a way on. */
  const searchStatus = () => (
    <Show
      when={!props.pendingSearch && props.directory.failure}
      fallback={
        <div class="filesv2-search-loading" role="status">
          <span class="sr-only">{b().searching}</span>
          <For each={Array.from({ length: SEARCH_SKELETON_ROWS })}>
            {() => (
              <div class="filesv2-search-loading__row">
                <Skeleton class="filesv2-search-loading__icon" />
                <Skeleton class="filesv2-search-loading__text" />
              </div>
            )}
          </For>
        </div>
      }
    >
      {(code) => (
        <Show
          when={code() === "search_limited"}
          fallback={
            <Placeholder
              class="flex-1"
              variant="panel"
              state="error"
              description={code() === "search_busy" ? b().searchBusy : b().searchFailed}
              inlineAction={props.onRetry ? { label: s().again, onClick: props.onRetry } : undefined}
              illustration={<Illustration name="error" />}
            />
          }
        >
          <Placeholder
            class="flex-1"
            variant="panel"
            description={
              !props.directory.base.indexEnabled
                ? b().searchLimitedScan
                : search()?.exact
                  ? b().searchLimitedExact
                  : b().searchLimitedIndexed
            }
            inlineAction={
              props.directory.base.indexEnabled && !search()?.exact
                ? { label: b().searchExactNames, onClick: () => changeSearch({ exact: true }) }
                : undefined
            }
            illustration={<Illustration name="search" />}
          />
        </Show>
      )}
    </Show>
  );
  /** The list header marks the search's own order; relevance has no column. */
  const listSort = () => {
    const current = search();
    if (!current) return { key: view().sort, direction: view().direction };
    const sort = effectiveSort(current);
    return sort === "relevance" ? undefined : { key: sort, direction: current.order };
  };
  const closeInspector = () => {
    const focused = selection.focused();
    selection.clear();
    if (focused) selection.focus(focused);
  };

  /** The list without what is open beside it: the way back on the phone. */
  const listHref = () => filesUrl(baseId(), folder(), props.after, null, search(), activeBrowse());
  const inspector = () =>
    createInspector({
      onNavigate: props.onNavigate,
      get base() {
        return props.directory.base;
      },
      get paths() {
        return selectedPaths().length > 1 ? selected().map((row) => row.path) : selectedPaths();
      },
      get selected() {
        return selected();
      },
      get initial() {
        return props.detail;
      },
      get busy() {
        return busy();
      },
      onClose: closeInspector,
      onOpen: open,
      onPreview: preview,
      editable,
      get canCreate() {
        return parentPath(selectedPaths()[0] ?? "") === props.directory.path ? canCreate() : undefined;
      },
      get canEdit() {
        return selected().length === 1 ? selected()[0]?.actions?.write : undefined;
      },
      onDownload: startDownload,
      onRename: (item) => void rename(item),
      onDuplicate: duplicate,
      get onMoveToNewFolder() {
        return searching() ? undefined : (item: FileEntry) => void moveIntoNewFolder([item]);
      },
      pdfActions: (item) => suggestions([item]).map(({ label, icon, run }) => ({ label, icon, action: run })),
      onMove: (item) => void moveOrCopy([item]),
      onCopy: (item) => void moveOrCopy([item], true),
      onTrash: (item) => void trashItems([item]),
      get onShare() {
        return props.onShare ? (item: FileEntry) => props.onShare?.([item]) : undefined;
      },
      onChanged: refresh,
      get onMarksChanged() {
        return props.onMarksChanged;
      },
      get unmarked() {
        return props.unmarked;
      },
      get history() {
        return props.history;
      },
    });

  const [searchTags, setSearchTags] = createSignal(false);
  // The search field opens from the head, or with the page of a search, and stays until the head closes it.
  const [finding, setFinding] = createSignal(untrack(searching));
  const searchOpen = () => finding() || searching();
  const endSearch = () => {
    setSearchText("");
    if (searching()) sendFromField(null, props.onSearch?.(null));
  };
  const toggleSearch = () => {
    if (searchOpen()) {
      setFinding(false);
      endSearch();
      return;
    }
    setFinding(true);
    queueMicrotask(() => surface.querySelector<HTMLInputElement>(".filesv2-search input")?.focus());
  };
  /** The order of the list on screen: a search has its own, with the best matches first. */
  const orderEntries = (): MenuEntry[] => {
    const current = search();
    const key = current ? effectiveSort(current) : view().sort;
    const direction = current ? current.order : view().direction;
    return [
      {
        title: b().sort,
        choice: key,
        onChoose: (value) => {
          const sort = (["relevance", ...SORT_KEYS] as const).find((candidate) => candidate === value);
          if (current) changeSearch({ sort });
          else if (sort && sort !== "relevance") updateView({ sort });
        },
        items: [
          ...(current?.q ? [{ label: b().sortRelevance, value: "relevance" }] : []),
          ...SORT_KEYS.map((candidate) => ({ label: sortLabel(candidate), value: candidate })),
        ],
      },
      ...(key === "relevance"
        ? []
        : [
            {
              title: b().sortDirection,
              choice: direction,
              onChoose: (value: string) => {
                const next = value === "desc" ? "desc" : "asc";
                if (current) changeSearch({ order: next });
                else updateView({ direction: next });
              },
              items: [
                { label: b().sortAscending, value: "asc" },
                { label: b().sortDescending, value: "desc" },
              ],
            },
          ]),
    ];
  };
  const headMenu = (): MenuEntry[] => {
    const current = search();
    return [
      ...orderEntries(),
      ...(current
        ? [
            {
              title: b().match,
              choice: current.exact ? "exact" : "similar",
              onChoose: (value: string) => void changeSearch({ exact: value === "exact" }),
              items: [
                { label: b().matchSimilar, value: "similar" },
                { label: b().matchExact, value: "exact" },
              ],
            },
          ]
        : [
            { label: b().groupFolders, checked: view().groupFolders, onClick: () => updateView({ groupFolders: !view().groupFolders }) },
            {
              title: b().filter,
              choice: typeFilter(),
              onChoose: (value: string) => updateView({ type: TYPE_FILTERS.find((key) => key === value) ?? "all" }),
              items: TYPE_FILTERS.map((key) => ({ label: filterLabel(key), value: key })),
            },
          ]),
      ...(view().view === "grid"
        ? [
            {
              title: b().viewSize,
              choice: view().size,
              onChoose: (value: string) => updateView({ size: TILE_SIZES.find((size) => size === value) ?? "md" }),
              items: [
                { label: b().small, value: "sm" },
                { label: b().medium, value: "md" },
                { label: b().large, value: "lg" },
              ],
            },
          ]
        : []),
      { label: b().tagSearch, icon: "tag", onClick: () => setSearchTags(true) },
      {
        label: selecting() ? b().endSelect : b().select,
        icon: "square-check",
        disabled: !visibleItems().length,
        onClick: () => toggleSelecting(!selecting()),
      },
    ];
  };
  const parentLevel = createMemo(() => {
    const target = searching() ? null : up();
    return target && { label: target.ariaLabel, open: target.action, drop: upDrop, onKeyDown: upOnBackspace };
  });
  const head: FolderHeadProps = {
    get title() {
      return folderLabel(folder());
    },
    get levels() {
      return levels();
    },
    get up() {
      const target = parentLevel();
      return target && { ...target, opening: opening() === "up" };
    },
    get count() {
      if (selecting()) {
        const files = selected().filter((entry) => !entry.directory);
        return files.length
          ? b().selectedSize({
              size: formatFileViewSize(
                files.reduce((sum, entry) => sum + entry.size, 0),
                locale(),
              ),
              folders: files.length < selected().length,
            })
          : null;
      }
      // An empty folder says so in its middle.
      return searching() || !props.directory.items.length
        ? null
        : b().pageItems({ n: props.directory.items.length, more: !!props.directory.next });
    },
    get search() {
      return { label: searchOpen() ? b().closeSearch : b().search, open: searchOpen(), onToggle: toggleSearch };
    },
    get view() {
      if (searching()) return null;
      const grid = view().view === "grid";
      return {
        label: grid ? b().showList : b().showGrid,
        icon: grid ? "list" : "layout-grid",
        onSwitch: () => updateView({ view: grid ? "list" : "grid" }),
      };
    },
    get menu() {
      return headMenu();
    },
    get order() {
      const current = search();
      const key = current ? effectiveSort(current) : view().sort;
      return { label: key === "relevance" ? b().sortRelevance : sortLabel(key), items: orderEntries() };
    },
    get add() {
      return { label: b().add, items: menuEntries(addItems()), disabled: busy() || searching() || !canCreate() };
    },
    get select() {
      return {
        label: selecting() ? b().endSelect : b().select,
        other: selecting() ? b().select : b().endSelect,
        disabled: !visibleItems().length || !listShown(),
        onToggle: () => toggleSelecting(!selecting()),
      };
    },
  };
  // Files dropped anywhere on the column, also on its head, go into the folder.
  const [column, setColumn] = createSignal<Element>();
  onMount(() => setColumn(surface.closest(".filesv2-column") ?? undefined));
  const failed = () => !!props.error && !loadingMore() && !moreError();
  return (
    <>
      <FilesColumns
        label={t().files}
        head={head}
        detail={
          detailOpen()
            ? {
                label: b().details,
                back: { label: folderLabel(folder()), href: listHref(), onNavigate: closeInspector },
                create: inspector,
              }
            : null
        }
      >
        <AppWorkspace.Main scroll={false} class="filesv2-browser" aria-busy={props.pending}>
          <div ref={surface} class="filesv2-browser__surface">
            <FileDropTarget
              for={column()}
              label={b().dropInto({ name: folderLabel(folder()) })}
              disabled={searching() || !canCreate()}
              onDrop={(files, { dataTransfer }) => dropFiles(files, dataTransfer, folder())}
            />
            <input
              ref={filePicker}
              type="file"
              multiple
              class="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                startUpload(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <input
              ref={folderPicker}
              type="file"
              multiple
              class="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              {...{ webkitdirectory: "" }}
              onChange={(event) => {
                startUpload(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <Show when={selecting()}>
              <span class="filesv2-selection-status sr-only" role="status">
                {b().selectedActions(selectedPaths().length)}
              </span>
            </Show>
            <Show when={searchOpen() || (typeFilter() !== "all" && !searching()) || props.notice || props.issues?.length || failed()}>
              <div class="filesv2-under-head">
                <Show when={searchOpen()}>
                  <TextInput
                    type="search"
                    icon="ti ti-search"
                    placeholder={b().search}
                    aria-label={b().searchIn(folderLabel(folder()))}
                    value={searchText()}
                    onValueChange={setSearchText}
                    onSubmit={submitSearch}
                    clearable
                    clearLabel={b().clearSearch}
                    onClear={endSearch}
                    class="filesv2-search"
                  />
                </Show>
                <Show when={search()}>
                  {(current) => (
                    <div class="filesv2-toolbar">
                      <div class="filesv2-search-filters" role="group" aria-label={b().searchFilters}>
                        <FilterChip
                          label={b().filterType}
                          icon="ti ti-file-search"
                          showValue
                          value={current().kind ? [current().kind!] : []}
                          onValueChange={(values) =>
                            changeSearch({ kind: (Object.keys(SEARCH_KINDS) as SearchKind[]).find((kind) => values.includes(kind)) })
                          }
                          options={[
                            {
                              options: (Object.keys(SEARCH_KINDS) as SearchKind[]).map((kind) => ({
                                value: kind,
                                label: kindLabel(kind),
                                icon: kindIcon(kind),
                              })),
                            },
                          ]}
                        />
                        <FilterChip
                          label={b().filterSize}
                          icon="ti ti-ruler-2"
                          showValue
                          value={current().size ? [current().size!] : []}
                          onValueChange={(values) =>
                            changeSearch({ size: (Object.keys(SEARCH_SIZES) as SearchSize[]).find((size) => values.includes(size)) })
                          }
                          options={[
                            {
                              options: (Object.keys(SEARCH_SIZES) as SearchSize[]).map((size) => ({ value: size, label: sizeLabel(size) })),
                            },
                          ]}
                        />
                        <FilterChip
                          label={b().filterModified}
                          icon="ti ti-calendar"
                          showValue
                          value={current().modified ? [current().modified!] : []}
                          onValueChange={(values) =>
                            changeSearch({
                              modified: (Object.keys(SEARCH_MODIFIED) as SearchModified[]).find((modified) => values.includes(modified)),
                            })
                          }
                          options={[
                            {
                              options: (Object.keys(SEARCH_MODIFIED) as SearchModified[]).map((modified) => ({
                                value: modified,
                                label: modifiedLabel(modified),
                              })),
                            },
                          ]}
                        />
                        <Show when={searchFiltered(current())}>
                          <Button
                            size="xs"
                            variant="text"
                            onClick={() => changeSearch({ kind: undefined, size: undefined, modified: undefined })}
                          >
                            {b().resetFilters}
                          </Button>
                        </Show>
                      </div>
                      <span class="flex-1" />
                      {/* Both states reserve their space, so the row cannot wrap when a search starts. */}
                      <span class="filesv2-search-count" role="status">
                        <span classList={{ invisible: props.pendingSearch }}>{!props.directory.failure && searchCount()}</span>
                        <span classList={{ invisible: !props.pendingSearch }}>{b().searching}</span>
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={typeFilter() !== "all" && !searching()}>
                  <div class="filesv2-filter">
                    <Button size="xs" variant="secondary" title={b().resetFilters} onClick={() => updateView({ type: "all" })}>
                      {b().onlyType(filterLabel(typeFilter()))}
                      <i class="ti ti-x" aria-hidden="true" />
                    </Button>
                  </div>
                </Show>
                <Show when={props.notice}>
                  <InlineGuidance tone="info">{props.notice}</InlineGuidance>
                </Show>
                <For each={props.issues}>
                  {(issue) => (
                    <InlineGuidance tone="info">
                      <strong>{t()[issue.area]}: </strong>
                      {issueMessage(issue.code, t)}
                    </InlineGuidance>
                  )}
                </For>
                <Show when={failed()}>
                  <InlineGuidance tone="danger" role="alert">
                    {props.error}{" "}
                    <Button size="xs" variant="text" onClick={props.onRetry}>
                      {b().retry}
                    </Button>
                  </InlineGuidance>
                </Show>
              </div>
            </Show>
            <Show when={props.directory.readme}>
              {(readme) => (
                <section aria-label={b().folderReadme}>
                  <FolderReadme baseId={baseId()} entry={readme()} onExpand={() => preview(readme())} />
                </section>
              )}
            </Show>
            <Show when={listShown()} fallback={searchStatus()}>
              <Show
                when={props.directory.items.length || !searching()}
                fallback={
                  <Show when={search()} fallback={folderState()}>
                    {(current) => (
                      <Show
                        when={current().q && !searchFiltered(current()) ? props.onSearchHistory : undefined}
                        fallback={
                          <Placeholder
                            class="flex-1"
                            variant="panel"
                            state="no-results"
                            description={searchFiltered(current()) ? s().noneFiltered : b().noResults(current().q)}
                            illustration={<Illustration name={searchFiltered(current()) ? "filter" : "search"} />}
                            inlineAction={
                              searchFiltered(current())
                                ? {
                                    label: s().resetFilters,
                                    onClick: () => changeSearch({ kind: undefined, size: undefined, modified: undefined }),
                                  }
                                : undefined
                            }
                          />
                        }
                      >
                        {(searchHistory) => (
                          <Placeholder
                            class="flex-1"
                            variant="panel"
                            state="no-results"
                            description={h().emptySearch(current().q)}
                            inlineAction={{ label: h().searchInHistory, onClick: () => searchHistory()(current().q) }}
                            illustration={<Illustration name="search" />}
                          />
                        )}
                      </Show>
                    )}
                  </Show>
                }
              >
                <ContextMenu
                  class="filesv2-browser__collection"
                  tabIndex={-1}
                  items={contextItems()}
                  label={t().actions}
                  disabled={busy()}
                  onClose={() => setMenuFor(null)}
                >
                  <ScrollArea
                    class="filesv2-browser__scroll h-full"
                    scrollPreserveKey={listKey()}
                    ref={(element) => keepListPlace(element, listKey())}
                    onScroll={(event) => {
                      // a hidden list reads as scrolled to the top: its place is the one it had while shown
                      const list = event.currentTarget;
                      if (list.clientHeight && props.listPlace) Object.assign(props.listPlace, { key: listKey(), top: list.scrollTop });
                    }}
                  >
                    <Show
                      when={view().view === "grid"}
                      fallback={
                        <>
                          {/* An empty folder has no columns to name: its one sentence stands alone in the free place. */}
                          <Show when={listRows().length} fallback={folderState()}>
                            <FileList
                              baseId={baseId()}
                              rows={listRows()}
                              selection={interactiveSelection}
                              label={t().files}
                              pathBase={searching() ? folder() : null}
                              hereLabel={folderLabel(folder())}
                              dates={props.history?.env}
                              opening={opening()}
                              selecting={selecting()}
                              rowProps={(row) => ({ ...dragProps(row), ...folderDrop(row), ...hoverProps(row) })}
                              messages={listMessages()}
                              sort={listSort()}
                              onSort={(key) => {
                                const current = search();
                                if (!current) {
                                  updateView(
                                    view().sort === key
                                      ? { direction: view().direction === "asc" ? "desc" : "asc" }
                                      : { sort: key, direction: "asc" },
                                  );
                                  return;
                                }
                                const sorted = effectiveSort(current) === key;
                                changeSearch({ sort: key, order: sorted && current.order === "asc" ? "desc" : "asc" });
                              }}
                              onOpen={open}
                              onMenu={openRowMenu}
                              onPick={(row) => {
                                if (!selecting()) toggleSelecting(true);
                                selection.toggle(row.path);
                              }}
                              onSelecting={visibleItems().length ? () => toggleSelecting(!selecting()) : undefined}
                              onContextMenu={focusContext}
                              onRowClick={rowClick}
                            />
                          </Show>
                        </>
                      }
                    >
                      <div class="filesv2-grid-wrap">
                        <FileGrid
                          rows={listRows()}
                          getRowId={(row) => row.path}
                          selection={interactiveSelection}
                          label={t().files}
                          size={view().size}
                          onOpen={(row) => {
                            if (!row.operation) open(row);
                          }}
                          itemProps={(row): RowAttributes =>
                            row.operation
                              ? { "data-operation": row.operation.state }
                              : { ...dragProps(row), ...folderDrop(row), ...hoverProps(row) }
                          }
                          onContextMenu={(row) => !row.operation && focusContext(row)}
                          onRowClick={(row) => {
                            if (!row.operation && !selecting() && row.directory) open(row);
                          }}
                          renderPreview={(row) => {
                            // A file in the making shows its progress or failure in the tile's place.
                            if (row.operation)
                              return (
                                <span
                                  class="filesv2-thumbnail filesv2-thumbnail--large filesv2-thumbnail--virtual"
                                  data-state={row.operation.state}
                                >
                                  <i
                                    class={row.operation.state === "failed" ? "ti ti-alert-triangle" : "ti ti-loader-2 animate-spin"}
                                    aria-hidden="true"
                                  />
                                </span>
                              );
                            return (
                              <>
                                {gridCheck(row)}
                                {opening() === row.path ? (
                                  <i class="ti ti-loader-2 animate-spin text-3xl text-dimmed" aria-hidden="true" />
                                ) : (
                                  <FileThumbnail baseId={baseId()} locationKey={props.directory.base.locationKey} entry={row} large />
                                )}
                              </>
                            );
                          }}
                          renderLabel={(row) => <span title={row.name}>{row.name}</span>}
                          actionVisibility="progressive"
                          renderActions={(row) =>
                            !row.operation &&
                            !selecting() && (
                              <button
                                type="button"
                                class="filesv2-row-menu"
                                aria-label={b().actionsFor(row.name)}
                                aria-haspopup="menu"
                                onClick={(event) => openRowMenu(row, event.currentTarget)}
                              >
                                <i class="ti ti-dots" aria-hidden="true" />
                              </button>
                            )
                          }
                          renderMeta={(row) => {
                            if (row.operation)
                              return (
                                <span class="filesv2-grid-operation" data-state={row.operation.state}>
                                  <span
                                    class="filesv2-grid-operation__text"
                                    role={row.operation.state === "failed" ? "alert" : "status"}
                                    title={row.operation.text}
                                  >
                                    {row.operation.text}
                                  </span>
                                  <span class="filesv2-grid-operation__actions">
                                    <For each={row.operation.actions}>
                                      {(action) => (
                                        <Button size="xs" variant="link" onClick={action.onClick}>
                                          {action.label}
                                        </Button>
                                      )}
                                    </For>
                                  </span>
                                </span>
                              );
                            if (row.fresh)
                              return (
                                <span class="filesv2-list__fresh">
                                  <i class="ti ti-circle-check" aria-hidden="true" />
                                  {row.fresh}
                                </span>
                              );
                            return row.directory ? b().folder : formatFileViewSize(row.size, locale());
                          }}
                        />
                        <Show when={!listRows().length}>{folderState()}</Show>
                      </div>
                    </Show>
                    <Show when={props.directory.next}>
                      <div class="filesv2-browser__pagination">
                        <Button size="sm" variant="link" loading={loadingMore()} onClick={() => void loadMore()}>
                          {moreError() ? b().retry : b().loadMore}
                          <i class={moreError() ? "ti ti-refresh" : "ti ti-chevron-down"} aria-hidden="true" />
                        </Button>
                        <Show when={moreError()}>
                          <InlineGuidance role="alert">{b().loadMoreFailed}</InlineGuidance>
                        </Show>
                      </div>
                    </Show>
                    {/*
                     * The selection's actions float at the bottom of the column; the list scrolls beneath and ends above.
                     * The pill keeps its place while nothing is selected, only hidden, so showing or hiding it never moves a
                     * row, also at the end of a long list.
                     */}
                    <Toolbar
                      label={b().selectionActions}
                      variant="floating"
                      moreItems={selecting() && selected().length ? pillMore() : undefined}
                      class={selecting() ? "filesv2-selection-pill" : "filesv2-selection-pill filesv2-selection-pill--idle"}
                    >
                      <Show when={selecting()}>
                        <Toolbar.Action label={b().endSelect} icon="ti ti-x" onClick={() => toggleSelecting(false)} />
                        <Toolbar.Label>
                          {selected().length ? b().pillCount({ n: selected().length, kind: pillKind(selected()) }) : b().selectedActions(0)}
                        </Toolbar.Label>
                        <Toolbar.Separator />
                      </Show>
                      <Show when={selecting() && !selected().length}>
                        <Toolbar.Action label={b().selectAll} icon="ti ti-checks" text onClick={chooseAll} />
                      </Show>
                      <Show when={selecting() && selected().length > 0}>
                        <For each={suggestions(selected())}>
                          {(suggestion, index) => (
                            <Toolbar.Action
                              label={suggestion.label}
                              icon={suggestion.icon}
                              text
                              priority={2 + index()}
                              disabled={busy()}
                              onClick={suggestion.run}
                            />
                          )}
                        </For>
                        <Toolbar.Separator />
                        <Toolbar.Action
                          label={selected().length === 1 && !selected()[0]!.directory ? t().download : b().downloadZip}
                          icon="ti ti-download"
                          priority={5}
                          disabled={busy()}
                          onClick={() => startDownload(selected())}
                        />
                        <Show when={props.onShare && shareable(selected())}>
                          <Toolbar.Action
                            label={b().shareSelection}
                            icon="ti ti-world-share"
                            priority={6}
                            onClick={() => props.onShare?.(selected())}
                          />
                        </Show>
                        <Show when={!searching()}>
                          <Toolbar.Action
                            label={b().moveTo}
                            icon="ti ti-arrow-move-right"
                            priority={7}
                            disabled={busy() || !movable(selected())}
                            onClick={() => void moveOrCopy(selected())}
                          />
                        </Show>
                      </Show>
                    </Toolbar>
                  </ScrollArea>
                </ContextMenu>
              </Show>
            </Show>
            <Show when={props.after}>
              <div class="filesv2-browser__pagination">
                <ButtonLink
                  href={filesUrl(baseId(), folder(), null, null, search(), activeBrowse())}
                  navigation="enhanced"
                  onNavigate={props.onNavigate}
                  size="sm"
                  variant="text"
                >
                  {t().first}
                </ButtonLink>
              </div>
            </Show>
          </div>
        </AppWorkspace.Main>
      </FilesColumns>
      <Show when={choosingTemplate()}>
        <div class="k2-ui">
          <TemplatePicker close={createFromTemplate} />
        </div>
      </Show>
      <Show when={searchTags()}>
        <div class="k2-ui">
          <TagSearch baseId={baseId()} initial="" onNavigate={props.onNavigate} onClose={() => setSearchTags(false)} />
        </div>
      </Show>
      <Show when={viewing()}>
        {(folder) => (
          <FolderPreview
            base={folder().base}
            dates={props.history?.env}
            files={folder().files}
            start={folder().start}
            index={viewingIndex()}
            onIndexChange={showInLightbox}
            onClose={() => setViewing(null)}
            actions={(entry) => ({
              onDownload: (file) => startDownload([file]),
              onOpen: editable(entry) ? (file) => open(file) : undefined,
              readOnly: (file) => file.actions?.write === false,
              onShare: props.onShare && shareable([entry]) ? (file) => props.onShare!([file]) : undefined,
            })}
          />
        )}
      </Show>
    </>
  );
}
