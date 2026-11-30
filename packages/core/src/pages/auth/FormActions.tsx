import { Band, Bar, Inline } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

/**
 * The action line of a visitor form: its own deed at the end, in the flow of the column (a band that holds only its
 * bar stands as high as the bar). Another way in that the visitor may take instead, such as the app, stands at its start
 * as a quiet button, as does a second deed of the same form, such as declining the terms; ways back (to sign-in, to the
 * password) are links of the form, in its band. With a start the line wraps on a narrow phone instead of being cut.
 */
export function FormActions(props: { start?: JSX.Element; end: JSX.Element }) {
  return (
    <Band>
      <Bar start={props.start === undefined ? undefined : <Inline>{props.start}</Inline>} end={props.end} />
    </Band>
  );
}
