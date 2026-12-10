import { hydrate } from "solid-js/web";
import { ActionHintsFixture } from "./v2-action-hints.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <ActionHintsFixture />, root);
