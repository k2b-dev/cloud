import { DangerZone, Dialog, useToast } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(DangerZone, {
  lead: "Holds the actions of a settings page that nobody can undo.",
  start: { title: "Delete project", action: "Delete", more: false, busy: false, disabled: false },
  options: [
    "title",
    { name: "action", label: "Button" },
    { name: "more", label: "Second action" },
    "busy",
    { name: "disabled", label: "Disabled" },
  ],
  variants: {
    "One action": {},
    "Two actions": { more: true },
    Busy: { busy: true },
    Disabled: { disabled: true },
  },
  place: "card",
  height: 220,
  example: (p) => {
    const toast = useToast();
    const remove = async () => {
      const yes = await Dialog.confirm({
        title: "Delete “Northwind”?",
        description: "This deletes 41 tasks and 12 files for everyone.",
        confirm: "Delete project",
        danger: true,
      });
      if (yes) toast("“Northwind” was deleted.");
    };
    return (
      <DangerZone
        label="Danger zone"
        items={[
          ...(p.more
            ? [
                {
                  title: "Transfer ownership",
                  text: "Another person becomes the owner.",
                  action: { label: "Transfer", onClick: () => {} },
                },
              ]
            : []),
          {
            title: p.title,
            text: "Deletes 41 tasks and 12 files for everyone. This cannot be undone.",
            action: {
              label: p.action,
              onClick: remove,
              busy: p.busy,
              disabled: p.disabled,
              reason: p.disabled ? "Only the owner can delete the project" : undefined,
            },
          },
        ]}
      />
    );
  },
});
