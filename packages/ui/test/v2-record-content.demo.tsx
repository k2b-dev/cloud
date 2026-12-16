import { Facts, Inline, List, RecordHead, Row, Section, Text, VirtualList } from "../src/v2";

const name = "Auslieferung aus dem Zwischenlager an die Filiale am Hauptbahnhof mit zusätzlicher Abholung im Außenlager";
const lines = [
  "Versand",
  "Bitte vor der Anlieferung anrufen und den Seiteneingang am Ende des Hofs verwenden.",
  "Mia · 12. Dezember",
] as const;

export const Demo = () => (
  <div class="k2-ui">
    <Section
      title="Kontakt"
      actions={[
        { label: "An", href: "#an", icon: "plus" },
        { label: "Ab", icon: "minus", onClick: () => {} },
      ]}
    >
      <Text href="#open">Öffnen</Text>
      <Inline>
        <Text href="#a">A</Text>
        <Text href="#b">B</Text>
      </Inline>
      <Text>
        Siehe <Text href="#terms">AGB</Text> und Datenschutz.
      </Text>
      <Facts
        fixedLabels
        items={[
          { label: "Kunde", value: <Text href="#fact">Li</Text>, copy: "Li" },
          { label: "Ort", value: <Text href="#place">Ulm</Text> },
        ]}
      />
    </Section>
    <RecordHead name={name} clampName meta={<Text href="#client">Li</Text>} />
    <RecordHead name={name} meta="Lager" />
    <Row lines={lines} wrapMiddle />
    <Row lines={lines} />
    <List label="Kurz" cut>
      <Row lines={lines} wrapMiddle />
    </List>
    <VirtualList label="Verlauf" items={["one", "two"]} rowKey={(id) => id} lines={3}>
      {() => <Row lines={lines} wrapMiddle />}
    </VirtualList>
  </div>
);
