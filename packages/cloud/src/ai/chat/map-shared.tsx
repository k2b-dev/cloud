import { Button, useLocale } from "@k2b/ui";
import { Show } from "solid-js";
import { z } from "zod";
import { type AiMap, AiMapSchema } from "../map-contracts";
import { drawingKey } from "./chart-handoff";
import { mapMessages } from "./map-messages";

/** What the map's place in the chat (`map-block.tsx`) and the map itself (`map-widget.tsx`, loaded on demand) share. */
export const mapResponseSchema = z.object({ map: AiMapSchema, canAdmin: z.boolean().optional() });
export const mapEvent = "cloud:assistant-map";
export const mapAnchor = (id: string) => `assistant-map-${id}`;
/** Finds the server's tile of this map again, see `drawingKey`. */
export const mapDrawing = (map: AiMap) => drawingKey("Map", { id: map.id, revision: map.revision });

/** Holds the tile's place while the map or its code loads, and says when that failed. */
export function MapPlaceholder(props: { map: Pick<AiMap, "id" | "kind">; failed: boolean }) {
  const locale = useLocale();
  const t = () => mapMessages(locale());
  return (
    <section id={mapAnchor(props.map.id)} class="ai-map ai-map__placeholder" data-kind={props.map.kind} aria-busy={!props.failed}>
      <p role="status">{props.failed ? t().failed : t().loading}</p>
      <Show when={props.failed}>
        <Button size="sm" onClick={() => window.location.reload()}>
          {t().reload}
        </Button>
      </Show>
    </section>
  );
}
