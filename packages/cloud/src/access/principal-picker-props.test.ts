import { expect, test } from "bun:test";
import type { PrincipalPickerV2Props } from "./PrincipalPickerV2";

const picks = { label: "People", value: [], onChange: () => {} };

// The type check reads this file: each `@ts-expect-error` fails it once the line below it is allowed.
test("the words of a picker's one line go with oneLine, and oneLine never with single", () => {
  const allowed: PrincipalPickerV2Props[] = [
    picks,
    { ...picks, single: true },
    { ...picks, oneLine: true, placeholder: "Choose people", noResults: "Nobody found" },
  ];
  const refused: PrincipalPickerV2Props[] = [
    // @ts-expect-error One line needs the words of the empty field.
    { ...picks, oneLine: true },
    // @ts-expect-error The add button has no empty field.
    { ...picks, placeholder: "Choose people" },
    // @ts-expect-error The search behind the add button has its own words.
    { ...picks, noResults: "Nobody found" },
    // @ts-expect-error One line holds several.
    { ...picks, single: true, oneLine: true, placeholder: "Choose people" },
  ];
  expect([allowed.length, refused.length]).toEqual([3, 4]);
});
