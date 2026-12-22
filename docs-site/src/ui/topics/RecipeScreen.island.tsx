import { onMount, Show } from "solid-js";
import { isRecipeName, RecipeLocaleProvider, type RecipeTable, recipeLocale, resolveRecipeState } from "./recipes";

/** How long a press waits for its button or menu item to appear, such as a menu that opens after a frame. */
const PRESS_TIMEOUT_MS = 3000;

const pressable =
  "button, a[href], [role='button'], [role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox'], [role='tab'], [role='option']";

/** The accessible name the way a person reads it: `aria-label`, then `aria-labelledby`, then the visible words. */
const accessibleName = (element: Element) => {
  const label = element.getAttribute("aria-label")?.trim();
  if (label) return label;
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy)
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
};

const find = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(pressable)].find((element) => !element.closest("[inert]") && accessibleName(element) === name);

const waitFor = async <T extends HTMLElement>(get: () => T | null | undefined) => {
  const deadline = performance.now() + PRESS_TIMEOUT_MS;
  for (;;) {
    const element = get();
    if (element) return element;
    if (performance.now() > deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

// These scenes start partway through editing the first order. Use the same buttons, input
// and save operation as a visitor so the draft, retry and permission changes remain live.
const edits = new Map([
  ["amount", "Brutto"],
  ["customer", "Kunde"],
  ["longText", "Kunde"],
  ["scrollText", "Kunde"],
  ["choice", "Zustand"],
  ["date", "Fällig"],
  ["conflict", "Brutto"],
  ["revoked", "Brutto"],
  ["retry", "Brutto"],
]);

async function openEdit(root: HTMLElement, state: string) {
  const label = edits.get(state);
  if (!label) return;
  const name = `${label} bearbeiten`;
  const cell = root.querySelector<HTMLButtonElement>(`button[aria-label^="${name},"]`);
  if (cell?.getClientRects().length) cell.click();
  else {
    const row = await waitFor(() => find("Zeile bearbeiten"));
    if (!row) return "Zeile bearbeiten";
    row.click();
    const field = await waitFor(() =>
      [...root.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((item) => accessibleName(item) === label),
    );
    if (!field) return label;
    field.click();
  }
  const layer = await waitFor(() => root.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`));
  if (!layer) return name;
  if (label !== "Brutto") return;
  const input = await waitFor(() => layer.querySelector("input"));
  if (!input) return name;
  input.value = "1450";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (state === "amount") return;
  const save = layer.querySelector<HTMLButtonElement>('button[aria-label="Speichern"]');
  if (!save) return "Speichern";
  save.click();
  if (!(await waitFor(() => layer.querySelector<HTMLElement>('[role="alert"]')))) return "Speicherhinweis";
}

/**
 * One recipe screen of the skill `k2b-ui`, full size, as Fibel's `Example` frames it. The server renders the screen
 * and the browser hydrates it, so it is live; a state with `press` then presses its buttons and menu items in order.
 * `data-recipe` on the root says `ready` when the screen stands as the state asks, or `missing: <name>` when a press
 * found nothing to press (the console says so too).
 */
export default function RecipeScreen(props: { name: string; state?: string; table?: RecipeTable }) {
  const resolved = () => (isRecipeName(props.name) ? resolveRecipeState(props.name, props.state) : undefined);
  // A toast can read the locale from a click handler. A conditional in the JSX getter would create a memo on each such read.
  const locale = () => (isRecipeName(props.name) ? recipeLocale(props.name) : "en");
  let root: HTMLElement | undefined;
  onMount(async () => {
    const missing = (name: string) => {
      root?.setAttribute("data-recipe", `missing: ${name}`);
      console.error(`Recipe ${props.name}, state ${props.state}: could not find "${name}".`);
    };
    const steps = resolved()?.press ?? [];
    for (const name of steps) {
      const element = await waitFor(() => find(name));
      if (!element) return missing(name);
      element.click();
    }
    if (root && props.name === "editable-table" && props.state) {
      const failed = await openEdit(root, props.state);
      if (failed) return missing(failed);
    }
    root?.setAttribute("data-recipe", "ready");
  });
  return (
    <main class="k2-ui ui-v2-recipe" ref={root} data-recipe="hydrating">
      <Show when={resolved()} fallback={<p>No such recipe state.</p>}>
        {(state) => <RecipeLocaleProvider locale={locale()}>{state().render(props.table)}</RecipeLocaleProvider>}
      </Show>
    </main>
  );
}
