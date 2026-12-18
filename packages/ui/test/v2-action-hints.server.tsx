import { generateHydrationScript, renderToString } from "solid-js/web";
import { ActionHintsFixture } from "./v2-action-hints.fixture";
export const render = () => ({ html: renderToString(() => <ActionHintsFixture />), script: generateHydrationScript() });
