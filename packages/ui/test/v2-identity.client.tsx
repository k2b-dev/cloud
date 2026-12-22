import { render } from "solid-js/web";
import { Mark } from "../src/v2/marks";
import { IdentityScreen } from "./v2-identity.fixture";

// The identity screen in the browser: its thumbnails load or fail for real, and the hooks count the deeds of the card
// that makes a new thing.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** What was pressed: the card that makes a new thing, its quick choices, and things opened in place ("open #…"). */
    __k2Pressed?: string[];
  }
}

const pressed: string[] = [];
window.__k2Pressed = pressed;
const root = document.getElementById("root");
if (!root) throw new Error("identity: #root is missing");
render(
  () =>
    root.hasAttribute("data-distant") ? (
      <div style="padding-top:20000px">
        <Mark icon="photo" image="https://mark.test/below.svg" />
      </div>
    ) : (
      <IdentityScreen
        onCreate={() => pressed.push("Neue Base")}
        onChoice={(name) => pressed.push(name)}
        onOpen={(hash) => pressed.push(`open ${hash}`)}
      />
    ),
  root,
);
window.__k2Mounted = true;
