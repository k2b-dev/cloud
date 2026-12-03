import { Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { ActionButton } from "./button";
import type { Action } from "./types";

export type ListGroupProps = {
  /** The group's name, such as "Heute". */
  label: string;
  /** How many rows it holds: a number in the page's language and in full (1.284), words such as "99+" as given. */
  count?: number | string;
  /** One quiet text action at the end of the head's line; the group head owns its size. */
  action?: Action;
};

/**
 * A group inside one `List`, over its rows: a head in the row's type with its count quiet beside it, such as "Heute 20"
 * over today's entries of an activity, or "Personen 14" over the people of a group, with the clear line and more air
 * above it than a row has, and no line under it. For
 * a long list in parts of one kind; parts read on their own are `Section`s, the groups of a table its `group`. A
 * module of its own, so a list without groups loads none of it.
 */
export const ListGroup = (props: ListGroupProps) => <ListGroupHead {...props} role="listitem" />;

/** The head itself; a list that makes its own entries (`VirtualList`) gives it no role, as its entry has one. */
export const ListGroupHead = (props: ListGroupProps & { role?: "listitem" }) => {
  const locale = useLocale();
  return (
    <div class="k2-list-group" data-k2-part="ListGroup" role={props.role}>
      {props.label}
      <Show when={props.count !== undefined}>
        <span class="k2-list-group-count">{typeof props.count === "number" ? props.count.toLocaleString(locale()) : props.count}</span>
      </Show>
      <Show when={props.action}>{(action) => <ActionButton action={action()} variant="text" />}</Show>
    </div>
  );
};
