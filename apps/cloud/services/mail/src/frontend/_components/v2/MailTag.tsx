import { Chip } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { MailListItem } from "../../../service/workspace";

/** A row already has a link. In the reader the name filters the mailbox and only the cross removes the tag. */
export function MailTag(props: { tag: MailListItem["localTags"][number]; href?: string; remove?: () => void }) {
  return (
    <Chip compact tag color={props.tag.color} remove={props.remove ? { name: props.tag.name, onClick: props.remove } : undefined}>
      <Show when={props.href} fallback={props.tag.name}>
        {(href) => <a href={href()}>{props.tag.name}</a>}
      </Show>
    </Chip>
  );
}
