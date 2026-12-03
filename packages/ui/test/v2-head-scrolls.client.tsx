import { render } from "solid-js/web";
import DeliveryRecord from "../skills/k2b-ui/recipes/record-scroll";
import { attachWorkspaces } from "../src/v2";

declare global {
  interface Window {
    __k2Live?: boolean;
    /** `render`: an island that Solid makes in the browser; `attach`: a server page that only attaches its workspace. */
    __headLive: "render" | "attach";
  }
}

// The recipe of src/v2/head-scrolls.browser.test.ts made live: made anew by Solid in the browser, or the server's page attached.
const root = document.getElementById("root");
if (!root) throw new Error("head-scrolls: #root is missing");
if (window.__headLive === "render") {
  root.replaceChildren();
  render(() => <DeliveryRecord />, root);
} else attachWorkspaces();
window.__k2Live = true;
