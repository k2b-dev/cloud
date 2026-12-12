import { render } from "solid-js/web";
import type {} from "./v2-button-reason.client";
import { Fixture, setChanging } from "./v2-button-reason.fixture";

// The same buttons rendered in the browser from chunks, as in production: the tip of a reason loads as its own chunk.
const root = document.getElementById("root");
if (!root) throw new Error("button-reason: #root is missing");
render(() => <Fixture />, root);
window.__k2SetReason = setChanging;
window.__k2Rendered = true;
