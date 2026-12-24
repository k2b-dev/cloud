import { Failed, Illustration, Loading } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Failed, {
  lead: "Stands where the content should be when it could not load, with a way to try again.",
  start: {
    text: "The invoices could not be loaded. Your filter is still set.",
    title: "",
    retryLabel: "",
    drawing: false,
    retrying: false,
  },
  options: ["text", "retryLabel", { name: "drawing", label: "Illustration" }, "title", { name: "retrying", label: "Trying again" }],
  variants: {
    "In a list": {},
    "Whole page": { drawing: true, title: "The invoices could not be loaded", text: "Nothing is lost." },
    "Own words": {
      drawing: true,
      title: "No connection to the archive",
      text: "Wait a moment and {action}.",
      retryLabel: "load the archive again",
    },
    "Trying again": { retrying: true },
  },
  place: "pane",
  height: 340,
  example: (p) => {
    const [loading, setLoading] = createSignal(p.retrying);
    // Here every new attempt fails after a second.
    const load = () => {
      setLoading(true);
      setTimeout(() => setLoading(false), 1000);
    };
    return (
      <Show when={!loading()} fallback={<Loading rows={4} lines={2} />}>
        <Failed
          illustration={p.drawing ? <Illustration name="error" /> : undefined}
          title={p.title}
          text={p.text}
          retryLabel={p.retryLabel || undefined}
          onRetry={load}
        />
      </Show>
    );
  },
});
