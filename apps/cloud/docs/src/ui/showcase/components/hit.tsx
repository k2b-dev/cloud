import { Hit, Input, Row } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { showcase } from "../showcase";

/** The text with the first match in a Hit. */
const marked = (text: string, search: string): JSX.Element => {
  const at = search ? text.toLowerCase().indexOf(search.toLowerCase()) : -1;
  if (at < 0) return text;
  const end = at + search.length;
  return (
    <>
      {text.slice(0, at)}
      <Hit>{text.slice(at, end)}</Hit>
      {text.slice(end)}
    </>
  );
};

export default showcase(Hit, {
  lead: "Marks the letters that match a search.",
  start: { search: "brand" },
  options: [{ name: "search", label: "Search" }],
  variants: {
    "Several hits": {},
    "One hit": { search: "timber" },
    "A single letter": { search: "a" },
    "No search": { search: "" },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [search, setSearch] = createSignal(p.search);
    return (
      <>
        <Input type="search" icon="search" label="Search customers" value={search()} onInput={setSearch} />
        <Row avatar={{ name: "Tim Brandt" }} lines={[marked("Tim Brandt", search()), marked("Oak & Timber", search())]} />
        <Row avatar={{ name: "Clara Vogel" }} lines={[marked("Clara Vogel", search()), marked("Brandt Interiors", search())]} />
      </>
    );
  },
});
