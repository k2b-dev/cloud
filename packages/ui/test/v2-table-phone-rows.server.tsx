import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type PhoneRows } from "./v2-table-phone-rows.fixture";

/** The long table as the server sends it: hydratable markup and the hydration script. */
export const render = (props: PhoneRows) => ({ html: renderToString(() => <Fixture {...props} />), script: generateHydrationScript() });
