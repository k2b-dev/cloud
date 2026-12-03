import { installPageSwap } from "@k2b/ssr/nav";
import { hydrate } from "solid-js/web";
import { VirtualFixture } from "./v2-virtual.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("virtual fixture: root missing");
hydrate(() => <VirtualFixture {...window.__virtualConfig} />, root);
window.__virtualHydrated = true;
// the page swap of @k2b/ssr/nav, for the tests of a list left by Back while the swap takes the traversal
window.__virtualSwap = () => installPageSwap();
