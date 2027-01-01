import { generateHydrationScript, renderToString } from "solid-js/web";
import { CellsFixture, type CellsLook } from "./v2-cell-actions.fixture";

/** The table as the server sends it. */
export const render = (look: CellsLook) => ({
  html: renderToString(() => <CellsFixture {...look} />),
  script: generateHydrationScript(),
});
