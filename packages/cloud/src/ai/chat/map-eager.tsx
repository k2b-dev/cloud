/** Server and tests draw a map's tile at once; the browser loads its code through `map-lazy.tsx`. */
import type { ComponentProps } from "solid-js";
import { ServerDrawing } from "../../blocks/on-demand";
import { mapDrawing } from "./map-shared";
import { AssistantMap as Map } from "./map-widget";

export const AssistantMap = (props: ComponentProps<typeof Map>) => (
  <ServerDrawing name={mapDrawing(props.initial)}>
    <Map {...props} />
  </ServerDrawing>
);

/** Nothing to load: the eager entry already holds the map. */
export const preloadAssistantMap = (): Promise<void> => Promise.resolve();
