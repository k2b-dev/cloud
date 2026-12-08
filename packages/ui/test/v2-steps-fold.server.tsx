import { generateHydrationScript, renderToString } from "solid-js/web";
import { StepsFoldFixture, type StepsFoldProps } from "./v2-steps-fold.fixture";

/** The way as the server sends it: hydratable markup and the hydration script. */
export const render = (props: StepsFoldProps) => ({
  html: renderToString(() => <StepsFoldFixture {...props} />),
  script: generateHydrationScript(),
});
