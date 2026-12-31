import { generateHydrationScript, renderToString } from "solid-js/web";
import { Fixture, type MarkdownFieldProps } from "./markdown-field.fixture";

/** The form as the server sends it, with the hydration script. */
export const render = (props: MarkdownFieldProps) => ({
  html: renderToString(() => <Fixture {...props} />),
  script: generateHydrationScript(),
});
