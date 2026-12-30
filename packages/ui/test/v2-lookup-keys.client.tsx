import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Lookup } from "../src/v2";

// Tries one key after another on lists of a `Lookup`, each time on a new one. A list is written as its rows from the top,
// with the row that has the focus in brackets: `o` is free, `x` is chosen, `-` cannot be chosen, and `!` takes the focus
// but its page never adds it to the chosen ones, such as a last row that does something else. So `o[x]-` holds three rows.
// The rows are named a, b, c and so on.

export type Mode = "several" | "one" | "touch";
export type Start = {
  list: string;
  /**
   * The person pressed the row that has the focus last: they chose it, or took it out. Without it the page chose, and
   * the row only got the focus.
   */
  pressed: boolean;
};
declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** What each of these turns does to each of these lists: where the focus is then (`^` is the search), and who came (`+`) or went (`-`). */
    __turns: (mode: Mode, starts: readonly Start[], turns: readonly string[]) => Promise<string[][]>;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("lookup-keys: #root is missing");
let clock = 10_000;
performance.now = () => clock;

/** Lets everything run that waits for the end of this task. */
const tick = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      done();
    };
    port2.postMessage(undefined);
  });

const key = (name: string, repeat: boolean) => {
  const parts = name.split("+");
  const event = new KeyboardEvent("keydown", {
    key: parts.at(-1) === "Space" ? " " : parts.at(-1),
    repeat,
    shiftKey: parts.includes("Shift"),
    ctrlKey: parts.includes("Control"),
    metaKey: parts.includes("Meta"),
    altKey: parts.includes("Alt"),
    bubbles: true,
    cancelable: true,
  });
  document.activeElement?.dispatchEvent(event);
};

const turn = async (mode: Mode, { list, pressed }: Start, keys: string) => {
  const kinds = [...list.replace(/[[\]]/g, "")];
  const at = list.indexOf("[");
  const names = kinds.map((_, index) => String.fromCharCode(97 + index));
  const named = (kind: string) => names.filter((_, index) => kinds[index] === kind);
  // a row that was just taken out and that nobody can choose again was chosen until then
  const [value, setValue] = createSignal<string[]>([]);
  root.className = mode === "touch" ? "k2-ws" : "";
  root.toggleAttribute("data-k2-touch", mode === "touch");
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <Lookup
          label="People"
          single={mode === "one"}
          limit={50}
          load={async () => ({
            items: names.map((name, index) => ({ value: name, label: name, ...(kinds[index] === "-" ? { unavailable: "Away" } : {}) })),
          })}
          value={value()}
          onChange={(next) => {
            const people = next.filter((name) => kinds[names.indexOf(name)] !== "!");
            // the page leaves a single choice as it is when somebody presses the row that is no choice
            setValue(people.length || !next.length || mode !== "one" ? people : [...value()]);
          }}
        />
      </LocaleProvider>
    ),
    root,
  );
  // the name is one letter, and the reason why nobody can choose somebody follows it
  const row = (name: string) =>
    [...root.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.querySelector(".k2-opt-label")?.textContent?.charAt(0) === name,
    );
  while (!root.querySelector('[role="option"]')) await tick();
  const press = async (name: string) => {
    clock += 1000;
    const target = row(name)!;
    const { x, y, width, height } = target.getBoundingClientRect();
    const where = { bubbles: true, cancelable: true, clientX: x + width / 2, clientY: y + height / 2, detail: 1 };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...where, pointerType: "mouse", buttons: 1 }));
    target.dispatchEvent(new MouseEvent("mousedown", { ...where, buttons: 1 }));
    target.focus({ preventScroll: true });
    target.dispatchEvent(new PointerEvent("pointerup", { ...where, pointerType: "mouse" }));
    target.dispatchEvent(new MouseEvent("mouseup", where));
    target.dispatchEvent(new MouseEvent("click", where));
    await tick();
    clock += 1000;
  };
  const focused = names[at]!;
  if (pressed) {
    const out = kinds[at] === "-" || kinds[at] === "o";
    batch(() => setValue([...named("x").filter((name) => name !== focused), ...(out ? [focused] : [])]));
    await tick();
    await press(focused);
  } else {
    setValue(named("x"));
    await tick();
    row(focused)!.focus({ preventScroll: true });
  }
  await tick();
  const before = value();
  for (const step of keys.split(" ")) {
    if (step === "search") root.querySelector("input")!.focus();
    else if (step.startsWith("press:")) await press(step.at(-1)!);
    else {
      key(step.replace("*", ""), false);
      // `*` is a key that is held down
      if (step.endsWith("*"))
        for (let again = 0; again < 6; again += 1) {
          await tick();
          key(step.replace("*", ""), true);
        }
    }
    await tick();
  }
  const after = value();
  const active = document.activeElement;
  const place = active === root.querySelector("input") ? "^" : (names.find((name) => row(name) === active) ?? "?");
  const came = after.filter((name) => !before.includes(name)).sort();
  const went = before.filter((name) => !after.includes(name)).sort();
  dispose();
  root.replaceChildren();
  return `${place}${came.length ? `+${came.join("")}` : ""}${went.length ? `-${went.join("")}` : ""}`;
};

window.__turns = async (mode, starts, turns) => {
  const table: string[][] = [];
  for (const start of starts) {
    const cells: string[] = [];
    for (const keys of turns) cells.push(await turn(mode, start, keys));
    table.push(cells);
  }
  return table;
};
window.__k2Mounted = true;
