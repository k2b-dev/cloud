import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { publishPageContext } from "@k2b/cloud/browser/panel";
import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  Button,
  DescriptionList,
  DetailPanel,
  DetailProperties,
  type DropdownItem,
  FileGrid,
  FileTypeIcon,
  Format,
  fileKindLabel,
  formatFileViewSize,
  IconButton,
  Placeholder,
  Section,
  StatusBadge,
  Tooltip,
  toast,
  useLocale,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { apiClient } from "../api/client";
import type { BaseSummary, EntryResult, FileEntry, SharePage, ShareView } from "../contracts";
import { ENTRY_TYPE, entryRefId, FOLDER_TYPE } from "../resource-ref";
import { isCurrentChange } from "./activity-versions";
import type { InspectorHistory } from "./Browser";
import { baseLabel } from "./base-label";
import { useBrowserMessages } from "./browser-messages";
import FilePreview from "./FilePreview";
import { FileTags } from "./FileTags";
import FileThumbnail from "./FileThumbnail";
import { apiFailure, contentLease, inlinePdfHref, previewKind } from "./file-preview";
import { formatWhen } from "./history-actions";
import { loadItemHistory, loadItemShares, loadShareAccess, revokeShare } from "./history-api";
import { useHistoryMessages } from "./history-messages";
import { itemHistoryRequest, itemHistorySource, sharePeriod } from "./history-requests";
import ItemHistory from "./ItemHistory";
import { useFilesMessages } from "./messages";
import { previewRevision, previewSource } from "./preview-client";
import ShareHistory, { createShareAccess, type ShareAccessRequest } from "./ShareHistory";

/** One entry in the shared details outline: header, preview, properties, contents, history and technical details; a summary for several. */
export default function FileInspector(props: {
  base: BaseSummary;
  selected: readonly FileEntry[];
  paths: readonly string[];
  initial?: EntryResult | null;
  busy?: boolean;
  onClose: () => void;
  onMarksChanged?: () => void;
  onNavigate: (event: LinkNavigateEvent) => Promise<void>;
  onOpen: (entry: FileEntry) => void;
  /** Opens the large preview; `onNotPdf` reports a `.pdf` whose bytes are no PDF. */
  onPreview: (entry: FileEntry, onNotPdf?: () => void) => void;
  /** Files Collabora can open; the primary action then edits instead of previewing. */
  editable?: (entry: FileEntry) => boolean;
  canEdit?: boolean;
  canCreate?: boolean;
  onDownload: (entries: readonly FileEntry[]) => void;
  onRename: (entry: FileEntry) => void;
  onDuplicate: (entry: FileEntry) => void;
  onMove: (entry: FileEntry) => void;
  onCopy: (entry: FileEntry) => void;
  onTrash: (entry: FileEntry) => void;
  onShare?: (entry: FileEntry) => void;
  onShareInbox?: (entry: FileEntry) => void;
  onChanged: (selectPath?: string | null) => void | Promise<void>;
  history?: InspectorHistory;
}) {
  const t = useBrowserMessages();
  // Query loads and favorite continuations read the selection outside a Solid owner.
  const paths = createMemo(() => props.paths);
  const f = useFilesMessages();
  const h = useHistoryMessages();
  const identity = (path: string) => JSON.stringify([props.base.id, props.base.locationKey, path]);
  const [favoriteOverride, setFavoriteOverride] = createSignal<{ key: string; favorite: boolean } | null>(null);
  const [favoritePending, setFavoritePending] = createSignal<string | null>(null);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const favorite = (item: FileEntry) =>
    favoriteOverride()?.key === source() ? favoriteOverride()!.favorite : (details.data()?.result.favorite ?? false);
  const toggleFavorite = async (entry: FileEntry, value: boolean) => {
    const baseId = props.base.id;
    const key = identity(entry.path);
    if (favoritePending()) return;
    setFavoritePending(key);
    try {
      const response = await apiClient.bases[":baseId"].favorite.$post({ param: { baseId }, json: { path: entry.path, favorite: value } });
      if (!response.ok) await apiFailure(response, f().unavailable);
      const result = await response.json();
      props.onMarksChanged?.();
      if (!alive || identity(entry.path) !== key || paths()[0] !== entry.path) return;
      setFavoriteOverride({ key: source(), favorite: result.favorite ?? value });
      toast.success(value ? t().favoriteAdded : t().favoriteRemoved);
    } catch (error) {
      if (alive && identity(entry.path) === key) toast.error(error instanceof Error ? error.message : f().unavailable);
    } finally {
      if (alive) setFavoritePending(null);
    }
  };
  const locale = useLocale();
  let focusAfterRestore: { key: string; revision: string | undefined } | undefined;
  const source = () =>
    JSON.stringify([
      props.base.id,
      props.base.locationKey,
      paths().length === 1 ? paths()[0] : null,
      props.selected.find((entry) => entry.path === paths()[0])?.modified,
    ]);
  const initial =
    props.initial && props.initial.base.id === props.base.id && paths().length === 1 && props.initial.entry.path === paths()[0]
      ? { source: source(), data: { key: source(), result: props.initial } }
      : undefined;
  const details = query.create({
    source,
    initial,
    enabled: () => paths().length === 1,
    load: async (key, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].entry.$get(
        { param: { baseId: props.base.id }, query: { path: paths()[0]! } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) return apiFailure(response, t().detailsFailed);
      return { key, result: await response.json() };
    },
  });
  const entry = () => (details.data()?.key === source() && !details.error() ? details.data()?.result.entry : null);
  const revision = (file: FileEntry) => JSON.stringify([props.base.id, props.base.locationKey, file.path, file.modified]);
  // The preview reads a `.pdf` anyway; once its bytes show it is no PDF, the viewer tab would only open an error page.
  const [notPdf, setNotPdf] = createSignal<string | null>(null);
  const cloudId = useCloudIdCopy();
  const entryRef = (item: FileEntry) => {
    const id = item.resourceId ?? details.data()?.result.resourceId ?? entryRefId(props.base.id, item.path);
    return id ? { type: ENTRY_TYPE, id } : null;
  };
  createEffect(() => {
    const item = entry();
    if (!item) return;
    const ref = entryRef(item);
    if (ref) onCleanup(publishPageContext({ scope: { ...ref, type: item.directory ? FOLDER_TYPE : ENTRY_TYPE } }));
  });
  const openInTab = async (item: FileEntry) => {
    // A PDF opens at the preview's page address, so its tab reloads and signs an expired session in again.
    if (previewKind(item) === "pdf") return void window.open(inlinePdfHref(props.base.id, item.path), "_blank", "noopener");
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const lease = await contentLease(props.base.id, item.path, new AbortController().signal, f().downloadFailed);
      if (tab) tab.location.href = lease.url;
      else window.open(lease.url, "_blank", "noopener");
    } catch (error) {
      tab?.close();
      toast.error(error instanceof Error ? error.message : f().downloadFailed);
    }
  };
  const close = (
    <IconButton size="sm" variant="ghost" label={t().close} onClick={props.onClose}>
      <i class="ti ti-x" aria-hidden="true" />
    </IconButton>
  );
  const expand = (item: FileEntry) => props.onPreview(item, () => setNotPdf(revision(item)));
  const readOnly = (item: FileEntry) => item.actions?.write === false;
  /** Photos, PDFs and Office documents show the preview service's picture of their first page. */
  const pictured = (item: FileEntry) => ["image", "pdf", "office"].includes(previewSource(item) ?? "");
  /** The file's preview stands in the panel; Collabora files keep Edit as their main action. */
  const inlinePreview = (item: FileEntry) => !item.directory && !props.editable?.(item) && Boolean(previewKind(item));
  const metaLine = (item: FileEntry) =>
    item.directory ? t().kindFolder : `${fileKindLabel({ name: item.name }, locale())} · ${formatFileViewSize(item.size, locale())}`;
  // Rarer commands on the entry; Share and Download stay beside the main action.
  const headerMenu = (item: FileEntry): DropdownItem[] => [
    {
      items: [
        ...(!item.directory && notPdf() !== revision(item)
          ? [{ label: t().openInTab, icon: "ti ti-external-link", disabled: props.busy, action: () => void openInTab(item) }]
          : []),
        {
          label: t().rename,
          icon: "ti ti-pencil",
          disabled: props.busy || item.actions?.move === false,
          action: () => props.onRename(item),
        },
        { label: t().duplicate, icon: "ti ti-copy", disabled: props.busy, action: () => props.onDuplicate(item) },
        {
          label: t().moveTo,
          icon: "ti ti-arrow-move-right",
          disabled: props.busy || item.actions?.move === false,
          action: () => props.onMove(item),
        },
        { label: t().copyTo, icon: "ti ti-folder-symlink", disabled: props.busy, action: () => props.onCopy(item) },
        ...(props.onShareInbox && item.directory && !readOnly(item)
          ? [{ label: t().shareInbox, icon: "ti ti-inbox", disabled: props.busy, action: () => props.onShareInbox?.(item) }]
          : []),
      ],
    },
    {
      items: [
        {
          label: t().trashSelection,
          icon: "ti ti-trash",
          variant: "danger",
          disabled: props.busy || item.actions?.move === false,
          action: () => props.onTrash(item),
        },
      ],
    },
  ];
  return (
    <DetailPanel class="filesv2-inspector">
      <Show
        when={paths().length > 1}
        fallback={
          <Show
            when={entry()}
            fallback={
              <>
                <DetailPanel.Header title={t().details} actions={close} />
                <DetailPanel.Body>
                  <Placeholder
                    state={details.error() ? "error" : "loading"}
                    description={details.error() ? t().detailsFailed : t().loadingDetails}
                    action={details.error() ? <Button onClick={() => details.refresh()}>{t().retry}</Button> : undefined}
                  />
                </DetailPanel.Body>
              </>
            }
          >
            {(item) => {
              const versions = createVersions(
                () => props.base,
                item,
                () => details.refresh(),
              );
              const currentAuthor = () => {
                const history = props.history?.initial;
                const request = itemHistoryRequest(props.base, {
                  ...item(),
                  resourceId: item().resourceId ?? details.data()?.result.resourceId,
                });
                if (!item().revision || history?.source !== itemHistorySource(request)) return null;
                const change = history.page.items.find((change) => isCurrentChange(change, item()));
                return change?.actor.kind === "user" ? change.actor.name : null;
              };
              return (
                <>
                  <DetailPanel.Header
                    kind={readOnly(item()) ? <StatusBadge tone="neutral" icon="ti ti-lock" label={t().readOnly} /> : undefined}
                    title={<span class="break-all">{item().name}</span>}
                    subtitle={
                      <span>
                        {metaLine(item())}
                        {" · "}
                        <Show when={item().directory} fallback={item().path.split("/").at(-2) ?? baseLabel(props.base, t(), locale())}>
                          <Format.DateTime value={item().modified} />
                        </Show>
                      </span>
                    }
                    menu={[...headerMenu(item()), ...cloudId.section(entryRef(item()))]}
                    menuLabel={t().moreActions}
                    actions={close}
                    primaryActions={
                      <>
                        {/* A file whose preview stands in the panel opens it large from the preview itself, so a second
                            "Preview" here would only repeat it; Download then leads. */}
                        <Show when={!inlinePreview(item())}>
                          <Button
                            size="sm"
                            variant="subtle"
                            class="filesv2-details-main"
                            disabled={props.busy}
                            onClick={() => props.onOpen(item())}
                          >
                            <i
                              class={item().directory ? "ti ti-folder-open" : props.editable?.(item()) ? "ti ti-pencil" : "ti ti-eye"}
                              aria-hidden="true"
                            />
                            {item().directory
                              ? t().open
                              : props.editable?.(item())
                                ? props.canEdit === false || readOnly(item())
                                  ? t().openReadOnly
                                  : t().edit
                                : t().preview}
                          </Button>
                        </Show>
                        <Button
                          size="sm"
                          variant={inlinePreview(item()) ? "subtle" : "secondary"}
                          class={inlinePreview(item()) ? "filesv2-details-main" : undefined}
                          disabled={props.busy}
                          onClick={() => props.onDownload([item()])}
                        >
                          <i class="ti ti-download" aria-hidden="true" />
                          {f().download}
                        </Button>
                        <Show when={props.onShare && item().actions?.share !== false}>
                          <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.onShare?.(item())}>
                            <i class="ti ti-share" aria-hidden="true" />
                            {t().share}
                          </Button>
                        </Show>
                        <Tooltip.Anchor content={favorite(item()) ? t().removeFavorite : t().addFavorite}>
                          <IconButton
                            size="sm"
                            variant="ghost"
                            class="filesv2-favorite"
                            data-favorite={favorite(item()) ? "true" : undefined}
                            label={favorite(item()) ? t().removeFavorite : t().addFavorite}
                            aria-pressed={favorite(item())}
                            disabled={props.busy || !!favoritePending()}
                            onClick={() => void toggleFavorite(item(), !favorite(item()))}
                          >
                            <i class="ti ti-star filesv2-favorite__star" aria-hidden="true" />
                            <Show when={favorite(item())}>
                              <i class="ti ti-x filesv2-favorite__remove" aria-hidden="true" />
                            </Show>
                          </IconButton>
                        </Tooltip.Anchor>
                      </>
                    }
                  />
                  <DetailPanel.Body scrollPreserveKey={`filesv2-inspector:${props.base.id}:${item().path}`}>
                    <DetailPanel.Group>
                      {/* The preview leads the body without a heading of its own: the icon in its corner, or a click on a
                        picture, opens it large. Photos, PDFs and Office documents show the service's preview of their
                        first page; texts, video and audio keep their own preview. */}
                      <Show when={!item().directory && (pictured(item()) || previewKind(item()))}>
                        <div class="filesv2-inspector-preview" data-preview={previewSource(item()) ?? previewKind(item()) ?? undefined}>
                          <Show
                            keyed
                            when={
                              pictured(item())
                                ? JSON.stringify([props.base.id, props.base.locationKey, item().path, previewRevision(item())])
                                : null
                            }
                            fallback={
                              <Show keyed when={revision(item())}>
                                {(key) => (
                                  <div class="filesv2-preview">
                                    <FilePreview
                                      onNotPdf={() => setNotPdf(key)}
                                      baseId={props.base.id}
                                      entry={item()}
                                      onDownload={() => props.onDownload([item()])}
                                    />
                                  </div>
                                )}
                              </Show>
                            }
                          >
                            <button type="button" class="filesv2-hero" onClick={() => expand(item())} aria-label={t().expand}>
                              <FileThumbnail baseId={props.base.id} locationKey={props.base.locationKey} entry={item()} large hero />
                            </button>
                          </Show>
                          <Show when={pictured(item())}>
                            <div class="k2b-pill k2-floatbar filesv2-inspector-preview__expand">
                              <IconButton size="sm" variant="ghost" label={t().expand} onClick={() => expand(item())}>
                                <i class="ti ti-arrows-maximize" aria-hidden="true" />
                              </IconButton>
                            </div>
                          </Show>
                        </div>
                      </Show>
                      <Show when={details.data()?.result.tags && item().resourceId} keyed>
                        {(id) => (
                          <div class="k2-ui">
                            <FileTags
                              id={id}
                              baseId={props.base.id}
                              tags={details.data()?.result.tags ?? []}
                              write={props.canEdit !== false && item().actions?.write === true}
                              onNavigate={props.onNavigate}
                              onRefresh={() => void details.refresh()}
                            />
                          </div>
                        )}
                      </Show>
                      <Section title={t().properties} icon="ti ti-list-details" class="filesv2-inspector-info">
                        <DescriptionList
                          layout="rows"
                          size="sm"
                          items={[
                            {
                              term: t().location,
                              description: (
                                <span class="break-all" title={`${props.base.name} / ${item().path}`}>
                                  {`${baseLabel(props.base, t(), locale())} / ${item().path}`}
                                </span>
                              ),
                            },
                            { term: t().storageArea, description: props.base.area === "cloud" ? t().cloudArea : t().freeipaArea },
                            {
                              term: f().modified,
                              description: (
                                <>
                                  <Show when={props.history?.env} fallback={<Format.DateTime value={item().modified} />}>
                                    {(env) => <time datetime={item().modified}>{formatWhen(item().modified, locale(), h(), env())}</time>}
                                  </Show>
                                  <Show when={currentAuthor()}>{(name) => <span>, {name()}</span>}</Show>
                                </>
                              ),
                            },
                          ]}
                        />
                      </Section>
                    </DetailPanel.Group>
                    <Show when={item().directory}>
                      <FolderContents
                        base={props.base}
                        folder={item()}
                        busy={props.busy}
                        onOpen={props.onOpen}
                        onDownload={(file) => props.onDownload([file])}
                      />
                    </Show>
                    <EntryHistory
                      base={props.base}
                      entry={item()}
                      resourceId={details.data()?.result.resourceId}
                      busy={props.busy}
                      onChanged={props.onChanged}
                      history={props.history}
                      versions={versions}
                      canCreate={props.canCreate}
                      onDownload={() => props.onDownload([item()])}
                      onRestored={async (restored) => {
                        const previous = source();
                        focusAfterRestore = { key: identity(item().path), revision: restored.revision };
                        await props.onChanged(item().path);
                        // A changed listing already reloads the detail. A coarse modification time may stay the same.
                        if (alive && previous === source()) void details.refresh();
                      }}
                      onCurrent={(button) => {
                        if (focusAfterRestore?.key !== identity(item().path) || focusAfterRestore.revision !== item().revision) return;
                        focusAfterRestore = undefined;
                        if (document.activeElement === document.body) button.focus();
                      }}
                    />
                    <DetailPanel.Group title={item().directory ? t().moreAboutFolder : undefined}>
                      <DetailProperties
                        title={t().technicalDetails}
                        summary={t().technicalSummary}
                        items={[
                          {
                            id: "kind",
                            label: t().kind,
                            value: item().directory ? t().kindFolder : fileKindLabel({ name: item().name }, locale()),
                          },
                          ...(!item().directory ? [{ id: "size", label: f().size, value: <Format.Bytes value={item().size} /> }] : []),
                          {
                            id: "modified",
                            label: f().modified,
                            value: (
                              <>
                                <Show when={props.history?.env} fallback={<Format.DateTime value={item().modified} />}>
                                  {(env) => <time datetime={item().modified}>{formatWhen(item().modified, locale(), h(), env())}</time>}
                                </Show>
                                <Show when={currentAuthor()}>{(name) => <span>, {name()}</span>}</Show>
                              </>
                            ),
                          },
                        ]}
                      >
                        <Show when={cloudId.available() && entryRef(item())}>
                          {(ref) => (
                            <DetailPanel.Action
                              type="button"
                              leading={<i class="ti ti-copy" aria-hidden="true" />}
                              title={cloudIdMessages.resolve([locale()]).t.copy}
                              onClick={() => cloudId.copy(ref())}
                            />
                          )}
                        </Show>
                      </DetailProperties>
                    </DetailPanel.Group>
                  </DetailPanel.Body>
                </>
              );
            }}
          </Show>
        }
      >
        <DetailPanel.Header
          title={t().selected(paths().length)}
          actions={close}
          primaryActions={
            <Button
              size="sm"
              variant="subtle"
              class="filesv2-details-main"
              disabled={props.busy}
              onClick={() => props.onDownload(props.selected)}
            >
              <i class="ti ti-download" aria-hidden="true" />
              {t().downloadZip}
            </Button>
          }
        />
        <DetailPanel.Body>
          <Section title={t().properties} icon="ti ti-list-details">
            <DescriptionList
              layout="rows"
              size="sm"
              items={[
                { term: t().files, description: props.selected.filter((entry) => !entry.directory).length },
                { term: t().folders, description: props.selected.filter((entry) => entry.directory).length },
                {
                  term: t().knownBytes,
                  description: (
                    <Format.Bytes value={props.selected.filter((entry) => !entry.directory).reduce((sum, entry) => sum + entry.size, 0)} />
                  ),
                },
              ]}
            />
            <Show when={props.selected.some((entry) => entry.directory)}>
              <p class="filesv2-details-none">{t().unknownFolders}</p>
            </Show>
          </Section>
        </DetailPanel.Body>
      </Show>
    </DetailPanel>
  );
}

const isImage = (entry: FileEntry) => previewKind(entry) === "image";

/** The first page of a folder: files and subfolders as rows, then images as tiles; the folder itself shows the rest. */
function FolderContents(props: {
  base: BaseSummary;
  folder: FileEntry;
  busy?: boolean;
  onOpen: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
}) {
  const t = useBrowserMessages();
  const locale = useLocale();
  const key = () => JSON.stringify([props.base.id, props.base.locationKey, props.folder.path, props.folder.modified]);
  const contents = query.create({
    source: key,
    load: async (source, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].entries.$get(
        { param: { baseId: props.base.id }, query: { path: props.folder.path } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) return apiFailure(response, t().contentsFailed);
      const page = await response.json();
      return { key: source, items: page.items, next: page.next };
    },
  });
  const page = () => (contents.data()?.key === key() ? contents.data() : undefined);
  // Short and full list keep one order: files and folders first, then images.
  const rows = createMemo(() => {
    const items = page()?.items ?? [];
    return [...items.filter((entry) => !isImage(entry)), ...items.filter(isImage)];
  });
  const meta = (entry: FileEntry) =>
    entry.directory ? t().kindFolder : `${fileKindLabel({ name: entry.name }, locale())} · ${formatFileViewSize(entry.size, locale())}`;
  return (
    <Section title={t().contents} icon="ti ti-folder" count={page() && !page()?.next && rows().length > 0 ? rows().length : undefined}>
      <Show
        when={!contents.error()}
        fallback={
          <Placeholder state="error" variant="compact" align="left" title={t().contentsFailed} onRetry={() => void contents.refresh()} />
        }
      >
        <Show when={page()} fallback={<Placeholder state="loading" align="left" class="px-0 py-1" description={t().loadingDetails} />}>
          <Show when={rows().length > 0} fallback={<p class="filesv2-details-none">{t().emptyTitle}</p>}>
            <FileGrid
              rows={rows()}
              getRowId={(entry) => entry.path}
              label={t().contents}
              layout="list"
              limit={5}
              actionVisibility="progressive"
              moreMeta={page()?.next ? t().moreInFolder : undefined}
              groups={(all) => [
                { id: "files", label: t().files, rows: all.filter((entry) => !isImage(entry)) },
                { id: "images", label: t().filterImages, rows: all.filter(isImage), layout: "tiles" },
              ]}
              renderPreview={(entry) =>
                isImage(entry) ? (
                  <FileThumbnail baseId={props.base.id} locationKey={props.base.locationKey} entry={entry} large />
                ) : (
                  <FileTypeIcon name={entry.name} folder={entry.directory} />
                )
              }
              renderLabel={(entry) => entry.name}
              renderMeta={meta}
              renderActions={(entry) => (
                <Show when={!entry.directory}>
                  <Tooltip.Anchor content={t().downloadNamed(entry.name)}>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={t().downloadNamed(entry.name)}
                      disabled={props.busy}
                      onClick={() => props.onDownload(entry)}
                    >
                      <i class="ti ti-download" aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                </Show>
              )}
              onOpen={props.onOpen}
            />
          </Show>
        </Show>
      </Show>
    </Section>
  );
}

/**
 * A second file read after the version list confirms that it belongs to the shown file state.
 * On a mismatch the details refresh first.
 */
function createVersions(base: () => BaseSummary, entry: () => FileEntry, onStale: () => Promise<void>) {
  const t = useBrowserMessages();
  const key = () =>
    JSON.stringify([
      base().id,
      base().locationKey,
      entry().path,
      entry().resourceId ?? null,
      entry().modified,
      entry().size,
      entry().revision ?? null,
    ]);
  const versions = query.create({
    source: key,
    enabled: () => base().versioningEnabled && !entry().directory,
    load: async (key, { abortSignal }) => {
      const param = { baseId: base().id };
      const path = entry().path;
      const response = await apiClient.bases[":baseId"].versions.$get({ param, query: { path } }, { init: { signal: abortSignal } });
      if (!response.ok) return apiFailure(response, t().detailsFailed);
      const items = await response.json();
      const confirmed = await apiClient.bases[":baseId"].entry.$get({ param, query: { path } }, { init: { signal: abortSignal } });
      if (!confirmed.ok) return apiFailure(confirmed, t().detailsFailed);
      const result = await confirmed.json();
      return { key, items, base: result.base, file: result.entry };
    },
  });
  type Loaded = NonNullable<ReturnType<typeof versions.data>>;
  /** Match storage and file identity; revisionless storage additionally compares its available content metadata. */
  const confirms = (value: Loaded) =>
    value.key === key() &&
    value.base.id === base().id &&
    value.base.locationKey === base().locationKey &&
    value.file.path === entry().path &&
    value.file.directory === entry().directory &&
    value.file.resourceId === entry().resourceId &&
    value.file.revision === entry().revision &&
    (value.file.revision !== undefined || (value.file.modified === entry().modified && value.file.size === entry().size));
  /** A list the refreshed details still did not confirm; it shows as a failed read with Retry instead of loading forever. */
  const [unconfirmed, setUnconfirmed] = createSignal<Loaded | null>(null);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  createEffect(() => {
    const value = versions.data();
    if (!value || untrack(() => value.key !== key() || confirms(value))) return;
    // Once per list response: the details catch up, which changes the key and reads the list again.
    void onStale().then(() => {
      if (alive && versions.data() === value && value.key === key() && !confirms(value)) setUnconfirmed(value);
    });
  });
  /** `null` until the list of this exact file state arrived; then never an empty stand-in for "unknown". */
  const items = createMemo(() => {
    const value = versions.data();
    return value && confirms(value) ? value.items : null;
  });
  const state = () =>
    !base().versioningEnabled
      ? "off"
      : versions.error() || (!versions.refreshing() && !!unconfirmed() && unconfirmed() === versions.data())
        ? "error"
        : items()
          ? "ready"
          : "loading";
  const write = () => entry().actions?.write !== false && versions.data()?.file.actions?.write !== false;
  return { items, state, write, refreshing: versions.refreshing, refresh: () => versions.refresh() };
}
export type Versions = ReturnType<typeof createVersions>;

function EntryHistory(props: {
  base: BaseSummary;
  entry: FileEntry;
  resourceId?: string;
  busy?: boolean;
  onChanged: (selectPath?: string | null) => void | Promise<void>;
  history?: InspectorHistory;
  versions: Versions;
  canCreate?: boolean;
  onDownload: () => void;
  onRestored: (entry: FileEntry) => void;
  onCurrent: (button: HTMLButtonElement) => void;
}) {
  const h = useHistoryMessages();
  const t = useBrowserMessages();
  const file = createMemo(() =>
    props.entry.directory
      ? undefined
      : {
          baseId: props.base.id,
          entry: props.entry,
          versions: props.versions,
          busy: props.busy,
          canCreate: props.canCreate,
          onDownload: props.onDownload,
          onRestored: props.onRestored,
          onCurrent: props.onCurrent,
          onChanged: props.onChanged,
        },
  );
  const request = () => itemHistoryRequest(props.base, { ...props.entry, resourceId: props.entry.resourceId ?? props.resourceId });
  const source = () => JSON.stringify([props.base.locationKey ?? null, itemHistorySource(request())]);
  const now = () => props.history?.env.now ?? new Date().toISOString();
  const period = createMemo(() => sharePeriod(now()));
  const shareSource = () =>
    JSON.stringify([props.base.id, props.base.locationKey ?? null, props.entry.path, props.entry.resourceId ?? props.resourceId ?? null]);
  // Server-side item matching precedes pagination. Never filter a user's global first page in the browser.
  const shares = query.createInfinite({
    source: shareSource,
    enabled: () => !!props.history,
    loadPage: (_key, { cursor, abortSignal }) =>
      loadItemShares({ baseId: props.base.id, path: props.entry.path }, cursor ?? null, abortSignal, h().accessFailed),
    getNextCursor: (page: SharePage) => page.next,
  });
  // The query clears its error as soon as a retry starts; keep this action's label and alert in place until it settles.
  const [shareRetrySource, setShareRetrySource] = createSignal<string | null>(null);
  const shareRetrying = () => shareRetrySource() === shareSource();
  const shareFailed = () => !!shares.error() || shareRetrying();
  const loadMoreShares = async () => {
    if (shares.loading() || shares.loadingMore() || shareRetrying()) return;
    const key = shareSource();
    if (shares.error()) setShareRetrySource(key);
    try {
      await (shares.hasMore() ? shares.loadMore() : shares.refresh());
    } finally {
      if (shareRetrySource() === key) setShareRetrySource(null);
    }
  };
  const [revoked, setRevoked] = createSignal<{ source: string; items: Map<string, ShareView> } | null>(null);
  const itemShares = createMemo(() => {
    const unique = new Map(
      shares
        .pages()
        .flatMap((page) => page.items)
        .map((share) => [share.id, share]),
    );
    const overrides = revoked()?.source === shareSource() ? revoked()?.items : null;
    return [...unique.values()].map((original) => {
      const share = overrides?.get(original.id) ?? original;
      return { share, creatorName: share.createdBy || null };
    });
  });
  const loadAccess = (request: ShareAccessRequest, signal: AbortSignal) => loadShareAccess(request, period(), signal, h().accessFailed);
  // One access query per loaded link feeds both its facts and the item's history.
  const links = createShareAccess({ shares: itemShares, period, load: loadAccess });
  const linksState = () =>
    shares.pages().length === 0 && !shareFailed() ? "loading" : shares.hasMore() || shareFailed() ? "partial" : "complete";
  const revoke = async (share: ShareView) => {
    const source = shareSource();
    const result = await revokeShare(share, t().revokeFailed);
    if (source !== shareSource()) return;
    // The fresh server result updates this row; a revoke never refetches every previously loaded page.
    const items = new Map(revoked()?.source === source ? revoked()?.items : []);
    items.set(share.id, { ...share, state: result.state });
    setRevoked({ source, items });
  };
  return (
    <>
      <Show when={props.history}>
        {(history) => (
          <>
            <ShareHistory env={history().env} shares={links()} period={period()} onRevoke={revoke} />
            <Show when={shares.loading() || shareFailed() || shares.hasMore()}>
              <div role="group" aria-label={h().publicLink}>
                <Show when={shares.loading() && !shareRetrying() && itemShares().length === 0}>
                  <p role="status">{t().loadingDetails}</p>
                </Show>
                <Show when={shareFailed()}>
                  <p class="filesv2-item-history__line" role="alert">
                    {h().accessFailed}
                  </p>
                </Show>
                <Show when={shares.hasMore() || shareFailed()}>
                  <Button
                    size="xs"
                    variant="link"
                    loading={shares.loadingMore() || shares.loading() || shareRetrying()}
                    onClick={() => void loadMoreShares()}
                  >
                    {shareFailed() ? h().retry : t().moreShares}
                    <i class={shareFailed() ? "ti ti-refresh" : "ti ti-chevron-down"} aria-hidden="true" />
                  </Button>
                </Show>
              </div>
            </Show>
          </>
        )}
      </Show>
      <Show when={props.history}>
        {(history) => (
          <ItemHistory
            unavailable={props.base.area === "freeipa"}
            env={history().env}
            actions={history().actions}
            file={file()}
            directory={props.entry.directory}
            source={source()}
            initial={
              history().initial?.source === itemHistorySource(request()) ? { source: source(), page: history().initial!.page } : null
            }
            load={(cursor, signal) => loadItemHistory(request(), cursor, signal, h().historyFailed)}
            links={{ items: links(), state: linksState() }}
            activityHref={history().activityHref(props.base.id, props.entry.path, props.entry.directory ? "folder" : "item")}
            onChanged={() => props.onChanged(props.entry.path)}
          />
        )}
      </Show>
    </>
  );
}
