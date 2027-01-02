import { Button, FilterBar, List, Notice, Row, Section } from "@k2b/ui/v2";
import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createSignal, For, Show } from "solid-js";
import { thumbnail } from "./art";
import { findLocations, locations, MoveDialog, resolveLocations } from "./locations";
import { Screen, scene } from "./screen";
import { inventory } from "./stock";

const query = defineListQuery({
  key: "shelves",
  sort: { options: { code: { label: "Reference" } }, default: { field: "code", direction: "desc" } },
  fields: {
    place: field.lookup({ label: "Location", common: true, load: findLocations, resolve: resolveLocations, limit: 50 }),
  },
});
const sample = ["Shelf A1", "Shelf A2", "Shelf A3", "Shelf B2", "Shelf B4", "Hall 1"];

export default function LocationSamples() {
  const [view, setView] = createSignal(query.parse("").state);
  const [changing, move] = createSignal(false);
  const [place, update] = createSignal("Shelf A2");
  const chosen = () => view().filters.place;
  const stock = inventory();
  const matches = () => stock.filter((item) => !chosen() || chosen()?.includes(item.place));
  const keyboard = scene() === "keyboard";
  return (
    <Show
      when={scene() === "filter"}
      fallback={
        <Screen
          title={keyboard ? "Keyboard" : "Lookup"}
          icon={keyboard ? "keyboard" : "map-pin"}
          primary={{ label: "Change location", icon: "map-pin", onClick: () => move(true) }}
        >
          <List>
            <Row mark={{ image: thumbnail("vase"), icon: "package" }} lines={["Stoneware vase", place()]} />
          </List>
          <Show when={keyboard}>
            <Notice tone="note">
              Open the location picker. Type a shelf number and turn the tablet with the keyboard open. Only the results should scroll.
            </Notice>
          </Show>
          <Show when={changing()}>
            <MoveDialog
              count={1}
              current={place()}
              close={() => move(false)}
              move={(next) => {
                update(next);
                move(false);
              }}
            />
          </Show>
        </Screen>
      }
    >
      <Screen
        title="Filter"
        icon="filter"
        above={
          <Section
            title="Locations"
            actions={[{ label: "Try 6 locations", onClick: () => setView({ ...view(), filters: { place: sample } }) }]}
          />
        }
        controls={
          <FilterBar
            query={query}
            state={view()}
            onChange={setView}
            names={{ place: locations }}
            icons={{ place: "map-pin" }}
            results={matches().length + " items"}
            history="manual"
          />
        }
      >
        <List>
          <For each={matches()}>
            {(item) => <Row lines={[item.name, item.place]} mark={{ image: thumbnail(item.kind), icon: "package" }} />}
          </For>
        </List>
        <Show when={!matches().length}>
          <Button onClick={() => setView(query.parse("").state)}>Clear filters</Button>
        </Show>
      </Screen>
    </Show>
  );
}
