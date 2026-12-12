import { generateHydrationScript, renderToString } from "solid-js/web";
import { SecretPage } from "./v2-input-secret.fixture";

/** The secret's form as the server sends it: hydratable markup and the hydration script. */
export const render = () => ({ html: renderToString(() => <SecretPage />), script: generateHydrationScript() });
