import { hydrate } from "solid-js/web";
import { PressedFixture } from "./v2-pressed.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <PressedFixture />, root);
