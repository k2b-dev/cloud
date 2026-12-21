import type { JSX } from "solid-js";
import { FilterBar } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "compact-toolbar",
  fields: { active: field.bool({ label: "Active", labels: { yes: "Yes", no: "No" } }) },
  sort: { fixed: { field: "title", direction: "asc", label: "Title" } },
});

export function compactToolbarTypes(compact: boolean, search: JSX.Element) {
  const props = { query, state: query.reset(), onChange: () => {} };
  <FilterBar {...props} variant={compact ? "toolbar" : undefined} />;
  <FilterBar {...props} variant="toolbar" compact={compact} />;
  // @ts-expect-error A possibly absent variant cannot opt into the toolbar layout.
  <FilterBar {...props} variant={compact ? "toolbar" : undefined} compact />;
  // @ts-expect-error Only the toolbar can force the filter icon.
  <FilterBar {...props} compact />;
  const plain = { ...props, compact: false };
  // @ts-expect-error Even a spread with an explicit false requires the toolbar variant.
  <FilterBar {...plain} />;
  // @ts-expect-error Search owns its responsive layout.
  <FilterBar {...props} search={search} compact />;
  // @ts-expect-error The search line uses its container width.
  <FilterBar {...props} search={search} statements="below" compact />;
  // @ts-expect-error A toolbar still leaves the search field to its host.
  <FilterBar {...props} variant="toolbar" compact search={search} />;
}
