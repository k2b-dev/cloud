import { createSignal } from "solid-js";
import { Dropdown } from "../src/actions/Dropdown";
import { dialogCore } from "../src/feedback/dialog-core";
import { toast } from "../src/feedback/toast";
import { Button, Dialog, Field, Input, Menu } from "../src/v2";
import type { FrameKind } from "./dialog-layers.client";

// The dialogs of `dialogCore` that open above the v2 dialog of `dialog-layers.client.tsx`. Each holds what such a dialog
// holds in an app: a way to the device's files, a second level, a menu of v1 and of v2, and a v2 dialog of its own.

declare global {
  interface Window {
    __k2Asked?: number;
    /** Cancels the first level, whatever stands above it. */
    __k2Cancel?: () => void;
  }
}

window.__k2Asked = 0;

const openFrame = (kind: FrameKind, level = 1) => {
  const caller = new AbortController();
  if (level === 1) window.__k2Cancel = () => caller.abort();
  return dialogCore.open<void>(
    (close, context) => {
      if (kind === "guarded") {
        context.setDismissHandler(() => {
          window.__k2Asked = (window.__k2Asked ?? 0) + 1;
        });
      }
      if (kind === "modeless") {
        context.setModal(false);
        context.setPosition({ x: 40, y: 40 });
      }
      const [details, setDetails] = createSignal(false);
      let device: HTMLInputElement | undefined;
      return (
        <div class="k2b-dialog__body">
          <h2>{`Step ${level}`}</h2>
          <button type="button" onClick={() => device?.click()}>
            This device
          </button>
          <input ref={device} type="file" hidden />
          <button type="button" onClick={() => void openFrame(kind, level + 1)}>
            Next step
          </button>
          <button type="button" onClick={() => void toast("Saved for later")}>
            Report
          </button>
          <Menu label="New menu" items={[{ label: "Newest first", onClick: () => {} }]} />
          <Dropdown.Root items={[{ label: "Oldest first", action: () => {} }]}>
            <Dropdown.Trigger label="Old menu">Old menu</Dropdown.Trigger>
          </Dropdown.Root>
          <button type="button" onClick={() => setDetails(true)}>
            Details
          </button>
          <Dialog title="File details" open={details()} onOpenChange={setDetails} foot={<Button>Rename</Button>}>
            <Field label="Name">
              <Input value="" />
            </Field>
            <Button onClick={() => void openFrame("plain", level + 1)}>Replace</Button>
          </Dialog>
          <button type="button" onClick={() => close()}>
            Cancel
          </button>
        </div>
      );
    },
    { cancelBehavior: kind === "kept" ? "ignore" : undefined, ariaLabel: `Step ${level}`, signal: caller.signal },
  );
};

window.__k2Frame = (kind) => void openFrame(kind);
