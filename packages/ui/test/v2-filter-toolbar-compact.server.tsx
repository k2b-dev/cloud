import { generateHydrationScript, renderToString } from "solid-js/web";
import { Toolbar } from "./v2-filter-toolbar-compact.fixture";

export const render = (search: string) => ({
  html: renderToString(() => <Toolbar search={search} />),
  script: generateHydrationScript(),
});
