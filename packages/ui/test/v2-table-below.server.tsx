import { generateHydrationScript, renderToString } from "solid-js/web";
import { readTableLayout } from "../src/v2";
import { BelowFixture, type BelowScene, type BelowSnapshot } from "./v2-table-below.fixture";

export const render = (scene: BelowScene, cookie: string) => {
  const snapshot: BelowSnapshot = { scene, initial: readTableLayout(cookie, "documents") };
  return { html: renderToString(() => <BelowFixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
