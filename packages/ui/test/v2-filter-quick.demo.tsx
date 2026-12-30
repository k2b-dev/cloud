import { createSignal, For, type JSX } from "solid-js";
import { Button, Chip, FilterBar, Inline, Input, ListOrder, Text } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "runs",
  search: { label: "Suche" },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
  group: { month: { label: "Monat" } },
  fields: { failed: field.bool({ label: "Fehlgeschlagen", labels: { yes: "Ja", no: "Nein" } }) },
});

export const long = "1.284 fehlgeschlagene Übertragungen ansehen";

export const Demo = () => {
  const [state, setState] = createSignal(query.parse("").state);
  const [pressed, setPressed] = createSignal(true);
  const group = () => <ListOrder history="manual" query={query} state={state()} onChange={setState} sort={false} />;
  const button = (words: string) => (
    <Button icon="alert-circle" pressed={pressed()} onClick={() => setPressed(!pressed())}>
      {words}
    </Button>
  );
  const cases: [string, () => JSX.Element][] = [
    ["button", () => button("2 fehlgeschlagen")],
    ["group", group],
    [
      "both",
      () => (
        <Inline>
          {button("2 fehlgeschlagen")}
          {group()}
        </Inline>
      ),
    ],
    ["long", () => button(long)],
    [
      "long-both",
      () => (
        <Inline>
          {button(long)}
          {group()}
        </Inline>
      ),
    ],
    ["link", () => <Button href="#failed">{long}</Button>],
    [
      "chip",
      () => (
        <Chip status="bad" pressed={pressed()} onClick={() => setPressed(!pressed())}>
          {long}
        </Chip>
      ),
    ],
    ["chip-link", () => <Chip href="#failed">{long}</Chip>],
    [
      "count",
      () => (
        <Inline>
          <Text type="meta" muted>
            1.284 Übertragungen
          </Text>
          {group()}
          <ListOrder history="manual" query={query} state={state()} onChange={setState} sort="icon" grouping={false} />
        </Inline>
      ),
    ],
  ];
  return (
    <For each={cases}>
      {([name, quick]) => (
        <div data-case={name}>
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            history="manual"
            statements="below"
            search={<Input type="search" icon="search" label="Suche" placeholder="Suche" value="" onInput={() => {}} />}
            quick={quick()}
          />
        </div>
      )}
    </For>
  );
};
