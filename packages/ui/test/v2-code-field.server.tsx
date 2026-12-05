import { generateHydrationScript, renderToString } from "solid-js/web";
import { type CodeFixtureProps, Fixture } from "./v2-code-field.fixture";

export const render = (props: CodeFixtureProps) => ({
  html: renderToString(() => <Fixture {...props} />),
  script: generateHydrationScript(),
});
