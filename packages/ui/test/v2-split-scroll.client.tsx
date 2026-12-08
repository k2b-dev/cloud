import { render } from "solid-js/web";
import { Button, Cells, Facts, List, Pane, RecordHead, Row, Section, Workspace } from "../src/v2";

// A record's head over a split of its document and its facts, as a consuming app's mockup draws a fresh invoice
// (src/v2/split-scroll.browser.test.ts). `window.__k2Case` chooses before this bundle runs:
// - "split": the split is all the column holds, so on a wide screen each of its columns scrolls on its own;
// - "cells": a row of cells stands before the split in the column, so the column scrolls in one piece.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Case?: "split" | "cells";
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("split-scroll: #root is missing");
const split = () => (
  <Pane.Split>
    <Pane label="Dokument">
      <Section title="Dokument">
        <div data-test="page" style={{ height: "1100px" }} />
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
        {Array.from({ length: 40 }, (_, index) => (
          <Row lines={[`Position ${index + 1}`, "1 × 37,85 €"]} />
        ))}
      </List>
    </Pane>
  </Pane.Split>
);
render(
  () => (
    <Workspace>
      <Pane
        label="Rechnung RE-2612-00004"
        head={
          <RecordHead
            condense
            mark={{ icon: "arrow-down-left", color: "#0e7490" }}
            name="RE-2612-00004"
            kinds={["Ausgestellt"]}
            meta="Rechnung an Kunsthandel Brunner · ausgestellt Di., 1. Dez. von Mia Mitarbeiter"
            actions={
              <Button variant="primary" icon="mail">
                Per E-Mail senden
              </Button>
            }
          />
        }
      >
        {window.__k2Case === "cells" ? (
          <>
            <Cells>
              <Cells.Cell icon="clock" label="Offen" value={3} />
              <Cells.Cell icon="check" label="Bezahlt" value={1} />
            </Cells>
            {split()}
          </>
        ) : (
          split()
        )}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
