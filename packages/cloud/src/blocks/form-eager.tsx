/** Server and tests draw a view's form at once; the browser loads its code through `form-lazy.tsx`. */
import type { ComponentProps } from "solid-js";
import { drawingKey } from "../ai/chat/chart-handoff";
import { FormBlock as Form } from "./FormBlock";
import { FormDateField } from "./FormDateField";
import { ServerDrawing } from "./on-demand";

export const FormBlock = (props: Omit<ComponentProps<typeof Form>, "dateField">) => (
  <ServerDrawing name={drawingKey("Form", props.block)}>
    <Form {...props} dateField={FormDateField} />
  </ServerDrawing>
);

/** Nothing to load: the eager entry already holds the form. */
export const preloadViewForm = (): Promise<void> => Promise.resolve();
