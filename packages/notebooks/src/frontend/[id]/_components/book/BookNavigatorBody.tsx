import { swapPage } from "@k2b/ssr/nav";
import { AppWorkspace, Button, createNavigation, type NavigationItem, NoticeCard, Placeholder, useLocale } from "@k2b/ui";
import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { bookPager, previousBookLevels } from "../../../../lib/book-pager";
import { noteEmoji, noteSignClass } from "../../../../lib/note-appearance";
import { withPresentationMode } from "../../../../lib/presentation-url";
import type { SidebarLevel, SidebarTreeState } from "../../../../lib/sidebar-tree";
import { buildGraphUrl, buildNoteUrl, buildTagPageUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { focusTreeRow } from "../sidebar/NoteTree";
import { createNotebookSwitcher } from "../sidebar/notebook-switcher";
import { createSidebarTree, type SidebarTree } from "../sidebar/sidebar-tree";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import {
  answerBookState,
  BOOK_PAGER_EVENT,
  BOOK_SNAPSHOT_EVENT,
  type BookMetadata,
  type BookPagerDetail,
  requestBookNavigation,
  requestBookState,
} from "./book-state";
import { bookMessages } from "./messages";

export type BookTreeNode = { id: string; title: string; children: BookTreeNode[] };
export type BookNavigatorProps = {
  userId?: string;
  notebookId: string;
  notebookName: string;
  notebookIcon: string | null;
  selectedNoteId: string | null;
  /** The levels of the reading order on arrival: the way to the open page and its own sub-pages. */
  navigation: SidebarTreeState & { previousLevels?: SidebarLevel[] };
  tags: { tag: string; count: number }[];
  /** The current Book address; Write keeps its query (sidebar filters) and only switches the mode. */
  currentHref: string;
  canWrite?: boolean;
  locked?: boolean;
  /** The notebook navigation preference: a hidden contents list renders no page titles at all. */
  navigationHidden?: boolean;
  /** The Book page this navigation stands beside, when it is its footer item; the open note then is not the current page. */
  current?: "graph";
  /** While the graph shows: the page it opened from, which its Links item keeps. */
  graphBack?: string;
  /** The way into the workspace at the top; Book's own head offers the views instead. On by default. */
  workspaceEntry?: boolean;
};

/** A page's title; a page whose symbol is an emoji shows it first, in the place of the row's icon. */
const BookRowLabel = (props: { title: string; emoji: string | null }) => (
  <Show when={props.emoji} fallback={props.title}>
    <span class="flex min-w-0 items-center gap-1.5">
      <span class="nb-row-emoji" aria-hidden="true">
        {props.emoji}
      </span>
      <span class="k2b-truncate-fade">{props.title}</span>
    </span>
  </Show>
);

/**
 * One level of the reading order as far as it is loaded, with rows that load earlier or more pages. A branch that has
 * not loaded yet says so in its place.
 */
function BookTreeLevel(props: { parentId: string | null; tree: SidebarTree; notebookId: string }) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const level = () => props.tree.level(props.parentId);
  const items = () => level()?.items ?? [];
  const key = () => props.parentId ?? "";
  const later = () => {
    const loaded = level();
    return loaded ? loaded.total - loaded.offset - loaded.items.length : 0;
  };
  return (
    <Show
      when={level()}
      fallback={<AppWorkspace.NavTree.Item id={`loading:${key()}`} label={t().loadingPages} icon="ti ti-loader-2 animate-spin" disabled />}
    >
      <Show when={(level()?.offset ?? 0) > 0}>
        <AppWorkspace.NavTree.Item
          id={`earlier:${key()}`}
          label={t().earlierPages({ count: level()!.offset })}
          icon={props.tree.isPending(props.parentId) ? "ti ti-loader-2 animate-spin" : "ti ti-chevrons-up"}
          class="notebook-tree-more"
          onSelect={() => {
            const shown = items().length;
            void props.tree
              .showEarlier(props.parentId)
              .then(() => focusTreeRow(items()[items().length - shown - 1]?.id))
              .catch(() => undefined);
          }}
        />
      </Show>
      <For each={items()}>
        {(node) => (
          <AppWorkspace.NavTree.Item
            id={node.id}
            // the reading order lists its chapters by name (cloud-dev/notebooks-v2-mockup v1, screen 6); a chapter that
            // carries a symbol of its own shows it (notebooks-editor-pill v4)
            label={<BookRowLabel title={node.title} emoji={noteEmoji(node.icon)} />}
            icon={node.icon && !noteEmoji(node.icon) ? noteSignClass(node.icon, "ti ti-file-text") : undefined}
            href={withPresentationMode(buildNoteUrl(props.notebookId, node.id), "book")}
            hasChildren={node.hasChildren}
          >
            <Show when={node.hasChildren && props.tree.isExpanded(node.id)}>
              <BookTreeLevel parentId={node.id} tree={props.tree} notebookId={props.notebookId} />
            </Show>
          </AppWorkspace.NavTree.Item>
        )}
      </For>
      <Show when={later() > 0}>
        <AppWorkspace.NavTree.Item
          id={`more:${key()}`}
          label={t().morePages({ count: later() })}
          icon={props.tree.isPending(props.parentId) ? "ti ti-loader-2 animate-spin" : "ti ti-chevrons-down"}
          class="notebook-tree-more"
          onSelect={() => {
            const shown = items().length;
            void props.tree
              .showMore(props.parentId)
              .then(() => focusTreeRow(items()[shown]?.id))
              .catch(() => undefined);
          }}
        />
      </Show>
    </Show>
  );
}

/**
 * The state of Book's navigation: the reading order a level at a time, the tags, the way into the workspace and the
 * graph, and the phone menu. Reading navigation deliberately has no dependency on the editor or inspector.
 */
export function useBookNavigator(props: BookNavigatorProps) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const workspaceText = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [state, setState] = createSignal(props);
  // The reading order a level at a time, as the workspace sidebar loads it.
  const tree = createSidebarTree({ notebookId: () => props.notebookId, initial: props.navigation, sort: () => "title", book: true });
  const [previousLevels, setPreviousLevels] = createSignal<SidebarLevel[]>(props.navigation.previousLevels ?? []);
  const [previousFailed, setPreviousFailed] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  /** One press repairs both: the levels that could not load, then the pages only Back needs. */
  const retryNavigation = async () => {
    if (tree.error()) await tree.refresh().catch(() => undefined);
    if (previousFailed()) setRetry((n) => n + 1);
  };
  // Opening unrelated branches or preloading Next leaves the same request and its answer in place.
  const needed = createMemo(() => {
    const id = state().selectedNoteId;
    let key = "";
    bookPager(tree.levels(), id, previousLevels(), (parent, offset) => {
      key = JSON.stringify([id, parent, offset]);
    });
    return key;
  });
  createEffect(() => {
    retry();
    const key = needed();
    const id = untrack(state).selectedNoteId;
    const levels = untrack(tree.levels);
    setPreviousFailed(false);
    if (!key) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    void previousBookLevels(levels, id, tree.readPage, () => stale)
      .then((extra) => {
        if (!stale) setPreviousLevels(extra);
      })
      .catch(() => {
        if (!stale) setPreviousFailed(true);
      });
  });
  let lastPlace: BookPagerDetail | undefined;
  const sendPlace = () => {
    const selectedNoteId = state().selectedNoteId;
    const detail: BookPagerDetail = { selectedNoteId, pager: bookPager(tree.levels(), selectedNoteId, previousLevels()) };
    if (needed() && detail.pager && lastPlace?.selectedNoteId === selectedNoteId) {
      detail.pager.previous = lastPlace.pager?.previous ?? null;
    }
    lastPlace = detail;
    window.dispatchEvent(new CustomEvent<BookPagerDetail>(BOOK_PAGER_EVENT, { detail }));
  };
  // A page load also unfolds the open note, so its sub-notes stay reachable before or without JavaScript.
  // After that, folding belongs to the reader: opening another note only reveals it, and its own
  // sub-notes and every later snapshot of the same note (live refreshes) leave the folds as they are.
  onMount(() => {
    const update = (event: Event) => {
      const next = (event as CustomEvent<BookMetadata>).detail;
      const opened = next.selectedNoteId !== state().selectedNoteId;
      batch(() => {
        if (opened) setPreviousLevels([]);
        setState({ ...props, ...next, currentHref: next.href });
      });
      if (opened && next.selectedNoteId) void tree.reveal(next.selectedNoteId).catch(() => undefined);
    };
    // A change in the notebook reads the open levels again; the article refreshes on its own.
    const onWorkspaceEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      if (detail.event.notebookId !== props.notebookId) return;
      if (detail.event.type === "note.comments.changed" || detail.event.type === "note.favorite.changed") return;
      const current = previousLevels();
      detail.cover(
        tree.refresh(false, {
          levels: current,
          receive: (windows) => {
            if (previousLevels() === current) setPreviousLevels(windows.filter((window) => window.items.length));
          },
        }),
      );
    };
    window.addEventListener(BOOK_SNAPSHOT_EVENT, update);
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    onCleanup(answerBookState(sendPlace));
    requestBookState();
    onCleanup(() => {
      window.removeEventListener(BOOK_SNAPSHOT_EVENT, update);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    });
  });
  // The way on from the open page reads its first sub-page: a page opened in place loads them without unfolding its
  // branch. A failed load waits for the reader's Retry, so it never repeats on its own.
  createEffect(() => {
    const id = state().selectedNoteId;
    if (!id || tree.error() || !tree.findNote(id)?.hasChildren || tree.level(id) || tree.isPending(id)) return;
    void tree.preload(id).catch(() => undefined);
  });
  // Book's chapter line and its Back / Next cards follow the levels this navigation holds (BookPager).
  createEffect(sendPlace);
  // The graph starts from the open note and keeps Book, so its links lead into Book; Close returns to the page it opened from.
  const graphHref = () =>
    buildGraphUrl(props.notebookId, state().selectedNoteId, "book", props.current === "graph" ? props.graphBack : state().currentHref);
  const currentNoteId = () => (props.current === "graph" ? null : state().selectedNoteId);
  // A writer leaves Book from the top of the navigation: an unlocked note opens in Write, the
  // same target as the floating edit button; without a note or with a locked one, the read-only workspace.
  // Both entries fill the same slot, so switching between them never moves the contents list.
  const workspaceEntry = () => {
    const current = state();
    if (!current.canWrite || props.workspaceEntry === false) return null;
    if (current.selectedNoteId && !current.locked)
      return { label: t().write, icon: "ti ti-pencil", href: withPresentationMode(current.currentHref, "write") };
    return {
      label: t().openWorkspace,
      icon: "ti ti-layout-sidebar",
      href: withPresentationMode(
        current.selectedNoteId ? buildNoteUrl(props.notebookId, current.selectedNoteId) : `/app/notebooks/${props.notebookId}`,
        "readonly",
      ),
    };
  };
  const navigation = () => (
    <>
      <Show when={workspaceEntry()}>
        {(entry) => (
          <AppWorkspace.SidebarItem href={entry().href} icon={entry().icon}>
            {entry().label}
          </AppWorkspace.SidebarItem>
        )}
      </Show>
      {/* the reading order as the mockup names it: chapters, by name alone (cloud-dev/notebooks-v2-mockup v1, screen 6) */}
      <AppWorkspace.SidebarSection title={t().chapters}>
        {/* A level that could not load says so, and Retry reads every open level again. */}
        <Show when={tree.error() || previousFailed()}>
          <NoticeCard role="alert" tone="danger" title={t().navigationFailed}>
            <Button variant="secondary" size="xs" onClick={() => void retryNavigation()}>
              {t().retry}
            </Button>
          </NoticeCard>
        </Show>
        <Show
          when={(tree.level(null)?.total ?? 0) > 0}
          fallback={<Placeholder variant="inline" align="left" icon="ti ti-file-text" description={t().empty} />}
        >
          <AppWorkspace.NavTree
            ariaLabel={t().chapters}
            selectedId={currentNoteId()}
            expandedIds={tree.expandedIds()}
            onExpandedIdsChange={(ids) => {
              const next = new Set(ids);
              const current = new Set(tree.expandedIds());
              for (const id of next) if (!current.has(id)) tree.setOpen(id, true);
              for (const id of current) if (!next.has(id)) tree.setOpen(id, false);
            }}
          >
            <BookTreeLevel parentId={null} tree={tree} notebookId={props.notebookId} />
          </AppWorkspace.NavTree>
        </Show>
      </AppWorkspace.SidebarSection>
      {state().tags.length > 0 && (
        <AppWorkspace.SidebarSection title={t().tags}>
          <For each={state().tags}>
            {(item) => (
              <AppWorkspace.SidebarItem
                href={withPresentationMode(buildTagPageUrl(props.notebookId, item.tag), "book")}
                icon="ti ti-hash"
                meta={item.count}
              >
                {item.tag}
              </AppWorkspace.SidebarItem>
            )}
          </For>
        </AppWorkspace.SidebarSection>
      )}
    </>
  );
  // Reading pages open in the reading shell, so this island and the reader's folds outlive the sheet.
  // An action keeps that request outside the link's view transition; modified clicks still use the URL.
  const readingPage = (href: string) => ({ href, action: `open:${href}` });
  const openReadingPage = (href: string) => {
    if (!requestBookNavigation(href)) void swapPage(href);
  };
  /** One level of the phone sheet as far as it is loaded, with the rows that load earlier or more pages. */
  const levelEntries = (parentId: string | null): NavigationItem[] => {
    const level = tree.level(parentId);
    const key = parentId ?? "";
    const text = t();
    if (!level)
      return [{ id: `loading:${key}`, label: text.loadingPages, icon: "ti ti-loader-2", disabled: true, action: `loading:${key}` }];
    const later = level.total - level.offset - level.items.length;
    return [
      ...(level.offset > 0
        ? [
            {
              id: `earlier:${key}`,
              label: text.earlierPages({ count: level.offset }),
              icon: "ti ti-chevrons-up",
              action: `earlier:${key}`,
              keepOpen: true,
            },
          ]
        : []),
      ...level.items.map((node) => noteEntry(node)),
      ...(later > 0
        ? [
            {
              id: `more:${key}`,
              label: text.morePages({ count: later }),
              icon: "ti ti-chevrons-down",
              action: `more:${key}`,
              keepOpen: true,
            },
          ]
        : []),
    ];
  };
  const noteEntry = (node: { id: string; title: string; hasChildren: boolean; icon?: string | null }): NavigationItem => ({
    id: `note:${node.id}`,
    // by name, as the mockup does, with the chapter's own symbol when it has one
    label: [noteEmoji(node.icon), node.title].filter(Boolean).join(" "),
    icon: node.icon && !noteEmoji(node.icon) ? noteSignClass(node.icon, "ti ti-file-text") : undefined,
    ...readingPage(withPresentationMode(buildNoteUrl(props.notebookId, node.id), "book")),
    active: currentNoteId() === node.id,
    // The sheet shows the same folds as the sidebar tree and hands its toggles back to this island.
    expanded: node.hasChildren ? tree.isExpanded(node.id) : undefined,
    children: node.hasChildren
      ? tree.isExpanded(node.id)
        ? levelEntries(node.id)
        : [{ id: `loading:${node.id}`, label: t().loadingPages, icon: "ti ti-loader-2", disabled: true, action: `loading:${node.id}` }]
      : undefined,
  });
  const switcher = createNotebookSwitcher(
    () => ({ id: props.notebookId, name: state().notebookName, icon: props.notebookIcon }),
    Boolean(props.userId),
  );
  const mobileNavigation = createNavigation({
    switcher,
    items: () => [
      ...[workspaceEntry()].flatMap((entry) => (entry ? [{ id: "workspace", ...entry }] : [])),
      ...(tree.error() || previousFailed()
        ? [{ id: "retry", label: t().retry, description: t().navigationFailed, icon: "ti ti-refresh", action: "retry" }]
        : []),
      { id: "notes", label: t().chapters, children: levelEntries(null) },
      ...(state().tags.length
        ? [
            {
              id: "tags",
              label: t().tags,
              children: state().tags.map((item) => ({
                id: `tag:${item.tag}`,
                label: item.tag,
                icon: "ti ti-hash",
                badge: item.count,
                ...readingPage(withPresentationMode(buildTagPageUrl(props.notebookId, item.tag), "book")),
              })),
            },
          ]
        : []),
      { id: "graph", label: workspaceText().noteLinks, icon: "ti ti-affiliate", href: graphHref(), active: props.current === "graph" },
    ],
    onAction: async (action) => {
      if (action.startsWith("more:") || action.startsWith("earlier:")) {
        const parentId = action.slice(action.indexOf(":") + 1) || null;
        await (action.startsWith("more:") ? tree.showMore(parentId) : tree.showEarlier(parentId)).catch(() => undefined);
        return;
      }
      if (action === "retry") {
        await retryNavigation();
        return;
      }
      if (action.startsWith("open:")) openReadingPage(action.slice("open:".length));
    },
    onExpandedChange: (id, open) => {
      if (id.startsWith("note:")) tree.setOpen(id.slice("note:".length), open);
    },
  });
  return { t, workspaceText, state, navigation, graphHref, switcher, mobileNavigation };
}

/**
 * Book's navigation on a wide screen: the notebook switcher, the way into the workspace, the reading order, the tags,
 * and Links at its foot. The v1 frame puts it in `AppWorkspace.Sidebar`; the v2 workspace puts it in its `sidebar`
 * slot until v2 has a tree (k2b-ui gap: Nav tree). It shares the notebook sidebar's frame, which keeps the v2 Nav's
 * gutter there (app.css `.notebook-sidebar-frame`).
 */
export default function BookNavigatorBody(props: { navigator: ReturnType<typeof useBookNavigator>; current?: "graph" }) {
  return (
    <div class="notebook-sidebar-frame">
      <AppWorkspace.SidebarSwitcher {...props.navigator.switcher()} />
      <AppWorkspace.SidebarBody>{props.navigator.navigation()}</AppWorkspace.SidebarBody>
      {/* Marking the graph as the current page also names it, so the workspace head shows no way up beside it. */}
      <AppWorkspace.SidebarFooter class="notebook-sidebar-foot">
        <AppWorkspace.SidebarItem icon="ti ti-affiliate" href={props.navigator.graphHref()} active={props.current === "graph"}>
          {props.navigator.workspaceText().noteLinks}
        </AppWorkspace.SidebarItem>
      </AppWorkspace.SidebarFooter>
    </div>
  );
}
