import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  FilterBar,
  Inline,
  Input,
  ListOrder,
  Notice,
  Pane,
  type Person,
  Table,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { PageListEntry } from "../../../service/page-list";
import { usePageSwap } from "../../lib/page-swap";
import { buildNoteUrl } from "../../params";
import NotebookSidebarBody from "../_components/sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "../_components/sidebar/notebook-sidebar-state";
import type { NotebookContext } from "../_components/sidebar/types";
import { notesListMessages } from "./messages";
import { type NotesState, notesHref, notesListPath, notesQuery, notesViews } from "./query";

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

/**
 * The notebook's notes as one calm table on v2 (notebooks-v2-mockup): all of them or the favorites (views in the
 * head), a tag and favorites as statements, the search in the head, the order in words. Sorted by a time, the rows
 * stand in groups of that time (today, yesterday, the last 7 and 30 days, older): the question one arrives with is
 * what changed and where to go on. A row is the note's title with its first sentence, its tags, who changed it last
 * and when. No figures above the list. It replaces the tag page; every change shows the list again from the server,
 * which filters it with the person's access.
 */
export default function NotesListScreen(props: NotesListScreenProps) {
  const locale = useLocale();
  const t = createMemo(() => notesListMessages.resolve([locale()]).t);
  const sidebar = useNotebookSidebar({ ctx: props.ctx, graphBack: props.graphBack });
  const { showChanges, openPage } = usePageSwap();
  const notebookId = () => props.ctx.notebook.id;
  const query = createMemo(() => notesQuery(locale(), props.ctx.tags));
  const [state, setState] = createSignal<NotesState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const href = (next: NotesState, page = 1) => notesHref(notebookId(), query(), next, page, props.mode);
  const favoritesView = () => notesViews(query()).favorites;
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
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

  const change = (next: NotesState) => {
    setState(next);
    void showChanges();
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) void openPage(href(next));
  };
  const when = (at: string) => dates.formatDateTimeRelative(at, { ...props.ctx.dateConfig, base: props.now });
  const emptyText = () =>
    changed() || state().search ? t().noMatches : state().view === "favorites" ? t().noFavoritesYet : t().noNotesYet;
  const canWrite = sidebar.canWrite;
  const timeOf = (note: PageListEntry) => when(state().sort.field === "created" ? note.createdAt : note.updatedAt);
  const tagHref = (tag: string) => href(query().set(query().reset(), "tag", tag) ?? query().reset());

  return (
    <>
      {/* k2b-ui gap: Nav tree – the phone menu keeps the v1 navigation with the whole tree and its note menus. */}
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={props.ctx.notebook.name} />
      <Workspace
        // k2b-ui gap: Nav tree (link + fold, lazy levels, drag and drop) – the v1 sidebar body stands in the slot.
        sidebar={<NotebookSidebarBody sidebar={sidebar} current="notes" />}
        head={
          <Bar
            start={
              <Tabs
                label={t().views}
                items={[
                  { label: t().allNotes, icon: "list", href: notesListPath(notebookId()), current: state().view !== "favorites" },
                  { label: t().favorites, icon: "star", href: href(favoritesView()), current: state().view === "favorites" },
                ]}
              />
            }
            end={
              <>
                <Input
                  type="search"
                  icon="search"
                  label={t().searchNotes}
                  placeholder={t().search}
                  value={state().search ?? ""}
                  onKeyDown={(event) => {
                    if (event.isComposing) return;
                    const input = event.currentTarget as HTMLInputElement;
                    if (event.key === "Enter") search(input.value);
                    if (event.key === "Escape" && input.value) {
                      input.value = "";
                      search("");
                    }
                  }}
                />
                <Show when={canWrite}>
                  {/* the Workspace's primary is the same action: on the phone it floats there, so the head lets this go */}
                  <Button
                    variant="primary"
                    floats
                    icon="pencil-plus"
                    busy={sidebar.actions.loading()}
                    onClick={() => sidebar.actions.handleCreateNote()}
                  >
                    {sidebar.t().newNote}
                  </Button>
                </Show>
              </>
            }
          />
        }
        primary={
          canWrite ? { label: sidebar.t().newNote, icon: "pencil-plus", onClick: () => sidebar.actions.handleCreateNote() } : undefined
        }
      >
        <Pane
          label={t().notes}
          scrollKey={`notebooks-notes-${notebookId()}`}
          status={
            <>
              <FilterBar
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
          <Table
            label={t().notes}
            rows={props.items}
            rowKey={(note) => note.shortId}
            // in the order of a time the rows stand in groups of that time; by title they need none
            group={state().sort.field === "title" ? undefined : groupOf}
            open={(note) => ({ href: buildNoteUrl(notebookId(), note.shortId, props.mode === "book" ? "book" : undefined) })}
            empty={
              changed() || state().search
                ? {
                    icon: "filter-off",
                    text: state().filters.tag ? `${emptyText()} ${t().tagIndexMayBeStale}` : emptyText(),
                    action: {
                      label: t().resetFilters,
                      icon: "filter-off",
                      href: notesHref(notebookId(), query(), query().reset(), 1, props.mode),
                    },
                  }
                : { icon: state().view === "favorites" ? "star" : "file-text", text: emptyText() }
            }
            phone={(note) => ({
              mark: { icon: note.lockedAt ? "lock" : "file-text", label: note.lockedAt ? t().locked : undefined },
              lines: [note.title, [...note.tags.slice(0, 2).map((tag) => `#${tag}`), note.editors[0]?.name].filter(Boolean).join(" · ")],
              time: timeOf(note),
            })}
            columns={[
              {
                title: t().note,
                // sized columns keep every row one line: long words end in "…" (B: rows keep one height)
                // k2b-ui gap: a column that takes the rest of a wide row (only the last one does); the note keeps a
                // width that also fits 1024 px beside the sidebar
                width: { min: 240, default: 380 },
                mark: (note) => ({ icon: note.lockedAt ? "lock" : "file-text", label: note.lockedAt ? t().locked : undefined }),
                // the title, then what the note is about in its first sentence, in one line
                cell: (note) => (
                  <Inline>
                    <Text weight="medium">{note.title}</Text>
                    <Show when={note.lockedAt ? t().lockedNote : note.preview}>{(about) => <Text type="meta">{about()}</Text>}</Show>
                  </Inline>
                ),
              },
              {
                title: t().tags,
                // two usual tags fit side by side ("#vertrieb" and "#planung"); a longer one is the gap below
                width: { min: 120, default: 170 },
                drop: true,
                // k2b-ui gap: Table cells (R) – a cell's content ends with "…" and shows its full text as a hint; until
                // then a second tag that does not fit is cut at the column's edge.
                cell: (note) => (
                  <Inline>
                    <For each={note.tags.slice(0, 2)}>
                      {(tag) => (
                        <Chip tag href={tagHref(tag)}>
                          {`#${tag}`}
                        </Chip>
                      )}
                    </For>
                  </Inline>
                ),
              },
              {
                title: state().sort.field === "created" ? t().created : t().lastChanged,
                width: { min: 110, default: 120 },
                align: "end",
                cell: (note) => timeOf(note),
              },
              {
                title: t().changedBy,
                drop: true,
                // who changed the note last, by face and name; last, so it takes the rest of a wide row
                avatar: (note) => (note.editors[0] ? personOf(note.editors[0]) : undefined),
                cell: (note) => note.editors[0]?.name ?? "",
              },
            ]}
          />
          <Show when={props.pages > 1}>
            <Bar
              start={<Text type="meta">{t().pageOf({ page: props.page, pages: props.pages })}</Text>}
              end={
                <>
                  <Button icon="chevron-left" href={href(state(), props.page - 1)} disabled={props.page <= 1}>
                    {t().previous}
                  </Button>
                  <Button href={href(state(), props.page + 1)} disabled={props.page >= props.pages} forward>
                    {t().next}
                  </Button>
                </>
              }
            />
          </Show>
        </Pane>
      </Workspace>
    </>
  );
}
