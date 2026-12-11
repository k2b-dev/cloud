import type { JSX } from "solid-js";
import { FilterBar } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "filter-types",
  fields: { active: field.bool({ label: "Active", labels: { yes: "Yes", no: "No" } }) },
  sort: { fixed: { field: "title", direction: "asc", label: "Title" } },
});

/** Checked by the DOM typecheck; never renders outside a Solid owner. */
export function filterBarTypeContract(search: JSX.Element, end: JSX.Element) {
  const props = { query, state: query.reset(), onChange: () => {} };
  <FilterBar {...props} />;
  <FilterBar {...props} search={search} fields={["active"]} />;
  <FilterBar {...props} variant="toolbar" end={end} />;
  // @ts-expect-error A search-led bar owns its row; toolbar end controls have a different phone contract.
  <FilterBar {...props} variant="toolbar" search={search} end={end} />;
  // @ts-expect-error Worded fields require a search-led bar.
  <FilterBar {...props} fields={["active"]} />;
  // @ts-expect-error Worded fields retain the query's exact field keys.
  <FilterBar {...props} search={search} fields={["missing"]} />;
}
