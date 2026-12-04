import { For, type JSX } from "solid-js";
import { Band, Bar, Button, Field, Input, List, Pane, Row, Text, UnsavedBar, Workspace } from "../src/v2";

// Pages with several feet (`Pane foot`) as the server writes them, for pane-foot-ssr.browser.test.ts, which shows the
// markup with the stylesheet and no script: the foot the app marks `footFixed` stands fixed on the phone from the first
// picture, unless its pane does not show there. Every case the reviews of #5518 raised stays here:
// - `hidden`: a form with a marked foot beside an open detail without one (on the phone the form gives way);
// - `nested`: a form with a marked foot in a split inside a list that gives way to an open detail without one;
// - `wide`: a task for a wide screen with a marked foot;
// - `two`: two forms with a foot one under the other, the last marked;
// - `sheet`: a list with a foot and, in a split inside the page's pane, a sheet with a marked foot;
// - `sheetBeside`: a list whose split holds a sheet with a marked foot, before a form with a foot;
// - `wrapped`: a form with a marked foot before a pane whose list with a marked foot gives way to its open detail;
// - `hiddenSheet`: a list whose split holds a sheet with a marked foot, beside an open detail with a marked foot (the
//   phone hides the list, and the sheet in it);
// - `twoSplits`: a pane without a foot that holds two splits one under the other, each with a form with a foot, the
//   last marked;
// - `side`: a list, its open detail with a long form and a side column, each with a marked foot (the phone shows the
//   detail alone, and its end clears the fixed foot);
// - `unsaved`: one form with a marked foot whose pane has an UnsavedBar with one change.

export type FootServerLayout =
  | "hidden"
  | "nested"
  | "wide"
  | "two"
  | "sheet"
  | "sheetBeside"
  | "wrapped"
  | "hiddenSheet"
  | "twoSplits"
  | "side"
  | "unsaved";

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
        <Pane label="Neuer Lieferant" width={{ min: 320, default: 400 }} foot={foot()} footFixed>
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
        <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")} footFixed>
          {form(["Vorname", "Nachname", "Durchwahl", "Mobil"])}
        </Pane>
      </Pane.Split>
    );
  if (layout === "nested")
    return (
      <Pane.Split>
        <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
          <Pane.Split>
            <Pane label="Neuer Lieferant" foot={foot()} footFixed>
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
          <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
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
            <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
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
        <Pane label="Neuer Lieferant" foot={foot()} footFixed>
          {form(["Name", "Adresse", "Telefon"])}
        </Pane>
        <Pane label="Lieferanten">
          <Pane.Split>
            <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")} footFixed>
              {form(["Vorname", "Nachname"])}
            </Pane>
            <Pane detail label="Holzhandel Brandt" back={{ label: "Ansprechpartner", href: "#" }}>
              {brandt()}
            </Pane>
          </Pane.Split>
        </Pane>
      </Pane.Split>
    );
  if (layout === "wide")
    return (
      <Pane label="Tabelle einrichten" wideOnly="Am Computer einrichten" foot={foot()} footFixed>
        {form(["Name", "Spalten"])}
      </Pane>
    );
  if (layout === "hiddenSheet")
    return (
      <Pane.Split>
        <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
          <Pane.Split>
            <Pane label="Liste">{list()}</Pane>
            <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Liste", href: "#" }} foot={foot()} footFixed>
              {form(["Name", "Adresse"])}
            </Pane>
          </Pane.Split>
        </Pane>
        <Pane detail label="Holzhandel Brandt" back={{ label: "Lieferanten", href: "#" }} foot={foot("Notiz speichern")} footFixed>
          {brandt()}
        </Pane>
      </Pane.Split>
    );
  if (layout === "twoSplits")
    return (
      <Pane label="Lieferanten">
        <Pane.Split>
          <Pane label="Neuer Lieferant" foot={foot()}>
            {form(["Name", "Adresse", "Telefon"])}
          </Pane>
        </Pane.Split>
        <Pane.Split>
          <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")} footFixed>
            {form(["Vorname", "Nachname", "Durchwahl"])}
          </Pane>
        </Pane.Split>
      </Pane>
    );
  if (layout === "side")
    return (
      <Pane.Split>
        <Pane label="Lieferanten" width={{ min: 320, default: 400 }} foot={foot("Liste speichern")} footFixed>
          {list()}
        </Pane>
        <Pane detail label="Holzhandel Brandt" back={{ label: "Lieferanten", href: "#" }} foot={foot("Notiz speichern")} footFixed>
          {brandt()}
          {form()}
        </Pane>
        <Pane side label="Verlauf" width={{ fixed: 320 }} foot={foot("Verlauf speichern")} footFixed>
          {list()}
        </Pane>
      </Pane.Split>
    );
  return (
    <Pane label="Neuer Lieferant" foot={foot()} footFixed>
      {form()}
      <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />
    </Pane>
  );
};

export const FootServerPage = (props: { layout: FootServerLayout }) => (
  <Workspace
    detail={["hidden", "nested", "hiddenSheet", "side"].includes(props.layout) ? true : undefined}
    head={<Bar start={<Text type="body">Neuer Lieferant</Text>} />}
    primary={{ label: "Neuer Lieferant", icon: "plus", onClick: () => undefined }}
  >
    {content(props.layout)}
  </Workspace>
);
