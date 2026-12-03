import { generateHydrationScript, renderToString } from "solid-js/web";
import { readWidthCookie } from "../src/v2";
import { Fixture, type PairSnapshot } from "./v2-grip-pair.fixture";

export const render = (cookie: string) => {
  const snapshot: PairSnapshot = { split: { key: "pack", max: 900, widths: readWidthCookie(cookie, "pack") } };
  return { html: renderToString(() => <Fixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
