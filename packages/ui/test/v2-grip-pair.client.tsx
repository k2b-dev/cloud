import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { Fixture, type PairSnapshot } from "./v2-grip-pair.fixture";

declare global {
  interface Window {
    __pairSnapshot: PairSnapshot;
    __pairReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("pair: #root is missing");
if (location.search === "?attach") attachWorkspaces();
else hydrate(() => <Fixture {...window.__pairSnapshot} />, root);
window.__pairReady = true;
