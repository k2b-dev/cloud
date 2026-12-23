import { Empty, Illustration, Loading } from "@k2b/ui/v2";
import { Show } from "solid-js";

/**
 * Days without an entry in an agenda: the calendar's motif where they are all it shows, one quiet line beside days that
 * have some. It has a file of its own because the agendas carry their data colours in `style`, which a file with v2
 * parts may not (rule `v2-app-layout-css`).
 */
export default function FreeDays(props: {
  text: string;
  quiet?: boolean;
  /** An entry may still come: the day makes no claim yet. */
  loading?: boolean;
}) {
  return (
    <Show when={!props.loading} fallback={<Loading rows={1} />}>
      <Empty quiet={props.quiet} illustration={<Illustration name="calendar" />} text={props.text} />
    </Show>
  );
}
