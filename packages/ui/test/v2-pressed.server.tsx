import { generateHydrationScript, renderToString } from "solid-js/web";
import { PressedFixture } from "./v2-pressed.fixture";
export const render = () => ({ html: renderToString(() => <PressedFixture />), script: generateHydrationScript() });
