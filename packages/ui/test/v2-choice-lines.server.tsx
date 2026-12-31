import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Scene } from "./v2-choice-lines.fixture";

export const render = (scene: Scene) => ({ html: renderToString(() => <Fixture scene={scene} />), script: generateHydrationScript() });
