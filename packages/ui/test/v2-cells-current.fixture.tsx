import { Cells, Pane, Workspace } from "../src/v2";

export const CellsCurrentFixture = () => (
  <Workspace>
    <Pane label="Invoices">
      <Cells>
        <Cells.Cell icon="inbox" label="Open" count="12,480" value="18,420.00 €" href="#open" current />
        <Cells.Cell icon="clock" label="Due this week" count={84} value="4,800.00 €" href="#due" />
        <Cells.Cell icon="check" label="Paid" value="9,840.00 €" current />
        <Cells.Cell icon="calendar" label="This month" value="33,060.00 €" />
      </Cells>
    </Pane>
  </Workspace>
);
