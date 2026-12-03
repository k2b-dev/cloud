import { generateHydrationScript, renderToString } from "solid-js/web";
import { readWidthCookie } from "../src/v2";
import { Fixture, type NarrowSnapshot } from "./v2-pane-narrow.fixture";

export const render = (cookie: string, end: boolean) => {
  const snapshot: NarrowSnapshot = { split: { key: "people", max: 600, widths: readWidthCookie(cookie, "people") }, end };
  return { html: renderToString(() => <Fixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
