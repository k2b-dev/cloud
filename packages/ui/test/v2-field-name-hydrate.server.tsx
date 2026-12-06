import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-field-name-hydrate.fixture";

/** The named controls as the server sends them: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
