import { Tools } from "@k2b/ui/v2";
import type { ComponentProps } from "solid-js";
import { CreateMenu } from "./CreateMenu";

/** MOCKUP PORT: cloud-dev/spaces-v2-mockup v7, kanban column "+". Menu owns the control and its open state. */
export function ColumnCreateMenu(props: ComponentProps<typeof CreateMenu>) {
  return (
    <span class="spaces-kanban-column-create" data-spaces-kanban-column-create data-port="">
      <Tools>
        <CreateMenu kind={props.kind} templates={props.templates} choose={props.choose} title={props.title} disabled={props.disabled} />
      </Tools>
    </span>
  );
}
