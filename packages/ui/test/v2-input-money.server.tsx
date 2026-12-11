import { generateHydrationScript, renderToString } from "solid-js/web";
import { InputMoneyFixture } from "./v2-input-money.fixture";
export const render = (locale: string, initialValue?: string, required = false) => ({
  html: renderToString(() => <InputMoneyFixture locale={locale} initialValue={initialValue} required={required} />),
  script: generateHydrationScript(),
});
