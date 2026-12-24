import { List, ProgressTray, type ProgressTrayRow, Row } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { showcase } from "../showcase";

const files = ["Delivery note 0042.pdf", "Quote Northwind.docx", "Stocktake November.xlsx", "Floor plan hall 3.pdf"];
const photo = { icon: "photo", color: "#be185d" };
const uploaded: ProgressTrayRow = { key: "4472", label: "IMG_4472.jpg", mark: photo, state: "done" };
const last: ProgressTrayRow = { key: "4473", label: "IMG_4473.jpg", mark: photo, state: "done" };
const running: ProgressTrayRow = { key: "4473", label: "IMG_4473.jpg", mark: photo, state: "running", detail: "3.8 of 5.1 MB" };
const waiting: ProgressTrayRow = { key: "4474", label: "IMG_4474.jpg", mark: photo, state: "waiting", detail: "waiting" };

export default showcase(ProgressTray, {
  lead: "Shows work that runs on while people do something else, such as an upload.",
  start: { state: "running", folded: false, foot: true },
  options: [
    { name: "state", values: { running: "Running", failed: "One failed", done: "Finished" } },
    { name: "folded", label: "Folded" },
    { name: "foot", label: "Foot" },
  ],
  variants: {
    Running: {},
    "One failed": { state: "failed" },
    Finished: { state: "done", foot: false },
    Folded: { folded: true },
  },
  place: "pane",
  height: 400,
  example: (p) => {
    const [open, setOpen] = createSignal(!p.folded);
    const [shown, setShown] = createSignal(true);
    const [retried, setRetried] = createSignal(false);
    const first = (): ProgressTrayRow =>
      retried()
        ? { key: "4471", label: "IMG_4471.jpg", mark: photo, state: "running", detail: "0.2 of 4.8 MB" }
        : {
            key: "4471",
            label: "IMG_4471.jpg",
            mark: photo,
            state: "failed",
            error: "The file server did not answer",
            onRetry: () => setRetried(true),
          };
    return (
      <>
        <List label="Files">
          <For each={files}>{(file) => <Row icon="file" lines={[file]} href="#file" />}</For>
        </List>
        <Show when={shown()}>
          <ProgressTray
            title="Uploading to “Site photos”"
            icon="upload"
            summary={p.state === "done" ? "23 files uploaded" : "14 of 23 files · about 2 min"}
            announce={p.state === "done" ? "23 files uploaded" : "14 of 23 files uploaded"}
            progress={p.state === "done" ? 1 : 0.61}
            rows={
              p.state === "failed"
                ? [first(), uploaded, running, waiting]
                : p.state === "done"
                  ? [uploaded, last]
                  : [uploaded, running, waiting]
            }
            foot={p.foot ? (p.state === "failed" ? "6 more waiting" : "7 more waiting") : undefined}
            action={p.foot ? { label: "Cancel all", onClick: () => {} } : undefined}
            onClose={p.state === "done" ? () => setShown(false) : undefined}
            open={open()}
            onOpenChange={setOpen}
          />
        </Show>
      </>
    );
  },
});
