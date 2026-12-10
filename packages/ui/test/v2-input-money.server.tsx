import { generateHydrationScript, renderToString } from "solid-js/web";
import { InputMoneyFixture } from "./v2-input-money.fixture";
export const render = (locale: string) => ({
  html: renderToString(() => <InputMoneyFixture locale={locale} />),
  script: generateHydrationScript(),
});
