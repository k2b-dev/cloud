import { generateHydrationScript, renderToString } from "solid-js/web";
import { SearchAbove, type SearchAboveScene } from "./v2-search-above.fixture";

export const render = (scene: SearchAboveScene) => ({
  html: renderToString(() => <SearchAbove {...scene} />),
  script: generateHydrationScript(),
});
