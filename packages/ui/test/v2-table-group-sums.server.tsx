import { generateHydrationScript, renderToString } from "solid-js/web";
import { SumsFixture, type SumsOptions } from "./v2-table-group-sums.fixture";

export const render = (options: SumsOptions) => ({
  html: renderToString(() => <SumsFixture {...options} />),
  script: generateHydrationScript(),
});
