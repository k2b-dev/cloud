import { generateHydrationScript, renderToString } from "solid-js/web";
import type { TableLayoutValue } from "../src/v2";
import { type TableLook, TableLookFixture } from "./v2-table-look.fixture";

/** One form of the table as the server sends it. */
export const render = (look: TableLook, initial?: TableLayoutValue) => ({
  html: renderToString(() => <TableLookFixture look={look} initial={initial} />),
  script: generateHydrationScript(),
});
