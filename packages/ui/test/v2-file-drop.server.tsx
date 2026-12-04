import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-file-drop.fixture";

/** The page as the server sends it: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
