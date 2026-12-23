import { generateHydrationScript, renderToString } from "solid-js/web";
import { type Scene, SelectSearchFixture } from "./v2-select-search.fixture";

export const render = (scene: Scene) => ({
  html: renderToString(() => <SelectSearchFixture scene={scene} />),
  script: generateHydrationScript(),
});
