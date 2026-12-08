import type { ComponentProps } from "solid-js";
import PublicForm from "./PublicForm";

/** The public form in the browser: its fields, checks and sending need the page alive. */
export default function PublicFormIsland(props: ComponentProps<typeof PublicForm>) {
  return <PublicForm {...props} />;
}
