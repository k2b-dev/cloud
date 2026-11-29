import { expect, test } from "bun:test";
import { foldable, measureBar, neverFolds } from "./fold-measure";
import { prepaintScript } from "./fold-prepaint";

// The fold has one measuring (fold-measure.ts): bar-fold.ts, Tabs and the page's script before its first paint call the
// same functions. The script is their own text, so they must name nothing outside their bodies; and the buttons that
// fold are one list, the one `measureV2Layout` and the "…" read.

test("the buttons that fold are one list, the one the measuring reads", () => {
  // the text of the function, with its quotes as written (a string in double quotes escapes those inside)
  const text = measureBar.toString().replaceAll('\\"', '"');
  expect(text).toContain(foldable);
  expect(text).toContain(neverFolds);
});

test("the page's script is one expression that names nothing but the page", () => {
  const script = prepaintScript();
  // it parses on its own, without imports
  expect(() => new Function(script)).not.toThrow();
  for (const name of ["import", "require(", "__name", "_fold_measure"]) expect(script).not.toContain(name);
  expect(script.startsWith("(function")).toBe(true);
});
