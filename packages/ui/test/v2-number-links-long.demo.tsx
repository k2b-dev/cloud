import { Button } from "../src/v2/button";
import { StatusRow } from "../src/v2/components";
import { Figures } from "../src/v2/figures";
import { Pane, Tiles, Workspace } from "../src/v2/layout";

const lead =
  "127 documents waiting for the quarterly compliance review across all departments, including the regional offices, external partners and archived records that still need approval from the finance and operations teams";
export const Demo = () => (
  <Workspace>
    <Pane label="Long targets">
      <StatusRow lead={lead} href="#documents" filters={<Button icon="filter">All departments</Button>} />
      <StatusRow lead={lead} filters={<Button icon="filter">All departments</Button>} />
      <Figures value={1} label="Accounts" href="" figures={[{ label: "Documents", value: lead, href: "#side-documents" }]} />
      <Tiles variant="card" items={[{ title: "Inventory", icon: "table", stats: [{ label: lead, href: "#tables" }] }]} />
      <Tiles variant="card" items={[{ title: "Inventory", icon: "table", stats: [{ label: lead }] }]} />
    </Pane>
  </Workspace>
);
