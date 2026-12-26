import type { ViewEntry, ViewProps } from "../view";

const Hours = (_props: ViewProps) => <div class="k2-tcal-hours" />;

export const hours: ViewEntry = { name: "hours", view: Hours };
