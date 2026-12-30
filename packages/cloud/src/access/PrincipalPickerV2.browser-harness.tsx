import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { type PickedPrincipal, PrincipalPickerV2 } from "./PrincipalPickerV2";

/**
 * A picker with six invented people chosen, and no other part of `@k2b/ui`: a page loads only the parts it uses, so what
 * works here comes with the picker itself. Whom it holds is on `window.picked`.
 */
const page = window as unknown as { picked: string[] };
const [picked, setPicked] = createSignal<PickedPrincipal[]>(
  ["Ada", "Ben", "Clara", "Dario", "Edda", "Finn"].map((name, index) => ({
    principal: { type: "user", userId: `10000000-0000-4000-8000-0000000000${41 + index}` },
    display: { displayName: `${name} Falk` },
  })),
);
const names = () => picked().map((entry) => entry.display.displayName);
page.picked = names();
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(
  () => (
    <LocaleProvider locale="en">
      <PrincipalPickerV2
        label="People"
        value={picked()}
        onChange={(next) => {
          setPicked(next);
          page.picked = names();
        }}
      />
    </LocaleProvider>
  ),
  host,
);
