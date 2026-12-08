import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-button-reason.fixture";

/** The buttons as the server sends them: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
