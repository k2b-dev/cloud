import { navigationReferenceKey } from "../../../navigation-contracts";
import type { NavigationResource, NavigationState } from "../workspace/navigation-catalog";

type NavigationResourceType = NavigationResource["type"];

/**
 * What a base's places sum up under "Auswertung" (mockup `cloud-dev/w4-grids-home` v3, `p-home`): its saved queries
 * (views, reached from their table and the query page), its documents (the documents page) and each workflow. They
 * leave the groups, so the sidebar and the home list a base's places once and in the same order.
 */
const ANALYSIS: ReadonlySet<NavigationResourceType> = new Set(["view", "documentTemplate", "workflow"]);

/** The kinds a base without groups of its own lists its places in, in the sidebar's order. */
const PLACE_KINDS = ["table", "form", "customApp"] as const satisfies readonly NavigationResourceType[];

/** One group of a base's places: a group the base has, or a kind when it has none. */
export type PlaceGroup = { key: string; name?: string; kind?: (typeof PLACE_KINDS)[number]; places: NavigationResource[] };

/**
 * The places of a base in its own groups, as the sidebar and the home show them: the base's curated groups (a group
 * without anything this person can open stays hidden), or one group per kind when it has none. Queries, documents and
 * workflows stand under "Auswertung" instead (`analysisOf`).
 */
export const placeGroups = (state: Pick<NavigationState, "navigation">, resources: readonly NavigationResource[]): PlaceGroup[] => {
  const places = resources.filter((resource) => !ANALYSIS.has(resource.type));
  const curated = state.navigation?.groups ?? [];
  if (curated.length) {
    const byKey = new Map(places.map((resource) => [navigationReferenceKey(resource), resource]));
    return curated
      .map((group) => ({
        key: group.id,
        name: group.name,
        places: group.entries.flatMap((entry) => {
          const resource = byKey.get(navigationReferenceKey(entry));
          return resource ? [resource] : [];
        }),
      }))
      .filter((group) => group.places.length > 0);
  }
  return PLACE_KINDS.map((kind) => ({ key: kind, kind, places: places.filter((resource) => resource.type === kind) })).filter(
    (group) => group.places.length > 0,
  );
};

/** What "Auswertung" holds for this person: the saved queries, the documents, and each workflow. */
export type Analysis = {
  /** The saved queries (views) this person can open, newest change first; undefined without the query page. */
  queries?: { count: number; lastChangedAt?: string };
  /** The documents page, where the base has document templates this person can open. */
  documents: boolean;
  workflows: NavigationResource[];
};

export const analysisOf = (
  state: Pick<NavigationState, "canUseQueryWorkspace" | "catalog">,
  resources: readonly NavigationResource[],
): Analysis => {
  const views = Object.values(state.catalog.viewsByTable).flat();
  const lastChangedAt = views
    .map((view) => view.updatedAt)
    .reduce<string | undefined>((newest, at) => (!newest || at > newest ? at : newest), undefined);
  return {
    ...(state.canUseQueryWorkspace ? { queries: { count: views.length, ...(lastChangedAt ? { lastChangedAt } : {}) } } : {}),
    documents: resources.some((resource) => resource.type === "documentTemplate"),
    workflows: resources.filter((resource) => resource.type === "workflow"),
  };
};
