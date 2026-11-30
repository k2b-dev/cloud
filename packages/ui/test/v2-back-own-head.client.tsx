import { render } from "solid-js/web";
import { Pane, Text, Workspace } from "../src/v2";

// A Spaces item open on the phone (spaces-v2-mockup v7, item frame): the pane has no head of its own, its content brings
// the item's identity head (here a ported one), so the way back is "‹ Planning" alone and the name stands once, in that
// head. Beside it an editor pane without its own head, which still names itself after the way back.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const kind = new URLSearchParams(location.search).get("kind") ?? (window as unknown as { __k2Kind?: string }).__k2Kind ?? "own";
const root = document.getElementById("root");
if (!root) throw new Error("back-own-head: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Count stock on shelf B" detail back={{ label: "Planning", href: "#planning" }} ownHead={kind === "own"}>
        <Text>Count stock on shelf B</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
