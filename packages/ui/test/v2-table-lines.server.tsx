import { generateHydrationScript, renderToString } from "solid-js/web";
import { readTableLayout } from "../src/v2";
import { LinesFixture, type LinesScene, type LinesSnapshot } from "./v2-table-lines.fixture";

export const render = (scene: LinesScene, cookie: string) => {
  const snapshot: LinesSnapshot = { scene, initial: readTableLayout(cookie, "lines") };
  return { html: renderToString(() => <LinesFixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
