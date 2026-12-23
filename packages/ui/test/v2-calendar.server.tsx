import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture } from "./v2-calendar.fixture";

export const html = renderToString(() => <Fixture />);
export const script = generateHydrationScript();
