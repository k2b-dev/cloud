import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Chip, Pane, type RecordFact, RecordHead, Text, Workspace } from "../src/v2";

// A record's head with an emphasized fact (src/v2/record-head-lead.browser.test.ts). The test gives the facts through
// `window.__facts`, so one page takes many amounts and hints. `chip` draws a fact's value as a `Chip`. `?scrolls` makes
// the head one that scrolls away, with its line.

export type LeadCase = Omit<RecordFact, "value"> & { value: string; chip?: boolean };

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __facts?: (facts: LeadCase[]) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-lead: #root is missing");
const [facts, setFacts] = createSignal<RecordFact[]>([]);
// the chip is made where the head reads the value, inside its owner
window.__facts = (cases) =>
  void setFacts(
    cases.map(({ chip, value, ...fact }) => ({
      ...fact,
      get value() {
        return chip ? <Chip>{value}</Chip> : value;
      },
    })),
  );
render(
  () => (
    <Workspace>
      <Pane
        detail
        headScrolls={location.search === "?scrolls"}
        label="Porcelain figure"
        back={{ label: "All auctions", href: "#" }}
        head={<RecordHead name="Porcelain figure" meta="Auction of 12 December" facts={facts()} />}
      >
        {Array.from({ length: 40 }, (_, index) => (
          <Text>Line {index + 1}</Text>
        ))}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
