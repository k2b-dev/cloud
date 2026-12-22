import { generateHydrationScript, renderToString } from "solid-js/web";
import { IconForm } from "./v2-icon-input.fixture";

export const render = (locale: string) => ({
  html: renderToString(() => <IconForm locale={locale} />),
  script: generateHydrationScript(),
});
