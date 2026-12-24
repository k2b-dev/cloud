import { Chip, Disclosure, Facts, List, MediaSplit, Notice, RecordHead, Row, Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { Gallery } from "./gallery";
import { Review } from "./handover";
import { MoveDialog } from "./locations";
import { Screen } from "./screen";
import type { Item } from "./stock";

export const status = (item: Item) => (item.hold ? "On hold" : "Ready");
export const details = (item: Item) => [
  { label: "Reference", value: item.code },
  { label: "Owner", value: item.owner },
  { label: "Location", value: item.place },
  { label: "Status", value: <Chip status={item.hold ? "warn" : "ok"}>{status(item)}</Chip> },
];

export function ItemHistory(props: { item: Item }) {
  return (
    <Disclosure title="History">
      <List>
        <Row lines={["Checked at " + props.item.place, "Lydia · 17 Dec 2026"]} icon="map-pin" />
        <Row lines={["Added to inventory", "Simon · 10 Dec 2026"]} icon="package" />
      </List>
    </Disclosure>
  );
}

export function ItemDetail(props: {
  item: Item;
  selected: boolean;
  toggle: () => void;
  back: () => void;
  move: (to: string) => void;
  handOver?: () => void;
}) {
  const [moving, move] = createSignal(false);
  const [review, check] = createSignal(false);
  const item = () => props.item;
  return (
    <Screen
      title="Detail"
      back={props.back}
      primary={
        item().hold
          ? undefined
          : props.handOver
            ? { label: "Hand over", icon: "arrow-right", onClick: () => check(true) }
            : { label: props.selected ? "Deselect" : "Select", icon: "square-check", onClick: props.toggle }
      }
    >
      <RecordHead name={item().name} />
      <Show when={item().hold}>
        <Notice tone="warn">This item is on hold. Ask the team to release it before handover.</Notice>
      </Show>
      <MediaSplit media={<Gallery item={item()} />}>
        <Facts items={details(item())} />
        <Show when={item().id === 0}>
          <Text>Green glaze with two gold bands. Check the rim and the maker’s mark in the pictures.</Text>
        </Show>
      </MediaSplit>
      <List>
        <Show when={props.handOver && !item().hold}>
          <Row icon="square-check" lines={[props.selected ? "Remove from selection" : "Add to selection"]} onOpen={props.toggle} />
        </Show>
        <Row icon="map-pin" lines={["Move to location", item().place]} onOpen={() => move(true)} />
      </List>
      <ItemHistory item={item()} />
      <Show when={review() && props.handOver}>
        {(start) => <Review visit={{ task: "sign", items: [item()] }} cancel={() => check(false)} start={start()} />}
      </Show>
      <Show when={moving()}>
        <MoveDialog
          current={item().place}
          count={1}
          close={() => move(false)}
          move={(to) => {
            move(false);
            props.move(to);
          }}
        />
      </Show>
    </Screen>
  );
}
