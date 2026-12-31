import { generateHydrationScript, renderToString } from "solid-js/web";
import { Page } from "./v2-filter-only.fixture";

export const render = (search: string) => ({
  html: renderToString(() => <Page search={search} />),
  script: generateHydrationScript(),
});
