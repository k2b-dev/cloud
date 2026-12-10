import { generateHydrationScript, renderToString } from "solid-js/web";
import { FactsStackedFixture } from "./v2-facts-stacked.fixture";
export const render = () => ({ html: renderToString(() => <FactsStackedFixture />), script: generateHydrationScript() });
