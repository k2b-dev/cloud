import { dates } from "@k2b/stdlib";
import { query as queries } from "@k2b/stdlib/solid";
import { type DropdownAction, type DropdownChoice, type DropdownItem, useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Empty,
  Failed,
  FilterBar,
  Illustration,
  Input,
  ListOrder,
  Menu,
  type MenuEntry,
  type MenuItem,
  Notice,
  Pane,
  type Person,
  Tabs,
  VirtualTableBody,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { NOTES_PAGE_MAX, NOTES_PER_PAGE, NOTES_SEARCH_MAX } from "../../../lib/notes-list";
import { isPresentationMode } from "../../../lib/presentation-mode";
import { withSidebarFilter } from "../../../lib/sidebar-filter";
import type { SidebarNote } from "../../../lib/sidebar-tree";
import type { PageListEntry } from "../../../service/page-list";
import { usePageSwap } from "../../lib/page-swap";
import { buildNoteUrl } from "../../params";
import { NoteSymbolGlyph } from "../_components/look/NoteLook";
import type { useNotebookSidebar } from "../_components/sidebar/notebook-sidebar-state";
import type { NotebookContext } from "../_components/sidebar/types";
import { changesNoteSet, WORKSPACE_EVENT, type WorkspaceEventDetail } from "../_components/sidebar/workspace-events";
import { notesListMessages } from "./messages";
import { type NotesState, notesHref, notesListPath, notesQuery, notesViews } from "./query";

type NoteRow = PageListEntry & { favorite?: boolean };
/** The first page also knows how many notes match, and when it was read. */
type NotePage = { page: number; items: NoteRow[]; hasMore: boolean; first?: { total: number; now: string } };

export type NotesListScreenProps = {
  kind: "notes";
  state: NotesState;
  page: number;
  total: number;
  items: NoteRow[];
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  /** The presentation the list was opened in (`book` for readers); links to notes keep it. */
  mode?: string;
  /** This page's address: Links (the graph) returns here on Close. */
  graphBack: string;
  /** The server's time, so the server and the first browser render show the same times. */
  now: string;
};

/** A face for a person who changed something: their picture where they have one, else their initials. */
const personOf = (editor: { kind: string; id: string | null; displayName?: string; name?: string; avatarHash: string | null }): Person => ({
  name: editor.name ?? editor.displayName ?? "",
  image:
    editor.kind === "user" && editor.id && editor.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(editor.id)}/avatar?rev=${encodeURIComponent(editor.avatarHash)}`
      : undefined,
});

/** An entry of the notebook's note menu (the sidebar's) as an entry of a v2 menu: the same deed, words and symbol. */
const menuItem = (item: DropdownAction | DropdownChoice): MenuItem => ({
  label: item.label,
  icon: item.icon?.replace(/^ti ti-/, ""),
  disabled: item.disabled,
  danger: item.variant === "danger",
  meta: item.description,
  href: item.href,
  onClick: item.action,
  checked: "checked" in item ? (typeof item.checked === "function" ? item.checked() : item.checked) : undefined,
});
/** The note menu in v2's entries, in its order; a section keeps its heading (none where it has none). */
const menuEntries = (items: readonly DropdownItem[]): MenuEntry[] =>
  items.map((item) => ("items" in item ? { title: item.sectionLabel ?? "", items: item.items.map(menuItem) } : menuItem(item)));

/** The server filters and orders the whole notebook before selecting the requested page. */
export default function NotesListScreen(
  props: NotesListScreenProps & {
    ctx: NotebookContext;
    sidebar: ReturnType<typeof useNotebookSidebar>;
    /** Set while this empty list could not be read again. */
    onRetry?: () => void;
  },
) {
  const locale = useLocale();
  const t = createMemo(() => notesListMessages.resolve([locale()]).t);
  const sidebar = props.sidebar;
  const { showChanges } = usePageSwap();
  const notebookId = () => props.ctx.notebook.id;
  const query = createMemo(() => notesQuery(locale(), sidebar.tags()));
  const state = () => props.state;
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  // The sidebar beside this list keeps its own filter while the list's search, filters and order change.
  const href = (next: NotesState, page = 1) =>
    withSidebarFilter(notesHref(notebookId(), query(), next, page, props.mode), sidebar.filter());
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) void showChanges(href(next));
  };
  const favoritesView = () => notesViews(query()).favorites;
  const inFavorites = () => state().view === "favorites" && state().filters.favorite === true;
  const filtered = () => Boolean(state().search || state().filters.tag || (state().filters.favorite !== undefined && !inFavorites()));
  // A filter or sort change replaces this pane. Keep requests on the server's view until then.
  const source = () => props.graphBack;
  const pages = queries.createInfinite<string, NotePage, number>({
    source,
    initial: {
      source: source(),
      pages: [
        {
          page: props.page,
          items: props.items,
          hasMore: props.page < NOTES_PAGE_MAX && props.page * NOTES_PER_PAGE < props.total,
          first: { total: props.total, now: props.now },
        },
      ],
    },
    // A deletion and a restore, here or by someone else, read the loaded rows again. Other changes leave them as they are.
    subscribe: ({ invalidate }) => {
      const onEvent = (raw: Event) => {
        const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        if (event.notebookId === notebookId() && changesNoteSet(event)) cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, onEvent);
      return () => window.removeEventListener(WORKSPACE_EVENT, onEvent);
    },
    getNextCursor: (last) => (last.hasMore ? last.page + 1 : null),
    loadPage: async (_source, { cursor, abortSignal }) => {
      const page = cursor ?? props.page;
      const { filters, search, sort } = props.state;
      const read = async (page: number) => {
        const response = await apiClient[":id"]["note-list"].$get(
          {
            param: { id: notebookId() },
            query: {
              page: String(page),
              sort: sort.field,
              direction: sort.direction,
              ...(filters.favorite === undefined ? {} : { favorite: filters.favorite ? "yes" : "no" }),
              ...(filters.tag ? { tag: filters.tag } : {}),
              ...(search ? { q: search } : {}),
              ...(cursor === undefined ? { total: "yes" } : {}),
            },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(t().moreFailed);
        const result = await response.json();
        if (result.page !== page) throw new Error(t().moreFailed);
        return {
          items: result.items.map(({ id, ...note }): NoteRow => ({ ...note, shortId: id })),
          hasMore: result.hasMore,
          total: result.total,
        };
      };
      // A note that left the list moved the later ones up, so the first of them now stand at the end of the page before.
      const [moved, next] = await Promise.all([page > props.page && left() > 0 ? read(page - 1) : undefined, read(page)]);
      const first = next.total === undefined ? undefined : { total: next.total, now: new Date().toISOString() };
      return { page, items: [...(moved?.items ?? []), ...next.items], hasMore: next.hasMore, first };
    },
  });
  /** A star taken away or given here can leave the filter this list was read with. */
  const leftFilter = (note: NoteRow) => {
    const wanted = props.state.filters.favorite;
    return wanted !== undefined && sidebar.favorites.isFavorite({ id: note.shortId, favorite: note.favorite ?? wanted }) !== wanted;
  };
  /** Every loaded note once, and those of them that are still in the list. */
  const loaded = createMemo(() => {
    const notes = new Map<string, NoteRow>();
    for (const page of pages.pages()) for (const note of page.items) if (!notes.has(note.shortId)) notes.set(note.shortId, note);
    return [...notes.values()];
  });
  const rows = createMemo(() => loaded().filter((note) => !leftFilter(note)));
  const left = () => loaded().length - rows().length;
  const first = () => pages.pages()[0]?.first ?? props;
  const total = () => first().total - left();
  /** Whether the last failure was that of further rows, not of reading the shown ones again. */
  const moreFailed = createMemo<boolean>((failed) => pages.loadingMore() || (!!pages.error() && failed), false);
  const column = (field: NotesState["sort"]["field"], label: string) => {
    const active = () => state().sort.field === field;
    const ascending = () => state().sort.direction === "asc";
    const direction = () => (active() ? (ascending() ? "desc" : "asc") : field === "title" || field === "editor" ? "asc" : "desc");
    return (
      <th scope="col" aria-sort={active() ? (ascending() ? "ascending" : "descending") : undefined}>
        <a href={href({ ...state(), sort: { field, direction: direction() } })}>
          {label}
          <Show when={active()}>
            <span aria-hidden="true">{ascending() ? " ↑" : " ↓"}</span>
          </Show>
        </a>
      </th>
    );
  };
  const noteHref = (note: PageListEntry) =>
    withSidebarFilter(buildNoteUrl(notebookId(), note.shortId, isPresentationMode(props.mode) ? props.mode : undefined), sidebar.filter());
  const change = (next: NotesState) => {
    void showChanges(href(next));
  };
  const when = (at: string) => dates.formatDateTimeRelative(at, { ...props.ctx.dateConfig, base: first().now });
  /** The tag is the only condition: an old link, or a tag that left its last note, and no other filter is to blame. */
  const onlyTag = () => Boolean(state().filters.tag) && !state().search && state().filters.favorite === undefined;
  /** The search is the only condition: the way out clears it, and no filter goes with it. */
  const onlySearch = () => Boolean(state().search) && !state().filters.tag && state().filters.favorite === undefined;
  const empty = () => {
    if (onlySearch()) return sidebar.t().noHits({ query: state().search ?? "" });
    if (filtered()) return onlyTag() ? t().tagWithoutNotes : t().noMatches;
    if (inFavorites()) return t().noFavoritesYet;
    return sidebar.canWrite ? sidebar.t().firstNoteOffer : sidebar.t().notesAppear;
  };
  const timeOf = (note: PageListEntry) => when(state().sort.field === "created" ? note.createdAt : note.updatedAt);
  const tagHref = (tag: string) => href(query().set(query().reset(), "tag", tag) ?? query().reset());

  // ── A row's actions (notebooks-v2-mockup v1, screen 1): the star and the note's menu, the sidebar's own ──
  /** The note as the note menu knows it: the sidebar's row where the tree has it loaded, else the list's own facts. */
  const sidebarNote = (note: NoteRow): SidebarNote =>
    sidebar.tree.findNote(note.shortId) ?? {
      id: note.shortId,
      favorite: note.favorite,
      parentId: note.parentId,
      title: note.title,
      position: 0,
      hasChildren: note.hasChildren,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      lockedAt: note.lockedAt,
    };
  const favorite = (note: NoteRow) => sidebar.favorites.isFavorite({ id: note.shortId, favorite: note.favorite });

  return (
    <Pane
      label={t().notes}
      // another order or filter starts at the first note
      scrollKey={`notebooks-notes:${source()}`}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                {
                  label: t().allNotes,
                  icon: "list",
                  href: href(query().reset()),
                  count: state().view !== "favorites" ? total() : undefined,
                  current: state().view !== "favorites",
                },
                {
                  label: t().favorites,
                  icon: "star",
                  href: href(favoritesView()),
                  count: state().view === "favorites" ? total() : undefined,
                  current: state().view === "favorites",
                },
              ]}
            />
          }
        />
      }
      status={
        <>
          <FilterBar
            statements="below"
            history="manual"
            search={
              <Input
                type="search"
                icon="search"
                name="q"
                label={t().searchNotes}
                placeholder={t().searchNotes}
                value={state().search ?? ""}
                maxLength={NOTES_SEARCH_MAX}
                send={{
                  action: notesListPath(notebookId()),
                  params: new URL(href(state()), "http://notebooks.local").searchParams,
                  clearOnEscape: true,
                  onSearch: search,
                }}
              />
            }
            query={query()}
            state={state()}
            onChange={change}
            icons={{ favorite: "star", tag: "hash" }}
            sheetResults={t().notesCount({ count: number(total()) })}
            end={<ListOrder history="manual" query={query()} state={state()} onChange={change} />}
          />
        </>
      }
      above={
        <Show when={ignored()}>
          {(text) => (
            <Notice tone="warn" title={t().ignoredParts} actions={[{ label: t().hide, onClick: () => setIgnored(null) }]}>
              {text()}
            </Notice>
          )}
        </Show>
      }
    >
      <Show
        // an old link to a later page keeps its way back to the earlier rows
        when={rows().length > 0 || pages.hasMore() || props.page > 1}
        fallback={
          props.onRetry ? (
            <Failed text={sidebar.t().notesNotLoaded} onRetry={props.onRetry} />
          ) : (
            <Empty
              illustration={<Illustration name={state().search ? "search" : filtered() ? "filter" : "folder"} />}
              text={empty()}
              inlineAction={
                filtered()
                  ? {
                      label: onlySearch() ? sidebar.t().clearSearch : t().resetFilters,
                      onNavigate: () => showChanges(href(query().reset())),
                      href: href(query().reset()),
                    }
                  : !inFavorites() && sidebar.canWrite
                    ? { label: sidebar.t().firstNote, onClick: () => sidebar.actions.handleCreateNote() }
                    : undefined
              }
            />
          )
        }
      >
        <Canvas label={t().notes}>
          <div class="nb-notes">
            <Show when={props.page > 1}>
              <Button variant="ghost" icon="chevron-up" href={href(state(), props.page - 1)}>
                {t().previous}
              </Button>
            </Show>
            <table
              class="nb-tbl"
              aria-rowcount={Math.max(rows().length, total() - (props.page - 1) * NOTES_PER_PAGE) + 1}
              aria-label={t().notes}
            >
              <colgroup>
                <col />
                <col class="nb-c-tags" />
                <col class="nb-c-files" />
                <col class="nb-c-who" />
                <col class="nb-c-when" />
                <col class="nb-c-acts" />
              </colgroup>
              <thead>
                <tr>
                  {column("title", t().note)}
                  <th scope="col">{t().tags}</th>
                  {column("attachments", t().attachments)}
                  {column("editor", t().changedBy)}
                  {state().sort.field === "created" ? column("created", t().created) : column("updated", t().changed)}
                  <th scope="col">
                    <span class="nb-sr">{t().actions}</span>
                  </th>
                </tr>
              </thead>
              <VirtualTableBody
                items={rows()}
                paging={pages}
                restoreKey={`notebook-notes:${source()}`}
                rowKey={(note) => note.shortId}
                columns={6}
                estimate={() => 44}
                row={(note) => (
                  <tr class="nb-row">
                    <td>
                      <span class="nb-cellnm">
                        <span class="nb-mark" data-locked={note().lockedAt ? "" : undefined} aria-hidden="true">
                          <Show when={!note().lockedAt} fallback={<i class="ti ti-lock" />}>
                            <NoteSymbolGlyph icon={note().icon} fallback="ti ti-file-text" />
                          </Show>
                        </span>
                        <span class="nb-name">
                          <a class="nb-t" href={noteHref(note())}>
                            {note().title}
                          </a>
                          {/* a phone has no column for the time: it stands under the name, which gets the row */}
                          <span class="nb-at">{timeOf(note())}</span>
                        </span>
                        <span class="nb-about">{note().lockedAt ? t().lockedNote : (note().preview ?? "")}</span>
                      </span>
                    </td>
                    <td>
                      <span class="nb-chips">
                        <For each={note().tags.slice(0, 2)}>
                          {(tag) => (
                            <a class="nb-chip" href={tagHref(tag)}>
                              {tag}
                            </a>
                          )}
                        </For>
                      </span>
                    </td>
                    <td>
                      <Show when={note().attachmentCount} fallback="–">
                        <i class="ti ti-paperclip" aria-hidden="true" /> {number(note().attachmentCount)}
                      </Show>
                    </td>
                    <td>
                      <Show when={note().editors[0]}>
                        {(editor) => (
                          <span class="nb-who">
                            <Avatar {...personOf(editor())} decorative />
                            <span>{editor().name}</span>
                          </span>
                        )}
                      </Show>
                    </td>
                    <td class="nb-num">{timeOf(note())}</td>
                    {/* shown while the pointer is on the row or the focus in it; their room is kept, so
                                    nothing moves, and they stand over the row's link without taking its place */}
                    <td>
                      <span class="nb-acts">
                        <Button
                          variant="ghost"
                          icon="star"
                          label={t().favoriteNote({ title: note().title || sidebar.t().untitled })}
                          pressed={favorite(note())}
                          onClick={() => void sidebar.favorites.toggleFavorite(sidebarNote(note()))}
                        />
                        <Menu
                          label={sidebar.t().noteActions({ title: note().title || sidebar.t().untitled })}
                          items={menuEntries(sidebar.noteMenu(sidebarNote(note()), null))}
                        />
                      </span>
                    </td>
                  </tr>
                )}
              />
            </table>
            <Show
              when={pages.error()}
              fallback={
                <Show when={pages.loadingMore()}>
                  <div class="nb-pager" role="status">
                    {t().loadingMore}
                  </div>
                </Show>
              }
            >
              <Failed
                text={moreFailed() ? t().moreFailed : sidebar.t().notesNotLoaded}
                onRetry={() => void (moreFailed() ? pages.loadMore() : pages.refresh())}
              />
            </Show>
          </div>
        </Canvas>
      </Show>
    </Pane>
  );
}
