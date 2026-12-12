import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import type { NavigationController } from "@k2b/ui";
import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, HeadSearch, Menu, Pane, Row, Section, Tabs, Text, VirtualList, Workspace } from "@k2b/ui/v2";
import { type JSX, Match, Show, Switch } from "solid-js";
import type { NoteGraph } from "../../../../service/links";
import { notebookWorkspaceMessages } from "../../messages";
import GraphDisplays from "./GraphDisplays";
import GraphTable from "./GraphTable";
import { type GraphProps, useGraphView } from "./graph-controller";
import { GRAPH_DISPLAY_REGISTRY } from "./graph-displays";
import { matchesQuery } from "./model";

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
                icon="affiliate"
                text={t().graphUnavailable}
                action={{ label: t().graphBackToNote, icon: "arrow-left", href: props.backHref ?? `/app/notebooks/${props.notebookId}` }}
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
  const t = g.t;
  const locale = useLocale();
  const linkOptions = () => [
    { value: "all" as const, label: t().graphLinksAll, icon: "circles" },
    { value: "linked" as const, label: t().graphLinksLinked, icon: "affiliate" },
    { value: "unlinked" as const, label: t().graphLinksUnlinked, icon: "circle-dashed" },
  ];
  /**
   * Focuses the link of a row in a list that draws only the rows in view: the list scrolls to the row first where it is
   * not drawn. Without `href` it is the list's first row.
   */
  const focusRow = (index: number, href?: string) => {
    const links = () =>
      [
        ...(workspace()?.querySelectorAll<HTMLAnchorElement>('[data-k2-part="Pane"] :is(tbody tr, [data-k2-part="Row"]) a[href]') ?? []),
      ].filter((link) => link.getClientRects().length > 0);
    const link = () => (href ? links().find((item) => item.getAttribute("href") === href) : links()[0]);
    const row = links()[0]?.closest<HTMLElement>('tr, [data-k2-part="Row"]');
    let port = row?.parentElement;
    while (port && !(port.scrollHeight > port.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(port).overflowY)))
      port = port.parentElement;
    const drawn = link();
    if (!row || !port || (drawn && (href || port.scrollTop === 0))) return drawn?.focus();
    const list = row.closest<HTMLElement>('[data-k2-part="VirtualList"]');
    const top = list ? list.getBoundingClientRect().top - port.getBoundingClientRect().top + port.scrollTop : 0;
    port.scrollTop = href ? top + index * row.getBoundingClientRect().height - port.clientHeight / 2 : 0;
    requestAnimationFrame(() => requestAnimationFrame(() => link()?.focus()));
  };
  // Enter jumps to the first match: in the list to its row, without links to the note, else into the display.
  const jump = () => {
    const first = g.hits()[0];
    if (!first && (g.state().list || !g.hasLinks)) return;
    if (g.state().list) focusRow(0);
    else if (!g.hasLinks)
      focusRow(
        g.model.notes.findIndex((note) => note.id === first!.id),
        g.noteHref(first!.id),
      );
    else if (g.display() === "timeline") g.focusNote();
    else g.focusNote(first?.id);
  };
  // A large notebook's graph holds the pages around one page: its count says of how many. The list counts its rows
  // only; each row names its links.
  const listCount = () => {
    const notes = g.query().trim() ? g.hits().length : g.notes().length;
    const scope = props.graph.scope;
    return scope ? t().graphListCountScoped({ notes, total: scope.total }) : t().graphListCount({ notes });
  };
  // Umgebung around a note whose links the filters hide, or that has none: the display gives way to a way out.
  // k2b-ui gap: Empty takes one sentence and one way out. Its second way (Ganzes Notizbuch zeigen when the filters hide
  // the links) and the `/note` hint wait for an Empty with a secondary action (lane DP); the Network tab and the head's ×
  // stay as the other ways meanwhile.
  const localEmpty = () => {
    const current = g.current();
    if (g.state().list || g.display() !== "neighborhood" || !current) return null;
    if (g.notes().some((note) => current.neighbours.has(note.id))) return null;
    const title = current.title || t().untitled;
    return current.deg > 0
      ? { icon: "filter", text: t().graphLocalFilteredTitle({ title }), action: { label: t().graphResetFilters, onClick: g.resetFilters } }
      : {
          icon: "topology-star-3",
          text: t().graphLocalEmpty({ title }),
          action: { label: t().graphShowWholeNotebook, icon: "affiliate", onClick: () => g.leaveEmpty({ display: "network" }) },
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
                <Show when={g.hasLinks && !g.state().list}>
                  <Tabs
                    label={t().graphDisplay}
                    items={GRAPH_DISPLAY_REGISTRY.map((entry) => ({
                      label: entry.label(t()),
                      icon: entry.icon.replace(/^ti ti-/, ""),
                      // k2b-ui gap: #4389 (Z2, Tabs `defaultOn`) – until it lands, no tab is current before the browser knows
                      // the width; then Netz takes defaultOn "wide" and Umgebung "phone". The display is the same on both sides.
                      current: g.display() === entry.id,
                      onClick: () => g.update({ display: entry.id }),
                    }))}
                  />
                </Show>
                {/* How many notes and links the notebook's graph holds, as the mockup puts it in the head; only where the
                    displays keep their names beside it (app.css), so nothing moves when it goes. */}
                <Show when={g.hasLinks && !g.state().list}>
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
                      <Show when={g.query().trim() && !g.state().list && g.hits().length > 0}>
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
                {/* Without links there is nothing to filter or zoom. */}
                <Show when={g.hasLinks}>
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
                <Button icon="x" label={t().closeGraph} href={g.closeHref()} keep />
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
            <Empty icon="affiliate" text={t().graphNoNotes} action={{ label: t().closeGraph, icon: "x", href: g.closeHref() }} />
          </Match>
          {/* Without links the notes stand under one section head: how many and that none is linked, and how to link one.
              The way back is the head's ×, once. The list draws the rows in view. */}
          <Match when={!g.hasLinks && !g.state().list}>
            <Section title={t().graphUnlinkedNotes({ count: g.model.notes.length })} summary={t().graphLinkHint} />
            <VirtualList
              label={t().graphUnlinkedNotes({ count: g.model.notes.length })}
              items={g.model.notes}
              rowKey={(note) => note.id}
              restoreKey={g.listKey("unlinked")}
              marked
            >
              {(note) => (
                <Row
                  // the note in its area's colour, as the graph draws it; the area's name only where there are several
                  mark={{ icon: "file-text", color: `var(--notebook-graph-area-${note.area.slot})` }}
                  lines={[note.title || t().untitled]}
                  meta={g.model.areas.filter((area) => area.count > 0).length > 1 ? g.areaName(note.area) : undefined}
                  // when it changed, so a row says what matters on the phone too
                  time={dates.formatDateTimeRelative(note.updatedAt, { base: props.now, locale: locale() })}
                  strong={!!g.query().trim() && matchesQuery(note, g.query())}
                  href={g.noteHref(note.id)}
                />
              )}
            </VirtualList>
          </Match>
          <Match when={g.notes().length === 0}>
            <Empty
              icon="filter"
              text={
                g.model.areas.every((area) => area.count === 0 || g.state().hide.includes(area.key))
                  ? t().graphFilterAllHidden
                  : g.state().links === "unlinked"
                    ? t().graphFilterAllLinked
                    : t().graphFilterNoneLinked
              }
              action={{ label: t().graphResetFilters, onClick: g.resetFilters }}
            />
          </Match>
          <Match when={g.state().list && g.query().trim() && g.hits().length === 0}>
            <Empty icon="search" text={t().graphNoMatches} action={{ label: t().clearSearch, onClick: () => g.update({ q: "" }) }} />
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
                  <Show when={localEmpty()}>{(empty) => <Empty icon={empty().icon} text={empty().text} action={empty().action} />}</Show>
                }
              />
            </Canvas>
          </Match>
        </Switch>
      </Pane>
    </Workspace>
  );
}
