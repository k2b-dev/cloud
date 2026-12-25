import { FileDropzone, prompts } from "@k2b/ui";
import { Button, Dialog, Field, Input, Popover } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { chooseFiles } from "./files";

/**
 * One "Attach" button that calls the real `chooseFiles` for a browser test, which answers the catalog, the
 * provider's Queries, and its read streams. `?single` chooses one file, `?accept=`, `?max=` (`maxBytes`),
 * `?maxFiles=`, and `?maxTotal=` (`maxTotalBytes`) pass through,
 * `?customer=` passes one `customers.customer` ref as context and `?noMatching=` its empty title.
 * Each call gets a fresh signal that `window.abortChoosing()` aborts. Each result lands in `window.chosen` as plain
 * facts. `?dropzone` opens, like Notebooks, a dialog whose `FileDropzone` chooses with
 * `chooseFiles`; what it hands over lands in `window.chosen` the same way. `?form` opens a UI v2 dialog with two fields
 * and a "Choose a file" button that calls `chooseFiles`, as a form does whose file is required. `?popover` shows a UI v2
 * popover "New receipt" with the same fields and button.
 */
const params = new URLSearchParams(location.search);
type Chosen = { name: string; type: string; size: number; text: string }[];
const results: Chosen[] = [];
let choosing = new AbortController();
Object.assign(window, { chosen: results, abortChoosing: () => choosing.abort() });

const facts = (files: readonly File[]) =>
  Promise.all(files.map(async (file) => ({ name: file.name, type: file.type, size: file.size, text: await file.text() })));

const button = document.createElement("button");
button.type = "button";
button.id = "attach";
button.textContent = "Attach";
document.body.append(button);
const [form, setForm] = createSignal(false);
const ReceiptFields = () => (
  <>
    <Field label="Subject">
      <Input value="" />
    </Field>
    <Field label="Supplier">
      <Input value="" />
    </Field>
    <Button onClick={() => void chooseFiles({}).then(async (files) => void results.push(await facts(files)))}>Choose a file</Button>
  </>
);
if (params.has("form") || params.has("popover")) {
  const host = document.createElement("div");
  document.body.append(host);
  render(
    () =>
      params.has("popover") ? (
        <Popover title="New receipt" content={<ReceiptFields />}>
          Add a receipt
        </Popover>
      ) : (
        <Dialog title="New receipt" open={form()} onOpenChange={setForm} foot={<Button variant="primary">Save</Button>}>
          <ReceiptFields />
        </Dialog>
      ),
    host,
  );
}
button.addEventListener("click", () => {
  if (params.has("form")) {
    setForm(true);
    return;
  }
  if (params.has("dropzone")) {
    void prompts.dialog<void>(
      () => (
        <div class="k2b-dialog__body">
          <FileDropzone
            title="Attach to the note"
            choose={() => chooseFiles({ multiple: true })}
            onDrop={async (files) => void results.push(await facts(files))}
          />
        </div>
      ),
      { title: "Attach" },
    );
    return;
  }
  choosing = new AbortController();
  void chooseFiles({
    multiple: !params.has("single"),
    accept: params.get("accept") ?? undefined,
    maxBytes: params.has("max") ? Number(params.get("max")) : undefined,
    maxFiles: params.has("maxFiles") ? Number(params.get("maxFiles")) : undefined,
    maxTotalBytes: params.has("maxTotal") ? Number(params.get("maxTotal")) : undefined,
    context: params.has("customer") ? { refs: [{ type: "customers.customer", id: params.get("customer")! }] } : undefined,
    noMatchingFiles: params.get("noMatching") ?? undefined,
    signal: choosing.signal,
  }).then(async (files) => void results.push(await facts(files)));
});
