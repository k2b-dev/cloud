import { render } from "solid-js/web";
import { Button, Facts, Pane, Section, Text, Workspace } from "../src/v2";

// A voucher's facts with ends (Fact end): in "Geld" the amounts and the pencils that change a fact at the list's end
// edge, as the approved mockup's voucher column draws them (a wide amount beside short values with a pencil); in
// "Angaben" a copy button at its value, a pencil, a text button and a row without an end; the history's times in a
// list with its own label column, stacked on the phone. "Ohne" has no end at all and keeps its two columns.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const pencil = (label: string) => <Button variant="ghost" icon="pencil" label={label} title={label} />;

const root = document.getElementById("root");
if (!root) throw new Error("facts-ends: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Rechnung RE-2612-00007">
        <Section title="Geld">
          <Facts
            fixedLabels
            items={[
              { label: "Rechnungsbetrag", value: "", end: "2.460,00 €" },
              { label: "Eingegangen", value: <Text href="#zahlung">20. Nov. · Überweisung</Text>, end: "− 1.500,00 €" },
              {
                label: "Fällig",
                value: (
                  <>
                    Di., 17. Nov.<Text muted> · seit 14 Tagen</Text>
                  </>
                ),
                end: pencil("Fälligkeit ändern"),
              },
              {
                label: "Zahlungsart",
                value: (
                  <>
                    Überweisung<Text muted> · 14 Tage Frist</Text>
                  </>
                ),
                end: pencil("Zahlungsart ändern"),
              },
              { label: "Gemahnt", value: "noch nicht", end: <Button variant="text">Mahnen</Button> },
            ]}
          />
        </Section>
        <Section title="Angaben">
          <Facts
            fixedLabels
            items={[
              { label: "Kunde", value: "Campus-Café Nord · K-1042", copy: "K-1042" },
              { label: "Kostenstelle", value: "4400 Laden", end: pencil("Kostenstelle ändern") },
              { label: "Rechnungsdatum", value: "Mo., 1. Dez." },
              {
                label: "Notiz",
                value: "Lieferung kam in zwei Teilen, die zweite Lieferung mit Schaden am Karton; Kunde informiert.",
                end: pencil("Notiz ändern"),
              },
            ]}
          />
        </Section>
        <Section title="Verlauf">
          <Facts
            items={[
              { label: "3. Dez.", value: "Zahlung eingegangen · erfasst", end: "14:02" },
              { label: "1. Dez.", value: "Ausgestellt · per E-Mail gesendet", end: "09:15" },
            ]}
          />
        </Section>
        <Section title="Ohne">
          <Facts
            fixedLabels
            items={[
              { label: "Belegdatum", value: "Mo., 1. Dez." },
              { label: "Erfasst von", value: "Mara Lindqvist" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
