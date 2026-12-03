import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-selection-ssr.fixture";

export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
