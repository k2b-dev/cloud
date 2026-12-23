import { hydrate } from "solid-js/web";
import { type Scene, SelectSearchFixture } from "./v2-select-search.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <SelectSearchFixture scene={root.dataset.scene as Scene} />, root);
