import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Scene } from "./v2-fold-prepaint.fixture";

/** The probe's page as the server sends it: hydratable markup and the hydration script. */
export const render = (scene: Scene) => ({ html: renderToString(() => <Fixture {...scene} />), script: generateHydrationScript() });
