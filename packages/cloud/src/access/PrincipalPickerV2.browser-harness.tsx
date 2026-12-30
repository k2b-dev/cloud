import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { type PickedPrincipal, PrincipalPickerV2 } from "./PrincipalPickerV2";

/**
 * A picker with six invented people chosen, and no other part of `@k2b/ui`: a page loads only the parts it uses, so what
 * works here comes with the picker itself. Whom it holds is on `window.picked`, and `window.takeOut` takes somebody out
 * as an application does. No search finds anybody, so the picker knows the six from its value alone. With `?single` it
 * takes one person and holds the first.
 */
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async () => Response.json({ items: [], pagination: { page: 1, per_page: 20, total: 0, total_pages: 0, has_next: false } }),
  { preconnect: originalFetch.preconnect },
);
const single = new URLSearchParams(location.search).has("single");
const page = window as unknown as { picked: string[]; takeOut: (name: string) => void };
const [picked, setPicked] = createSignal<PickedPrincipal[]>(
  ["Ada", "Ben", "Clara", "Dario", "Edda", "Finn"].slice(0, single ? 1 : 6).map((name, index) => ({
    principal: { type: "user", userId: `10000000-0000-4000-8000-0000000000${41 + index}` },
    display: { displayName: `${name} Falk` },
  })),
);
const names = () => picked().map((entry) => entry.display.displayName);
const change = (next: PickedPrincipal[]) => {
  setPicked(next);
  page.picked = names();
};
page.picked = names();
page.takeOut = (name) => change(picked().filter((entry) => entry.display.displayName !== name));
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale="en">
      <PrincipalPickerV2 label="People" value={picked()} single={single} onChange={change} />
    </LocaleProvider>
  ),
  host,
);
