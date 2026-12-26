import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, Empty, Failed, Hit, Illustration, List, Loading, Pane, Row, SearchDialog, SearchHead } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const entries = [
  { id: "move", icon: "folder", name: "Northwind office move", place: "Projects · 12 tasks" },
  { id: "contract", icon: "file-text", name: "Northwind framework contract.pdf", place: "Files · Contracts" },
  { id: "invoice", icon: "receipt", name: "Invoice IN-1840 for Northwind", place: "Invoices · due 12 Dec" },
  { id: "person", icon: "user", name: "Lea Brandt, Northwind", place: "People · Purchasing" },
  { id: "mail", icon: "mail", name: "Re: Northwind delivery dates", place: "Mail · Jonas Roth, 9 Dec" },
];

const find = (query: string) => entries.filter((entry) => entry.name.toLowerCase().includes(query.toLowerCase()));

const Name = (props: { name: string; query: string }) => {
  const at = () => props.name.toLowerCase().indexOf(props.query.toLowerCase());
  const end = () => at() + props.query.length;
  return (
    <>
      {props.name.slice(0, at())}
      <Hit>{props.name.slice(at(), end())}</Hit>
      {props.name.slice(end())}
    </>
  );
};

const Results = (props: { query: string; marked?: string }) => (
  <List label="Results" results={{ id: "results", marked: props.marked }}>
    <For each={find(props.query)}>
      {(entry) => (
        <Row
          value={entry.id}
          icon={entry.icon}
          lines={[<Name name={entry.name} query={props.query} />, entry.place]}
          href={`#${entry.id}`}
        />
      )}
    </For>
  </List>
);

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
    const [position, setPosition] = createSignal(0);
    const found = (): typeof entries => (p.content === "results" ? find(query()) : []);
    const marked = () => found()[position()];
    const move = (step: number) => found().length > 0 && setPosition((position() + step + found().length) % found().length);
    return (
      <>
        <Button icon="search" onClick={() => setOpen(true)}>
          Search
        </Button>
        <SearchDialog label={p.label} open={open()} onOpenChange={setOpen}>
          <Pane
            head={
              <SearchHead
                label="Search"
                placeholder="Search everything"
                value={query()}
                onInput={(value) => {
                  setPosition(0);
                  setQuery(value);
                }}
                onKeyDown={(event) => {
                  if (isComposingKey(event)) return;
                  if (event.key === "ArrowDown") move(1);
                  if (event.key === "ArrowUp") move(-1);
                  if (event.key === "Enter" && marked()) location.assign(`#${marked()!.id}`);
                  if (["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) event.preventDefault();
                }}
                results={{
                  controls: marked() && "results",
                  expanded: found().length > 0,
                  active: marked() && `results-${marked()!.id}`,
                }}
                onCancel={() => setOpen(false)}
              />
            }
          >
            {p.content === "loading" ? (
              <Loading rows={5} lines={2} lead="icon" />
            ) : p.content === "failed" ? (
              <Failed text="The search did not answer. Your words are still here." onRetry={retry} />
            ) : found().length > 0 ? (
              <Results query={query()} marked={marked()?.id} />
            ) : (
              <Empty illustration={<Illustration name="search" />} text={`Nothing found for “${query()}”.`} />
            )}
          </Pane>
        </SearchDialog>
      </>
    );
  },
});
