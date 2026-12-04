import { generateHydrationScript, renderToString } from "solid-js/web";
import { built, Fixture, type SlotName } from "./v2-slot-once.fixture";

/** One slot as the server sends it, and how often the server made its component. */
export const render = (only: SlotName) => {
  for (const name of Object.keys(built)) delete built[name];
  const html = renderToString(() => <Fixture only={only} />);
  return { html, script: generateHydrationScript(), built: { ...built } };
};
