import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  confirm,
  Empty,
  Illustration,
  List,
  Notice,
  Pane,
  Row,
  StatusRow,
  useToast,
  VisuallyHidden,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { noteEmoji, parseNoteIcon } from "../../../lib/note-appearance";
import { mayDeleteOrLockNotes } from "../../../lib/note-delete-permission";
import type { TrashEntry, TrashedNote } from "../../../lib/trash";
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

export type TrashView =
  | { kind: "list"; items: TrashEntry[]; total: number; notes: number; perPage: number }
  | { kind: "note"; note: Omit<TrashedNote, "contentMd">; html: string };

const CONTENT_ID = "notebook-trash-content";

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
  const first = view.kind === "list" ? view : { items: [], total: 0, notes: 0, perPage: 1 };
  const [list, setList] = createSignal({ items: first.items, total: first.total, notes: first.notes });
  const [failed, setFailed] = createSignal<"refresh" | "more" | null>(null);
  const [loading, setLoading] = createSignal(false);
  let request: AbortController | undefined;

  /** Reads as many pages as needed for at least `rows` rows; a newer request replaces one still running. */
  const load = async (rows: number, failure: "refresh" | "more") => {
    request?.abort();
    const current = new AbortController();
    request = current;
    setLoading(true);
    try {
      const items: TrashEntry[] = [];
      for (let page = 1; ; page++) {
        const response = await apiClient[":id"].trash.$get(
          { param: { id: notebookId }, query: { page: String(page), per_page: String(first.perPage) } },
          { init: { signal: current.signal } },
        );
        if (!response.ok) throw new Error(`Trash request returned ${response.status}`);
        const body = await response.json();
        if (current.signal.aborted) return;
        items.push(...body.data);
        if (items.length >= rows || !body.pagination.has_next) {
          setList({ items, total: body.pagination.total, notes: body.notes });
          break;
        }
      }
      setFailed(null);
    } catch {
      if (!current.signal.aborted) setFailed(failure);
    } finally {
      if (request === current) setLoading(false);
    }
  };
  const refresh = () => load(Math.max(list().items.length, first.perPage), "refresh");
  const showMore = () => load(list().items.length + first.perPage, "more");

  onMount(() => {
    const onWorkspaceEvent = (raw: Event) => {
      const { event } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      if (event.notebookId !== notebookId || (event.type !== "note.deleted" && event.type !== "workspace.invalidated")) return;
      if (view.kind === "list") return void refresh();
      // Somebody restored the note or deleted it for good: the page shows what the address holds now.
      void apiClient[":id"].trash[":noteId"]
        .$get({ param: { id: notebookId, noteId: view.note.id } })
        .then((response) => {
          if (response.status === 404 && !leaving) void refreshCurrentPath();
        })
        .catch(() => undefined);
    };
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    onCleanup(() => {
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      request?.abort();
    });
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
      await Promise.all([refresh(), sidebar.refreshWorkspace()]);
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
      await Promise.all([refresh(), sidebar.refreshSnapshot()]);
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const busy = () => restore.loading() || remove.loading() || remove.status() === "pending";

  const facts = (entry: TrashEntry) =>
    `${t().deleted({ name: entry.deletedBy, when: when(entry.deletedAt) })} · ${t().gone({ when: day(entry.expiresAt) })}`;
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
            scrollKey={`notebooks-trash-${notebookId}`}
            status={
              <Show when={list().notes > 0}>
                <StatusRow loading={loading() || busy()} lead={t().summary({ notes: list().notes })} />
              </Show>
            }
            above={
              <>
                <Show when={!mayChange()}>
                  <Notice tone="neutral">{t().adminOnly}</Notice>
                </Show>
                <Show when={failed()}>
                  {(what) => (
                    <Notice
                      tone="bad"
                      actions={[{ label: words().retry, onClick: () => void (what() === "more" ? showMore() : refresh()) }]}
                    >
                      {what() === "more" ? t().moreNotLoaded : t().notLoaded}
                    </Notice>
                  )}
                </Show>
              </>
            }
          >
            <VisuallyHidden as="h1">{t().trash}</VisuallyHidden>
            <Show when={list().items.length > 0} fallback={<Empty illustration={<Illustration name="done" />} text={t().empty} />}>
              <List label={t().trash}>
                <For each={list().items}>
                  {(entry) => (
                    <Row
                      icon={symbol(entry)}
                      lines={[[noteEmoji(entry.icon), titleOf(entry)].filter(Boolean).join(" "), facts(entry)]}
                      meta={entry.subnotes > 0 ? t().subnotes({ count: entry.subnotes }) : undefined}
                      href={noteHref(entry.id)}
                      end={
                        mayChange() ? (
                          <>
                            <Button
                              variant="ghost"
                              icon="arrow-back-up"
                              label={t().restoreNote({ title: titleOf(entry) })}
                              disabled={busy()}
                              onClick={() => void restore.mutate(entry)}
                            />
                            <Button
                              variant="ghost"
                              icon="trash"
                              label={t().deleteNoteForGood({ title: titleOf(entry) })}
                              disabled={busy()}
                              onClick={() => void remove.mutate(entry)}
                            />
                          </>
                        ) : undefined
                      }
                    />
                  )}
                </For>
              </List>
              <Show when={list().items.length < list().total}>
                <Button variant="ghost" icon="chevron-down" disabled={loading()} onClick={() => void showMore()}>
                  {t().showMore}
                </Button>
              </Show>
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
                  `${facts(view.note.entry)}.`,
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
