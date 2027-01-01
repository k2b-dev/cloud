import { generateHydrationScript, renderToString } from "solid-js/web";
import { SignsFixture, type SignsScene, type SignsSnapshot } from "./v2-table-signs.fixture";

export const render = (scene: SignsScene) => {
  const snapshot: SignsSnapshot = { scene };
  return { html: renderToString(() => <SignsFixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
