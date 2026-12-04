import { For, type JSX } from "solid-js";
import { Band, Bar, Button, Field, Input, List, Pane, Row, Text, UnsavedBar, Workspace } from "../src/v2";

// Pages with several feet (`Pane foot`) as the server writes them, for pane-foot-ssr.browser.test.ts, which shows the
// markup with the stylesheet and no script: the phone's fixed foot is the stylesheet's choice from the first picture.
// `hidden`: a form's pane with a foot beside an open detail without one (on the phone the form gives way); `two`: two
// forms with a foot one under the other; `nested`: a form with a foot in a split inside a list that gives way to an open
// detail without one; `sheet`: a list with a foot and, in a split inside the page's pane, a sheet with a foot;
// `sheetBeside`: a list whose split holds a sheet with a foot, before a form with a foot (the sheet stands over both);
// `wrapped`: a form with a foot before a pane whose list with a foot gives way to its open detail without one (the
// form's foot is the one that shows); `unsaved`: one form whose pane has an UnsavedBar with one change.

export type FootServerLayout = "hidden" | "two" | "nested" | "sheet" | "sheetBeside" | "wrapped" | "unsaved";

const fields = ["Name", "Adresse", "Ansprechpartner", "Telefon", "E-Mail", "Kundennummer", "Lieferweg", "Zahlungsziel", "Notiz"];

const foot = (main = "Speichern") => (
  <>
    <Button>Abbrechen</Button>
    <Button variant="primary" type="submit">
      {main}
    </Button>
  </>
);
const form = (names = fields) => (
  <Band>
    <For each={names}>
      {(name) => (
        <Field name={name} label={name}>
          <Input value="" />
        </Field>
      )}
    </For>
  </Band>
);
const list = () => (
  <List label="Lieferanten">
    <For each={["Holzhandel Brandt", "Farben Kessler", "Eisenwaren Lutz"]}>
      {(name) => <Row icon="building-store" lines={[name, "Lieferant"]} href="#" />}
    </For>
  </List>
);
const brandt = () => (
  <Band>
    <Text type="body">Holzhandel Brandt liefert seit 2019 Bretter und Leisten.</Text>
  </Band>
);

const content = (layout: FootServerLayout): JSX.Element => {
  if (layout === "hidden")
    return (
      <Pane.Split>
        <Pane label="Neuer Lieferant" width={{ min: 320, default: 400 }} foot={foot()}>
          {form()}
        </Pane>
        <Pane detail label="Holzhandel Brandt" back={{ label: "Neuer Lieferant", href: "#" }}>
          {brandt()}
        </Pane>
      </Pane.Split>
    );
  if (layout === "two")
    return (
      <Pane.Split>
        <Pane label="Neuer Lieferant" foot={foot()}>
          {form()}
        </Pane>
        <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")}>
          {form(["Vorname", "Nachname", "Durchwahl", "Mobil"])}
        </Pane>
      </Pane.Split>
    );
  if (layout === "nested")
    return (
      <Pane.Split>
        <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
          <Pane.Split>
            <Pane label="Neuer Lieferant" foot={foot()}>
              {form()}
            </Pane>
            <Pane label="Zuletzt">{list()}</Pane>
          </Pane.Split>
        </Pane>
        <Pane detail label="Holzhandel Brandt" back={{ label: "Lieferanten", href: "#" }}>
          {brandt()}
        </Pane>
      </Pane.Split>
    );
  if (layout === "sheet")
    return (
      <Pane label="Lieferanten" foot={foot("Liste speichern")}>
        <Pane.Split>
          <Pane label="Lieferanten">{list()}</Pane>
          <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()}>
            {form()}
          </Pane>
        </Pane.Split>
      </Pane>
    );
  if (layout === "sheetBeside")
    return (
      <Pane.Split>
        <Pane label="Lieferanten">
          <Pane.Split>
            <Pane label="Liste">{list()}</Pane>
            <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()}>
              {form()}
            </Pane>
          </Pane.Split>
        </Pane>
        <Pane label="Notiz" foot={foot("Notiz speichern")}>
          {form(["Notiz"])}
        </Pane>
      </Pane.Split>
    );
  if (layout === "wrapped")
    return (
      <Pane.Split>
        <Pane label="Neuer Lieferant" foot={foot()}>
          {form(["Name", "Adresse", "Telefon"])}
        </Pane>
        <Pane label="Lieferanten">
          <Pane.Split>
            <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")}>
              {form(["Vorname", "Nachname"])}
            </Pane>
            <Pane detail label="Holzhandel Brandt" back={{ label: "Ansprechpartner", href: "#" }}>
              {brandt()}
            </Pane>
          </Pane.Split>
        </Pane>
      </Pane.Split>
    );
  return (
    <Pane label="Neuer Lieferant" foot={foot()}>
      {form()}
      <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />
    </Pane>
  );
};

export const FootServerPage = (props: { layout: FootServerLayout }) => (
  <Workspace
    detail={props.layout === "hidden" || props.layout === "nested" ? true : undefined}
    head={<Bar start={<Text type="body">Neuer Lieferant</Text>} />}
    primary={{ label: "Neuer Lieferant", icon: "plus", onClick: () => undefined }}
  >
    {content(props.layout)}
  </Workspace>
);
