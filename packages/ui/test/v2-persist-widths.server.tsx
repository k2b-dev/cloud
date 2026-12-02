import { generateHydrationScript, renderToString } from "solid-js/web";
import { readWidthCookie } from "../src/v2";
import { Fixture, type WidthsSnapshot } from "./v2-persist-widths.fixture";

export const render = (cookie: string, virtual = false) => {
  const snapshot: WidthsSnapshot = {
    split: { key: "orders", max: 600, widths: readWidthCookie(cookie, "orders") },
    table: { key: "order-lines", max: 500, widths: readWidthCookie(cookie, "order-lines") },
    virtual,
  };
  return { html: renderToString(() => <Fixture {...snapshot} />), script: generateHydrationScript(), snapshot };
};
