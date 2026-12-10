import { generateHydrationScript, renderToString } from "solid-js/web";
import { TableSelectFixture, type TableSelectFixtureProps } from "./v2-table-select.fixture";
export const render = (props: TableSelectFixtureProps = {}) => ({
  html: renderToString(() => <TableSelectFixture {...props} />),
  script: generateHydrationScript(),
});
