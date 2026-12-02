import { hydrate, render } from "solid-js/web";
import { Fixture } from "./v2-reactions.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("reactions: #root is missing");
window.__k2ReactionLog = [];
if (root.hasChildNodes()) hydrate(() => <Fixture />, root);
else render(() => <Fixture />, root);
window.__k2Mounted = true;
