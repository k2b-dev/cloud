import { generateHydrationScript, renderToString } from "solid-js/web";
import { RowEndFitFixture, type RowEndFitProps } from "./v2-row-end-fit.fixture";

/** The rows as the server sends them: hydratable markup and the hydration script. */
export const render = (props: RowEndFitProps) => ({
  html: renderToString(() => <RowEndFitFixture {...props} />),
  script: generateHydrationScript(),
});
