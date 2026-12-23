import { generateHydrationScript, renderToString } from "solid-js/web";
import { Orders } from "./v2-editable-table.fixture";

export const render = (scene: string) => ({
  html: renderToString(() => <Orders scene={scene} />),
  script: generateHydrationScript(),
});
