import { render } from "solid-js/web";
import { Button, Chip, Facts, List, Menu, Pane, RecordHead, Row, Section, Workspace } from "../src/v2";

// A record's head that condenses while the column under it scrolls (src/v2/record-head-condense.browser.test.ts): a
// voucher's head over its document and the column of its facts, as the approved mockup draws a fresh invoice. Its
// deeds: a second deed, the primary (the floating button's twin) and "…". `__condenseRows` sets the column's length,
// `__condenseStartAt` scrolls it before the head watches it, `__condenseName` names the record.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** How many rows the column of facts holds (40: long enough to condense). */
    __condenseRows?: number;
    /** The column stands scrolled this far before the head watches it, as a restored scroll does. */
    __condenseStartAt?: number;
    /** The record's name ("RE-2612-00004"): a long one is cut in the line before its brief and its deeds. */
    __condenseName?: string;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-condense: #root is missing");
const rows = window.__condenseRows ?? 40;
render(
  () => (
    <Workspace primary={{ label: "Per E-Mail senden", icon: "mail" }}>
      <Pane
        label="Rechnung RE-2612-00004"
        head={
          <RecordHead
            condense
            mark={{ icon: "arrow-down-left", color: "#0e7490" }}
            name={window.__condenseName ?? "RE-2612-00004"}
            kinds={["Ausgestellt"]}
            meta="Rechnung an Kunsthandel Brunner · ausgestellt Di., 1. Dez. von Mia Mitarbeiter"
            brief={<Chip amount="in">1.456,60 €</Chip>}
            facts={[
              { label: "Offen", value: "1.456,60 €" },
              { label: "Fällig", value: "Di., 15. Dez." },
            ]}
            note={{ tone: "note", icon: "info-circle", title: "Ausgestellt als E-Rechnung", text: "Als Nächstes: per E-Mail senden." }}
            actions={
              <>
                <Button icon="file-download">PDF</Button>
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
            <Section title="Geld">
              <Facts
                fixedLabels
                items={[
                  { label: "Fällig", value: "Di., 15. Dez." },
                  { label: "Zahlungsart", value: "Überweisung" },
                ]}
              />
            </Section>
            <List label="Positionen">
              {Array.from({ length: rows }, (_, index) => (
                <Row lines={[`Position ${index + 1}`, "1 × 37,85 €"]} />
              ))}
            </List>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  ),
  root,
);
const startAt = window.__condenseStartAt;
if (startAt !== undefined) {
  const column = [...document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")].find(
    (scroll) => scroll.scrollHeight > scroll.clientHeight && scroll.querySelector('[aria-label="Positionen"]'),
  );
  if (column) column.scrollTop = startAt;
}
window.__k2Mounted = true;
