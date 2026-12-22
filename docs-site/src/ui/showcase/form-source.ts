import { sampleSource } from "../topics/build-results";
import type { FormName } from "./form-groups";
import type * as demos from "./form-samples";

export type Sample = { name: keyof typeof demos; label: string; code: string };

const samples: Record<FormName, [Sample["name"], string][]> = {
  Input: [
    ["TextInput", "Text"],
    ["SearchInput", "Search"],
    ["PasswordInput", "Password"],
    ["SubtleInput", "Subtle"],
    ["EmailInput", "Error"],
    ["DisabledInput", "Disabled"],
  ],
  Textarea: [
    ["Notes", "Three rows"],
    ["ShortNotes", "One row"],
  ],
  "Number input": [
    ["Quantity", "Quantity"],
    ["Unit", "With a unit"],
  ],
  TagsInput: [["Tags", "Suggestions"]],
  CodeInput: [
    ["VerificationCode", "Digits"],
    ["PairingCode", "Alphanumeric"],
  ],
  CodeField: [["Query", "Query"]],
  Check: [
    ["Checkbox", "Checkbox"],
    ["MixedCheckbox", "Mixed"],
  ],
  Switch: [
    ["Toggle", "Switch"],
    ["LockedToggle", "Disabled"],
  ],
  Select: [
    ["ProjectStatus", "Single"],
    ["MultipleSelection", "Multiple"],
  ],
  Combobox: [["SearchCities", "Search"]],
  Choice: [
    ["DeliveryOptions", "Single"],
    ["WorkingDays", "Multiple"],
  ],
  SegmentedControl: [["Format", "Format"]],
  DateInput: [["Day", "Date"]],
  TimeInput: [["Hour", "Time"]],
  DateTimeInput: [["Appointment", "Date and time"]],
  DatePicker: [["Calendar", "Month"]],
  Slider: [["Zoom", "Zoom"]],
  Rating: [
    ["Stars", "Interactive"],
    ["ReadonlyRating", "Read only"],
  ],
  ColorInput: [
    ["Swatches", "Swatches"],
    ["HexColor", "Hex code"],
  ],
  IconInput: [["PickIcon", "Icon"]],
  ImageInput: [["ChooseImage", "Image"]],
  Field: [
    ["LabelAndHint", "Label and hint"],
    ["EmailInput", "Error"],
  ],
  Setting: [["Preference", "Preference"]],
  RowBox: [["EditableRows", "Rows"]],
  UnsavedBar: [["Draft", "Draft"]],
  DangerZone: [["RemoveProject", "Confirm"]],
};

export const formSamples = (key: FormName): Sample[] =>
  samples[key].map(([name, label]) => {
    const code = sampleSource[name];
    if (!code) throw new Error(`Missing reference source for ${name}`);
    return { name, label, code };
  });

export const formSampleMarkdown = (name: FormName, markdown: string) =>
  [markdown, "## Live examples", ...formSamples(name).map(({ label, code }) => `### ${label}\n\n\`\`\`tsx\n${code}\n\`\`\``)].join("\n\n");
