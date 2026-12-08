import type { Change } from "diff";
import { diffArrays } from "diff/lib/diff/array.js";
import { draftEditableContentInputSchema } from "../contracts";

type TextChange = Pick<Change, "value" | "added" | "removed">;

// Target: <=100 ms search on 8 Ki adversarial middles in Chromium at 6x CPU
// slowdown (simulated slow phone). 400 steps measured 77 ms median / 81 ms max;
// 512 reached 129 / 170 ms. Linear input/result work at 2 Mi is separate.
// Remeasure before growing this budget: operations/mail-collaborative-drafts.
const EDIT_STEPS = 400;
const SEARCH_WORK = (EDIT_STEPS * EDIT_STEPS) / 2;
const exhausted = () => new Error("External draft body change exceeded its editing budget");
const high = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const low = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Compile completely before any Yjs mutation; a refusal never replaces a broad span. */
export const compileDraftTextChanges = (before: string, next: string): TextChange[] => {
  draftEditableContentInputSchema.shape.body.parse(before);
  draftEditableContentInputSchema.shape.body.parse(next);
  if (before === next) return [];
  // Trim identical edges before tokenization. A signature appended to a maximum-size
  // body then needs one linear scan, without millions of temporary character tokens.
  let start = 0,
    oldEnd = before.length,
    newEnd = next.length;
  while (start < oldEnd && start < newEnd && before.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start && high(before.charCodeAt(start - 1))) start--;
  while (oldEnd > start && newEnd > start && before.charCodeAt(oldEnd - 1) === next.charCodeAt(newEnd - 1)) {
    oldEnd--;
    newEnd--;
  }
  if (low(before.charCodeAt(oldEnd))) {
    oldEnd++;
    newEnd++;
  }
  const previous = before.slice(start, oldEnd),
    proposed = next.slice(start, newEnd);
  const changes: TextChange[] = [];
  if (start) changes.push({ value: before.slice(0, start), added: false, removed: false });
  if (!previous || !proposed) {
    // A pure insertion/deletion has no diff search, regardless of its size.
    if (previous) changes.push({ value: previous, added: false, removed: true });
    if (proposed) changes.push({ value: proposed, added: true, removed: false });
  } else {
    let work = Math.max(previous.length, proposed.length) + SEARCH_WORK;
    const diff = diffArrays(Array.from(previous), Array.from(proposed), {
      maxEditLength: EDIT_STEPS,
      comparator: (left, right) => {
        if (--work < 0) throw exhausted();
        return left === right;
      },
    });
    if (!diff) throw exhausted();
    changes.push(...diff.map((part) => ({ value: part.value.join(""), added: part.added, removed: part.removed })));
  }
  if (oldEnd < before.length) changes.push({ value: before.slice(oldEnd), added: false, removed: false });
  return changes;
};
