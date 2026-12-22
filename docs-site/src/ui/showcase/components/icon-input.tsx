import { Field, IconInput } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const rooms = [
  { value: "meeting", label: "Meeting room", icon: "ti ti-users" },
  { value: "quiet", label: "Quiet room", icon: "ti ti-book" },
  { value: "kitchen", label: "Kitchen", icon: "ti ti-coffee" },
  { value: "workshop", label: "Workshop", icon: "ti ti-tool" },
  { value: "parking", label: "Parking", icon: "ti ti-car" },
];

export default showcase(IconInput, {
  lead: "Picks an icon from a searchable catalogue.",
  start: {
    open: true,
    label: "Project icon",
    value: "ti ti-briefcase",
    own: false,
    clearable: true,
    placeholder: "",
    hint: false,
    error: false,
    disabled: false,
  },
  options: ["label", { name: "own", label: "Own icons" }, "clearable", "placeholder", "hint", "error", "disabled"],
  variants: {
    "Catalogue open": {},
    Chosen: { open: false },
    Empty: { open: false, value: "", placeholder: "No icon yet" },
    "Own icons": { label: "Kind of room", value: "quiet", own: true, clearable: false },
    Error: { open: false, value: "", error: true },
    Disabled: { open: false, disabled: true },
  },
  defaults: { clearable: true },
  opens: "Picker open",
  place: "field",
  height: 500,
  example: (p) => {
    const [icon, setIcon] = createSignal<string | null>(p.value ? p.value : null);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "Shown in the sidebar and in search." : undefined}
        error={p.error ? "Choose an icon for the project." : undefined}
      >
        <IconInput
          value={icon()}
          onChange={setIcon}
          options={p.own ? rooms : undefined}
          clearable={p.clearable}
          placeholder={p.placeholder || undefined}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
