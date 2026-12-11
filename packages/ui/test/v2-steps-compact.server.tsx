import { generateHydrationScript, renderToString } from "solid-js/web";
import { StepsCompactFixture } from "./v2-steps-compact.fixture";
export const render = () => ({ html: renderToString(() => <StepsCompactFixture />), script: generateHydrationScript() });
