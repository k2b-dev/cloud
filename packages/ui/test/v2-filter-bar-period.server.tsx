import { generateHydrationScript, renderToString } from "solid-js/web";
import { Invoices } from "./v2-filter-bar-period.fixture";

export const render = (search: string, path: string) => ({
  html: renderToString(() => <Invoices search={search} path={path} />),
  script: generateHydrationScript(),
});
