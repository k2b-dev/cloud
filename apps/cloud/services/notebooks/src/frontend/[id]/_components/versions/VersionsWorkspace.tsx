import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import { listenPopState, replaceUrl, swapPage, trackNavigation } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Chip,
  Digest,
  Empty,
  Failed,
  Illustration,
  Inline,
  Loading,
  Mark,
  Menu,
  type MenuEntry,
  Pane,
  type Person,
  Tabs,
  Text,
  usePhone,
  useToast,
  VirtualList,
  Workspace,
} from "@k2b/ui/v2";
import { diffLines } from "diff";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { renderNotebookBook } from "@/lib/book-renderer";
import { type NoteProperty, propertyAccounts, propertyLinks } from "@/lib/note-properties";
import { withSidebarFilter } from "@/lib/sidebar-filter";
import { buildNoteUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { findPeople } from "../head/find-people";
import { memberNames, type NoteHeadState } from "../head/note-head";
import { NoteSymbolGlyph } from "../look/NoteLook";
import { readErrorMessage } from "../settings/utils";
import NotebookSidebarBody from "../sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "../sidebar/notebook-sidebar-state";
import type { NotebookContext } from "../sidebar/types";
import { rememberRestoredVersion, restoreVersionInPlace } from "./restore-notice";
import { VersionContent, VersionDiff } from "./VersionPreview";
import { buildDiffRows, type DiffRow, orderComparison, summarizeDiff } from "./version-history";

type Contributor = { kind: "user" | "service_account"; id: string; displayName: string; avatarHash: string | null };

export type NoteVersion = {
  id: string;
  noteId: string;
  createdBy: string | null;
  createdAt: string;
  contributors?: Contributor[];
};

type PaginationInfo = { page: number; per_page: number; total: number; total_pages: number; has_next: boolean };
type VersionPage = { data: NoteVersion[]; pagination: PaginationInfo };
type VersionData = { createdAt: string | null; contentMd: string | null; yjsSnapshot: string };
type LoadedVersionData = { source: string; data: VersionData };
type PreviewMode = "content" | "changes";

export type VersionsWorkspaceProps = {
  ctx: NotebookContext;
  noteId: string;
  noteTitle: string;
  /** The note's symbol, in the head's sign. */
  noteIcon?: string | null;
  /** A saved comparison target, or the live note, when Changes is open. */
  initialComparison?: string;
  isLocked: boolean;
  currentContentMd: string | null;
  /** What the notebook's properties are today: a version holds only their keys and values. */
  properties?: readonly NoteProperty[];
  dateConfig: DateContext;
  /** The first page the server loaded; absent when it could not. */
  initialVersions?: NoteVersion[];
  initialTotal?: number;
  /** The version in the address (`?version=`), open from the first picture on. */
  initialVersionId: string | null;
};

const PER_PAGE = 20;
/** The versions the comparison offers, as v1's version search did: the newest 100, one request. */
const COMPARISON_LIMIT = 100;
/** The live note, as the other side of a comparison. */
const CURRENT_ID = "__current__";
const VERSION_PARAM = "version";
/** What the open version is compared with; its presence opens Changes. */
const COMPARE_PARAM = "compare";

/**
 * A note's version history on v2: the notebook's sidebar, the saved versions as a list, and the open version beside
 * it with its content or its changes against another version (or the live note), and Restore. The open version is in
 * the address, so reload, back and forward show the same; on the phone it is its own page with the way back.
 */
export default function VersionsWorkspace(props: VersionsWorkspaceProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const notebookId = () => props.ctx.notebook.id;
  /** The version in the address, which the person opened. */
  const [openedVersionId, setOpenedVersionId] = createSignal<string | null>(props.initialVersionId);
  const targetId = (id: string | null, compare?: string | null) => (compare && compare !== id ? compare : CURRENT_ID);
  const [comparisonId, setComparisonId] = createSignal(targetId(props.initialVersionId, props.initialComparison));
  const [previewMode, setPreviewMode] = createSignal<PreviewMode>(
    props.initialComparison && props.initialVersionId ? "changes" : "content",
  );
  /** The address of the list or of one version, with the filter the sidebar shows beside it. */
  const versionUrl = (id: string | null) =>
    withSidebarFilter(
      id && previewMode() === "changes"
        ? `${buildVersionsUrl(notebookId(), props.noteId, id)}&${COMPARE_PARAM}=${encodeURIComponent(targetId(id, comparisonId()))}`
        : buildVersionsUrl(notebookId(), props.noteId, id ?? undefined),
      sidebar.filter(),
    );
  const sidebar = useNotebookSidebar({
    ctx: props.ctx,
    get graphBack() {
      return versionUrl(openedVersionId());
    },
  });
  const updatePreview = (mode: PreviewMode, compare = comparisonId()) => {
    setComparisonId(compare);
    setPreviewMode(mode);
    // a view of the only version, which opened by itself, opens it for good: the address says what shows
    setOpenedVersionId(selectedVersionId());
    replaceUrl(versionUrl(openedVersionId()));
  };

  const listSource = () => `${notebookId()}:${props.noteId}`;
  const initialTotal = () => props.initialTotal ?? props.initialVersions?.length ?? 0;
  const versionPages = query.createInfinite<string, VersionPage, number>({
    source: listSource,
    ...(props.initialVersions
      ? {
          initial: {
            source: listSource(),
            pages: [
              {
                data: props.initialVersions,
                pagination: {
                  page: 1,
                  per_page: PER_PAGE,
                  total: initialTotal(),
                  total_pages: Math.ceil(initialTotal() / PER_PAGE),
                  has_next: initialTotal() > PER_PAGE,
                },
              },
            ],
          },
        }
      : {}),
    loadPage: async (_source, { cursor, abortSignal }) => {
      const page = cursor ?? 1;
      const response = await apiClient[":id"].notes[":noteId"].versions.$get(
        { param: { id: notebookId(), noteId: props.noteId }, query: { page: String(page), per_page: String(PER_PAGE) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().versionsLoadFailed({ status: response.status }));
      const result = (await response.json()) as VersionPage;
      if (result.pagination.page !== page) throw new Error(t().invalidVersionPage);
      return result;
    },
    getNextCursor: (page) => (page.pagination.has_next ? page.pagination.page + 1 : undefined),
  });
  const versions = createMemo(() => versionPages.pages().flatMap((page) => page.data));
  const pagination = createMemo(() => versionPages.pages().at(-1)?.pagination ?? null);
  /**
   * The version the page shows: the one in the address, else the only one there is. That one stands beside the list on a
   * computer from the first picture on and leaves the address alone (`Pane detailDefault`); on the phone the list stays.
   */
  const selectedVersionId = createMemo(() => openedVersionId() ?? (pagination()?.total === 1 ? (versions()[0]?.id ?? null) : null));
  // The server cannot know the phone, so its first picture is the computer's and the phone's list settles after it.
  const phone = usePhone();
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  /** Whether a row's version is open. On the phone that is only one the person opened: the only one stays in the list. */
  const isOpen = (id: string) => (mounted() && phone() ? openedVersionId() : selectedVersionId()) === id;

  const loadVersionData = async (source: string, abortSignal: AbortSignal): Promise<LoadedVersionData> => {
    if (source === CURRENT_ID) return { source, data: { createdAt: null, contentMd: props.currentContentMd, yjsSnapshot: "" } };
    const response = await apiClient[":id"].notes[":noteId"].versions[":versionId"].content.$get(
      { param: { id: notebookId(), noteId: props.noteId, versionId: source } },
      { init: { signal: abortSignal } },
    );
    if (!response.ok) throw new Error(t().versionLoadFailed({ status: response.status }));
    return { source, data: (await response.json()) as VersionData };
  };
  const selectedVersion = query.create<string | null, LoadedVersionData>({
    source: selectedVersionId,
    enabled: () => selectedVersionId() !== null,
    load: (source, { abortSignal }) => loadVersionData(source!, abortSignal),
  });
  const comparisonVersion = query.create<string, LoadedVersionData>({
    source: () => comparisonId(),
    enabled: () => previewMode() === "changes",
    load: (source, { abortSignal }) => loadVersionData(source, abortSignal),
  });
  const selectedVersionData = createMemo(() => {
    const loaded = selectedVersion.data();
    return loaded?.source === selectedVersionId() ? loaded.data : null;
  });
  const comparisonVersionData = createMemo(() => {
    const loaded = comparisonVersion.data();
    return loaded?.source === comparisonId() ? loaded.data : null;
  });
  const contentLoading = () => selectedVersion.loading() || selectedVersion.refreshing();
  const changesLoading = () => contentLoading() || comparisonVersion.loading() || comparisonVersion.refreshing();
  // the only version, which opens by itself, is no navigation: its place says that it loads
  trackNavigation(() => !!openedVersionId() && !selectedVersionData() && contentLoading());
  const changesFailed = () => !!selectedVersion.error() || !!comparisonVersion.error();

  // ── The open version, in the address ──

  const open = (versionId: string | null) => {
    if (!versionId || comparisonId() === versionId) setComparisonId(CURRENT_ID);
    if (!versionId) setPreviewMode("content");
    setOpenedVersionId(versionId);
  };
  onMount(() => {
    // Back and forward move between open versions; the address says which.
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      const id = params.get(VERSION_PARAM);
      const compare = params.get(COMPARE_PARAM);
      open(id);
      setPreviewMode(id && compare ? "changes" : "content");
      setComparisonId(targetId(id, compare));
    };
    const stopFollowing = listenPopState(onPop);
    onCleanup(() => stopFollowing());
  });

  const formatDate = (iso: string) => dates.formatDateTime(iso, props.dateConfig);
  const selectedVersionMeta = () => versions().find((version) => version.id === selectedVersionId()) ?? null;

  // The other side of a comparison: the live note or any loaded version except the open one.
  // The other side reaches the newest 100 versions, as v1 did, whatever the list has paged in; they load once, when
  // the changes are first shown.
  const comparisonVersions = query.create<string, NoteVersion[]>({
    source: listSource,
    enabled: () => previewMode() === "changes",
    load: async (_source, { abortSignal }) => {
      const response = await apiClient[":id"].notes[":noteId"].versions.$get(
        { param: { id: notebookId(), noteId: props.noteId }, query: { page: "1", per_page: String(COMPARISON_LIMIT) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().savedVersionsLoadFailed);
      return ((await response.json()) as VersionPage).data;
    },
  });
  const comparisonCandidates = createMemo(() => {
    const byId = new Map<string, NoteVersion>();
    for (const version of [...(comparisonVersions.data() ?? []), ...versions()]) byId.set(version.id, version);
    return [...byId.values()]
      .filter((version) => version.id !== selectedVersionId())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
  // A shared address can name two versions outside both lists. Their content carries the save times too.
  const comparison = createMemo(() => {
    const selectedId = selectedVersionId();
    const target = comparisonId();
    const selectedAt = selectedVersionMeta()?.createdAt ?? selectedVersionData()?.createdAt;
    if (!selectedId || !selectedAt) return null;
    const selectedLabel = formatDate(selectedAt);
    if (target === CURRENT_ID) return { from: selectedLabel, fromId: selectedId, to: t().currentNote, toId: target };
    const targetAt = comparisonCandidates().find((version) => version.id === target)?.createdAt ?? comparisonVersionData()?.createdAt;
    if (!targetAt) return null;
    const { fromId, toId } = orderComparison(
      selectedId,
      target,
      [
        { id: selectedId, createdAt: selectedAt },
        { id: target, createdAt: targetAt },
      ],
      CURRENT_ID,
    );
    const targetLabel = formatDate(targetAt);
    return {
      from: fromId === selectedId ? selectedLabel : targetLabel,
      fromId,
      to: toId === selectedId ? selectedLabel : targetLabel,
      toId,
    };
  });
  const diffRows = createMemo<DiffRow[]>(() => {
    const selectedData = selectedVersionData();
    const comparisonData = comparisonVersionData();
    const order = comparison();
    if (!order || !selectedData || !comparisonData) return [];
    const fromData = order.fromId === selectedVersionId() ? selectedData : comparisonData;
    const toData = order.fromId === selectedVersionId() ? comparisonData : selectedData;
    return buildDiffRows(diffLines(fromData.contentMd ?? "", toData.contentMd ?? ""));
  });
  const diffSummary = createMemo(() => summarizeDiff(diffRows()));
  // k2b-ui gap: Menu has no search, so the 100 versions are a plain list; lane N's `Menu search` (#4237) filters them.
  const comparisonChoices = (): MenuEntry[] => [
    {
      title: t().compareWith,
      choice: comparisonId(),
      onChoose: (id) => updatePreview("changes", id),
      items: [
        { label: t().currentNote, icon: "file-text", value: CURRENT_ID, meta: t().liveContent },
        ...comparisonCandidates().map((version) => ({ label: formatDate(version.createdAt), icon: "history", value: version.id })),
      ],
    },
    // a failed load keeps the live note and the loaded versions, and says so with its retry
    ...(comparisonVersions.error()
      ? [
          "separator" as const,
          { label: t().savedVersionsLoadFailed, icon: "alert-circle", disabled: true },
          { label: t().retry, icon: "refresh", onClick: () => void comparisonVersions.refresh() },
        ]
      : []),
  ];

  // ── Names in its properties ──

  /** The people and notes in a version's properties, as they are called today. What cannot be found shows as it is stored. */
  const references = createMemo(() => {
    const properties = props.properties ?? [];
    const values = readProperties(selectedVersionData()?.contentMd ?? "");
    return { accounts: propertyAccounts(values, properties).join(), notes: propertyLinks(values, properties).join() };
  });
  const names = query.create<{ accounts: string; notes: string }, Pick<NoteHeadState, "people" | "outgoing">>({
    source: references,
    enabled: () => references().accounts !== "" || references().notes !== "",
    load: async ({ accounts, notes }, { abortSignal }) => {
      const links = async () => {
        const response = await apiClient[":id"].notes[":noteId"].links.$get(
          { param: { id: notebookId(), noteId: props.noteId }, query: { ids: notes } },
          { init: { signal: abortSignal } },
        );
        return response.ok ? response.json() : [];
      };
      const [people, outgoing] = await Promise.all([
        accounts ? findPeople({ user_ids: accounts }, abortSignal).catch(() => []) : [],
        notes ? links() : [],
      ]);
      return { people: Object.fromEntries(people.map((person) => [person.id, person])), outgoing };
    },
  });

  // A version reads as Book does: note, heading and attachment links are references, and a query shows its definition.
  const selectedContentHtml = createMemo(
    () =>
      renderNotebookBook({
        markdown: selectedVersionData()?.contentMd ?? "",
        notebookId: notebookId(),
        noteId: props.noteId,
        locale: locale(),
        querySource: true,
        properties: props.properties,
        nameOf: memberNames(names.data() ?? { people: {}, outgoing: [] }, locale()),
      }).html,
  );

  // ── Restore ──

  const restoreMut = mutations.create<{ previousVersionId: string | null }, string>({
    mutation: (versionId) =>
      restoreVersionInPlace({ notebookId: notebookId(), noteId: props.noteId, versionId, failed: t().restoreFailed }),
    onSuccess: ({ previousVersionId }) => {
      rememberRestoredVersion(props.noteId, previousVersionId);
      // Write mode shows the restore live and lets Undo arrive the same way; Book and Read-only would show neither.
      swapPage(buildNoteUrl(notebookId(), props.noteId, "write"));
    },
    onError: (error) => void toast(error.message, { status: "bad" }),
  });
  const restoreAsCopyMut = mutations.create<{ id: string }, string>({
    mutation: async (versionId) => {
      const response = await apiClient[":id"].notes[":noteId"].versions[":versionId"].copy.$post({
        param: { id: notebookId(), noteId: props.noteId, versionId },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().restoreFailed));
      return response.json();
    },
    onSuccess: (copy) => swapPage(buildNoteUrl(notebookId(), copy.id)),
    onError: (error) => void toast(error.message, { status: "bad" }),
  });
  const working = () => restoreMut.loading() || restoreAsCopyMut.loading();
  const restore = () => {
    const versionId = selectedVersionId();
    if (versionId && !working()) restoreMut.mutate(versionId);
  };
  const restoreAsCopy = () => {
    const versionId = selectedVersionId();
    if (versionId && !working()) restoreAsCopyMut.mutate(versionId);
  };

  const contributor = (entry: Contributor): Person => ({
    name: entry.displayName,
    image:
      entry.kind === "user" && entry.avatarHash
        ? `/api/accounts/users/${encodeURIComponent(entry.id)}/avatar?rev=${encodeURIComponent(entry.avatarHash)}`
        : undefined,
  });

  /** The day a version was saved, its group in the list: the versions by day, newest first. */
  const dayOf = (version: NoteVersion) => dates.formatDate(version.createdAt, props.dateConfig);
  /** How many loaded versions each day holds, for its head. */
  const dayCounts = createMemo(() => {
    const counts = new Map<string, number>();
    for (const version of versions()) counts.set(dayOf(version), (counts.get(dayOf(version)) ?? 0) + 1);
    return counts;
  });
  const total = () => pagination()?.total ?? initialTotal();
  /** Under the open version's time: who saved it, and against the live note while its changes show ("· gegenüber jetzt"). */
  const versionByline = () => {
    const version = selectedVersionMeta();
    const names = version ? contributorNames(version) : "";
    const versus = previewMode() === "changes" && comparisonId() === CURRENT_ID ? t().versusNow : "";
    return [names, versus].filter(Boolean).join(" · ");
  };
  const contributorNames = (version: NoteVersion) => (version.contributors ?? []).map((one) => contributor(one).name).join(", ");

  return (
    <>
      {/* k2b-ui gap: Nav tree – the phone menu keeps the v1 navigation with the whole tree and its note menus. */}
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={props.ctx.notebook.name} />
      <Workspace
        sidebar={<NotebookSidebarBody sidebar={sidebar} />}
        detail={480}
        // without a version there is none to choose, so the sentence that says it has the whole width
        detailEmpty={versionPages.pages().length > 0 && versions().length === 0 ? { widen: true } : undefined}
        // The note's tinted object head as in notebooks-v2-mockup v1, screen 3 (versions.port.css `.nb-vhead`): its sign,
        // its name as the page's heading, the notebook and the note's views; the versions are a view of
        // the note. On the phone it heads the list and gives way to the open version's page.
        head={
          <Canvas label={t().versionHistory}>
            <div class="nb-vhead">
              <div class="nb-orow">
                <span class="nb-sign" aria-hidden="true">
                  <NoteSymbolGlyph icon={props.noteIcon} fallback="ti ti-file-text" />
                </span>
                <div class="nb-oname">
                  <h1 title={props.noteTitle || t().untitled}>{props.noteTitle || t().untitled}</h1>
                  <p class="nb-ometa">{props.ctx.notebook.name}</p>
                </div>
              </div>
              <nav class="nb-otabs" aria-label={t().noteViews}>
                <a href={withSidebarFilter(buildNoteUrl(notebookId(), props.noteId), sidebar.filter())}>{t().note}</a>
                <a href={versionUrl(null)} aria-current="page">
                  {t().versions} <em>{new Intl.NumberFormat(locale()).format(total())}</em>
                </a>
              </nav>
            </div>
          </Canvas>
        }
      >
        <Pane.Split>
          <Pane label={t().savedVersions} width={{ min: 260, default: 320 }} scrollKey="notebook-versions">
            <Show
              when={versions().length > 0}
              fallback={
                <Show
                  when={versionPages.error()}
                  fallback={
                    <Show
                      when={versionPages.loading()}
                      fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noVersions} />}
                    >
                      <Loading rows={6} lines={2} lead="timeline" />
                    </Show>
                  }
                >
                  <Failed
                    illustration={<Illustration name="error" />}
                    text={t().versionsNotLoaded}
                    onRetry={() => void versionPages.refresh()}
                  />
                </Show>
              }
            >
              {/* The day groups keep their counts and paging. Each event links to one version. */}
              <Canvas label={t().savedVersions}>
                <div class="nb-versions">
                  <VirtualList
                    items={versions()}
                    rowKey={(version) => version.id}
                    label={t().savedVersions}
                    restoreKey={`notebook-versions:${notebookId()}:${props.noteId}`}
                    lines={2}
                    loadingShape={{ lead: "timeline" }}
                    group={(version) => {
                      const day = dayOf(version);
                      return { key: day, label: day, count: dayCounts().get(day) };
                    }}
                    paging={versionPages}
                    row={(version, index) => {
                      const author = () => version().contributors?.[0];
                      const next = () => versions()[index() + 1];
                      return (
                        <Digest.Event
                          virtual
                          timeline
                          connected={!!next() && dayOf(next()!) === dayOf(version())}
                          entry={{
                            id: version().id,
                            person: author() ? contributor(author()!) : undefined,
                            icon: "history",
                            text: t().versionSaved,
                            actor: contributorNames(version()) || null,
                            at: version().createdAt,
                            time: dates.formatTime(version().createdAt, props.dateConfig),
                            href: versionUrl(version().id),
                            current: isOpen(version().id),
                            selected: isOpen(version().id),
                            onNavigate: ({ push }) => {
                              if (openedVersionId() === version().id) return;
                              open(version().id);
                              push(undefined, { scroll: "manual" });
                            },
                          }}
                        />
                      );
                    }}
                  />
                </div>
              </Canvas>
            </Show>
          </Pane>
          <Show when={selectedVersionId()}>
            <Pane
              detail
              // the only version opened by itself: beside the list on a computer, never in place of it on the phone
              detailDefault={openedVersionId() === null}
              label={t().versionPreview}
              back={{
                label: t().savedVersions,
                href: versionUrl(null),
                onNavigate: ({ push }) => {
                  open(null);
                  push();
                },
              }}
              head={
                <Bar
                  // As the mockup's head of the changes (`.vdhead`): the face of who saved it, when, and who it was, against
                  // the live note while the changes show; then "As new note" and the one main action.
                  start={
                    <Inline>
                      <Show when={selectedVersionMeta()?.contributors?.[0]} fallback={<Mark icon="history" color="var(--k2-app)" />}>
                        {(first) => <Avatar {...contributor(first())} decorative />}
                      </Show>
                      <Text weight="strong">
                        {selectedVersionMeta() ? formatDate(selectedVersionMeta()!.createdAt) : t().versionPreview}
                      </Text>
                      <Show when={versionByline()}>{(line) => <Text type="meta">{line()}</Text>}</Show>
                    </Inline>
                  }
                  end={
                    <Show
                      when={!props.isLocked}
                      fallback={
                        <Button
                          icon="copy"
                          busy={restoreAsCopyMut.loading()}
                          disabled={working()}
                          title={t().restoreAsCopyHint}
                          keep
                          onClick={restoreAsCopy}
                        >
                          {t().restoreAsCopy}
                        </Button>
                      }
                    >
                      {/* the copy stands as a button of its own, as in the mockup; where the head has no room, the bar
                          folds it into its "…" */}
                      <Button
                        icon="copy"
                        busy={restoreAsCopyMut.loading()}
                        disabled={working()}
                        title={t().restoreAsCopyHint}
                        keep
                        onClick={restoreAsCopy}
                      >
                        {t().restoreAsCopy}
                      </Button>
                      <Button
                        variant="primary"
                        icon="history"
                        busy={restoreMut.loading()}
                        disabled={working()}
                        title={t().restoreVersionHint}
                        keep
                        onClick={restore}
                      >
                        {t().restoreVersion}
                      </Button>
                    </Show>
                  }
                />
              }
              status={
                <Bar
                  start={
                    <Tabs
                      label={t().versionPreview}
                      items={[
                        {
                          label: t().content,
                          icon: "file-text",
                          current: previewMode() === "content",
                          onClick: () => updatePreview("content"),
                        },
                        {
                          label: t().changes,
                          icon: "git-compare",
                          current: previewMode() === "changes",
                          onClick: () => updatePreview("changes"),
                        },
                      ]}
                    />
                  }
                  end={
                    <>
                      <Show when={props.isLocked}>
                        <Chip icon="lock">{t().locked}</Chip>
                      </Show>
                      <Show when={previewMode() === "changes"}>
                        <Menu label={t().changeComparison} items={comparisonChoices()}>
                          {t().change}
                        </Menu>
                      </Show>
                    </>
                  }
                />
              }
            >
              <Show
                when={previewMode() === "changes"}
                fallback={
                  <Show when={!contentLoading()} fallback={<Loading rows={8} lines={1} />}>
                    <Show
                      when={selectedVersionData()}
                      fallback={
                        <Failed
                          illustration={<Illustration name="error" />}
                          text={t().versionNotLoaded}
                          onRetry={() => void selectedVersion.refresh()}
                        />
                      }
                    >
                      {(data) => (
                        <Show
                          when={data().contentMd?.trim()}
                          fallback={<Empty illustration={<Illustration name="preview" />} text={t().emptyVersionDescription} />}
                        >
                          <Canvas label={selectedVersionMeta() ? formatDate(selectedVersionMeta()!.createdAt) : t().versionPreview}>
                            <VersionContent html={selectedContentHtml()} />
                          </Canvas>
                        </Show>
                      )}
                    </Show>
                  </Show>
                }
              >
                {/* what is compared with what, standing before the diff while it loads, so nothing moves */}
                <Show when={!!comparison() || changesLoading()}>
                  <Bar
                    start={
                      <>
                        <Text type="meta">{t().comparing}</Text>
                        <Show when={comparison()}>
                          {(order) => (
                            <>
                              <Text weight="medium">{order().from}</Text>
                              <Text muted>→</Text>
                              <Text weight="medium">{order().to}</Text>
                            </>
                          )}
                        </Show>
                      </>
                    }
                    end={
                      <Show when={!changesLoading() && diffSummary().hasChanges}>
                        <Text type="meta">
                          +{diffSummary().added} −{diffSummary().removed}
                        </Text>
                      </Show>
                    }
                  />
                </Show>
                <Show when={!changesLoading()} fallback={<Loading rows={8} lines={1} />}>
                  <Show
                    when={!changesFailed()}
                    fallback={
                      <Failed
                        illustration={<Illustration name="error" />}
                        text={t().comparisonNotLoaded}
                        onRetry={() => void Promise.allSettled([selectedVersion.refresh(), comparisonVersion.refresh()])}
                      />
                    }
                  >
                    <Show
                      when={diffSummary().hasChanges}
                      fallback={<Empty illustration={<Illustration name="done" />} text={t().noDifferencesDescription} />}
                    >
                      <Canvas label={t().changes}>
                        <VersionDiff rows={diffRows()} />
                      </Canvas>
                    </Show>
                  </Show>
                </Show>
              </Show>
            </Pane>
          </Show>
        </Pane.Split>
      </Workspace>
    </>
  );
}
