import { Button, Dialog, Facts, List, MediaSplit, Notice, RecordHead, Row, Section, Text } from "@k2b/ui/v2";
import { createSignal, Match, Show, Switch } from "solid-js";
import { Gallery } from "./gallery";
import { details, ItemDetail, ItemHistory } from "./item";
import { MoveDialog } from "./locations";
import { back, navigate, Screen, scene } from "./screen";
import { inventory } from "./stock";

export default function Records() {
  const [first, second] = inventory();
  const [item, update] = createSignal(first);
  const [selected, select] = createSignal(false);
  const [dialog, open] = createSignal<"location" | "contact">();
  const move = (place: string) => {
    update((p) => ({ ...p, place }));
    open(undefined);
  };
  const close = () => open(undefined);
  return (
    <Switch>
      <Match when={scene() === "detail"}>
        <ItemDetail item={item()} selected={selected()} move={move} toggle={() => select(!selected())} back={() => back("table")} />
      </Match>
      <Match when={scene() === "lightbox"}>
        <Screen title="Lightbox" icon="photo">
          <Section title="Photo series">
            <MediaSplit media={<Gallery item={item()} />}>
              <p>
                <Text type="lead">{item().name}</Text>
              </p>
              <Text>Swipe or use the arrows. Tap the counter to pick a picture. Zoom in to move the picture instead.</Text>
            </MediaSplit>
          </Section>
          <Section title="One picture">
            <MediaSplit media={<Gallery item={second} />}>
              <p>
                <Text type="lead">{second.name}</Text>
              </p>
              <Text>Zoom and rotate this picture.</Text>
            </MediaSplit>
          </Section>
        </Screen>
      </Match>
      <Match when={scene() === "facts"}>
        <Screen
          title="Facts"
          icon="list-details"
          primary={{ label: "Open detail", icon: "chevron-right", onClick: () => navigate("detail-row-0") }}
        >
          <RecordHead name={item().name} />
          <Facts
            items={[
              ...details(item()),
              { label: "Material", value: "Stoneware with a hand-painted blossom pattern and two gold bands." },
              { label: "Dimensions", value: "28 × 16 cm" },
            ]}
          />
        </Screen>
      </Match>
      <Match when={scene() === "actionrow"}>
        <Screen title="ActionRow" icon="hand-click">
          <List label="Item actions">
            <Row icon="map-pin" lines={["Location", item().place]} onOpen={() => open("location")} />
            <Row icon="user" lines={["Contact", item().owner]} onOpen={() => open("contact")} />
            <Row icon="photo" lines={["Pictures", "3 photos"]} onOpen={() => navigate("lightbox")} />
          </List>
          <Show when={dialog() === "location"}>
            <MoveDialog current={item().place} count={1} close={close} move={move} />
          </Show>
          <Dialog open={dialog() === "contact"} onOpenChange={close} title="Contact" foot={<Button onClick={close}>Done</Button>}>
            <Facts
              items={[
                { label: "Owner", value: item().owner },
                { label: "Email", value: "lina@example.org" },
              ]}
            />
          </Dialog>
        </Screen>
      </Match>
      <Match when={scene() === "disclosure"}>
        <Screen title="Disclosure" icon="chevron-down">
          <Notice tone="note" icon="package">
            Wrap the rim separately before packing.
          </Notice>
          <ItemHistory item={item()} />
          <List>
            <Row lines={["Open detail"]} icon="file-description" onOpen={() => navigate("detail-row-0")} />
          </List>
        </Screen>
      </Match>
    </Switch>
  );
}
