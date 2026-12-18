import { generateHydrationScript, renderToString } from "solid-js/web";
import { PopoverValueFixture } from "./v2-popover-value.fixture";
export const render = () => ({ html: renderToString(() => <PopoverValueFixture />), script: generateHydrationScript() });
