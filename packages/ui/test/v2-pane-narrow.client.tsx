import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { Fixture, type NarrowSnapshot } from "./v2-pane-narrow.fixture";

declare global {
  interface Window {
    __narrowSnapshot: NarrowSnapshot;
    __narrowReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("pane-narrow: #root is missing");
if (location.search.includes("attach")) attachWorkspaces();
else hydrate(() => <Fixture {...window.__narrowSnapshot} />, root);
window.__narrowReady = true;
