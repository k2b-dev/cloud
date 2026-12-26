import { expect, test } from "bun:test";
import { resolve } from "node:path";

const src = resolve(import.meta.dir, "..");

/** Handlers that use Escape in Solid's delegated `onKeyDown`: how many a file has, and why each may hear it late. */
const late = new Map<string, [number, string]>([
  ["actions/CommandList.tsx", [1, "leaves Escape to the menu around it"]],
  ["actions/Dropdown.tsx", [1, "its menu is a layer"]],
  ["actions/SelectionToolbar.tsx", [1, "the toolbar is a layer while it holds the focus"]],
  ["inputs/AutocompleteEditor.tsx", [1, "its list of suggestions is a layer"]],
  ["inputs/AutocompleteSelect.tsx", [1, "its list is a layer"]],
  ["inputs/Combobox.tsx", [1, "its list is a layer"]],
  ["inputs/DatePicker.tsx", [3, "its calendar is a layer"]],
  ["inputs/MultiSelectInput.tsx", [2, "its list is a layer"]],
  ["inputs/PeriodPicker.tsx", [1, "its panel is a layer"]],
  ["inputs/RichSelect.tsx", [3, "its list is a layer"]],
  ["inputs/Select.tsx", [2, "its list is a layer"]],
  ["inputs/markdown/MarkdownEditor.tsx", [1, "its list of suggestions is a layer"]],
  ["inputs/markdown/SlashCommands.tsx", [2, "its list is a layer"]],
  ["layout/SidebarSwitcher.tsx", [1, "its panel is a layer"]],
  ["text-editor/TextEditor.tsx", [1, "its popup is a layer"]],
  ["v2/behavior/dnd.tsx", [1, "cards that move between the columns of a page, never in a dialog"]],
  ["v2/behavior/resize.tsx", [1, "leaves Escape to the drag"]],
  ["v2/components.tsx", [1, "holds the key for what is inside the entry with `holdEscape`"]],
  ["v2/content.tsx", [2, "holds the key for what is inside the row with `holdEscape`"]],
  ["v2/head-search.tsx", [1, "in the head of a page"]],
  ["v2/lightbox-frame.tsx", [1, "the Lightbox hears Escape later still, at the document"]],
  ["v2/progress-tray.tsx", [1, "in the corner of a page"]],
]);

/** The code from the brace at `start` to the one that closes it. */
const block = (code: string, start: number) => {
  let depth = 0;
  for (let index = start; index < code.length; index++) {
    if (code[index] === "{") depth++;
    else if (code[index] === "}" && --depth === 0) return code.slice(start, index + 1);
  }
  return code.slice(start);
};
/** The bodies of the functions of this file that `handler` names. */
const named = (code: string, handler: string) =>
  [...new Set(handler.match(/(?<![.\w])[a-z]\w*\b/gi))].map((name) => {
    const at = code.search(new RegExp(`\\bconst ${name}(?::[^=]+(?:=>[^=]+)?)? = (?:\\([^)]*\\)|\\w+)(?:: \\w+)? => \\{`));
    return at < 0 ? "" : block(code, code.indexOf("=> {", at) + 3);
  });

// Solid handles `onKeyDown` at the document, but a dialog, drawer or popover of v2 hears Escape on its own element, which
// is earlier: it closes with what a person typed, and the handler inside comes too late (#6742). `on:keydown` listens on
// the element itself. This finds a handler that uses Escape and still comes late.
test("a part that uses Escape hears it before a dialog around it does", async () => {
  const found: Record<string, number> = {};
  for await (const file of new Bun.Glob("**/*.tsx").scan(src)) {
    if (/\.(?:test|fixture)\.tsx$/.test(file)) continue;
    const code = (await Bun.file(resolve(src, file)).text()).replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
    for (const match of code.matchAll(/(?<![\w.:"]|const |: )onKeyDown(?:=\{|: |,\n)/g)) {
      const after = match.index + match[0].length;
      const line = code.slice(after, code.indexOf("\n", after));
      const handler = match[0].endsWith("{")
        ? block(code, after - 1)
        : match[0].endsWith(",\n")
          ? "onKeyDown"
          : line.endsWith("{")
            ? block(code, after + line.length - 1)
            : line;
      if ([handler, ...named(code, handler)].some((text) => /["']Escape["']|\bescapeLeft\(/.test(text)))
        found[file] = (found[file] ?? 0) + 1;
    }
  }
  expect(found, "hear Escape with `on:keydown` on the element itself, or say here why it may come after a dialog around it").toEqual(
    Object.fromEntries([...late].map(([file, [count]]) => [file, count])),
  );
});
