import { Button, Facts, List, Menu, Pane, RecordHead, Row, Section, type Step, Workspace } from "../src/v2";

export type RecordHeadStepsProps = {
  /** The head's facts under the name; without them the way stands right under the name's line. */
  facts?: boolean;
};

// the approved mockup's fresh invoice: its way from draft to paid
const way: Step[] = [
  { label: "Entwurf", meta: "heute, 17:33", state: "done" },
  { label: "Ausgestellt", meta: "1. Dez. · Mia Mitarbeiter", state: "done" },
  { label: "Beim Kunden", meta: "noch nicht gesendet", state: "now" },
  { label: "Fällig", meta: "Di., 15. Dez.", state: "next" },
  { label: "Bezahlt", meta: "noch nicht", state: "next" },
];

// A record's head with its way (`RecordHead steps`, src/v2/record-head-steps.browser.test.ts): a voucher's head over its
// document and the column of its facts, which scrolls under the head, so the head condenses. Drawn in the browser, or
// on the server and hydrated.
export const RecordHeadStepsFixture = (props: RecordHeadStepsProps) => (
  <Workspace primary={{ label: "Per E-Mail senden", icon: "mail" }}>
    <Pane
      label="Rechnung RE-2612-00004"
      head={
        <RecordHead
          condense
          mark={{ icon: "arrow-down-left", color: "#0e7490" }}
          name="RE-2612-00004"
          kinds={["Ausgestellt"]}
          meta="Rechnung an Kunsthandel Brunner · ausgestellt Di., 1. Dez. von Mia Mitarbeiter"
          facts={
            props.facts
              ? [
                  { label: "Offen", value: "1.456,60 €" },
                  { label: "Fällig", value: "Di., 15. Dez." },
                ]
              : undefined
          }
          steps={{ label: "Weg der Rechnung RE-2612-00004", items: way }}
          note={{ tone: "note", icon: "info-circle", title: "Ausgestellt als E-Rechnung", text: "Als Nächstes: per E-Mail senden." }}
          actions={
            <>
              <Button variant="primary" floats icon="mail">
                Per E-Mail senden
              </Button>
              <Menu
                label="Weitere Aktionen"
                items={[
                  { label: "Mahnen", icon: "bell-ringing" },
                  { label: "Stornieren", icon: "arrow-back-up" },
                ]}
              />
            </>
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Dokument">
          <Section title="Dokument">
            <Facts items={[{ label: "Seiten", value: "1" }]} />
          </Section>
        </Pane>
        <Pane label="Angaben zum Beleg" width={{ min: 360, default: 560 }}>
          <List label="Positionen">
            {Array.from({ length: 40 }, (_, index) => (
              <Row lines={[`Position ${index + 1}`, "1 × 37,85 €"]} />
            ))}
          </List>
        </Pane>
      </Pane.Split>
    </Pane>
  </Workspace>
);
