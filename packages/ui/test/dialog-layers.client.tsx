import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Workspace } from "../src/v2";

// A v2 dialog with fields that asks for something in a dialog of `dialogCore` above it (test of
// src/feedback/dialog-layers.browser.test.ts). Its buttons call `window.__k2Frame`, which the second script of the page
// defines (`dialog-layers-frame.client.tsx`): the two never share a module, as two islands of a page may not.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Frame?: (kind: FrameKind) => void;
  }
}

export type FrameKind = "plain" | "kept" | "guarded" | "modeless";

const kinds: [string, FrameKind][] = [
  ["Choose a file", "plain"],
  ["Must answer", "kept"],
  ["Unsaved changes", "guarded"],
  ["Side window", "modeless"],
];
const root = document.getElementById("root");
if (!root) throw new Error("dialog layers: #root is missing");
const [open, setOpen] = createSignal(false);
render(
  () => (
    <Workspace>
      <Pane label="Receipts">
        <Button onClick={() => setOpen(true)}>New receipt</Button>
        <Dialog title="New receipt" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Save</Button>}>
          <Field label="Subject">
            <Input value="" />
          </Field>
          {kinds.map(([name, kind]) => (
            <Button onClick={() => window.__k2Frame?.(kind)}>{name}</Button>
          ))}
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
