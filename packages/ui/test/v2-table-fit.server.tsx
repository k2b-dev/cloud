import { generateHydrationScript, renderToString } from "solid-js/web";
import { TableFitFixture } from "./v2-table-fit.fixture";

/** The table of six columns as the server sends it: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <TableFitFixture />), script: generateHydrationScript() });
