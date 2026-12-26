import type { ViewEntry, ViewProps } from "../view";

const List = (_props: ViewProps) => <div class="k2-tcal-list" />;

export const list: ViewEntry = { name: "list", view: List };
