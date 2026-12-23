import { hydrate } from "solid-js/web";
import { SelectDetailsFixture } from "./v2-select-details.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <SelectDetailsFixture />, root);
