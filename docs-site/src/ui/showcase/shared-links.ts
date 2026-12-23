/** The non-default choices that the earlier form examples put in shared addresses. */
const formChoices = new Map([
  ["input/SearchInput", "search"],
  ["input/PasswordInput", "secret"],
  ["input/SubtleInput", "subtle"],
  ["input/EmailInput", "error"],
  ["input/DisabledInput", "disabled"],
  ["textarea/ShortNotes", "one-line-at-first"],
  ["number-input/Unit", "unit-in-the-field"],
  ["code-input/PairingCode", "pairing-code"],
  ["check/MixedCheckbox", "some-of-a-group"],
  ["switch/LockedToggle", "disabled"],
  ["select/MultipleSelection", "several"],
  ["choice/WorkingDays", "several"],
  ["rating/ReadonlyRating", "average,-read-only"],
  ["color-input/HexColor", "code-only"],
  ["field/EmailInput", "error"],
]);

export function exampleQuery(slug: string, url: string) {
  const query = new URL(url).searchParams;
  const choice = formChoices.get(`${slug}/${query.get("variant")}`);
  if (choice) query.set("variant", choice);
  return query;
}

/** Carry the old traffic controls over to the line chart. Filled areas used to be on by default. */
export function lineChartHref(query: URLSearchParams) {
  const next = new URLSearchParams();
  const state = query.get("state");
  if (state === "empty" || state === "error") next.set("variant", state === "error" ? "failed" : state);
  if (query.get("compare") === "0") next.set("p.series", "1");
  if (query.get("points") === "1") next.set("p.points", "true");
  if (query.get("area") !== "0" && (next.size || query.get("area") === "1")) next.set("p.area", "true");
  return `/en/ui/charts/line${next.size ? `?${next}` : ""}`;
}
