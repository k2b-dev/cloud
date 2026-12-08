import { Show } from "solid-js";
import { useSpaceMessages } from "../../messages";
import { ColumnCreateMenu } from "./CreateItemButton.port";
import { CreateMenu } from "./CreateMenu";
import { type CreateItemProps, createItemController } from "./create-item";

/** The "+" menu lives in its own module, so a page can offer it without the create dialog. */
export { CreateMenu } from "./CreateMenu";

/**
 * The create menu on a small button. A board column (`variant="column"`) shows it as a quiet "+" in its head beside the
 * column's other actions, so the screen keeps one visible create cue and the column still offers its own.
 */
export default function CreateItemButton(props: CreateItemProps) {
  const t = useSpaceMessages();
  const controller = createItemController(props);
  const column = () => props.columns.find((candidate) => candidate.id === props.defaultColumnId);
  const kind = () => controller.defaultType();
  const title = () => (column() ? t.createMenuInColumn({ column: column()!.name }) : undefined);

  return (
    <Show
      when={props.variant === "column"}
      fallback={
        <CreateMenu kind={kind()} templates={props.templates ?? []} choose={controller.choose} disabled={controller.pending()}>
          {controller.label()}
        </CreateMenu>
      }
    >
      <ColumnCreateMenu
        kind={kind()}
        templates={props.templates ?? []}
        choose={controller.choose}
        title={title() ?? controller.label()}
        disabled={controller.pending()}
      />
    </Show>
  );
}
