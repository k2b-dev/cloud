import { useLocale } from "@k2b/ui";
import { Menu } from "@k2b/ui/v2";
import { createMemo, type JSX } from "solid-js";
import type { SpaceItemTemplate } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { type CreateMenuChoice, type CreateMenuKind, createMenuColumns, createMenuEntries } from "../shared/create-menu";

/**
 * The "+" menu: blank first, then the Space's templates, then "Create template…"; with templates side by side.
 * The v2 primitive owns its trigger, keyboard navigation and phone sheet.
 */
export function CreateMenu(props: {
  kind: CreateMenuKind;
  templates: readonly SpaceItemTemplate[];
  choose: (choice: CreateMenuChoice) => void;
  /** The trigger's accessible name, such as "New task in “Review”". */
  title?: string;
  /** Shows N and Shift+N beside the blank entries, where those keys create directly. */
  shortcuts?: boolean;
  disabled?: boolean;
  children?: JSX.Element;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const items = createMemo(() =>
    createMenuEntries({
      kind: props.kind,
      templates: props.templates,
      shortcuts: props.shortcuts,
      columns: true,
      t,
      locale: locale(),
      choose: props.choose,
    }),
  );
  return (
    <Menu
      items={items()}
      columns={createMenuColumns(items())}
      label={props.title ?? (props.kind === "calendar" ? t.createMenuCalendar : props.kind === "event" ? t.newEvent : t.newTask)}
      icon="plus"
      disabled={props.disabled}
    >
      {props.children}
    </Menu>
  );
}
