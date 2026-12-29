import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Popover } from "../src/v2/popover";

/** Buttons the page wrote itself; "Draw anew" replaces the first one, as an editor does with its own markup. */
const text = document.getElementById("text")!;
const [button, setButton] = createSignal<HTMLElement>();
text.addEventListener("click", (event) => setButton((event.target as Element).closest("button") ?? undefined), true);
const drawAnew = () => {
  const drawn = document.createElement("button");
  drawn.textContent = "4 links";
  text.firstElementChild!.replaceWith(drawn);
  setButton(drawn);
};
document.getElementById("anew")!.addEventListener("click", drawAnew);
// the same while the panel is open, without a press outside it
document.addEventListener("draw-anew", drawAnew);

render(
  () => (
    <Show when={button()}>{(trigger) => <Popover trigger={trigger()} label="Links" width={340} content={<a href="#plan">Plan</a>} />}</Show>
  ),
  document.getElementById("root")!,
);
