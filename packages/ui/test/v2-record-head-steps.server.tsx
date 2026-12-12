import { generateHydrationScript, renderToString } from "solid-js/web";
import { RecordHeadStepsFixture, type RecordHeadStepsProps } from "./v2-record-head-steps.fixture";

/** The head as the server sends it: hydratable markup and the hydration script. */
export const render = (props: RecordHeadStepsProps) => ({
  html: renderToString(() => <RecordHeadStepsFixture {...props} />),
  script: generateHydrationScript(),
});
