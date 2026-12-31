import { generateHydrationScript, renderToString } from "solid-js/web";
import { LinkLineFixture, linkCases } from "./v2-link-line.fixture";

export const render = () => ({ html: renderToString(() => <LinkLineFixture />), script: generateHydrationScript() });
export const cases = linkCases.map(({ id, line }) => ({ id, line }));
