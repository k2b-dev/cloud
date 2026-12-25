import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { dialogCore } from "../src/feedback/dialog-core";
import { prompts } from "../src/feedback/prompts";
import { Button, Dialog, Field, Input, Menu, Pane, Popover, Workspace } from "../src/v2";

// A panel with a field that opens each kind of dialog (test of src/feedback/dialog-from-popover.browser.test.ts).

declare global {
  interface Window {
    __k2Answers?: unknown[];
    /** Takes the button of the panel, and the panel with it, out of the page. */
    __k2RemovePanel?: () => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("dialog from a popover: #root is missing");
const answers: unknown[] = [];
window.__k2Answers = answers;

const ask = () =>
  prompts
    .confirm("The old amount is lost.", { title: "Replace the amount?", confirmText: "Replace" })
    .then((answer) => answers.push(answer));

const openStep = (level: number): Promise<void> =>
  dialogCore
    .open<string>(
      (close) => (
        <div class="k2b-dialog__body">
          <h2>{`Step ${level}`}</h2>
          <button type="button" onClick={() => void openStep(level + 1)}>
            Next step
          </button>
          <button type="button" onClick={() => close("done")}>
            Finish
          </button>
        </div>
      ),
      { ariaLabel: `Step ${level}` },
    )
    .then((answer) => void answers.push(answer));

const [open, setOpen] = createSignal(false);
const [details, setDetails] = createSignal(false);
const [more, setMore] = createSignal(false);
const [there, setThere] = createSignal(true);
window.__k2RemovePanel = () => setThere(false);

render(
  () => (
    <Workspace>
      <Pane label="Receipts">
        <Popover content={<p>Text beside</p>}>Beside</Popover>
        <Show when={there()}>
          <Popover
            title="Receipt"
            open={open()}
            onOpenChange={setOpen}
            content={
              <>
                <Field label="Subject">
                  <Input value="" />
                </Field>
                <Button onClick={() => void ask()}>Replace</Button>
                <Button onClick={() => void openStep(1)}>Steps</Button>
                <Button onClick={() => setDetails(true)}>Details</Button>
                <Button
                  onClick={() => void Dialog.confirm({ title: "Leave it?", confirm: "Leave" }).then((answer) => answers.push(answer))}
                >
                  Leave
                </Button>
                <Menu label="More" items={[{ label: "Replace from menu", onClick: () => void ask() }]} />
              </>
            }
            foot={<Button onClick={() => setOpen(false)}>Done</Button>}
          >
            New receipt
          </Popover>
        </Show>
        <Input label="Filter" value="" />
        <Dialog
          title="Receipt details"
          open={details()}
          onOpenChange={setDetails}
          foot={<Button onClick={() => setDetails(false)}>Save</Button>}
        >
          <Field label="Number">
            <Input value="" />
          </Field>
          <Button onClick={() => setMore(true)}>More details</Button>
          <Button onClick={() => void ask()}>Ask here</Button>
        </Dialog>
        <Dialog
          title="Further details"
          open={more()}
          onOpenChange={setMore}
          foot={<Button onClick={() => setMore(false)}>Close it</Button>}
        >
          <Field label="Reference">
            <Input value="" />
          </Field>
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
