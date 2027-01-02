import { Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { ActionButton } from "./button";
import { tipText } from "./tips";
import type { Action } from "./types";

export type ListGroupProps = {
  /** The group's name, such as "Heute". It stays on one line; where it is cut, its tip says it in full. */
  label: string;
  /** How many rows it holds: a number in the page's language and in full (1.284), words such as "99+" as given. */
  count?: number | string;
  /** One quiet text action at the end of the head's line; the group head owns its size. */
  action?: Action;
};

/**
 * A group inside one `List`, over its rows: the head that the groups of a `Table` have, 36 px on a light ground with a
 * line under it, the name in regular weight and its count quiet beside it, such as "Personen 14" over the people of a
 * group. For a long list in parts of one kind; parts read on their own are `Section`s, the groups of a table its
 * `group`, the day over a history the `day` of a `Digest`. A module of its own, so a list without groups loads none of it.
 */
export const ListGroup = (props: ListGroupProps) => <ListGroupHead {...props} role="listitem" />;

/** The head itself; a list that makes its own entries (`VirtualList`) gives it no role, as its entry has one. */
export const ListGroupHead = (props: ListGroupProps & { role?: "listitem" }) => {
  const locale = useLocale();
  return (
    <div class="k2-list-group" data-k2-part="ListGroup" role={props.role}>
      <span class="k2-group-label" data-k2-tip={tipText()}>
        {props.label}
      </span>
      <Show when={props.count !== undefined}>
        <span class="k2-list-group-count">{typeof props.count === "number" ? props.count.toLocaleString(locale()) : props.count}</span>
      </Show>
      <Show when={props.action}>{(action) => <ActionButton action={action()} variant="text" />}</Show>
    </div>
  );
};
