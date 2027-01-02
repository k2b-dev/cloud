import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Shares } from "./v2-table-shares.fixture";

/** The record over its table as the server sends it: hydratable markup and the hydration script. */
export const render = (props: Shares) => ({ html: renderToString(() => <Fixture {...props} />), script: generateHydrationScript() });
