import type { LightboxItem } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createSmallViewer } from "./small-viewer";

/**
 * A pane whose head has Expand and whose body has the small viewer. `window.give` shows a state of a draft;
 * `window.again` passes the item of a state again, `window.answer` lets a held state load, `window.refuse` makes it fail. `stateOf: null` leaves the identity out.
 */
type Options = {
  pages?: number;
  stateOf?: string | null;
  hold?: boolean;
  /** A `zip` has no preview, a `drawing` is `content` of the page, and the `txt` is empty: there is nothing to open. */
  kind?: "pdf" | "md" | "zip" | "drawing" | "txt";
};
/** The loads the test holds back: the small and the large view each load a state. A released state loads at once from then on. */
const released = new Set<number>();
const held = new Map<number, { answer: () => void; refuse: () => void }[]>();
const answered = (state: number, value: string, hold: boolean, signal: AbortSignal): Promise<string> => {
  if (!hold || released.has(state)) return Promise.resolve(value);
  return new Promise((resolve, reject) => {
    held.set(state, [...(held.get(state) ?? []), { answer: () => resolve(value), refuse: () => reject(new Error("offline")) }]);
    signal.addEventListener("abort", () => reject(signal.reason));
  });
};
/** Every state a view asked for, in order. */
const asked: number[] = [];
const item = (state: number, { pages = 6, stateOf = "draft:1", hold = false, kind = "pdf" }: Options = {}): LightboxItem => {
  const draft = { ...(stateOf === null ? {} : { stateOf }), name: `Draft.${kind}`, downloadUrl: `/download?state=${state}` };
  if (kind === "txt") return { ...draft, file: { path: draft.name, size: 0 } };
  if (kind === "drawing") return { ...draft, content: () => <p>Drawing {state}</p> };
  const ask = (value: string, signal: AbortSignal) => {
    asked.push(state);
    return answered(state, value, hold, signal);
  };
  if (kind === "md")
    return {
      ...draft,
      load: async (signal) => ({ encoding: "utf8", mediaType: "text/markdown", content: await ask(`Words of ${state}`, signal) }),
    };
  return { ...draft, src: (signal) => ask(`/state.pdf?state=${state}&pages=${pages}`, signal) };
};
const given = new Map<number, LightboxItem>();
const [shown, setShown] = createSignal<LightboxItem>();
Object.assign(window, {
  asked,
  give: (state: number, options?: Options) => setShown(given.set(state, item(state, options)).get(state)),
  again: (state: number) => setShown(given.get(state)),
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
/** `?form`: the application's form around the pane, which counts every submit that reaches it. */
const Form = () => (
  <form
    onSubmit={(event) => {
      event.preventDefault();
      Object.assign(window, { submitted: Number(Reflect.get(window, "submitted") ?? 0) + 1 });
    }}
  >
    <Pane />
    {/* the form's own button: with it, Enter in any of its fields submits */}
    <button type="submit">Review</button>
  </form>
);
render(() => (location.search === "?form" ? <Form /> : <Pane />), document.body);
