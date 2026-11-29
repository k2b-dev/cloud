import { Avatar, type AvatarStackProps, Button, Menu, type MenuEntry } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

/**
 * The @k2b/ui controls a ported list row uses (the mockup-port standard: @k2b/ui for behaviour, the row's own drawing in
 * space-list.port.css). The row is a drawing that the Space's pane places in its `Canvas`; it imports no v2 itself, so
 * its controls come from here, unstyled by the app.
 */
export const RowStack = (props: Pick<AvatarStackProps, "people" | "label">) => <Avatar.Stack people={props.people} label={props.label} />;

export const RowButton = (props: { icon: string; onClick: () => void; children: JSX.Element }) => (
  <Button icon={props.icon} onClick={props.onClick}>
    {props.children}
  </Button>
);

export const RowMenu = (props: { label: string; items: readonly MenuEntry[] }) => <Menu label={props.label} items={props.items} />;
