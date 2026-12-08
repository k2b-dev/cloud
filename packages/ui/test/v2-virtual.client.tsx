import { installPageSwap } from "@k2b/ssr/nav";
import { hydrate } from "solid-js/web";
import { VirtualFixture } from "./v2-virtual.fixture";

const root = document.getElementById("root");
if (!root) throw new Error("virtual fixture: root missing");
// the page swap of @k2b/ssr/nav goes first, as on a Cloud page: before any island adds its own listeners
if (window.__virtualConfig.pageSwap) installPageSwap();
hydrate(() => <VirtualFixture {...window.__virtualConfig} />, root);
window.__virtualHydrated = true;
