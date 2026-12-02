import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Chip,
  Empty,
  Failed,
  Inline,
  Loading,
  Mark,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  type Person,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { diffLines } from "diff";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { renderNotebookBook } from "@/lib/book-renderer";
import { buildNoteUrl, buildVersionsUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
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
type VersionData = { contentMd: string | null; yjsSnapshot: string };
type LoadedVersionData = { source: string; data: VersionData };
type ComparisonTarget = { id: string; label: string; createdAt: string | null };
type PreviewMode = "content" | "changes";

export type VersionsWorkspaceProps = {
  ctx: NotebookContext;
  noteId: string;
  noteTitle: string;
  /** The note's symbol, in the head's sign. */
  noteIcon?: string | null;
  /** When the note was made, for the head's meta line; absent when the page has no note row. */
  noteCreatedAt?: string;
  isLocked: boolean;
  currentContentMd: string | null;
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
  const listUrl = () => buildVersionsUrl(notebookId(), props.noteId);
  const versionUrl = (id: string) => `${listUrl()}&${VERSION_PARAM}=${encodeURIComponent(id)}`;
  const sidebar = useNotebookSidebar({
    ctx: props.ctx,
    graphBack: props.initialVersionId ? versionUrl(props.initialVersionId) : listUrl(),
  });

  const currentTarget = (): ComparisonTarget => ({ id: CURRENT_ID, label: t().currentNote, createdAt: null });
  const [selectedVersionId, setSelectedVersionId] = createSignal<string | null>(props.initialVersionId);
  const [comparisonTarget, setComparisonTarget] = createSignal<ComparisonTarget>(currentTarget());
  const [previewMode, setPreviewMode] = createSignal<PreviewMode>("content");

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
  const olderVersionsFailed = createMemo<boolean>(
    (failed) => Boolean(versionPages.error()) || (versionPages.loadingMore() && failed),
    false,
  );
  const olderVersionsError = createMemo((message: string) => versionPages.error()?.message ?? message, t().versionsCouldNotLoad);

  const loadVersionData = async (source: string, abortSignal: AbortSignal): Promise<LoadedVersionData> => {
    if (source === CURRENT_ID) return { source, data: { contentMd: props.currentContentMd, yjsSnapshot: "" } };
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
    source: () => comparisonTarget().id,
    enabled: () => previewMode() === "changes",
    load: (source, { abortSignal }) => loadVersionData(source, abortSignal),
  });
  const selectedVersionData = createMemo(() => {
    const loaded = selectedVersion.data();
    return loaded?.source === selectedVersionId() ? loaded.data : null;
  });
  const comparisonVersionData = createMemo(() => {
    const loaded = comparisonVersion.data();
    return loaded?.source === comparisonTarget().id ? loaded.data : null;
  });
  const contentLoading = () => selectedVersion.loading() || selectedVersion.refreshing();
  const changesLoading = () => contentLoading() || comparisonVersion.loading() || comparisonVersion.refreshing();
  const changesFailed = () => !!selectedVersion.error() || !!comparisonVersion.error();

  // ── The open version, in the address ──

  const open = (versionId: string | null) => {
    if (versionId && comparisonTarget().id === versionId) setComparisonTarget(currentTarget());
    setSelectedVersionId(versionId);
  };
  onMount(() => {
    // Back and forward move between open versions; the address says which.
    const onPop = () => open(new URLSearchParams(window.location.search).get(VERSION_PARAM));
    window.addEventListener("popstate", onPop);
    onCleanup(() => window.removeEventListener("popstate", onPop));
  });

  const formatDate = (iso: string) => dates.formatDateTime(iso, props.dateConfig);
  const selectedVersionMeta = () => versions().find((version) => version.id === selectedVersionId()) ?? null;

  // ── Comparison ──

  /** Versions in time order, with a comparison target from further back that the list has not loaded. */
  const orderVersions = () => {
    const target = comparisonTarget();
    return target.createdAt && !versions().some((version) => version.id === target.id)
      ? [...versions(), { id: target.id, createdAt: target.createdAt }]
      : versions();
  };
  const comparison = createMemo(() => {
    const selectedId = selectedVersionId();
    if (!selectedId) return null;
    const target = comparisonTarget();
    const { fromId, toId } = orderComparison(selectedId, target.id, orderVersions(), CURRENT_ID);
    const labelFor = (id: string) => {
      if (id === CURRENT_ID) return t().currentNote;
      if (id === target.id) return target.label;
      const version = versions().find((entry) => entry.id === id);
      return version ? formatDate(version.createdAt) : t().unknownVersion;
    };
    return { from: labelFor(fromId), fromId, to: labelFor(toId), toId };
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
  // k2b-ui gap: Menu has no search, so the 100 versions are a plain list; lane N's `Menu search` (#4237) filters them.
  const comparisonChoices = (): MenuEntry[] => [
    {
      title: t().compareWith,
      choice: comparisonTarget().id,
      onChoose: (id) => {
        const version = comparisonCandidates().find((entry) => entry.id === id);
        setComparisonTarget(version ? { id, label: formatDate(version.createdAt), createdAt: version.createdAt } : currentTarget());
      },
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

  // A version reads as Book does: note, heading and attachment links are references, and a query shows its definition.
  const selectedContentHtml = createMemo(
    () =>
      renderNotebookBook({
        markdown: selectedVersionData()?.contentMd ?? "",
        notebookId: notebookId(),
        noteId: props.noteId,
        locale: locale(),
        querySource: true,
      }).html,
  );

  // ── Restore ──

  const restoreMut = mutations.create<{ previousVersionId: string | null }, string>({
    mutation: (versionId) =>
      restoreVersionInPlace({ notebookId: notebookId(), noteId: props.noteId, versionId, failed: t().restoreFailed }),
    onSuccess: ({ previousVersionId }) => {
      rememberRestoredVersion(props.noteId, previousVersionId);
      // Write mode shows the restore live and lets Undo arrive the same way; Book and Read-only would show neither.
      navigateTo(buildNoteUrl(notebookId(), props.noteId, "write"));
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
    onSuccess: (copy) => navigateTo(buildNoteUrl(notebookId(), copy.id)),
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

  /** The versions by the day they were saved, newest first: a day is a group, a version its time and its people. */
  const versionDays = () => {
    const days: { day: string; versions: NoteVersion[] }[] = [];
    for (const version of versions()) {
      const day = dates.formatDate(version.createdAt, props.dateConfig);
      const last = days.at(-1);
      if (last?.day === day) last.versions.push(version);
      else days.push({ day, versions: [version] });
    }
    return days;
  };
  /** Everyone who changed the loaded versions, the latest first, each once. */
  const people = createMemo(() => {
    const byId = new Map<string, Person>();
    for (const version of versions())
      for (const one of version.contributors ?? []) if (!byId.has(one.id)) byId.set(one.id, contributor(one));
    return [...byId.values()];
  });
  const total = () => pagination()?.total ?? initialTotal();
  const newest = () => versions()[0]?.createdAt;
  /** Under the open version's time: who saved it, and against the live note while its changes show ("· gegenüber jetzt"). */
  const versionByline = () => {
    const version = selectedVersionMeta();
    const names = version ? contributorNames(version) : "";
    const versus = previewMode() === "changes" && comparisonTarget().id === CURRENT_ID ? t().versusNow : "";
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
        detailEmpty={{ icon: "file-search", text: t().selectVersionDescription }}
        // The note's tinted object head as in notebooks-v2-mockup v1, screen 3 (versions.port.css `.nb-vhead`): its sign,
        // its name as the page's heading, one meta line, three facts and the note's views; the versions are a view of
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
                  <p class="nb-ometa">
                    <span class="nb-wide">
                      {props.noteCreatedAt
                        ? t().versionsMeta({
                            notebook: props.ctx.notebook.name,
                            date: dates.formatDate(props.noteCreatedAt, props.dateConfig),
                          })
                        : `${t().versions} · ${props.ctx.notebook.name}`}
                    </span>
                    <span class="nb-narrow">
                      {[
                        t().savedVersionsCount({ count: total() }),
                        pagination()?.has_next || people().length === 0 ? "" : t().byPeople({ count: people().length }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </p>
                </div>
                <Show when={total() > 0}>
                  <dl class="nb-facts">
                    <div>
                      <dt>{t().versions}</dt>
                      <dd>{new Intl.NumberFormat(locale()).format(total())}</dd>
                    </div>
                    <Show when={people().length > 0}>
                      <div>
                        <dt>{t().versionsBy}</dt>
                        <dd>
                          <Avatar.Stack people={people()} />
                        </dd>
                      </div>
                    </Show>
                    <Show when={newest()}>
                      {(at) => (
                        <div>
                          <dt>{t().versionsLast}</dt>
                          <dd>{dates.formatDateTimeRelative(at(), props.dateConfig)}</dd>
                        </div>
                      )}
                    </Show>
                  </dl>
                </Show>
              </div>
              <nav class="nb-otabs" aria-label={t().noteViews}>
                <a href={buildNoteUrl(notebookId(), props.noteId)}>{t().note}</a>
                <a href={listUrl()} aria-current="page">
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
                    <Show when={versionPages.loading()} fallback={<Empty icon="history" text={t().noVersions} />}>
                      <Loading rows={6} lines={2} />
                    </Show>
                  }
                >
                  <Failed text={t().versionsCouldNotLoad} onRetry={() => void versionPages.refresh()} />
                </Show>
              }
            >
              {/* Ported from cloud-dev/notebooks-v2-mockup v1, screen 3 (versions.port.css): the versions by day, a day head
                  with its count, then a row per version with the first person's face, the time in bold and who changed
                  the note. A plain click opens a version in place and puts it in the address. */}
              <Canvas label={t().savedVersions}>
                <div class="nb-versions">
                  <For each={versionDays()}>
                    {(group) => (
                      <section class="nb-vgroup" aria-label={group.day}>
                        <h3 class="nb-vday">
                          {group.day} <em>{group.versions.length}</em>
                        </h3>
                        <For each={group.versions}>
                          {(version) => (
                            <a
                              class="nb-vr"
                              href={versionUrl(version.id)}
                              aria-current={selectedVersionId() === version.id ? "true" : undefined}
                              onClick={(event) => {
                                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                                event.preventDefault();
                                open(version.id);
                                window.history.pushState({}, "", versionUrl(version.id));
                              }}
                            >
                              <Show when={version.contributors?.[0]} fallback={<i class="ti ti-history nb-vicon" aria-hidden="true" />}>
                                {(person) => <Avatar {...contributor(person())} decorative />}
                              </Show>
                              <span class="nb-vt">{dates.formatTime(version.createdAt, props.dateConfig)}</span>
                              <span class="nb-vm">
                                {contributorNames(version) || dates.formatDateTimeRelative(version.createdAt, props.dateConfig)}
                              </span>
                            </a>
                          )}
                        </For>
                      </section>
                    )}
                  </For>
                  <Show when={versionPages.loadingMore()}>
                    <div class="nb-vmore">
                      <span class="sr-only" role="status" aria-live="polite">
                        {t().loadingMore}
                      </span>
                      <div aria-hidden="true">
                        <For
                          each={Array.from({
                            length: Math.max(1, Math.min(versionPages.pages().at(-1)?.data.length ?? 1, total() - versions().length)),
                          })}
                        >
                          {() => (
                            <div class="nb-vr nb-vr-loading">
                              <span class="nb-vface" />
                              <span class="nb-vt">
                                <span class="nb-vbar">00:00</span>
                              </span>
                              <span class="nb-vm">
                                <span class="nb-vbar" />
                              </span>
                            </div>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                </div>
              </Canvas>
              {/* An older page that failed keeps the loaded versions and says so after them, with the retry. */}
              <Show when={olderVersionsFailed()}>
                <Notice
                  tone="bad"
                  actions={[
                    {
                      label: t().retry,
                      icon: "refresh",
                      onClick: () => void versionPages.loadMore(),
                    },
                  ]}
                >
                  {olderVersionsError()}
                </Notice>
              </Show>
              <Show when={pagination()?.has_next && !olderVersionsFailed() && !versionPages.loadingMore()}>
                <Bar end={<Button onClick={() => void versionPages.loadMore()}>{t().loadMore}</Button>} />
              </Show>
            </Show>
          </Pane>
          <Show when={selectedVersionId()}>
            <Pane
              detail
              label={t().versionPreview}
              back={{
                label: t().savedVersions,
                href: listUrl(),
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
                          onClick: () => setPreviewMode("content"),
                        },
                        {
                          label: t().changes,
                          icon: "git-compare",
                          current: previewMode() === "changes",
                          onClick: () => setPreviewMode("changes"),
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
                      fallback={<Failed text={t().versionRequestFailed} onRetry={() => void selectedVersion.refresh()} />}
                    >
                      {(data) => (
                        <Show when={data().contentMd?.trim()} fallback={<Empty icon="file-off" text={t().emptyVersionDescription} />}>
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
                <Show when={comparison()}>
                  {(order) => (
                    <Bar
                      start={
                        <>
                          <Text type="meta">{t().comparing}</Text>
                          <Text weight="medium">{order().from}</Text>
                          <Text muted>→</Text>
                          <Text weight="medium">{order().to}</Text>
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
                  )}
                </Show>
                <Show when={!changesLoading()} fallback={<Loading rows={8} lines={1} />}>
                  <Show
                    when={!changesFailed()}
                    fallback={
                      <Failed
                        text={t().comparisonRequestFailed}
                        onRetry={() => void Promise.allSettled([selectedVersion.refresh(), comparisonVersion.refresh()])}
                      />
                    }
                  >
                    <Show when={diffSummary().hasChanges} fallback={<Empty icon="check" text={t().noDifferencesDescription} />}>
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
