import { Band, Pane, type Step, Steps, Workspace } from "../src/v2";

export type StepsFoldProps = {
  /** The width of the column the way stands in, in px; without it the pane's whole width. */
  column?: number;
  /**
   * `short`: words short enough to stand across in a narrow column; `compound`: one German compound wider than a
   * phone's row (#6119).
   */
  words?: "delivery" | "short" | "compound";
  /** The second way: two parts in a row. */
  parts?: boolean;
};

const delivery: Step[] = [
  { label: "Angekommen", meta: "28. Nov.", state: "done" },
  { label: "Eingestellt", meta: "12 von 30 Artikeln", state: "partial", share: 12 / 30 },
  { label: "Ausgelaufen", meta: "ab So., 13. Dez.", state: "next" },
  { label: "Abgerechnet", state: "next" },
  { label: "Ausgezahlt", state: "next" },
];
const parts: Step[] = [
  { label: "Angekommen", meta: "21. Sept.", state: "done" },
  { label: "Eingestellt", meta: "2. Okt.", state: "done" },
  { label: "Ausgelaufen", meta: "308 von 400 Artikeln", state: "partial", share: 0.77 },
  { label: "Abgerechnet", meta: "262 von 400 Artikeln", state: "partial", share: 0.655 },
  { label: "Ausgezahlt", meta: "217 von 400 Artikeln", state: "partial", share: 0.54 },
];
const compound: Step[] = [
  { label: "Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung", meta: "3. März", state: "done" },
  { label: "Rechnungsprüfung", state: "now" },
  { label: "Zahlungsfreigabe", state: "next" },
];
const short: Step[] = [
  { label: "Neu", state: "done" },
  { label: "Läuft", state: "now" },
  { label: "Fertig", state: "next" },
];

// The way of a delivery (src/v2/steps-fold.browser.test.ts) in a column of a given width: across where each step's
// words stand whole on one line in its column, down where they do not. Drawn in the browser, or on the server and
// hydrated.
export const StepsFoldFixture = (props: StepsFoldProps) => (
  <Workspace>
    <Pane label="Einlieferungen">
      <div id="column" style={props.column === undefined ? undefined : { width: `${props.column}px` }}>
        <Band>
          <Steps
            label="Weg der Einlieferung EL-2611-00038"
            items={props.words === "short" ? short : props.words === "compound" ? compound : delivery}
          />
        </Band>
        {props.parts ? (
          <Band>
            <Steps label="Weg der Einlieferung EL-2609-00021" items={parts} />
          </Band>
        ) : null}
      </div>
    </Pane>
  </Workspace>
);
