import type { ComponentProps } from "solid-js";
import { onDemandView } from "../../blocks/on-demand";
import { MapPlaceholder, mapDrawing } from "./map-shared";

const map = onDemandView(() => import("./map-widget"));

/** Loads the map's code ahead, while the tool that brings a map still works. */
export const preloadAssistantMap = map.preload;

/** A map in the chat, with its dialog and route tools loaded at its first use. The server's tile stays until then. */
export function AssistantMap(props: ComponentProps<typeof import("./map-widget")["AssistantMap"]>) {
  return (
    <map.View name={mapDrawing(props.initial)} pending={(failed) => <MapPlaceholder map={props.initial} failed={failed()} />}>
      {(loaded) => <loaded.AssistantMap {...props} />}
    </map.View>
  );
}
