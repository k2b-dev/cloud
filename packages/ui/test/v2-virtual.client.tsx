import { hydrate } from "solid-js/web";
import { VirtualFixture } from "./v2-virtual.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("virtual fixture: root missing");
hydrate(() => <VirtualFixture {...window.__virtualConfig} />, root);
window.__virtualHydrated = true;
