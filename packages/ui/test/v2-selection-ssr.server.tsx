import { generateHydrationScript, renderToString } from "solid-js/web";
import { Chosen, Fixture } from "./v2-selection-ssr.fixture";

export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
export const renderChosen = () => ({ html: renderToString(() => <Chosen />), script: generateHydrationScript() });
