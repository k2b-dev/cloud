import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Widths } from "./v2-space-head-widths.fixture";

/** The probe's widths as the server sends them: hydratable markup and the hydration script. */
export const render = (widths: Widths) => ({ html: renderToString(() => <Fixture {...widths} />), script: generateHydrationScript() });
