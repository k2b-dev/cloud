import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-navfold.fixture";

export const render = () => ({ html: renderToString(() => <Fixture />), script: generateHydrationScript() });
