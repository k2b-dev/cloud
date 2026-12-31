import { segmentedGlide } from "@k2b/ui/v2";

/*
 * The browser half of the landing page. The server renders every choice; this only moves it:
 * a button `[data-home-switch=<group>][data-index=<n>]` presses itself, shows panel n of every
 * `[data-home-panels=<group>]` stack and sets `data-n` on every `[data-home-mirror=<group>]`.
 * Buttons marked `data-home-preview` also choose on mouse hover and on focus. `[data-home-finish]`
 * toggles the laptop handover, which four other places of the page reflect.
 */

const icon = (name: string) => {
  const element = document.createElement("i");
  element.setAttribute("aria-hidden", "true");
  element.className = `ti ti-${name}`;
  return element;
};

export function showPanel(stack: Element, index: number) {
  [...stack.children].forEach((panel, k) => {
    panel.setAttribute("aria-hidden", String(k !== index));
    (panel as HTMLElement).inert = k !== index;
  });
}

export function choose(root: ParentNode, group: string, index: number) {
  for (const button of root.querySelectorAll(`[data-home-switch="${group}"]`)) {
    button.setAttribute("aria-pressed", String(button.getAttribute("data-index") === String(index)));
  }
  for (const stack of root.querySelectorAll(`[data-home-panels="${group}"]`)) showPanel(stack, index);
  for (const mirror of root.querySelectorAll<HTMLElement>(`[data-home-mirror="${group}"]`)) mirror.dataset.n = String(index);
}

export function toggleHandover(root: ParentNode, button: Element) {
  const done = button.getAttribute("aria-pressed") !== "true";
  button.setAttribute("aria-pressed", String(done));
  button.replaceChildren(icon(done ? "circle-check" : "circle"), "Hand over the laptop");
  const count = root.querySelector("#taskCount");
  if (count) count.textContent = done ? "4 of 4 steps" : "3 of 4 steps";
  const status = root.querySelector(".product .status");
  if (status) status.textContent = done ? "Completed" : "In progress";
  root.querySelector(".progress")?.classList.toggle("complete", done);
  const task = root.querySelector("#appPreview .task i");
  if (task) task.className = done ? "ti ti-circle-check" : "ti ti-circle";
  const answer = root.querySelector("#chatAnswer");
  if (answer) showPanel(answer, done ? 1 : 0);
}

const switchOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-home-switch][data-index]") : null;

/** Wires the page below `root`; returns the function that removes every listener again. */
export function connectHome(root: HTMLElement) {
  // the switches are drawn here as segmented controls, so their field glides as in every other
  for (const track of root.querySelectorAll<HTMLElement>(".legend, .switch")) segmentedGlide(track);
  const select = (button: HTMLElement | null) => {
    const group = button?.dataset.homeSwitch;
    if (button && group) choose(root, group, Number(button.dataset.index));
  };
  const onClick = (event: MouseEvent) => {
    const finish = event.target instanceof Element ? event.target.closest("[data-home-finish]") : null;
    if (finish) return toggleHandover(root, finish);
    select(switchOf(event.target));
  };
  const onPointerOver = (event: PointerEvent) => {
    const button = switchOf(event.target);
    if (event.pointerType === "mouse" && button?.hasAttribute("data-home-preview")) select(button);
  };
  const onFocusIn = (event: FocusEvent) => {
    const button = switchOf(event.target);
    if (button?.hasAttribute("data-home-preview")) select(button);
  };
  root.addEventListener("click", onClick);
  root.addEventListener("pointerover", onPointerOver);
  root.addEventListener("focusin", onFocusIn);
  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("pointerover", onPointerOver);
    root.removeEventListener("focusin", onFocusIn);
  };
}
