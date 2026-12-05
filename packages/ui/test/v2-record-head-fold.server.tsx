import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type FoldFixtureProps } from "./v2-record-head-fold.fixture";

/** The record's head as the server sends it: hydratable markup and the hydration script. */
export const render = (props: FoldFixtureProps) => ({
  html: renderToString(() => <Fixture {...props} />),
  script: generateHydrationScript(),
});
