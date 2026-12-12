import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-drawer.fixture";

/** The fixture as the server sends it: hydratable markup and the hydration script; `primary` gives it a main action. */
export const render = (primary = false) => ({
  html: renderToString(() => <Fixture primary={primary} />),
  script: generateHydrationScript(),
});
