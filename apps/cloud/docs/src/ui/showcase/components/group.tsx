import { Chip, Facts, Group, Icon, Section, Steps, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Group, {
  lead: "Frames what belongs together, such as one delivery with its progress and its details.",
  start: {
    title: "Delivery DL-418",
    icon: "package",
    color: false,
    meta: true,
    state: "running",
    actions: true,
    menu: false,
    folded: false,
  },
  options: [
    "title",
    "icon",
    { name: "color", label: "Area colour" },
    { name: "meta", label: "Second line" },
    { name: "state", values: { none: "None", running: "On its way", yours: "Your turn", done: "Delivered" } },
    { name: "actions", label: "Action" },
    { name: "menu", label: "More actions" },
    "folded",
  ],
  variants: {
    Standard: {},
    "Title only": { icon: "", meta: false, state: "none", actions: false },
    "Needs you": { state: "yours", color: true },
    "With a menu": { menu: true, actions: false, state: "none" },
    Folded: { folded: true, state: "done", meta: false, actions: false },
  },
  place: "pane",
  height: 340,
  example: (p) => {
    const folded = p.folded;
    return (
      <Section title="Deliveries" measure>
        <Group
          title={p.title}
          icon={p.icon}
          color={p.color ? "#c2410c" : undefined}
          meta={p.meta ? "Ordered on 2 Dec by Lea Brandt" : undefined}
          state={
            p.state === "running" ? (
              <Text weight="medium">
                <Icon name="truck" /> On its way
              </Text>
            ) : p.state === "yours" ? (
              <Chip yours>Your turn</Chip>
            ) : p.state === "done" ? (
              <Chip status="neutral" quiet>
                Delivered
              </Chip>
            ) : undefined
          }
          actions={p.actions ? [{ label: "Track", icon: "map-pin", onClick: () => {} }] : undefined}
          menu={
            p.menu
              ? {
                  label: "More actions",
                  items: [
                    { label: "Print delivery note", icon: "printer", onClick: () => {} },
                    { label: "Report a problem", icon: "alert-triangle", onClick: () => {} },
                  ],
                }
              : undefined
          }
          folded={folded}
        >
          <Steps
            label="Progress of delivery DL-418"
            items={[
              { label: "Packed", state: "done", meta: "4 Dec" },
              { label: "In transit", state: "now", meta: "5 Dec" },
              { label: "Delivered", state: "next" },
            ]}
          />
          <Facts
            items={[
              { label: "Carrier", value: "Northline Freight" },
              { label: "Contents", value: "12 desk lamps" },
            ]}
          />
        </Group>
      </Section>
    );
  },
});
