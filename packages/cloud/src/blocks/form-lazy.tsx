import { type ComponentProps, Show } from "solid-js";
import { drawingKey } from "../ai/chat/chart-handoff";
import { blockWords } from "./messages";
import { onDemandView } from "./on-demand";

const form = onDemandView(() => import("./FormBlock"));

/** Loads the form's code ahead, for example while the answer that may bring a form is still being written. */
export const preloadViewForm = form.preload;

/** A view's form, with its checks and words loaded at its first use. Its title and room stand from the first frame. */
export function FormBlock(props: ComponentProps<typeof import("./FormBlock")["FormBlock"]>) {
  return (
    <form.View
      name={drawingKey("Form", props.block)}
      pending={(failed) => (
        <div
          class="cloud-blocks__form"
          aria-busy={failed() ? undefined : "true"}
          style={{ "align-content": "start", "min-height": `${4 + props.block.fields.length * 4.5}rem` }}
        >
          <p class="cloud-blocks__question">{props.block.title}</p>
          <Show when={failed()}>
            <p class="cloud-blocks__hint" role="status">
              {blockWords(props.locale).unavailable}
            </p>
          </Show>
        </div>
      )}
    >
      {(loaded) => <loaded.FormBlock {...props} />}
    </form.View>
  );
}
