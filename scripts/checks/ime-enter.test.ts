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

test("the Enter of a nested function belongs to that function", () => {
  expect(
    messages(`<input onKeyDown={(event) => { if (isComposingKey(event)) return; run(() => { if (event.key === "Enter") save(); }); }} />`),
  ).toEqual([]);
});
