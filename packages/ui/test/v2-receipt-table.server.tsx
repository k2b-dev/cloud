import { generateHydrationScript, renderToString } from "solid-js/web";
import { Receipts } from "./v2-receipt-table.fixture";

export const render = (scene: string) => ({
  html: renderToString(() => <Receipts scene={scene} />),
  script: generateHydrationScript(),
});
