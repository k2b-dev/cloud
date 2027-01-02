import { hydrate } from "solid-js/web";
import { SumsFixture, type SumsOptions } from "./v2-table-group-sums.fixture";

declare global {
  interface Window {
    __sumsOptions: SumsOptions;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("group sums: #root is missing");
hydrate(() => <SumsFixture {...window.__sumsOptions} />, root);
