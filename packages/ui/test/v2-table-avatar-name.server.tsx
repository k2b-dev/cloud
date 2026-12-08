import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-table-avatar-name.fixture";

/** The files' table as the server sends it: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
