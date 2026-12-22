import { ActionBar, Dialog, Lookup, type LookupLoad, type LookupResolve } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { placeWord, storage } from "./stock";

export const locations = storage.map((value) => ({ value, label: value }));
export const findLocations: LookupLoad = async (query, { signal, limit }) => {
  signal.throwIfAborted();
  const word = placeWord(query);
  return { items: locations.filter(({ value }) => placeWord(value).includes(word)).slice(0, limit) };
};
export const resolveLocations: LookupResolve = async (values, { signal }) => {
  signal.throwIfAborted();
  return locations.filter(({ value }) => values.includes(value));
};

/** The current location is retained until a different one has been confirmed. */
export function MoveDialog(props: { current?: string; count: number; move: (place: string) => void; close: () => void }) {
  const [target, select] = createSignal(props.current);
  const changed = () => target() && target() !== props.current;
  return (
    <Dialog
      open
      title="Move to location"
      meta={props.count === 1 ? "One item" : props.count + " items"}
      onOpenChange={props.close}
      foot={
        <Show when={changed()}>
          <ActionBar
            label="Change location"
            actions={[
              {
                label: "Move to " + target(),
                icon: "map-pin",
                primary: true,
                onClick: () => {
                  const place = target();
                  if (place && changed()) props.move(place);
                },
              },
            ]}
          />
        </Show>
      }
    >
      <Lookup
        single
        label="Locations"
        placeholder="Search locations"
        value={target() ? [target()!] : []}
        onChange={(values) => select(values[0])}
        known={locations}
        load={findLocations}
        resolve={resolveLocations}
        limit={50}
      />
    </Dialog>
  );
}
