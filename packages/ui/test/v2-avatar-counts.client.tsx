import { render } from "solid-js/web";
import { Avatar } from "../src/v2";

// Stacks whose "+n" has one to three digits, and stacks whose people all show, in places from wide to narrow: the
// count stands whole inside its stack wherever the stack stands, and a stack is as wide on the server as after mount.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const crew = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `Person ${index + 1} Thal` }));
export const stacks = [
  { case: "+1", people: crew(4), max: 3 },
  { case: "+9", people: crew(12), max: 3 },
  { case: "+36", people: crew(39), max: 3 },
  { case: "+999", people: crew(1002), max: 3 },
  { case: "+999 in five", people: crew(1004), max: 5 },
  { case: "all of four", people: crew(4), max: 5 },
  { case: "all of two", people: crew(2), max: 3 },
  { case: "+237 of a total", people: crew(3), max: 3, total: 240 },
];
// the narrowest holds one face and a count of four digits ("+1001" beside one face of 1002)
export const places = [240, 90, 72];

const root = document.getElementById("root");
if (!root) throw new Error("avatar counts: #root is missing");
render(
  () => (
    <div class="k2-ui" style={{ display: "grid", gap: "8px", padding: "8px" }}>
      {stacks.map((stack) => (
        <div style={{ display: "flex", gap: "8px" }}>
          {places.map((width) => (
            <span
              data-room={`${stack.case} @ ${width}`}
              data-people={String(stack.total ?? stack.people.length)}
              style={{ width: `${width}px`, display: "flex", "min-width": "0" }}
            >
              <Avatar.Stack people={stack.people} max={stack.max} total={stack.total} label={stack.case} />
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
  root,
);
window.__k2Mounted = true;
