import { hydrate } from "solid-js/web";
import { attachWorkspaces } from "../src/v2";
import { Fixture } from "./v2-record-head-place.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("record-head-place: #root is missing");
hydrate(() => <Fixture {...window.__placeProps} />, root);
attachWorkspaces();
window.__placeLive = true;
