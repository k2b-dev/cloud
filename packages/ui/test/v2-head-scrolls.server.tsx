import { generateHydrationScript, renderToString } from "solid-js/web";
import DeliveryRecord from "../skills/k2b-ui/recipes/record-scroll";

/** The recipe of a head that scrolls away as the server sends it: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <DeliveryRecord />), script: generateHydrationScript() });
