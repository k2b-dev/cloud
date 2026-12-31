import { generateHydrationScript, renderToString } from "solid-js/web";
import { forms, kept, PairsFixture, type PairsScene, steps } from "./v2-table-pairs.fixture";

export { forms, kept, steps };

/** The tables as the server sends them: hydratable markup and the hydration script. */
export const render = (scene: PairsScene) => ({
  html: renderToString(() => <PairsFixture scene={scene} />),
  script: generateHydrationScript(),
});
