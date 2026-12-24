import { diffArrays } from "diff/lib/diff/array.js";

/** Time trimmed middles after code-point allocation; jsdiff's internal array copies are still included. */
const profileSearch = (steps: number) => {
  const searchWork = (steps * steps) / 2;
  const body = "A realistic shared draft line.\n".repeat(70000).slice(0, 2 * 1024 * 1024);
  return [
    { label: "unmatched", before: "a".repeat(8192), next: "b".repeat(8192) },
    { label: "repeated", before: "ab".repeat(4096), next: "ac".repeat(4096) },
    {
      label: "paragraph-200",
      before: "a".repeat(200),
      next: "b".repeat(200),
    },
    {
      label: "scattered-80",
      before: "Item: status x, details unchanged.\n".repeat(80),
      next: "Item: status y, details unchanged.\n".repeat(80),
    },
    { label: "distant-small-2Mi", before: body, next: body.replace("shared", "edited").slice(0, -6) + "ending" },
  ].map(({ label, before, next }) => {
    const oldTokens = Array.from(before),
      newTokens = Array.from(next);
    const samples = Array.from({ length: 6 }, () => {
      let work = Math.max(before.length, next.length) + searchWork;
      const start = performance.now();
      let accepted = false;
      try {
        accepted = Boolean(
          diffArrays(oldTokens, newTokens, {
            maxEditLength: steps,
            comparator: (left, right) => {
              if (--work < 0) throw new Error("comparison budget");
              return left === right;
            },
          }),
        );
      } catch {
        /* Measure bounded refusals as well as successful searches. */
      }
      return { ms: performance.now() - start, accepted };
    }).slice(1);
    return {
      label,
      medianMs: +samples
        .map((sample) => sample.ms)
        .sort((a, b) => a - b)[2]!
        .toFixed(2),
      maxMs: +Math.max(...samples.map((sample) => sample.ms)).toFixed(2),
      accepted: samples.filter((sample) => sample.accepted).length,
    };
  });
};

declare global {
  interface Window {
    mailDiffSearchProfile: typeof profileSearch;
  }
}
window.mailDiffSearchProfile = profileSearch;
