import { generateHydrationScript, renderToString } from "solid-js/web";
import { DateDisabledFixture } from "./v2-date-disabled.fixture";
export const render = () => ({ html: renderToString(() => <DateDisabledFixture />), script: generateHydrationScript() });
