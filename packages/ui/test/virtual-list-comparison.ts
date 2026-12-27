// The rules of the nightly scroll comparison: what it compares with, what it measures, and when it fails. No browser here.

/**
 * The state that every night is compared with, not the last release: a small slowdown in each release would add up unseen.
 * Whoever changes it does so in a commit of its own and says why in the pull request.
 */
export const reference = "ae804f9f002c6f29e910eaf8b65563f516e2c8e6";

/**
 * A list may take 12 % longer than the reference on the same machine. Compared with itself on GitHub's machines, the
 * reference moved by 5 % at the most, and a fault like the one of #6715 costs 25 %. The limit lies in the middle.
 */
export const allowedRatio = 1.12;

/** With fewer pairs a single disturbed one could decide. */
export const leastPairs = 5;
export const measuredPairs = 8;
export const measuredSteps = 600;

export type Side = "current" | "reference";
export type Pair = Partial<Record<Side, number>>;
export type Comparison = { passed: boolean; ratios: number[]; median: number; problem?: string };

/** Each side goes first in every other pair, so that a machine that gets slower or faster favours neither. */
export const sidesOf = (pair: number): readonly Side[] => (pair % 2 ? ["reference", "current"] : ["current", "reference"]);

const mean = (times: readonly number[]) => times.reduce((sum, time) => sum + time, 0) / times.length;

/**
 * The two numbers of one measurement, in ms per step: the mean of all steps notices a cost in every step, the mean of the
 * slowest 5 % one that falls on the slow steps. WebKit's clock moves in whole milliseconds, too coarse to compare single
 * steps; the mean of many levels that out.
 */
export const stepTimes = (times: readonly number[]) => ({
  all: mean(times),
  slowest: mean(times.toSorted((a, b) => b - a).slice(0, Math.ceil(times.length * 0.05))),
});

const proper = (time: number | undefined) => time !== undefined && Number.isFinite(time) && time > 0;

/** Passes when the median of current to reference stays within the allowed ratio. Whatever is no proper comparison fails. */
export const compare = (pairs: readonly Pair[]): Comparison => {
  const ratios = pairs.map((pair) => (pair.current ?? Number.NaN) / (pair.reference ?? Number.NaN));
  const sorted = ratios.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = mean(sorted.slice(Math.ceil(middle) - 1, Math.floor(middle) + 1));
  if (pairs.length < leastPairs) return { passed: false, ratios, median, problem: `${pairs.length} of at least ${leastPairs} pairs` };
  if (!pairs.every((pair) => proper(pair.current) && proper(pair.reference)))
    return { passed: false, ratios, median, problem: "a pair without a proper time" };
  return { passed: median <= allowedRatio, ratios, median };
};

const medianTime = (pairs: readonly Pair[], side: Side) => {
  const times = pairs.map((pair) => pair[side] ?? Number.NaN).toSorted((a, b) => a - b);
  return times.length ? `${times[Math.floor(times.length / 2)]!.toFixed(2)} ms` : "–";
};
const change = (ratio: number) => (Number.isFinite(ratio) ? `${ratio < 1 ? "−" : "+"}${Math.abs((ratio - 1) * 100).toFixed(1)} %` : "–");

export type Result = { list: string; steps: string; pairs: readonly Pair[] };

/** What a person reads first: which list got slower and by how much, then the numbers. Markdown for the summary of the job. */
export const report = (results: readonly Result[], notes: readonly string[]) => {
  const rows = results.map((result) => ({ ...result, ...compare(result.pairs) }));
  const failed = rows.filter((row) => !row.passed);
  const failures = failed.map(
    (row) => `${row.list}, ${row.steps}: ${row.problem ? `no comparison, ${row.problem}` : `${change(row.median)} per step`}`,
  );
  const markdown = [
    failures.length
      ? `**Slower than the reference, or not compared:** ${failures.join("; ")}`
      : "No list is slower than the reference allows.",
    "",
    `| List | Steps | Current | Reference | Change (median) | Range | Pairs | Allowed | Result |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => {
      const range = row.ratios.length ? `${change(Math.min(...row.ratios))} to ${change(Math.max(...row.ratios))}` : "–";
      return `| ${row.list} | ${row.steps} | ${medianTime(row.pairs, "current")} | ${medianTime(row.pairs, "reference")} | ${change(row.median)} | ${range} | ${row.pairs.length} | ${change(allowedRatio)} | ${row.passed ? "passed" : "**failed**"} |`;
    }),
    "",
    ...notes.map((note) => `- ${note}`),
    "",
  ].join("\n");
  return { failures, markdown };
};
