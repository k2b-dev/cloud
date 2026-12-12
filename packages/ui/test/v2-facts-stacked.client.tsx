import { hydrate } from "solid-js/web";
import { FactsStackedFixture } from "./v2-facts-stacked.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <FactsStackedFixture />, root);
