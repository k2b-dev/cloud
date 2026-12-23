import { Bar, Button, Empty, Failed, Illustration, Input, List, Loading, Pane, Row, SearchDialog } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { showcase } from "../showcase";

const entries = [
  { icon: "folder", name: "Northwind office move", place: "Projects · 12 tasks" },
  { icon: "file-text", name: "Northwind framework contract.pdf", place: "Files · Contracts" },
  { icon: "receipt", name: "Invoice IN-1840 for Northwind", place: "Invoices · due 12 Dec" },
  { icon: "user", name: "Lea Brandt, Northwind", place: "People · Purchasing" },
  { icon: "mail", name: "Re: Northwind delivery dates", place: "Mail · Jonas Roth, 9 Dec" },
];

const Nothing = (props: { query: string }) => (
  <Empty illustration={<Illustration name="search" />} text={`Nothing found for “${props.query}”.`} />
);

const Results = (props: { query: string }) => {
  const words = () => props.query.toLowerCase();
  const found = () => entries.filter((entry) => entry.name.toLowerCase().includes(words()));
  return (
    <Show when={found().length} fallback={<Nothing query={props.query} />}>
      <List label="Results">
        <For each={found()}>{(entry) => <Row icon={entry.icon} lines={[entry.name, entry.place]} href="#result" />}</For>
      </List>
    </Show>
  );
};

export default showcase(SearchDialog, {
  lead: "A large window above the page for a search across the whole app.",
  start: { content: "results", label: "Search everything" },
  options: [{ name: "content", values: { results: "Results", loading: "Loading", empty: "Nothing found", failed: "Failed" } }],
  variants: {
    Results: {},
    Loading: { content: "loading" },
    "Nothing found": { content: "empty" },
    Failed: { content: "failed" },
  },
  screen: true,
  opens: true,
  height: 460,
  example: (p, retry) => {
    const [open, setOpen] = createSignal(false);
    const [query, setQuery] = createSignal("north");
    return (
      <>
        <Button icon="search" onClick={() => setOpen(true)}>
          Search
        </Button>
        <SearchDialog label={p.label} open={open()} onOpenChange={setOpen}>
          <Pane
            head={
              <Bar
                start={<Input type="search" icon="search" label="Search" value={query()} onInput={setQuery} />}
                end={<Button variant="ghost" icon="x" label="Close" onClick={() => setOpen(false)} />}
              />
            }
          >
            {p.content === "loading" ? (
              <Loading rows={5} lines={2} lead="icon" />
            ) : p.content === "failed" ? (
              <Failed text="The search did not answer. Your words are still here." onRetry={retry} />
            ) : p.content === "empty" ? (
              <Nothing query={query()} />
            ) : (
              <Results query={query()} />
            )}
          </Pane>
        </SearchDialog>
      </>
    );
  },
});
