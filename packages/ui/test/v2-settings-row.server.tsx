import { generateHydrationScript, renderToString } from "solid-js/web";
import { SettingsRows } from "./v2-settings-row.fixture";

export const render = (scene: string) => ({
  html: renderToString(() => <SettingsRows scene={scene} />),
  script: generateHydrationScript(),
});
