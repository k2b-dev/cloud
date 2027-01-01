import { generateHydrationScript, renderToString } from "solid-js/web";
import { CellChanges, type Config } from "./v2-table-cell-changes.fixture";

/** The table as the server sends it: hydratable markup and the hydration script. */
export const render = (config: Config) => ({
  html: renderToString(() => <CellChanges {...config} />),
  script: generateHydrationScript(),
});
