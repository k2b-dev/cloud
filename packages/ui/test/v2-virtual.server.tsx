import { generateHydrationScript, renderToString } from "solid-js/web";
import { VirtualFixture, type VirtualScene } from "./v2-virtual.fixture";

export const render = (props: VirtualScene) => ({
  html: renderToString(() => <VirtualFixture {...props} />),
  script: generateHydrationScript(),
});
