import { Show } from "solid-js";
import { useLocale } from "../intl/locale";

export type ListGroupProps = {
  /** The group's name, such as "Heute". */
  label: string;
  /** How many rows it holds: a number in the page's language and in full (1.284), words such as "99+" as given. */
  count?: number | string;
};

/**
 * A group inside one `List`, over its rows: a small quiet label with its count, such as "Heute · 20" over today's
 * entries of an activity, or "Personen 14" over the people of a group, with a quiet line under it and none above. For
 * a long list in parts of one kind; parts read on their own are `Section`s, the groups of a table its `group`. A
 * module of its own, so a list without groups loads none of it.
 */
export const ListGroup = (props: ListGroupProps) => {
  const locale = useLocale();
  return (
    <div class="k2-list-group" data-k2-part="ListGroup" role="listitem">
      {props.label}
      <Show when={props.count !== undefined}>
        <span class="k2-list-group-count">{typeof props.count === "number" ? props.count.toLocaleString(locale()) : props.count}</span>
      </Show>
    </div>
  );
};
