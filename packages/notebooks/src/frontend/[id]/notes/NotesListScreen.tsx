import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { dates } from "@k2b/stdlib";
import { type DropdownAction, type DropdownChoice, type DropdownItem, useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Empty,
  FilterBar,
  Input,
  ListOrder,
  Menu,
  type MenuEntry,
  type MenuItem,
  Notice,
  Pane,
  type Person,
  Tabs,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { SidebarNote } from "../../../lib/sidebar-tree";
import type { PageListEntry } from "../../../service/page-list";
import { usePageSwap } from "../../lib/page-swap";
import { buildNoteUrl } from "../../params";
import { NoteSymbolGlyph } from "../_components/look/NoteLook";
import NotebookSidebarBody from "../_components/sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "../_components/sidebar/notebook-sidebar-state";
import type { NotebookContext } from "../_components/sidebar/types";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../_components/sidebar/workspace-events";
import { notesListMessages } from "./messages";
import { NOTES_SEARCH_MAX, type NotesState, notesHref, notesListPath, notesQuery, notesViews } from "./query";

export type NotesListScreenProps = {
  ctx: NotebookContext;
  state: NotesState;
  page: number;
  pages: number;
  total: number;
  items: PageListEntry[];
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

/**
 * The notebook's notes as one calm table on v2 (notebooks-v2-mockup): all of them or the favorites (views in the
 * head), a tag and favorites as statements, the order in words (search and New note stand at the top of the nav). Sorted by a time, the rows
 * stand in groups of that time (today, yesterday, the last 7 and 30 days, older): the question one arrives with is
 * what changed and where to go on. A row is the note's title with its first sentence, its tags, who changed it last
 * and when. No figures above the list. It replaces the tag page; every change shows the list again from the server,
 * which filters it with the person's access.
 */
export default function NotesListScreen(props: NotesListScreenProps) {
  const locale = useLocale();
  const t = createMemo(() => notesListMessages.resolve([locale()]).t);
  const sidebar = useNotebookSidebar({ ctx: props.ctx, current: "notes", graphBack: props.graphBack });
  const { showChanges, openPage } = usePageSwap();
  const notebookId = () => props.ctx.notebook.id;
  const query = createMemo(() => notesQuery(locale(), props.ctx.tags));
  const [state, setState] = createSignal<NotesState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  // A note deleted from its menu here, or by someone else, leaves the list at once; the rest stays as the page showed it.
  const [gone, setGone] = createSignal<ReadonlySet<string>>(new Set());
  onMount(() => {
    const onEvent = (event: Event) => {
      const change = (event as CustomEvent<WorkspaceEventDetail>).detail.event;
      if (change.type === "note.deleted") setGone((ids) => new Set([...ids, change.noteId]));
    };
    window.addEventListener(WORKSPACE_EVENT, onEvent);
    onCleanup(() => window.removeEventListener(WORKSPACE_EVENT, onEvent));
  });
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const href = (next: NotesState, page = 1) => notesHref(notebookId(), query(), next, page, props.mode);
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) void openPage(href(next));
  };
  const favoritesView = () => notesViews(query()).favorites;
  const inFavorites = () => state().view === "favorites" && state().filters.favorite === true;
  const filtered = () => Boolean(state().search || state().filters.tag || (state().filters.favorite !== undefined && !inFavorites()));
  /** The rows' time: when the note was created or changed, by the order of the list. */
  const stampOf = (note: PageListEntry) => (state().sort.field === "created" ? note.createdAt : note.updatedAt);
  /** Days between a time and now in the person's time zone (0 = today): the group a row stands in. */
  const dayKey = (at: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: props.ctx.dateConfig.timeZone ?? "UTC" }).format(new Date(at));
  const daysAgo = (at: string) => Math.round((Date.parse(dayKey(props.now)) - Date.parse(dayKey(at))) / 86_400_000);
  const groupOf = (note: PageListEntry) => {
    const days = daysAgo(stampOf(note));
    const [key, head] =
      days <= 0
        ? (["today", t().groupToday] as const)
        : days === 1
          ? (["yesterday", t().groupYesterday] as const)
          : days < 7
            ? (["week", t().groupWeek] as const)
            : days < 30
              ? (["month", t().groupMonth] as const)
              : (["older", t().groupOlder] as const);
    return { key, head: () => head };
  };

  /** The rows in their groups, in the list's order; by title one group without a head. */
  const groups = createMemo(() => {
    const out: { key: string; head?: string; notes: PageListEntry[] }[] = [];
    for (const note of props.items.filter((entry) => !gone().has(entry.shortId))) {
      if (state().sort.field === "title") {
        if (!out[0]) out.push({ key: "all", notes: [] });
        out[0]!.notes.push(note);
        continue;
      }
      const group = groupOf(note);
      const last = out.at(-1);
      if (last?.key === group.key) last.notes.push(note);
      else out.push({ key: group.key, head: group.head(), notes: [note] });
    }
    return out;
  });
  const noteHref = (note: PageListEntry) => buildNoteUrl(notebookId(), note.shortId, props.mode === "book" ? "book" : undefined);
  const phoneMeta = (note: PageListEntry) =>
    [...note.tags.slice(0, 1).map((tag) => `#${tag}`), note.lockedAt ? t().lockedNote : null, note.editors[0]?.name, timeOf(note)]
      .filter(Boolean)
      .join(" · ");

  const change = (next: NotesState) => {
    setState(next);
    void showChanges();
  };
  const when = (at: string) => dates.formatDateTimeRelative(at, { ...props.ctx.dateConfig, base: props.now });
  const emptyText = () => (filtered() ? t().noMatches : inFavorites() ? t().noFavoritesYet : t().noNotesYet);
  const canWrite = sidebar.canWrite;
  const timeOf = (note: PageListEntry) => when(state().sort.field === "created" ? note.createdAt : note.updatedAt);
  const tagHref = (tag: string) => href(query().set(query().reset(), "tag", tag) ?? query().reset());

  // ── A row's actions (notebooks-v2-mockup v1, screen 1): the star and the note's menu, the sidebar's own ──
  /** The note as the note menu knows it: the sidebar's row where the tree has it loaded, else the list's own facts. */
  const sidebarNote = (note: PageListEntry): SidebarNote =>
    sidebar.tree.findNote(note.shortId) ?? {
      id: note.shortId,
      parentId: note.parentId,
      title: note.title,
      position: 0,
      hasChildren: note.hasChildren,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      lockedAt: note.lockedAt,
    };
  const favorite = (note: PageListEntry) => sidebar.favorites.favoriteNoteIds().has(note.shortId);

  return (
    <>
      {/* k2b-ui gap: Nav tree – the phone menu keeps the v1 navigation with the whole tree and its note menus. */}
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={props.ctx.notebook.name} />
      <Workspace
        // k2b-ui gap: Nav tree (link + fold, lazy levels, drag and drop) – the v1 sidebar body stands in the slot.
        sidebar={<NotebookSidebarBody sidebar={sidebar} current="notes" />}
        // Head rule (29.11.): Search and New note stand at the top of the nav, and on the phone New note is the
        // floating button. The views head the list's own pane, so "+ Filter" and the order join their row (below).
        primary={
          canWrite ? { label: sidebar.t().newNote, icon: "pencil-plus", onClick: () => sidebar.actions.handleCreateNote() } : undefined
        }
      >
        <Pane
          label={t().notes}
          scrollKey={`notebooks-notes-${notebookId()}`}
          head={
            <Bar
              start={
                <Tabs
                  label={t().views}
                  items={[
                    { label: t().allNotes, icon: "list", href: href(query().reset()), current: state().view !== "favorites" },
                    { label: t().favorites, icon: "star", href: href(favoritesView()), current: state().view === "favorites" },
                  ]}
                />
              }
            />
          }
          status={
            <>
              <FilterBar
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
                      onSearch: search,
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key !== "Escape" ||
                        event.isComposing ||
                        !(event.currentTarget instanceof HTMLInputElement) ||
                        !event.currentTarget.value
                      )
                        return;
                      event.preventDefault();
                      event.currentTarget.value = "";
                      search("");
                    }}
                  />
                }
                query={query()}
                state={state()}
                onChange={change}
                icons={{ favorite: "star", tag: "hash" }}
                // the one count of the list: the notes it holds, all of them or what a filter or search leaves
                results={t().notesCount({ count: number(props.total) })}
                end={<ListOrder query={query()} state={state()} onChange={change} />}
              />
            </>
          }
        >
          <Show when={ignored()}>
            {(text) => (
              <Notice tone="warn" title={t().ignoredParts} actions={[{ label: t().hide, onClick: () => setIgnored(null) }]}>
                {text()}
              </Notice>
            )}
          </Show>
          <Show
            when={props.items.length > 0}
            fallback={
              <Empty
                icon={filtered() ? "filter-off" : inFavorites() ? "star" : "file-text"}
                text={state().filters.tag ? `${emptyText()} ${t().tagIndexMayBeStale}` : emptyText()}
                action={
                  filtered()
                    ? {
                        label: t().resetFilters,
                        icon: "filter-off",
                        href: href(query().reset()),
                      }
                    : undefined
                }
              />
            }
          >
            {/* Ported from cloud-dev/notebooks-v2-mockup v1, screen 1: the mockup's table (and its phone list) as they are,
                styled by notes-list.port.css; the frame around it stays v2. */}
            <Canvas label={t().notes} height="fill">
              <div class="nb-notes">
                <table class="nb-tbl" aria-label={t().notes}>
                  <colgroup>
                    <col />
                    <col class="nb-c-tags" />
                    <col class="nb-c-who" />
                    <col class="nb-c-when" />
                    <col class="nb-c-acts" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col" classList={{ "nb-sorted": state().sort.field === "title" }}>
                        {t().note}
                        <Show when={state().sort.field === "title"}>
                          <i class="ti ti-arrow-up" aria-hidden="true" />
                        </Show>
                      </th>
                      <th scope="col">{t().tags}</th>
                      <th scope="col">{t().changedBy}</th>
                      <th scope="col" class="nb-num" classList={{ "nb-sorted": state().sort.field !== "title" }}>
                        {state().sort.field === "created" ? t().created : t().lastChanged}
                        <Show when={state().sort.field !== "title"}>
                          <i class="ti ti-arrow-down" aria-hidden="true" />
                        </Show>
                      </th>
                      <th scope="col">
                        <span class="nb-sr">{t().actions}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={groups()}>
                      {(group) => (
                        <>
                          <Show when={group.head}>
                            {(head) => (
                              <tr class="nb-grp">
                                <td colSpan={5}>
                                  <b>{head()}</b>
                                  <Show when={props.pages === 1}>{group.notes.length}</Show>
                                </td>
                              </tr>
                            )}
                          </Show>
                          <For each={group.notes}>
                            {(note) => (
                              <tr class="nb-row">
                                <td>
                                  <span class="nb-cellnm">
                                    <span class="nb-mark" data-locked={note.lockedAt ? "" : undefined} aria-hidden="true">
                                      <Show when={!note.lockedAt} fallback={<i class="ti ti-lock" />}>
                                        <NoteSymbolGlyph icon={note.icon} fallback="ti ti-file-text" />
                                      </Show>
                                    </span>
                                    <a class="nb-t" href={noteHref(note)}>
                                      {note.title}
                                    </a>
                                    <span class="nb-about">{note.lockedAt ? t().lockedNote : (note.preview ?? "")}</span>
                                  </span>
                                </td>
                                <td>
                                  <span class="nb-chips">
                                    <For each={note.tags.slice(0, 2)}>
                                      {(tag) => (
                                        <a class="nb-chip" href={tagHref(tag)}>
                                          {tag}
                                        </a>
                                      )}
                                    </For>
                                  </span>
                                </td>
                                <td>
                                  <Show when={note.editors[0]}>
                                    {(editor) => (
                                      <span class="nb-who">
                                        <Avatar {...personOf(editor())} decorative />
                                        <span>{editor().name}</span>
                                      </span>
                                    )}
                                  </Show>
                                </td>
                                <td class="nb-num">{timeOf(note)}</td>
                                {/* shown while the pointer is on the row or the focus in it; their room is kept, so
                                    nothing moves, and they stand over the row's link without taking its place */}
                                <td>
                                  <span class="nb-acts">
                                    <Button
                                      variant="ghost"
                                      icon="star"
                                      label={t().favoriteNote({ title: note.title || sidebar.t().untitled })}
                                      pressed={favorite(note)}
                                      onClick={() => void sidebar.favorites.toggleFavorite(sidebarNote(note))}
                                    />
                                    <Menu
                                      label={sidebar.t().noteActions({ title: note.title || sidebar.t().untitled })}
                                      items={menuEntries(sidebar.noteMenu(sidebarNote(note), null))}
                                    />
                                  </span>
                                </td>
                              </tr>
                            )}
                          </For>
                        </>
                      )}
                    </For>
                  </tbody>
                </table>
                {/* the phone's two lines per note: its title, then a tag, who changed it and when */}
                <div class="nb-plist">
                  <For each={groups()}>
                    {(group) => (
                      <>
                        <Show when={group.head}>
                          {(head) => (
                            <div class="nb-pgrp">
                              <b>{head()}</b>
                              <Show when={props.pages === 1}>{group.notes.length}</Show>
                            </div>
                          )}
                        </Show>
                        <For each={group.notes}>
                          {(note) => (
                            <div class="nb-prow">
                              <span class="nb-mark" data-locked={note.lockedAt ? "" : undefined} aria-hidden="true">
                                <Show when={!note.lockedAt} fallback={<i class="ti ti-lock" />}>
                                  <NoteSymbolGlyph icon={note.icon} fallback="ti ti-file-text" />
                                </Show>
                              </span>
                              <span class="nb-pmain">
                                <a class="nb-t" href={noteHref(note)}>
                                  {note.title}
                                </a>
                                <span class="nb-about">{phoneMeta(note)}</span>
                              </span>
                            </div>
                          )}
                        </For>
                      </>
                    )}
                  </For>
                </div>
                <Show when={props.pages > 1}>
                  <div class="nb-pager">
                    <span>{t().pageOf({ page: props.page, pages: props.pages })}</span>
                    <Button icon="chevron-left" href={href(state(), props.page - 1)} disabled={props.page <= 1}>
                      {t().previous}
                    </Button>
                    <Button href={href(state(), props.page + 1)} disabled={props.page >= props.pages} forward>
                      {t().next}
                    </Button>
                  </div>
                </Show>
              </div>
            </Canvas>
          </Show>
        </Pane>
      </Workspace>
    </>
  );
}
