/** The same order in the index, the sidebar and the search results. */
export const formGroups = [
  { id: "text", title: "Text and numbers", names: ["Input", "Textarea", "Number input", "TagsInput", "CodeInput", "CodeField"] },
  { id: "selection", title: "Selection", names: ["Check", "Switch", "Select", "Picker", "Combobox", "Choice", "SegmentedControl"] },
  { id: "date-and-time", title: "Date and time", names: ["DateInput", "TimeInput", "DateTimeInput", "DatePicker"] },
  {
    id: "values",
    title: "Values and media",
    names: ["Slider", "Rating", "ColorInput", "IconInput", "IconPicker", "ImageInput", "SignatureInput", "QrScanner"],
  },
  {
    id: "layout",
    title: "Form layout and actions",
    names: ["Field", "Presets", "SettingsCategory", "Setting", "RowBox", "UnsavedBar", "DangerZone"],
  },
] as const;

export type FormName = (typeof formGroups)[number]["names"][number];

// Offer common variants by the name people search for, with the props of the public control.
export const formVariants = new Map<string, { component: string; lead: string }>([
  [
    "Textarea",
    {
      component: "Input",
      lead: [
        "Set `multiline` on an [Input](/en/ui/v2/forms-and-input/input) for notes, comments and messages. For text with headings and lists, use an editor instead.",
        "The field starts with `rows` lines, three by default, grows with its text up to ten lines and then scrolls. Use `rows={1}` for a message that is usually short. Line breaks are part of the value, so show the text later in a way that keeps them.",
      ].join("\n\n"),
    },
  ],
  [
    "Number input",
    {
      component: "Input",
      lead: [
        'Set `type="number"` on an [Input](/en/ui/v2/forms-and-input/input) for a whole number, such as a quantity. For a number people try out rather than know, use a [Slider](/en/ui/v2/forms-and-input/slider).',
        [
          '- **Decimals:** leave out `type` and set `inputMode="decimal"`. A form refuses decimals in a number field, and people may type a comma or a point.',
          '- **Unit:** put it in the field with `end="€"` and `align="end"`, or in the label with `optional="kg"` on the `Field`.',
          "- **Limits:** the browser checks `min` and `max` only when a form is sent. Compare the value yourself to show the `error` earlier.",
          "- **The one amount a dialog is about,** such as a payment: `amount` makes it large. Use it once per dialog.",
        ].join("\n"),
        "`onInput` passes a string. Turn it into a number when you save, not on every key.",
      ].join("\n\n"),
    },
  ],
  [
    "Switch",
    {
      component: "Check",
      lead: [
        "Set `switch` on a [Check](/en/ui/v2/forms-and-input/check) for a setting that takes effect as soon as it changes. If people save the form first, use a check without it.",
        "The switch shows what you pass as `checked`. If saving fails, set the old value again and say what went wrong. In a settings row, put it in a [Setting](/en/ui/v2/forms-and-input/setting) and hide its own words with `labelHidden`.",
      ].join("\n\n"),
    },
  ],
]);
