import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { isComposingKey } from "@k2b/stdlib/browser";
import type { NavigationController } from "@k2b/ui";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, HeadSearch, Illustration, Menu, Pane, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { type JSX, Match, Show, Switch } from "solid-js";
import type { NoteGraph } from "../../../../service/links";
import { notebookWorkspaceMessages } from "../../messages";
import GraphDisplays from "./GraphDisplays";
import GraphTable from "./GraphTable";
import { type GraphProps, useGraphView } from "./graph-controller";
import { GRAPH_DISPLAY_REGISTRY } from "./graph-displays";

/** What frames the graph: the sidebar of its shell (the notebook's or Book's) and the phone menu. */
export type GraphShell = {
  sidebar: JSX.Element;
  navigation: NavigationController;
  navigationLabel: string;
  /**
   * What follows the notebook while the graph shows, such as Book's live updates: mounted once beside the workspace,
   * so it keeps its state in the list, the empty states and every display, and its notice lies over the page.
   */
  live?: JSX.Element;
};

export type GraphFrameProps = Omit<GraphProps, "graph"> & {
  /** The graph, or none when the page could not load it. */
  graph: NoteGraph | null;
  shell: GraphShell;
};

/** The selector of the graph's empty states, where a way out hands the focus on. */
const EMPTY = '[data-k2-part="Empty"]';
const workspace = () => document.querySelector<HTMLElement>("[data-k2-workspace]") ?? undefined;

/**
 * The Links graph of one notebook on v2, in the notebook's shell or in Book's. Two rows stand above the content: the
 * workspace head (title, search, As list, close) and the pane head (the displays as tabs, which notes and areas,
 * depth, zoom). The chosen display stands in a `Canvas`, or the notes as a table. The address owns the view, so
 * reload and Back show the same display, filters and search.
 */
export default function GraphFrame(props: GraphFrameProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return (
    <>
      {/* k2b-ui gap: Nav tree – the phone menu keeps the v1 navigation with the whole tree. */}
      <WorkspaceNavigationProvider navigation={props.shell.navigation} label={props.shell.navigationLabel} />
      {props.shell.live}
      <Show
        when={props.graph}
        fallback={
          // no head row of a close button alone: the empty state's own action leads back to the note
          <Workspace sidebar={props.shell.sidebar}>
            <Pane label={t().graphTitle}>
              <Empty
                illustration={<Illustration name="error" />}
                title={t().graphNotLoadedTitle}
                text={t().graphNotLoaded}
                inlineAction={{ label: t().graphGoBack, href: props.backHref ?? `/app/notebooks/${props.notebookId}` }}
              />
            </Pane>
          </Workspace>
        }
      >
        {(graph) => <GraphView {...props} graph={graph()} />}
      </Show>
    </>
  );
}

function GraphView(props: Omit<GraphFrameProps, "graph"> & { graph: NoteGraph }) {
  const g = useGraphView(props, { root: workspace, empty: EMPTY });
  let search: HTMLInputElement | HTMLTextAreaElement | undefined;
  const t = g.t;
  const linkOptions = () => [
    { value: "all" as const, label: t().graphLinksAll, icon: "circles" },
    { value: "linked" as const, label: t().graphLinksLinked, icon: "affiliate" },
    { value: "unlinked" as const, label: t().graphLinksUnlinked, icon: "circle-dashed" },
  ];
  // The table filters its rows as we type. Its first result may not be drawn until the virtual window returns to the top.
  const jump = () => {
    if (!g.state().list) return g.focusNote(g.display() === "timeline" ? undefined : g.hits()[0]?.id);
    if (!g.hits().length) return;
    const table = workspace()?.querySelector<HTMLElement>('[data-k2-part="Pane"] [data-k2-part="Table"]');
    if (!table) return;
    table.scrollTop = 0;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => table.querySelector<HTMLAnchorElement>('tbody tr a[href], [data-k2-part="Row"] a[href]')?.focus()),
    );
  };
  // A large notebook's graph holds the pages around one page: its count says of how many. The list counts its rows
  // only; each row names its links.
  const listCount = () => {
    const notes = g.query().trim() ? g.hits().length : g.notes().length;
    const scope = props.graph.scope;
    return scope ? t().graphListCountScoped({ notes, total: scope.total }) : t().graphListCount({ notes });
  };
  const allHidden = () => g.model.areas.every((area) => area.count === 0 || g.state().hide.includes(area.key));
  // Umgebung around a note whose links the filters hide, or that has none: the display gives way to a way out.
  const localEmpty = () => {
    const current = g.current();
    if (g.state().list || g.display() !== "neighborhood" || !current) return null;
    if (g.notes().some((note) => current.neighbours.has(note.id))) return null;
    const title = current.title || t().untitled;
    return current.deg > 0
      ? {
          filtered: true,
          title: t().graphLocalFilteredTitle,
          text: t().graphLocalFiltered({ title }),
          action: { label: t().graphResetFilters, onClick: g.resetFilters },
        }
      : {
          filtered: false,
          title: t().graphLocalEmptyTitle,
          text: t().graphLocalEmpty({ title }),
          action: { label: t().graphShowWholeNotebook, onClick: () => g.leaveEmpty({ display: "network" }) },
        };
  };
  // A new centre whose links the filters hide replaces the display with its way out, which takes the focus.
  const focusEmpty = () => requestAnimationFrame(() => workspace()?.querySelector<HTMLElement>(`${EMPTY} :is(button, a[href])`)?.focus());

  return (
    <Workspace
      sidebar={props.shell.sidebar}
      head={
        // ONE head row (rule: head as one block): the displays, or the list's count, at the start; search, filters, zoom,
        // As list and close at the end. No title: the sidebar's current entry names the page, and on the phone the
        // displays say where you are. A notebook without notes has none of them: no head row then, and the empty
        // state's own way out closes the graph (no head row with a lone ×).
        g.model.notes.length > 0 && (
          <Bar
            start={
              <>
                <Show when={!g.state().list}>
                  <Tabs
                    label={t().graphDisplay}
                    items={GRAPH_DISPLAY_REGISTRY.map((entry) => ({
                      label: entry.label(t()),
                      icon: entry.icon.replace(/^ti ti-/, ""),
                      current: g.display() === entry.id,
                      onClick: () => g.update({ display: entry.id }),
                    }))}
                  />
                </Show>
                {/* How many notes and links the notebook's graph holds, as the mockup puts it in the head; only where the
                    displays keep their names beside it (app.css), so nothing moves when it goes. */}
                <Show when={!g.state().list}>
                  <span data-notebook-graph-count="">
                    <Text type="meta">{t().graphNoteCount({ notes: g.model.notes.length, links: g.model.edges.length })}</Text>
                  </span>
                </Show>
                {/* The list stands instead of the drawing: the head says how many notes it holds, and As list returns to
                    the display. */}
                <Show when={g.state().list && g.model.notes.length > 0}>
                  <Text type="meta">{listCount()}</Text>
                </Show>
              </>
            }
            end={
              <>
                <Show when={g.model.notes.length > 0}>
                  <HeadSearch
                    ref={(field) => {
                      search = field;
                    }}
                    label={t().graphFindLabel}
                    placeholder={t().graphFind}
                    value={g.query()}
                    onInput={(q) => g.update({ q })}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || isComposingKey(event)) return;
                      event.preventDefault();
                      jump();
                    }}
                    end={
                      <Show when={g.query().trim() && !g.state().list}>
                        <Text type="meta">{t().graphHits({ count: g.hits().length })}</Text>
                      </Show>
                    }
                  />
                </Show>
                {/* the list's order, also where its columns give way to rows (the phone) */}
                <Show when={g.state().list && g.model.notes.length > 0}>
                  <Menu
                    icon="arrows-sort"
                    label={t().graphOrder}
                    items={[
                      {
                        title: t().graphOrder,
                        choice: g.state().sort ?? "tree",
                        onChoose: (sort) => g.update({ sort: sort === "changed" || sort === "changed-asc" ? sort : null }),
                        items: [
                          { label: t().graphOrderTree, value: "tree" },
                          { label: t().graphOrderNewest, value: "changed" },
                          { label: t().graphOrderOldest, value: "changed-asc" },
                        ],
                      },
                    ]}
                  />
                </Show>
                {/* a symbol, so the phone keeps it in the head; the menu says which notes, depth and areas show */}
                <Menu
                  icon="filter"
                  label={t().graphWhichNotes}
                  items={[
                    {
                      title: t().graphWhichNotes,
                      choice: g.state().links,
                      onChoose: (links) => g.update({ links: linkOptions().find((option) => option.value === links)?.value ?? "all" }),
                      items: linkOptions().map((option) => ({ label: option.label, icon: option.icon, value: option.value })),
                    },
                    // Umgebung's depth: one step or two around the centre
                    ...(!g.state().list && g.display() === "neighborhood"
                      ? [
                          {
                            title: t().graphDepth,
                            choice: g.state().depth === 1 ? "1" : "2",
                            onChoose: (depth: string) => g.update({ depth: depth === "1" ? 1 : 2 }),
                            items: [
                              { label: t().graphDepthOne, value: "1" },
                              { label: t().graphDepthTwo, value: "2" },
                            ],
                          },
                        ]
                      : []),
                    // k2b-ui gap: a menu entry takes no data colour, so an area shows no dot here; the graph keeps the colours.
                    {
                      title: t().graphAreas,
                      items: g.model.areas
                        .filter((area) => area.count > 0)
                        .map((area) => ({
                          label: g.areaName(area),
                          meta: String(area.count),
                          checked: !g.state().hide.includes(area.key),
                          onClick: () => g.toggleArea(area.key),
                        })),
                    },
                  ]}
                />
                {/* zoom has nothing to do in the list; on the phone the fingers zoom, so these give way there */}
                <Show when={!g.state().list}>
                  <Button icon="minus" label={t().zoomOut} disabled={!g.showsGraph()} onClick={() => g.controls()?.zoom(1 / 1.25)} />
                  <Button icon="plus" label={t().zoomIn} disabled={!g.showsGraph()} onClick={() => g.controls()?.zoom(1.25)} />
                  <Button icon="focus-centered" label={t().fitGraph} disabled={!g.showsGraph()} onClick={() => g.controls()?.fit()} />
                </Show>
                <Show when={g.model.notes.length > 0}>
                  <Button
                    icon="list-details"
                    label={t().graphAsList}
                    pressed={g.state().list}
                    keep
                    onClick={() => g.update({ list: !g.state().list })}
                  />
                </Show>
                <Button icon="x" label={t().closeGraph} href={g.closeHref()} closes />
              </>
            }
          />
        )
      }
    >
      {/* k2b-ui gap: context column (DR, #4340) – from ~1680 px the open note's links, people and last change beside the
          drawing; the drawing takes the width meanwhile. */}
      <Pane label={t().graphTitle}>
        <Switch>
          <Match when={g.model.notes.length === 0}>
            <Empty
              illustration={<Illustration name="welcome" />}
              title={t().noNotesTitle}
              text={t().graphNoNotes}
              inlineAction={{ label: t().graphLeave, href: g.closeHref() }}
            />
          </Match>
          <Match when={g.notes().length === 0}>
            <Empty
              illustration={<Illustration name="filter" />}
              title={
                allHidden() ? t().graphAllHiddenTitle : g.state().links === "unlinked" ? t().graphAllLinkedTitle : t().graphNoneLinkedTitle
              }
              text={allHidden() ? t().graphFiltered : t().graphFilteredAreas}
              inlineAction={{ label: t().graphResetFilters, onClick: g.resetFilters }}
            />
          </Match>
          <Match when={g.state().list && g.query().trim() && g.hits().length === 0}>
            <Empty
              illustration={<Illustration name="search" />}
              title={t().noHitsTitle({ query: g.query().trim() })}
              text={t().searchOffer}
              inlineAction={{
                label: t().clearSearch,
                onClick: () => {
                  g.update({ q: "" });
                  // the button leaves with this state; the next word is typed where the last one stood
                  search?.focus();
                },
              }}
            />
          </Match>
          <Match when={g.state().list}>
            <GraphTable view={g} now={props.now} />
          </Match>
          <Match when={true}>
            {/* the drawing takes the whole pane; each display draws to the size it is given */}
            <Canvas label={t().graphTitle} height="fill">
              <GraphDisplays
                graph={props}
                view={g}
                focusEmpty={focusEmpty}
                // Umgebung keeps its announcement while its way out stands in the drawing's place
                neighborhoodEmpty={
                  <Show when={localEmpty()}>
                    {(empty) => (
                      <Empty
                        fill
                        illustration={<Illustration name={empty().filtered ? "filter" : "welcome"} />}
                        title={empty().title}
                        text={empty().text}
                        inlineAction={empty().action}
                      />
                    )}
                  </Show>
                }
              />
            </Canvas>
          </Match>
        </Switch>
      </Pane>
    </Workspace>
  );
}
