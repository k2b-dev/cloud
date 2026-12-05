import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-status-shortcuts.fixture";

export const render = (long: boolean) => ({ html: renderToString(() => <Fixture long={long} />), script: generateHydrationScript() });
