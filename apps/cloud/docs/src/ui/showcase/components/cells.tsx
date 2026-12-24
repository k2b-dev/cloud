import { Cells, Chip } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Cells, {
  lead: "Puts the two to four most important statements about a record side by side.",
  start: { cells: 3, links: true, color: true, count: false, current: false, trend: false, loading: false },
  options: [
    { name: "cells", min: 2, max: 4 },
    { name: "links", label: "Open a page" },
    { name: "color", label: "Area colours" },
    { name: "count", label: "Counts" },
    { name: "current", label: "Current view" },
    { name: "trend", label: "Short history" },
    "loading",
  ],
  variants: {
    Links: {},
    "Plain values": { links: false, color: false },
    "Two cells": { cells: 2 },
    "Four cells": { cells: 4, count: true },
    "Current view": { current: true, count: true },
    "Short history": { trend: true },
    Loading: { loading: true },
  },
  place: "pane",
  height: 200,
  example: (p) => (
    <Cells>
      <Cells.Cell
        icon="currency-euro"
        color={p.color ? "#8e1b6f" : undefined}
        label="Due today"
        value={<Chip amount="in">€1,240.00</Chip>}
        meta="1 invoice open"
        count={p.count ? 12 : undefined}
        current={p.current}
        href={p.links ? "/customers/falk/invoices" : undefined}
        loading={p.loading}
      />
      <Cells.Cell
        icon="shopping-cart"
        color={p.color ? "#c2410c" : undefined}
        label="Orders"
        value="41 this week"
        meta="12 more than last week"
        count={p.count ? 318 : undefined}
        trend={p.trend ? { values: [3, 4, 6, 5, 7, 9, 7], label: "Orders per day: from 3 on Monday to 7 on Sunday" } : undefined}
        href={p.links ? "/customers/falk/orders" : undefined}
        loading={p.loading}
      />
      {p.cells > 2 && (
        <Cells.Cell
          icon="file-text"
          color={p.color ? "#1d4ed8" : undefined}
          label="Contract"
          value={<Chip status="ok">Active</Chip>}
          meta="until 31 Dec 2027"
          href={p.links ? "/contracts/falk" : undefined}
          loading={p.loading}
        />
      )}
      {p.cells > 3 && (
        <Cells.Cell
          icon="tool"
          color={p.color ? "#0f766e" : undefined}
          label="Service"
          value="2 requests"
          meta="Next visit on 15 Dec"
          count={p.count ? 4 : undefined}
          href={p.links ? "/customers/falk/service" : undefined}
          loading={p.loading}
        />
      )}
    </Cells>
  ),
});
