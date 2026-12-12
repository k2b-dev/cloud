import { expect, test } from "bun:test";
import { checkSource } from "./ime-enter";

const messages = (source: string) => checkSource("app.tsx", source).map((finding) => [finding.line, finding.message.slice(0, 40)]);

test("an Enter handler on a text field without isComposingKey is reported", () => {
  expect(messages(`<input onKeyDown={(event) => {\n if (event.key === "Enter") save(); }} />`)).toEqual([
    [1, "An Enter handler on a text field must ig"],
  ]);
  expect(messages(`const keys = (event) => { if (event.key !== "Enter") return; save(); };\n<Input onKeyDown={keys} />`)).toHaveLength(1);
  expect(messages(`<textarea on:keydown={(event) => (event.metaKey && event.key === "Enter" ? send() : undefined)} />`)).toHaveLength(1);
  // a function of the file the handler calls
  const palette = `const onKey = (event) => { if (event.key === "Enter") run(); };\n<input onKeyDown={(event) => { onKey(event); scroll(); }} />`;
  expect(messages(palette)).toHaveLength(1);
  expect(messages(palette.replace('if (event.key === "Enter")', 'if (event.key === "Enter" && !isComposingKey(event))'))).toEqual([]);
});

test("a guarded handler, a handler without Enter and a field that takes no text pass", () => {
  expect(messages(`<input onKeyDown={(event) => { if (event.key === "Enter" && !isComposingKey(event)) save(); }} />`)).toEqual([]);
  expect(
    messages(
      `function keys(event) { if (isComposingKey(event)) return; if (event.key === "Enter") save(); }\n<TextInput onKeyDown={keys} />`,
    ),
  ).toEqual([]);
  expect(messages(`<input onKeyDown={(event) => { if (event.key === "Escape") clear(); }} />`)).toEqual([]);
  expect(messages(`<input type="checkbox" onKeyDown={(event) => { if (event.key === "Enter") toggle(); }} />`)).toEqual([]);
  // a button or a row never sees a composition
  expect(messages(`<button onKeyDown={(event) => { if (event.key === "Enter") open(); }} />`)).toEqual([]);
});

test("isComposing alone in an Enter handler is reported once, because it misses Safari's keyCode 229", () => {
  expect(messages(`const keys = (event) => { if (event.key === "Enter" && !event.isComposing) save(); };`)).toEqual([
    [1, "An Enter handler reads event.isComposing"],
  ]);
  expect(messages(`<input onKeyDown={(event) => {\n if (event.key === "Enter" && !event.isComposing) save(); }} />`)).toEqual([
    [2, "An Enter handler reads event.isComposing"],
  ]);
  // an Escape or shortcut handler may keep it
  expect(messages(`const keys = (event) => { if (event.key !== "Escape" || event.isComposing) return; close(); };`)).toEqual([]);
});

test("a handler's name means the function of its own scope, also where two components use the same name", () => {
  const open = `function Search() {\n  const keys = (event) => { if (event.key === "Enter") run(); };\n  return <input onKeyDown={keys} />;\n}`;
  const safe = `function Rename() {\n  const keys = (event) => { if (isComposingKey(event)) return; if (event.key === "Enter") save(); };\n  return <input onKeyDown={keys} />;\n}`;
  // the unguarded one first, then the guarded one, and the other way round: only the unguarded one is reported
  expect(messages(`${open}\n${safe}`)).toEqual([[3, "An Enter handler on a text field must ig"]]);
  expect(messages(`${safe}\n${open}`)).toEqual([[7, "An Enter handler on a text field must ig"]]);
  // the same for a function the handler calls
  const calls = (guard: string) =>
    `function A() {\n  const onKey = (event) => { ${guard}if (event.key === "Enter") run(); };\n  return <input onKeyDown={(event) => onKey(event)} />;\n}`;
  expect(messages(`${calls("")}\n${calls("if (isComposingKey(event)) return; ")}`)).toEqual([
    [3, "An Enter handler on a text field must ig"],
  ]);
  expect(messages(`${calls("if (isComposingKey(event)) return; ")}\n${calls("")}`)).toEqual([
    [7, "An Enter handler on a text field must ig"],
  ]);
  // a parameter of that name is no function of the file
  expect(
    messages(`const keys = (event) => { if (event.key === "Enter") run(); };\nconst Field = (keys) => <input onKeyDown={keys} />;`),
  ).toEqual([]);
});

test('only a comparison of a key counts as Enter, not the word "Enter" elsewhere', () => {
  // a key in a switch, in a list of keys, and a key taken from the event
  expect(messages(`<input onKeyDown={(event) => { switch (event.key) { case "Enter": save(); } }} />`)).toHaveLength(1);
  expect(messages(`<input onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) save(); }} />`)).toHaveLength(1);
  expect(messages(`<input onKeyDown={({ key }) => { if (key === "Enter") save(); }} />`)).toHaveLength(1);
  // a key under another name: destructured, or kept in a variable; and the Enter of the number pad
  expect(messages(`<input onKeyDown={({ key: pressed }) => { if (pressed === "Enter") save(); }} />`)).toHaveLength(1);
  expect(
    messages(`<input onKeyDown={(event) => { const { code: pressed } = event; if (pressed === "NumpadEnter") save(); }} />`),
  ).toHaveLength(1);
  expect(messages(`<input onKeyDown={(event) => { const pressed = event.key; if (pressed !== "Enter") return; save(); }} />`)).toHaveLength(
    1,
  );
  expect(messages(`<input onKeyDown={(event) => { if (event.code === "NumpadEnter") save(); }} />`)).toHaveLength(1);
  expect(messages(`const keys = ({ key: pressed }) => { if (pressed === "Enter" && !event.isComposing) save(); };`)).toEqual([
    [1, "An Enter handler reads event.isComposing"],
  ]);
  // a name that holds no key, such as a mode, compares none
  expect(messages(`<input onKeyDown={(event) => { const mode = props.mode; if (mode === "Enter") save(); }} />`)).toEqual([]);
  // a hint that names the key, and a handler of typed text that names it, compare no key
  expect(messages(`<input onKeyDown={(event) => { setHint("Enter"); save(); }} />`)).toEqual([]);
  expect(messages(`const typed = (event) => { if (event.isComposing) return; setHint("Enter"); };`)).toEqual([]);
  expect(messages(`<input onKeyDown={(event) => { if (event.key === "Escape") setHint("Enter"); }} />`)).toEqual([]);
});

test("the Enter of a nested function belongs to that function", () => {
  expect(
    messages(`<input onKeyDown={(event) => { if (isComposingKey(event)) return; run(() => { if (event.key === "Enter") save(); }); }} />`),
  ).toEqual([]);
});
