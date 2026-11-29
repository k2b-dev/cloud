import { navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import QueryScreen, { type SavedQuery } from "./QueryScreen";

/**
 * The query of a base on v2, for both of its addresses: `/query` (a new query, also with a table or view as its
 * source) and a saved query's view address (a view that groups or aggregates). One screen; the saved queries are its
 * tabs.
 */
export default function QueryScreenIsland(props: { state: PublicOkWorkspaceState }) {
  const state = props.state;
  const route = state.route;
  if (route.kind !== "query" && route.kind !== "queryResultView") return null;
  const views = Object.values(state.catalog.viewsByTable).flat();
  const savedQueries: SavedQuery[] = route.savedQueryIds.flatMap((id) => {
    const view = views.find((each) => each.id === id);
    return view ? [{ id: view.id, tableId: view.tableId, name: view.name }] : [];
  });
  // the sidebar marks "Abfragen" for every tab of the screen
  const frame = navigationState(state);
  const queryFrame = { ...frame, route: { ...frame.route, kind: "query" as const, activeKey: "query" } };
  const common = {
    frame: queryFrame,
    revision: state.workspaceRevision,
    baseId: state.base.id,
    baseName: state.base.name,
    tables: state.catalog.tables,
    viewsByTable: state.catalog.viewsByTable,
  };
  if (route.kind === "query")
    return (
      <QueryScreen
        {...common}
        savedQueries={savedQueries}
        fieldsByTable={state.catalog.fieldsByTable}
        initialQuery={route.initialQuery}
        initialCursor={route.initialCursor}
        initialPreview={route.initialPreview}
        queryPath={route.queryPath}
        currentSource={route.currentSource}
      />
    );
  // a view this person reaches by its link may stand on a table the catalog does not list: it keeps its own tab
  const own = savedQueries.some((query) => query.id === route.activeView.id)
    ? savedQueries
    : [...savedQueries, { id: route.activeView.id, tableId: route.activeTable.id, name: route.activeView.name }];
  return (
    <QueryScreen
      {...common}
      savedQueries={own}
      saved={{ table: route.activeTable, view: route.activeView, canEdit: route.canEditActiveView }}
      fieldsByTable={{ ...state.catalog.fieldsByTable, [route.activeTable.id]: route.fields }}
      initialQuery={route.initialDraft ?? route.activeView.source}
      initialCursor={route.initialCursor}
      initialPreview={route.initialResult}
      queryPath={`/app/grids/${encodeURIComponent(state.base.id)}/table/${encodeURIComponent(route.activeTable.id)}/view/${encodeURIComponent(route.activeView.id)}`}
    />
  );
}
