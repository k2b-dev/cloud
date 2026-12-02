import { Button, Input, type Tab, Tabs } from "@k2b/ui/v2";

/**
 * The v2 controls of the symbol and cover pickers. The pickers themselves are drawing inside the note's Canvas (the
 * mockup's `.pick` panel, NoteLookPickers.tsx); their tabs, search and Remove stay v2 primitives with their own look.
 */

export const PickerTabs = (props: { items: readonly Tab[]; label: string }) => <Tabs items={props.items} label={props.label} />;

export const PickerRemove = (props: { label: string; onClick: () => void }) => (
  <Button variant="ghost" onClick={() => props.onClick()}>
    {props.label}
  </Button>
);

/** The sign search: the field keeps the focus, names the active sign and takes the arrow keys and Enter. */
export const PickerSearch = (props: {
  label: string;
  value: string;
  listId: string;
  onInput: (value: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  ref: (input: HTMLInputElement) => void;
}) => (
  <Input
    type="search"
    icon="search"
    label={props.label}
    placeholder={props.label}
    value={props.value}
    spellcheck={false}
    autocapitalize="off"
    ref={(element) => {
      const input = element as HTMLInputElement;
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-controls", props.listId);
      input.setAttribute("aria-expanded", "true");
      props.ref(input);
    }}
    onInput={props.onInput}
    onKeyDown={props.onKeyDown}
  />
);
