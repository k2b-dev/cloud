import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  confirm,
  Empty,
  Illustration,
  Inline,
  Notice,
  Pane,
  Row,
  StatusRow,
  Text,
  useToast,
  VirtualList,
  VisuallyHidden,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { noteEmoji, parseNoteIcon } from "../../../lib/note-appearance";
import { mayDeleteOrLockNotes } from "../../../lib/note-delete-permission";
import type { TrashEntry, TrashedNote, TrashPage } from "../../../lib/trash";
import { buildNoteUrl, buildTrashUrl } from "../../params";
import BookCharts from "../_components/book/BookCharts";
import BookMermaid from "../_components/book/BookMermaid";
import { readErrorMessage } from "../_components/settings/utils";
import { type ListingContext, notebookContext } from "../_components/sidebar/listing-context";
import NotebookSidebarBody from "../_components/sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "../_components/sidebar/notebook-sidebar-state";
import { restoreTrashedNote } from "../_components/sidebar/trashed-notes";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../_components/sidebar/workspace-events";
import { notebookWorkspaceMessages } from "../messages";
import { trashMessages } from "./messages";

/** One page of the list; `total` counts the deletions, `notes` also the notes below them. */
type TrashListPage = TrashPage & { page: number; hasNext: boolean };

export type TrashView =
  | { kind: "list"; first: TrashListPage; perPage: number }
  | { kind: "note"; note: Omit<TrashedNote, "contentMd">; html: string };

const CONTENT_ID = "notebook-trash-content";
/** The page of a single note lists nothing. */
const NO_NOTES: TrashListPage = { items: [], total: 0, notes: 0, page: 1, hasNext: false };

/** The trash of a notebook beside the notebook's sidebar: the list of deleted notes, or one of them to read. */
export default function TrashWorkspace(props: { ctx: ListingContext; view: TrashView }) {
  const ctx = notebookContext(props.ctx);
  const locale = useLocale();
  const t = () => trashMessages.resolve([locale()]).t;
  const words = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const toast = useToast();
  const sidebar = useNotebookSidebar({ ctx, current: "trash", graphBack: buildTrashUrl(ctx.notebook.id, ctx.presentationMode) });
  const notebookId = ctx.notebook.id;
  const mayChange = () => mayDeleteOrLockNotes(ctx.permission, sidebar.notebook().noteDeletePermission);
  const titleOf = (note: { title: string }) => note.title || t().untitled;
  const when = (at: string) => dates.formatDateTime(at, ctx.dateConfig);
  const day = (at: string) => dates.formatDate(at, ctx.dateConfig);

  const view = props.view;
  const list = query.createInfinite<string, TrashListPage, number>({
    source: () => notebookId,
    initial: { source: notebookId, pages: [view.kind === "list" ? view.first : NO_NOTES] },
    loadPage: async (source, { cursor = 1, abortSignal }) => {
      const perPage = view.kind === "list" ? view.perPage : 1;
      const response = await apiClient[":id"].trash.$get(
        { param: { id: source }, query: { page: String(cursor), per_page: String(perPage) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(`Trash request returned ${response.status}`);
      const { data, notes, pagination } = await response.json();
      return { items: data, notes, total: pagination.total, page: cursor, hasNext: pagination.has_next };
    },
    getNextCursor: (page) => (page.hasNext ? page.page + 1 : null),
  });
  /** Every loaded row once: a deletion between two pages moves a row from the end of one to the start of the next. */
  const items = createMemo(() => [...new Map(list.pages().flatMap((page) => page.items.map((item) => [item.id, item]))).values()]);
  const notes = () => list.pages().at(-1)?.notes ?? 0;
  const loading = () => list.loading() || list.refreshing() || list.loadingMore();
  /** Whether the last failure was that of a next page: the end of the list says so itself, with a way to try again. */
  const moreFailed = createMemo<boolean>((failed) => list.loadingMore() || (!!list.error() && failed), false);

  const onWorkspaceEvent = (raw: Event) => {
    const { event } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
    if (event.notebookId !== notebookId || (event.type !== "note.deleted" && event.type !== "workspace.invalidated")) return;
    if (view.kind === "list") return void list.refresh();
    // Somebody restored the note or deleted it for good: the page shows what the address holds now.
    void apiClient[":id"].trash[":noteId"]
      .$get({ param: { id: notebookId, noteId: view.note.id } })
      .then((response) => {
        if (response.status === 404 && !leaving) void refreshCurrentPath();
      })
      .catch(() => undefined);
  };
  onMount(() => {
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    onCleanup(() => window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent));
  });

  let leaving = false;
  const noteHref = (id: string) => buildNoteUrl(notebookId, id, ctx.presentationMode);
  const restore = mutation.create({
    mutation: (note: { id: string }) => restoreTrashedNote({ notebookId, noteId: note.id, failed: words().failedRestoreNote }),
    onSuccess: async (restored) => {
      if (view.kind === "note") {
        leaving = true;
        sidebar.actions.rememberRestored(restored);
        await swapPage(noteHref(view.note.id));
        return;
      }
      const message = restored.movedToTop ? words().noteRestoredToTop(restored) : words().noteRestored(restored);
      toast(message, { status: "ok" });
      await Promise.all([list.refresh(), sidebar.refreshWorkspace()]);
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const remove = mutation.create({
    onBefore: async (note: TrashEntry, { cancel }) => {
      const agreed = await confirm({
        title: t().deleteForGood,
        description: t().deleteConfirm({ title: titleOf(note), subnotes: note.subnotes }),
        confirm: t().deleteForGood,
        danger: true,
      });
      if (!agreed) cancel();
    },
    mutation: async (note: TrashEntry) => {
      const response = await apiClient[":id"].trash[":noteId"].$delete({ param: { id: notebookId, noteId: note.id } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().deleteFailed));
    },
    onSuccess: async () => {
      if (view.kind === "note") {
        leaving = true;
        await swapPage(sidebar.trashHref());
        return;
      }
      await Promise.all([list.refresh(), sidebar.refreshSnapshot()]);
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const busy = () => restore.loading() || remove.loading() || remove.status() === "pending";

  const deleted = (entry: TrashEntry) => t().deleted({ name: entry.deletedBy, when: when(entry.deletedAt) });
  const gone = (entry: TrashEntry) => t().gone({ when: day(entry.expiresAt) });
  const symbol = (entry: TrashEntry) => {
    const icon = parseNoteIcon(entry.icon);
    return icon?.kind === "sign" ? icon.name : "file-text";
  };

  return (
    <>
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={ctx.notebook.name} />
      <Workspace sidebar={<NotebookSidebarBody sidebar={sidebar} current="trash" />}>
        {view.kind === "list" ? (
          <Pane
            label={t().trash}
            status={
              <Show when={notes() > 0}>
                <StatusRow loading={loading() || busy()} lead={t().summary({ notes: notes() })} />
              </Show>
            }
            above={
              <>
                <Show when={!mayChange()}>
                  <Notice tone="neutral">{t().adminOnly}</Notice>
                </Show>
                <Show when={list.error() && !moreFailed()}>
                  <Notice tone="bad" actions={[{ label: words().retry, onClick: () => void list.refresh() }]}>
                    {t().notLoaded}
                  </Notice>
                </Show>
              </>
            }
          >
            <VisuallyHidden as="h1">{t().trash}</VisuallyHidden>
            <Show when={items().length > 0} fallback={<Empty illustration={<Illustration name="done" />} text={t().empty} />}>
              <VirtualList
                label={t().trash}
                lines={2}
                rowHeight="auto"
                restoreKey={`notebooks-trash-${notebookId}`}
                items={items()}
                rowKey={(entry) => entry.id}
                paging={list}
                row={(entry) => (
                  <Row
                    icon={symbol(entry())}
                    lines={[
                      [noteEmoji(entry().icon), titleOf(entry())].filter(Boolean).join(" "),
                      // On a phone the day it is gone for good takes a line of its own instead of being cut.
                      <Inline flow="facts">
                        <Text>{deleted(entry())}</Text>
                        <Text>{gone(entry())}</Text>
                      </Inline>,
                    ]}
                    meta={entry().subnotes > 0 ? t().subnotes({ count: entry().subnotes }) : undefined}
                    href={noteHref(entry().id)}
                    end={
                      mayChange() ? (
                        <>
                          <Button
                            variant="ghost"
                            icon="arrow-back-up"
                            label={t().restoreNote({ title: titleOf(entry()) })}
                            disabled={busy()}
                            onClick={() => void restore.mutate(entry())}
                          />
                          <Button
                            variant="ghost"
                            icon="trash"
                            danger
                            label={t().deleteNoteForGood({ title: titleOf(entry()) })}
                            disabled={busy()}
                            onClick={() => void remove.mutate(entry())}
                          />
                        </>
                      ) : undefined
                    }
                  />
                )}
              />
            </Show>
          </Pane>
        ) : (
          <Pane
            label={titleOf(view.note)}
            above={
              <Notice
                tone="warn"
                icon="trash"
                title={t().inTrash}
                actions={
                  !mayChange()
                    ? undefined
                    : view.note.entry.id !== view.note.id
                      ? [{ label: t().openParent({ title: titleOf(view.note.entry) }), href: noteHref(view.note.entry.id) }]
                      : [
                          { label: t().restore, disabled: busy(), onClick: () => void restore.mutate(view.note) },
                          { label: t().deleteForGood, danger: true, disabled: busy(), onClick: () => void remove.mutate(view.note.entry) },
                        ]
                }
              >
                {[
                  `${deleted(view.note.entry)} · ${gone(view.note.entry)}.`,
                  view.note.entry.id !== view.note.id && t().withParent({ title: titleOf(view.note.entry) }),
                  !mayChange() && t().adminOnly,
                ]
                  .filter(Boolean)
                  .join(" ")}
              </Notice>
            }
          >
            <Canvas label={titleOf(view.note)} height="fill">
              <div class="notebook-document-surface notebook-book-document nb-book">
                <div class="notebook-book-main" data-scroll-preserve={`notebook-trash-${view.note.id}`}>
                  <div class="nb-book-col">
                    <Show
                      when={view.html}
                      fallback={
                        <article class="notebook-book-content">
                          <h1>{titleOf(view.note)}</h1>
                          <p>{t().noText}</p>
                        </article>
                      }
                    >
                      <article data-print-region="" id={CONTENT_ID} class="notebook-book-content" innerHTML={view.html} />
                    </Show>
                    <Show when={view.note.children.length > 0}>
                      <nav class="notebook-book-content" aria-label={t().below}>
                        <h2>{t().below}</h2>
                        <ul>
                          <For each={view.note.children}>
                            {(child) => (
                              <li>
                                <a href={noteHref(child.id)}>{titleOf(child)}</a>
                              </li>
                            )}
                          </For>
                        </ul>
                      </nav>
                    </Show>
                  </div>
                  <BookMermaid rootId={CONTENT_ID} />
                  <BookCharts rootId={CONTENT_ID} />
                </div>
              </div>
            </Canvas>
          </Pane>
        )}
      </Workspace>
    </>
  );
}
