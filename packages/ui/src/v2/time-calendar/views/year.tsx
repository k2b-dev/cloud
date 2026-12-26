import type { ViewEntry, ViewProps } from "../view";

const Year = (_props: ViewProps) => <div class="k2-tcal-year" />;

export const year: ViewEntry = { name: "year", view: Year };
