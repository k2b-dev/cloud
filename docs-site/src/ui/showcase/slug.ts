/** The name of a component's page and example file: `RecordHead` is `record-head`, `Menu.Context` is `menu-context`. */
export const partSlug = (heading: string) =>
  heading
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .toLowerCase();
