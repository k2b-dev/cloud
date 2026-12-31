import { generateHydrationScript, renderToString } from "solid-js/web";
import { HeadingsFixture, type HeadingsScene } from "./v2-table-headings.fixture";

export const render = (scene: HeadingsScene) => ({
  html: renderToString(() => <HeadingsFixture {...scene} />),
  script: generateHydrationScript(),
});
