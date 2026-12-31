import { hydrate, render } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { PairsFixture, type PairsSnapshot } from "./v2-table-pairs.fixture";

declare global {
  interface Window {
    __pairsSnapshot: PairsSnapshot;
    __pairsReady?: boolean;
    /** Changes the rows as an answer of the server does. */
    __pairs: { rows: (count: number) => void };
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("table pairs: #root is missing");
if (location.search.includes("attach")) attachWorkspaces();
else if (location.search.includes("fresh")) {
  root.replaceChildren();
  render(() => <PairsFixture {...window.__pairsSnapshot} />, root);
} else hydrate(() => <PairsFixture {...window.__pairsSnapshot} />, root);
window.__pairsReady = true;
