import { generateHydrationScript, renderToString } from "solid-js/web";
import { SelectDetailsFixture } from "./v2-select-details.fixture";

export const render = () => ({ html: renderToString(() => <SelectDetailsFixture />), script: generateHydrationScript() });
