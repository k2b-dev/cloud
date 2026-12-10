import { generateHydrationScript, renderToString } from "solid-js/web";
import type { FigureValue } from "../src/v2";
import { FigureDetailsFixture } from "./v2-figure-details.fixture";
export const render = (locale: string, value?: FigureValue) => ({
  html: renderToString(() => <FigureDetailsFixture locale={locale} value={value} />),
  script: generateHydrationScript(),
});
