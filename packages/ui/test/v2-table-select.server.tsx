import { generateHydrationScript, renderToString } from "solid-js/web";
import { TableSelectFixture } from "./v2-table-select.fixture";
export const render = (props: { virtual?: boolean; loading?: boolean } = {}) => ({
  html: renderToString(() => <TableSelectFixture {...props} />),
  script: generateHydrationScript(),
});
