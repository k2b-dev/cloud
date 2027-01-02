import { generateHydrationScript, renderToString } from "solid-js/web";
import { LinkLineFixture, lateCases, linkCases } from "./v2-link-line.fixture";

export const render = () => ({ html: renderToString(() => <LinkLineFixture />), script: generateHydrationScript() });
export const cases = linkCases.map(({ id, line }) => ({ id, line }));
export const late = lateCases.map(({ id, first }) => ({ id, first }));
