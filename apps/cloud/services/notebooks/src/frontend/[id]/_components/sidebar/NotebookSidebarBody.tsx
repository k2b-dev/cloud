import { AppWorkspace, Dropdown, type DropdownAnchor, type DropdownReturnFocus, IconButton, SelectChip, Tooltip, useLocale } from "@k2b/ui";
import { For, Show } from "solid-js";
import { noteEmoji, noteSignClass } from "../../../../lib/note-appearance";
import { openNoteSearchPrompt } from "../search/openNoteSearchPrompt";
import NewNoteMenu from "./NewNoteMenu";
import NoteTree, { focusTreeRow, placementForMove } from "./NoteTree";
import { NoteRowLabel, NoteRowMenu, NoteRowsContextMenu } from "./note-rows";
import { type useNotebookSidebar, withoutPagingRows } from "./notebook-sidebar-state";
import { SidebarFailure, SidebarListFeedback } from "./SidebarFeedback";

/**
 * The notebook sidebar's content on a wide screen: switcher, search and new note, the views (All notes,
 * Tags, Links, Attachments), the note tree or the filtered list, and the trash and Settings at its foot. The v1 sidebar frames it in
 * `AppWorkspace.Sidebar`; the v2 workspace puts it in its `sidebar` slot until v2 has a tree (k2b-ui gap: Nav tree).
 * Its own frame keeps the v2 Nav's gutter there, so nothing touches the sidebar's edge (app.css
 * `.notebook-sidebar-frame`).
 */
export default function NotebookSidebarBody(props: {
  sidebar: ReturnType<typeof useNotebookSidebar>;
  current?: "attachments" | "graph" | "notes" | "trash";
}) {
  const {
    t,
    notebook,
    tree,
    list,
    titleOf,
    tags,
    noteCount,
    attachmentCount,
    trashCount,
    pageTemplates,
    treeSort,
    treeSortOptions,
    changeTreeSort,
    canWrite,
    orderable,
    attachmentsHref,
    trashHref,
    notesHref,
    graphHref,
    currentNoteId,
    openSettings,
    chooseNewNote,
    filter,
    setFilter,
    toggleFilter,
    listedNotes,
    filterLabel,
    tagFilter,
    toggleTag,
    listHref,
    listMeta,
    actions,
    noteMenu,
    listMenu,
    isHomepage,
    switcher,
  } = props.sidebar;
  const locale = useLocale();
  const count = (value: number) => new Intl.NumberFormat(locale()).format(value);
  /** Opens the tag menu beside its row; the menu has no trigger of its own, so the row stays a sidebar row. */
  let openTags: ((anchor: DropdownAnchor, returnFocus?: DropdownReturnFocus) => void) | undefined;
  return (
    <div class="k2-ui notebook-sidebar-frame">
      <div class="notebook-sidebar-head">
        <AppWorkspace.SidebarSwitcher {...switcher()} />
        {/* Search and New note stand at the top of the nav, side by side; no head repeats them (head rule, 29.11.).
            Search opens the global search with this notebook as its scope. */}
        <IconButton
          size="sm"
          label={t().searchNotes}
          tooltip={t().searchNotes}
          onClick={() => openNoteSearchPrompt(notebook().id, notebook().name)}
        >
          <i class="ti ti-search" aria-hidden="true" />
        </IconButton>
        <Show when={canWrite}>
          <div class="notebook-new-note">
            <NewNoteMenu templates={pageTemplates()} choose={chooseNewNote} pending={actions.loading()} />
          </div>
        </Show>
      </div>

      <SidebarFailure sidebar={props.sidebar} />

      <AppWorkspace.SidebarBody scrollPreserveKey={`notebooks-sidebar-${notebook().id}`}>
        <AppWorkspace.SidebarSection class="notebook-sidebar-views">
          <AppWorkspace.SidebarItem
            icon="ti ti-list"
            href={notesHref()}
            navigation={props.sidebar.onListingNavigate ? "enhanced" : "document"}
            onNavigate={props.sidebar.onListingNavigate}
            active={props.current === "notes"}
            meta={noteCount() > 0 ? count(noteCount()) : undefined}
          >
            {t().allNotes}
          </AppWorkspace.SidebarItem>
          <Show when={tags().length > 0 || tagFilter()}>
            <AppWorkspace.SidebarItem
              icon="ti ti-hash"
              active={Boolean(tagFilter())}
              onClick={(event) => {
                const row = event.currentTarget as HTMLElement;
                openTags?.(row, row);
              }}
            >
              {/* A long tag fades out on one line instead of wrapping, so choosing it moves no row. */}
              <AppWorkspace.SidebarItemLabel marquee={false}>
                {tagFilter() ? t().tagFilter({ tag: tagFilter()! }) : t().tags}
              </AppWorkspace.SidebarItemLabel>
            </AppWorkspace.SidebarItem>
            <Dropdown.Root
              class="notebook-sidebar-tag-menu"
              lazy
              position="bottom-left"
              label={t().tags}
              openAt={(open) => {
                openTags = open;
              }}
              items={[
                {
                  sectionLabel: t().tags,
                  items: tags().map((tag) => ({
                    icon: "ti ti-hash",
                    label: tag.tag,
                    description: t().noteCount({ count: tag.count }),
                    choice: "radio" as const,
                    checked: tagFilter() === tag.tag,
                    action: () => toggleTag(tag.tag),
                  })),
                },
              ]}
            />
          </Show>
          <AppWorkspace.SidebarItem icon="ti ti-affiliate" href={graphHref()} active={props.current === "graph"}>
            {t().noteLinks}
          </AppWorkspace.SidebarItem>
          <AppWorkspace.SidebarItem
            icon="ti ti-paperclip"
            href={attachmentsHref()}
            navigation={props.sidebar.onListingNavigate ? "enhanced" : "document"}
            onNavigate={props.sidebar.onListingNavigate}
            active={props.current === "attachments"}
            meta={attachmentCount() > 0 ? count(attachmentCount()) : undefined}
          >
            {t().attachments}
          </AppWorkspace.SidebarItem>
        </AppWorkspace.SidebarSection>
        <AppWorkspace.SidebarSection
          title={filterLabel()}
          class="min-h-0 flex-1"
          actions={
            <>
              <AppWorkspace.SidebarSectionAction visibility="always">
                <IconButton
                  size="xs"
                  label={t().recent}
                  tooltip={t().recentlyChanged}
                  aria-pressed={filter().view === "recents"}
                  onClick={() => toggleFilter("recents")}
                >
                  <i class="ti ti-clock" aria-hidden="true" />
                </IconButton>
              </AppWorkspace.SidebarSectionAction>
              <AppWorkspace.SidebarSectionAction visibility="always">
                <IconButton
                  size="xs"
                  label={t().favorites}
                  tooltip={t().favorites}
                  aria-pressed={filter().view === "favorites"}
                  onClick={() => toggleFilter("favorites")}
                >
                  <i class="ti ti-star" aria-hidden="true" />
                </IconButton>
              </AppWorkspace.SidebarSectionAction>
              <AppWorkspace.SidebarSectionAction visibility="always">
                <Show
                  when={filter().view}
                  fallback={
                    <Tooltip.Anchor content={t().sortNotes}>
                      <SelectChip
                        aria-label={t().sortNotes}
                        value={treeSort()}
                        onValueChange={changeTreeSort}
                        icon="ti ti-arrows-sort"
                        iconOnly
                        size="xs"
                        options={treeSortOptions()}
                      />
                    </Tooltip.Anchor>
                  }
                >
                  <IconButton size="xs" label={t().clearFilter} tooltip={t().clearFilter} onClick={() => setFilter({})}>
                    <i class="ti ti-x" aria-hidden="true" />
                  </IconButton>
                </Show>
              </AppWorkspace.SidebarSectionAction>
            </>
          }
        >
          <Show
            when={filter().view}
            fallback={
              <NoteTree
                tree={tree}
                titleOf={titleOf}
                notebookId={notebook().id}
                selectedNoteId={currentNoteId()}
                presentationMode={props.sidebar.presentationMode}
                homepageId={notebook().homepageNoteId}
                onMove={orderable() ? (move) => actions.handlePlace(move.id, placementForMove(withoutPagingRows(move))) : undefined}
                noteMenu={noteMenu}
              />
            }
          >
            <Show when={listedNotes().length > 0} fallback={<SidebarListFeedback sidebar={props.sidebar} />}>
              <NoteRowsContextMenu menu={listMenu}>
                <AppWorkspace.NavTree ariaLabel={filterLabel()} selectedId={currentNoteId()}>
                  <For each={listedNotes()}>
                    {(note) => (
                      <AppWorkspace.NavTree.Item
                        id={note.id}
                        class="notebook-note-row"
                        label={<NoteRowLabel note={note} title={titleOf(note)} emoji={isHomepage(note) ? null : noteEmoji(note.icon)} />}
                        description={<span class="notebook-note-date">{listMeta(note)}</span>}
                        icon={
                          isHomepage(note) ? "ti ti-home" : noteEmoji(note.icon) ? undefined : noteSignClass(note.icon, "ti ti-file-text")
                        }
                        iconLabel={isHomepage(note) ? t().homepage : undefined}
                        href={listHref(note)}
                        navigation="document"
                        actions={<NoteRowMenu note={note} items={noteMenu(note, null)} />}
                      />
                    )}
                  </For>
                  <Show when={list.hasMore()}>
                    <AppWorkspace.NavTree.Item
                      id="more:list"
                      label={t().moreNotes({ count: list.total() - listedNotes().length })}
                      icon={list.loading() ? "ti ti-loader-2 animate-spin" : "ti ti-chevrons-down"}
                      class="notebook-tree-more"
                      onSelect={() => {
                        const shown = listedNotes().length;
                        void list.showMore().then(() => focusTreeRow(listedNotes()[shown]?.id));
                      }}
                    />
                  </Show>
                </AppWorkspace.NavTree>
              </NoteRowsContextMenu>
            </Show>
          </Show>
        </AppWorkspace.SidebarSection>
      </AppWorkspace.SidebarBody>

      <AppWorkspace.SidebarFooter class="notebook-sidebar-foot">
        <Show when={canWrite}>
          <AppWorkspace.SidebarItem
            icon="ti ti-trash"
            href={trashHref()}
            active={props.current === "trash"}
            meta={trashCount() > 0 ? count(trashCount()) : undefined}
          >
            {t().trash}
          </AppWorkspace.SidebarItem>
        </Show>
        <AppWorkspace.SidebarItem icon="ti ti-settings" onClick={() => void openSettings()}>
          {t().settings}
        </AppWorkspace.SidebarItem>
      </AppWorkspace.SidebarFooter>
    </div>
  );
}
