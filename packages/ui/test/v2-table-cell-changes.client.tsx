import { hydrate, render } from "solid-js/web";
import { CellChanges } from "./v2-table-cell-changes.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("cell changes: #root is missing");
const { config } = window.__cells;
if (root.firstChild) hydrate(() => <CellChanges {...config} />, root);
else render(() => <CellChanges {...config} />, root);
