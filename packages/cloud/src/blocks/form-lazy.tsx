import { type ComponentProps, Show } from "solid-js";
import { drawingKey } from "../ai/chat/chart-handoff";
import { blockWords } from "./messages";
import { onDemandView } from "./on-demand";

/** The form, and what draws its date fields when it has one. */
type FormCode = Pick<typeof import("./FormBlock"), "FormBlock"> & {
  FormDateField: typeof import("./FormDateField")["FormDateField"] | undefined;
};
const form = onDemandView<FormCode>(async () => ({ ...(await import("./FormBlock")), FormDateField: undefined }));
/** A form with a date field, whole from its first frame: what the person typed into the server's fields finds each of them. */
const datedForm = onDemandView<FormCode>(async () => {
  const [block, date] = await Promise.all([import("./FormBlock"), import("./FormDateField")]);
  return { ...block, ...date };
});

/** Loads the form's code ahead, for example while the answer that may bring a form is still being written. */
export const preloadViewForm = form.preload;

/** A view's form, with its checks and words loaded at its first use. Its title and room stand from the first frame. */
export function FormBlock(props: Omit<ComponentProps<typeof import("./FormBlock")["FormBlock"]>, "dateField">) {
  const { View } = props.block.fields.some((field) => field.kind === "date" || field.kind === "datetime") ? datedForm : form;
  return (
    <View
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
      {(loaded) => <loaded.FormBlock {...props} dateField={loaded.FormDateField} />}
    </View>
  );
}
