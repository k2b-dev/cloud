import type { ViewEntry, ViewProps } from "../view";

const Weeks = (_props: ViewProps) => <div class="k2-tcal-weeks" />;

export const weeks: ViewEntry = { name: "weeks", view: Weeks };
