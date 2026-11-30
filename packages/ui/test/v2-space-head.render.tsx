import { render } from "solid-js/web";
import { Fixture } from "./v2-space-head.fixture";

declare global {
  interface Window {
    __k2Rendered?: boolean;
    /** What the heads show, read the way the test reads it; set by the test before this script. */
    __k2Heads?: () => string;
    /** The heads in the first frame after the render, before the browser paints it. */
    __k2First?: string;
  }
}

// Renders over the server markup in the island, as `@k2b/ssr` mounts an island: the markup goes and the island is made
// anew. The first frame after that is what the browser paints first.
const island = document.querySelector("solid-island");
if (!island) throw new Error("space-head: the island is missing");
island.innerHTML = "";
render(() => <Fixture />, island);
requestAnimationFrame(() => {
  window.__k2First = window.__k2Heads?.();
});
window.__k2Rendered = true;
