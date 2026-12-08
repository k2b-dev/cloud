import { query as queries } from "@k2b/stdlib/solid";
import { apiClient } from "@/api/client";
import type { SpacesSidebarCurrent, SpacesSidebarData } from "../[id]/_components/sidebar/spaces-navigation";
import { subscribeToSpacesDataInvalidation } from "../[id]/_components/workspace/workspace-events";

type SidebarRead = Pick<SpacesSidebarData, "spaces" | "unlistedSpaceCount" | "myWorkCount">;

/**
 * The sidebar's Spaces and counts, first as the server rendered them, read again after each change to the view (a task
 * created, completed or moved here, or someone else's change that reached the page), so the counts follow it. The
 * numbers on screen stay until the new ones arrive, and the latest read wins. A failed read keeps them and the next
 * change reads again; the view reports its own failure, and the sidebar's read does not hold up the view's refresh. A
 * page whose change reads no view again, such as a task ticked off in For me, which stays ticked in its place, asks for
 * the read itself (`reread`).
 */
export function createSidebarRead(props: SpacesSidebarData & { current: SpacesSidebarCurrent }) {
  const open = () => (props.current.kind === "space" ? props.current.id : "");
  const read = queries.create<string, SidebarRead>({
    source: open,
    initial: {
      source: open(),
      data: { spaces: props.spaces, unlistedSpaceCount: props.unlistedSpaceCount, myWorkCount: props.myWorkCount },
    },
    load: async (space, { abortSignal }) => {
      const response = await apiClient.overview.sidebar.$get({ query: space ? { open: space } : {} }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(`The sidebar's counts could not be read (${response.status})`);
      return response.json();
    },
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["view"], () => {
        // Not part of the view's refresh: the view waits for its own read alone.
        void invalidate().catch(() => undefined);
        return Promise.resolve();
      }),
  });
  return {
    spaces: () => read.data()?.spaces ?? props.spaces,
    unlisted: () => read.data()?.unlistedSpaceCount ?? props.unlistedSpaceCount,
    myWork: () => read.data()?.myWorkCount ?? props.myWorkCount,
    reread: () => void read.refresh().catch(() => undefined),
  };
}
