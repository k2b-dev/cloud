import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type Place } from "./v2-record-head-place.fixture";

/** The record and its list as the server sends them: hydratable markup and the hydration script. */
export const render = (props: Place) => ({ html: renderToString(() => <Fixture {...props} />), script: generateHydrationScript() });
