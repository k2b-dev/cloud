import { generateHydrationScript, renderToString } from "solid-js/web";
import { readTableLayout } from "../src/v2";
import { TableLayoutFixture } from "./v2-table-layout.fixture";

export const render = (header: string) => {
  const initial = readTableLayout(header, "stock");
  return { html: renderToString(() => <TableLayoutFixture initial={initial} />), initial, script: generateHydrationScript() };
};
