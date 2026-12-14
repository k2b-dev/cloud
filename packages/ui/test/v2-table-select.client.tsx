import { hydrate } from "solid-js/web";
import { TableSelectFixture } from "./v2-table-select.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(
  () => (
    <TableSelectFixture
      virtual={root.hasAttribute("data-virtual")}
      loading={root.hasAttribute("data-loading")}
      titles={root.hasAttribute("data-titles")}
      paired={root.hasAttribute("data-paired")}
      group={root.hasAttribute("data-grouped")}
    />
  ),
  root,
);
