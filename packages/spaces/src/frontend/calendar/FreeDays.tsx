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
  /** An entry may still come: the days make no claim yet. */
  loading?: boolean;
  /** A filter hides what these days hold: the motif of a search without a match, with the way back to every entry. */
  clear?: { label: string; onClick: () => void };
}) {
  return (
    <Show when={!props.loading} fallback={<Loading rows={props.quiet ? 1 : 3} />}>
      <Empty
        quiet={props.quiet}
        illustration={<Illustration name={props.clear ? "search" : "calendar"} />}
        text={props.text}
        inlineAction={props.clear}
      />
    </Show>
  );
}
