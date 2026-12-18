import { generateHydrationScript, renderToString } from "solid-js/web";
import { FileFieldFixture } from "./v2-file-field.fixture";

export const render = () => ({ html: renderToString(() => <FileFieldFixture />), script: generateHydrationScript() });
