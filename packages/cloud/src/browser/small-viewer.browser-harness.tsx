import type { LightboxItem } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createSmallViewer } from "./small-viewer";

/**
 * A pane whose head has Expand and whose body has the small viewer. `window.give` shows a state of a draft;
 * `window.answer` lets a held state load, `window.refuse` makes it fail. `stateOf: null` leaves the identity out.
 */
type Options = { pages?: number; stateOf?: string | null; hold?: boolean };
/** The loads the test holds back: the small and the large view each load a state. A released state loads at once from then on. */
const released = new Set<number>();
const held = new Map<number, { answer: () => void; refuse: () => void }[]>();
const item = (state: number, { pages = 6, stateOf = "draft:1", hold = false }: Options = {}): LightboxItem => ({
  name: "Draft.pdf",
  ...(stateOf === null ? {} : { stateOf }),
  downloadUrl: `/download?state=${state}`,
  src: (signal) => {
    const address = `/state.pdf?state=${state}&pages=${pages}`;
    if (!hold || released.has(state)) return Promise.resolve(address);
    return new Promise((resolve, reject) => {
      held.set(state, [...(held.get(state) ?? []), { answer: () => resolve(address), refuse: () => reject(new Error("offline")) }]);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  },
});
const [shown, setShown] = createSignal<LightboxItem>();
Object.assign(window, {
  give: (state: number, options?: Options) => setShown(item(state, options)),
  answer: (state: number) => {
    released.add(state);
    held.get(state)?.forEach((load) => load.answer());
  },
  refuse: (state: number) => held.get(state)?.forEach((load) => load.refuse()),
});
const Pane = () => {
  const viewer = createSmallViewer(shown);
  return (
    <section style={{ display: "flex", "flex-direction": "column", width: "min(640px, 100%)", height: "640px" }}>
      <header style={{ height: "40px" }}>
        <viewer.Expand />
      </header>
      <div style={{ flex: "1", "min-height": "0" }}>
        <viewer.Preview />
      </div>
    </section>
  );
};
render(() => <Pane />, document.body);
