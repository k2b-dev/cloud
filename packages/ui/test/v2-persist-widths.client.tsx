import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { Fixture, type WidthsSnapshot } from "./v2-persist-widths.fixture";

declare global {
  interface Window {
    __widthsSnapshot: WidthsSnapshot;
    __widthsReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("widths: #root is missing");
if (location.search === "?attach") attachWorkspaces();
else hydrate(() => <Fixture {...window.__widthsSnapshot} />, root);
window.__widthsReady = true;
