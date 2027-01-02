import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-bar-tabs.fixture";
import type { Scene } from "./v2-bar-tabs.labels";

/** The heads' page as the server sends it: hydratable markup and the hydration script. */
export const render = (scene: Scene) => ({ html: renderToString(() => <Fixture {...scene} />), script: generateHydrationScript() });
