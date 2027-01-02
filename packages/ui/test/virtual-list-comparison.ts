// The nightly scroll comparison without its browser: what it compares with, what it measures, and when it fails.

/**
 * The state that every night is compared with, not the last release: a small slowdown in each release would add up unseen.
 * Whoever changes it does so in a commit of its own and says why in the pull request.
 */
export const reference = "ae804f9f002c6f29e910eaf8b65563f516e2c8e6";

/**
 * A list may take 12 % longer than the reference on the same machine. Compared with itself on GitHub's machines, the
 * reference moved by less than 6 %, and a fault like the one of #6715 costs 25 %. The limit lies between the two.
 */
export const allowedRatio = 1.12;

/** With fewer pairs a single disturbed one could decide. */
export const leastPairs = 5;
export const measuredPairs = 6;
/** How often each side of a pair scrolls the same way, see `fastestPass`. */
export const measuredPasses = 3;

/** The list has 10,000 rows, and a step moves it by five. The full check of the current state goes to every place. */
export const everyPlace = Array.from({ length: 2000 }, (_, place) => place);
/** The comparison goes to 100 places at the top, in the middle and at the end. A cost anywhere else goes unseen. */
const stretch = 100;
export const measuredPlaces = [0, 950, 1900].flatMap((start) => everyPlace.slice(start, start + stretch));

export type Mode = "list" | "table";
export type ComparedList = { mode: Mode; width: number; name: string };
/** Every list that the job checks and compares. One without a result fails the job. */
export const comparedLists: readonly ComparedList[] = [
  { mode: "list", width: 1440, name: "List at 1440 px" },
  { mode: "table", width: 1440, name: "Table at 1440 px" },
  { mode: "list", width: 390, name: "List at 390 px" },
  { mode: "table", width: 390, name: "Table at 390 px" },
];

export type Side = "current" | "reference";
export type Pair = Partial<Record<Side, number>>;
export type Comparison = { passed: boolean; ratios: number[]; median: number; problem?: string };

/**
 * The sides take turns, and the order changes from pass to pass and from pair to pair, so that a machine that gets slower or
 * faster favours neither.
 */
export const sidesOf = (pair: number, pass: number): readonly Side[] =>
  (pair + pass) % 2 ? ["reference", "current"] : ["current", "reference"];

const mean = (times: readonly number[]) => times.reduce((sum, time) => sum + time, 0) / times.length;

/**
 * The shortest time of each step over all passes of one side. A step does the same work in every pass. What the list costs
 * comes back at the same step, and what the machine adds does not. So a cost that falls on other steps each time goes unseen.
 */
export const fastestPass = (passes: readonly (readonly number[])[]) =>
  (passes[0] ?? []).map((_, step) => Math.min(...passes.map((times) => times[step] ?? Number.NaN)));

const kinds = ["all steps", "slowest 5 %", "steps at the top", "steps in the middle", "steps at the end"] as const;
type Kind = (typeof kinds)[number];

/**
 * The numbers of one side, in ms per step, each judged alone. The mean of all steps shows a cost in every step, the mean of
 * the slowest 5 % one that only some steps have, and the mean of each stretch one that only some rows have. WebKit's clock
 * moves in whole milliseconds, too coarse for a single step, and a mean of many steps levels that out.
 */
export const stepTimes = (times: readonly number[]): Record<Kind, number> => ({
  "all steps": mean(times),
  "slowest 5 %": mean(times.toSorted((a, b) => b - a).slice(0, Math.ceil(times.length * 0.05))),
  "steps at the top": mean(times.slice(0, stretch)),
  "steps in the middle": mean(times.slice(stretch, 2 * stretch)),
  "steps at the end": mean(times.slice(2 * stretch)),
});

const proper = (time: number | undefined) => time !== undefined && Number.isFinite(time) && time > 0;

/** Passes when the median of current to reference stays within `allowed`. Whatever is no proper comparison fails. */
export const compare = (pairs: readonly Pair[], allowed = allowedRatio): Comparison => {
  const ratios = pairs.map((pair) => (pair.current ?? Number.NaN) / (pair.reference ?? Number.NaN));
  const sorted = ratios.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = mean(sorted.slice(Math.ceil(middle) - 1, Math.floor(middle) + 1));
  if (pairs.length < leastPairs) return { passed: false, ratios, median, problem: `${pairs.length} of at least ${leastPairs} pairs` };
  if (!pairs.every((pair) => proper(pair.current) && proper(pair.reference)))
    return { passed: false, ratios, median, problem: "a pair without a proper time" };
  return { passed: median <= allowed, ratios, median };
};

/** One built state: the checkout it was built from, its styles and its script. */
export type State = { folder: string; css: string; client: string };
export type Folders = Record<Side, string>;

/**
 * Builds both states, each from its own folder, and refuses anything that would compare a state with itself. `stylesIn` reads
 * the styles of a folder again. The script names the files it was made from, so two folders never give the same one, not even
 * when both hold the same commit.
 */
export const buildStates = async <Built extends State>(
  folders: Folders,
  build: (folder: string) => Promise<Built>,
  stylesIn: (folder: string) => string,
): Promise<Record<Side, Built>> => {
  if (folders.current === folders.reference) throw new Error("Both sides are the same checkout, so nothing would be compared.");
  const states = { current: await build(folders.current), reference: await build(folders.reference) };
  for (const side of ["current", "reference"] as const) {
    const { folder, css } = states[side];
    if (folder !== folders[side]) throw new Error(`The ${side} side was built from ${folder} instead of ${folders[side]}.`);
    if (css !== stylesIn(folders[side])) throw new Error(`The ${side} side has other styles than its folder.`);
  }
  if (states.current.client === states.reference.client) throw new Error("Both sides run the same script, so nothing would be compared.");
  return states;
};

/** The times of one pass, and the checkout whose list it scrolled. */
export type Pass = { folder: string; times: readonly number[] };
export type Measured = Record<Kind, Pair[]>;

/** Measures one list in pairs. A pass over the list of the other side, or one that lacks steps, ends the measurement. */
export const measurePairs = async (folders: Folders, measure: (side: Side) => Promise<Pass>): Promise<Measured> => {
  const measured: Measured = {
    "all steps": [],
    "slowest 5 %": [],
    "steps at the top": [],
    "steps in the middle": [],
    "steps at the end": [],
  };
  for (let pair = 0; pair < measuredPairs; pair++) {
    const passes: Record<Side, (readonly number[])[]> = { current: [], reference: [] };
    for (let pass = 0; pass < measuredPasses; pass++)
      for (const side of sidesOf(pair, pass)) {
        const { folder, times } = await measure(side);
        if (folder !== folders[side]) throw new Error(`The ${side} side scrolled the list of ${folder} instead of ${folders[side]}.`);
        if (times.length !== measuredPlaces.length)
          throw new Error(`The ${side} side took ${times.length} of ${measuredPlaces.length} times.`);
        passes[side].push(times);
      }
    const current = stepTimes(fastestPass(passes.current));
    const before = stepTimes(fastestPass(passes.reference));
    for (const kind of kinds) measured[kind].push({ current: current[kind], reference: before[kind] });
  }
  return measured;
};

const medianTime = (pairs: readonly Pair[], side: Side) => {
  const times = pairs.map((pair) => pair[side] ?? Number.NaN).toSorted((a, b) => a - b);
  return times.length ? `${times[Math.floor(times.length / 2)]!.toFixed(2)} ms` : "–";
};
export const change = (ratio: number) =>
  Number.isFinite(ratio) ? `${ratio < 1 ? "−" : "+"}${Math.abs((ratio - 1) * 100).toFixed(1)} %` : "–";

export type Result = { name: string; measured: Measured };

const judge = ({ name, measured }: Result) =>
  kinds.map((kind) => {
    const pairs = measured[kind];
    const comparison = compare(pairs);
    const { passed, problem, median } = comparison;
    const failure = passed ? undefined : `${name}, ${kind}: ${problem ? `no comparison, ${problem}` : `${change(median)} per step`}`;
    return { name, kind, pairs, failure, ...comparison };
  });

/** What is wrong with one list, by name and by how much. Empty when it passes. */
export const failuresIn = (result: Result) => judge(result).flatMap((row) => row.failure ?? []);

/**
 * The result of the whole job, always about all of `comparedLists`: a list that did not pass its limits, or has no result or
 * two, fails. The Markdown is the summary of the job and starts with what a person reads first, which list got slower and by
 * how much.
 */
export const report = (checked: readonly string[], results: readonly Result[], notes: readonly string[]) => {
  const names = comparedLists.map(({ name }) => name);
  const rows = results.flatMap(judge);
  const failures = [
    ...names.flatMap((name) => (checked.includes(name) ? [] : `${name}: limits not checked, or not kept`)),
    ...names.flatMap((name) => {
      const count = results.filter((result) => result.name === name).length;
      return count === 1 ? [] : `${name}: ${count ? `compared ${count} times` : "not compared"}`;
    }),
    ...results.flatMap(({ name }) => (names.includes(name) ? [] : `${name}: not one of the lists of this job`)),
    ...rows.flatMap((row) => row.failure ?? []),
  ];
  const markdown = [
    failures.length ? `**Failed:** ${failures.join("; ")}` : "Every list keeps its limits, and none is slower than the reference allows.",
    "",
    "| List | Steps | Current | Reference | Change (median) | Range | Pairs | Allowed | Result |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => {
      const range = row.ratios.length ? `${change(Math.min(...row.ratios))} to ${change(Math.max(...row.ratios))}` : "–";
      return `| ${row.name} | ${row.kind} | ${medianTime(row.pairs, "current")} | ${medianTime(row.pairs, "reference")} | ${change(row.median)} | ${range} | ${row.pairs.length} | ${change(allowedRatio)} | ${row.passed ? "passed" : "**failed**"} |`;
    }),
    "",
    ...notes.map((note) => `- ${note}`),
    "",
  ].join("\n");
  return { failures, markdown };
};

const failWith = (failures: readonly string[]) => {
  if (failures.length) throw new Error(failures.join("\n"));
};

/**
 * The whole job as a list of tests. The browser only lends its hands: `check` holds the limits of the current state, and
 * `measure` scrolls one built state once. What is built, which side is measured and which lists there are is decided here.
 */
export const comparisonJob = <Built extends State>(browser: {
  folders: () => Folders;
  build: (folder: string) => Promise<Built>;
  stylesIn: (folder: string) => string;
  check: (list: ComparedList) => Promise<void>;
  measure: (state: Built, list: ComparedList) => Promise<Pass>;
}) => {
  let folders: Folders;
  let states: Record<Side, Built>;
  const checked: string[] = [];
  const results: Result[] = [];
  return {
    prepare: async () => {
      folders = browser.folders();
      states = await buildStates(folders, browser.build, browser.stylesIn);
      return states;
    },
    tests: [
      ...comparedLists.map((list) => ({
        name: `${list.name}: 2,000 real frames keep bounded DOM, scroll work and memory`,
        timeout: 120_000,
        run: async () => {
          await browser.check(list);
          checked.push(list.name);
        },
      })),
      ...comparedLists.map((list) => ({
        name: `${list.name}: a scroll step takes no longer than in the reference`,
        timeout: 600_000,
        run: async () => {
          const result = { name: list.name, measured: await measurePairs(folders, (side) => browser.measure(states[side], list)) };
          results.push(result);
          console.info(`${list.name}, ms per step in each pair`, JSON.stringify(result.measured));
          failWith(failuresIn(result));
        },
      })),
    ],
    /** Hands out the summary and then fails for the job as a whole, also when some of the tests above never ran. */
    finish: (notes: readonly string[], publish: (markdown: string) => void) => {
      const { failures, markdown } = report(checked, results, notes);
      publish(markdown);
      failWith(failures);
    },
  };
};
