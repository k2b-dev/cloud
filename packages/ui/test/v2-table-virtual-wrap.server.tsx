import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Shrinks } from "./v2-table-virtual-wrap.fixture";

/** The record over its large table as the server sends it: hydratable markup and the hydration script. */
export const render = (props: Shrinks) => ({ html: renderToString(() => <Fixture {...props} />), script: generateHydrationScript() });
