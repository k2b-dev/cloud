import { render } from "solid-js/web";
import { Button, Menu, Pane, Text, Workspace } from "../src/v2";

// A Spaces item open on the phone (spaces-v2-mockup v7, item frame): the pane has no head of its own, its content brings
// the item's identity head (here a ported one), so the way back is "‹ Planning" alone and the name stands once, in that
// head. Beside it an editor pane without its own head, which still names itself after the way back. `deeds`: a group
// open with its own head (freeipa-groups-v1 v8) whose deeds stand at the way back's end on the phone (`backActions`);
// `deeds-wide` keeps the way back on a wide screen too (`wideBack`).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const kind = new URLSearchParams(location.search).get("kind") ?? (window as unknown as { __k2Kind?: string }).__k2Kind ?? "own";
const deeds = kind === "deeds" || kind === "deeds-wide";
const root = document.getElementById("root");
if (!root) throw new Error("back-own-head: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        label="Count stock on shelf B"
        detail
        back={{ label: "Planning", href: "#planning" }}
        ownHead={kind !== "editor"}
        wideBack={kind === "deeds-wide"}
        backActions={
          deeds ? (
            <>
              <Button icon="pencil">Edit</Button>
              <Menu label="More for workshop" items={[{ label: "Delete", icon: "trash", danger: true, onClick: () => {} }]} />
              <Button variant="ghost" icon="x" label="Close" href="#planning" closes />
            </>
          ) : undefined
        }
      >
        <Text>Count stock on shelf B</Text>
        <Button>After the head</Button>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
