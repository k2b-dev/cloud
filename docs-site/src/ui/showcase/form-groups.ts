/** The same order in the index, the sidebar and the search results. */
export const formGroups = [
  { id: "text", title: "Text and numbers", names: ["Input", "Textarea", "Number input", "TagsInput", "CodeInput", "CodeField"] },
  { id: "selection", title: "Selection", names: ["Check", "Switch", "Select", "Combobox", "Choice", "SegmentedControl"] },
  { id: "date-and-time", title: "Date and time", names: ["DateInput", "TimeInput", "DateTimeInput", "DatePicker"] },
  { id: "values", title: "Values and media", names: ["Slider", "Rating", "ColorInput", "IconInput", "ImageInput"] },
  { id: "layout", title: "Form layout and actions", names: ["Field", "Setting", "RowBox", "UnsavedBar", "DangerZone"] },
] as const;

export type FormName = (typeof formGroups)[number]["names"][number];

// Offer common variants by the name people search for, with the props of the public control.
export const formVariants = new Map<string, { component: string; lead: string }>([
  ["Textarea", { component: "Input", lead: "Use `Input multiline` for notes. It grows from the initial row count up to ten lines." }],
  ["Number input", { component: "Input", lead: 'Use `Input type="number"` for a quantity. Set the bounds in the unit people enter.' }],
  ["Switch", { component: "Check", lead: "Use `Check switch` for a setting that takes effect as soon as it changes." }],
]);
