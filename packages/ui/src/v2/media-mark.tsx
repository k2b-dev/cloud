import { createEffect, createSignal, Show } from "solid-js";
import { custom, Icon, Mark, type MarkProps } from "./marks";

/**
 * A media tile's mark (`Tile.video`): where the tile has a video and no picture, the video's first frame becomes the
 * picture over the symbol; otherwise it is the plain `Mark`. The browser reads only the video's start. The address is
 * set in the browser only, once the page is alive: a video in the server's markup starts a load that the island's own
 * render cuts off and repeats, and in WebKit on Linux (GStreamer) stopping a video while it loads can freeze the page.
 * A video the browser cannot read leaves the symbol. Its own module and its own markup (the mark's, as `Mark` draws
 * it), so that only an island with media tiles carries the video's code.
 */
export const MediaMark = (props: MarkProps & { video?: string }) => {
  const [outcome, setOutcome] = createSignal<{ src: string; state: "shown" | "failed" }>();
  const state = () => {
    const seen = outcome();
    return seen && seen.src === props.video ? seen.state : undefined;
  };
  return (
    <Show when={!props.image && props.video} fallback={<Mark {...props} />}>
      {(address) => (
        <span
          class="k2-mk"
          data-k2-part="Mark"
          data-image={state() ?? ""}
          data-preview=""
          role="img"
          aria-label={props.label}
          aria-hidden={props.label ? undefined : "true"}
          style={custom({ "--k2-c": props.color })}
        >
          <Icon name={props.icon} />
          <Show when={state() !== "failed"}>
            <video
              preload="metadata"
              muted
              playsinline
              tabIndex={-1}
              aria-hidden="true"
              ref={(element) =>
                createEffect(() => {
                  element.src = `${address()}#t=0.001`;
                })
              }
              onLoadedData={() => setOutcome({ src: address(), state: "shown" })}
              onError={() => setOutcome({ src: address(), state: "failed" })}
            />
          </Show>
          <Show when={props.kind}>
            {/* a glyph like an avatar's initials: it has no type role of the text around it */}
            <span class="k2-mk-kind" data-k2-glyph="">
              {props.kind}
            </span>
          </Show>
        </span>
      )}
    </Show>
  );
};
