/**
 * Stops a CI job on a machine that is far too slow, before its first test (#6799).
 *
 *   bun scripts/runner-speed.ts
 *
 * It translates a fixed made-up source on every processor at once, five times, and compares the fastest round with the usual
 * time. At three times the usual time or more it ends with exit code 1, and no suite runs. Otherwise it prints one line that
 * begins with `Runner speed:` and ends with exit code 0, also when it could not measure: then the tests decide.
 *
 * The work reads no file of the repository and opens no connection, so neither a slow network nor a bigger repository changes
 * its time. The fastest round counts, so a short stall stops no job.
 */
import { availableParallelism } from "node:os";

/**
 * The median of the fastest round in the jobs `unit`, `webkit`, `integration` and `grids` on GitHub's `ubuntu-24.04`. In the
 * 167 jobs of run 53215080653 it was about 197 ms, and the slowest took 340 ms. A new Bun version or other machines can change
 * it: take the median of the milliseconds that the jobs print, and write it here.
 */
export const usualMs = 200;
const slowFactor = 3;
const rounds = 5;
/** For all rounds together. They take about 1 s on a usual machine, so only one that is 60 times slower is not measured. */
const limitMs = 60_000;

/** What one processor does in a round: start a process, then parse, translate and minify the same 1,500 components. */
const work = () => {
  const source = Array.from(
    { length: 1_500 },
    (_, index) => `export const Part${index} = (props: { rows: { id: number; name: string }[]; open?: boolean }) => {
  const total = props.rows.filter((row) => row.id % ${(index % 7) + 2} === 0).reduce((sum, row) => sum + row.id * ${index}, 0);
  return <section class={props.open ? "open" : "closed"} data-total={total}>{props.rows.map((row) => <p>{row.name + ${index}}</p>)}</section>;
};`,
  ).join("\n");
  const transpiler = new Bun.Transpiler({ loader: "tsx", target: "browser", minifyWhitespace: true });
  for (let pass = 0; pass < 8; pass += 1) transpiler.transformSync(source);
};

/**
 * The time of each round in milliseconds: the mean of its processes, so a program beside them that keeps one processor busy
 * counts for that processor only. Throws when a round fails or the time is up.
 */
export const measure = async (
  command = [process.execPath, "--no-env-file", import.meta.path, "--work"],
  ms = limitMs,
): Promise<number[]> => {
  const began = performance.now();
  const times: number[] = [];
  while (times.length < rounds) {
    const roundBegan = performance.now();
    const left = Math.max(1, Math.ceil(began + ms - roundBegan));
    const processes = Array.from({ length: availableParallelism() }, () =>
      Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: left, killSignal: "SIGKILL" }),
    );
    const ends = processes.map(async (process) => ({ code: await process.exited, ms: performance.now() - roundBegan }));
    const results = await Promise.all(ends);
    const codes = results.map(({ code }) => code);
    if (performance.now() - began >= ms) throw new Error(`round ${times.length + 1} of ${rounds} did not end within ${ms / 1000} s`);
    if (codes.some((code) => code !== 0))
      throw new Error(`round ${times.length + 1} of ${rounds} ended with exit codes ${codes.join(", ")}`);
    times.push(results.reduce((sum, { ms }) => sum + ms, 0) / results.length);
    // TEMPORARY: which part of the calculation follows the speed of the tests best.
    const cpu = processes.map((process) => process.resourceUsage()?.cpuTime);
    const list = (values: (number | bigint | undefined)[]) => values.map((value) => Math.round(Number(value ?? 0))).join("/");
    console.log(
      `Runner speed part: wall ${list(results.map(({ ms }) => ms))} user ${list(cpu.map((time) => Number(time?.user ?? 0) / 1000))} system ${list(cpu.map((time) => Number(time?.system ?? 0) / 1000))}`,
    );
  }
  return times;
};

/** Prints what the job has to know about its machine, and returns the exit code. */
export const check = async (timesOf: () => Promise<number[]> = measure, print: (line: string) => void = console.log): Promise<0 | 1> => {
  let times: number[];
  try {
    times = await timesOf();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    print(`::warning title=Runner speed unknown::Runner speed: not measured, so the tests run. Reason: ${reason}`);
    return 0;
  }
  const fastest = Math.min(...times);
  const factor = fastest / usualMs;
  const all = times.map((time) => Math.round(time)).join(", ");
  print(
    `Runner speed: ${factor.toFixed(2)} times the usual time (fastest round ${Math.round(fastest)} ms, usual ${usualMs} ms, all ${all})`,
  );
  if (factor < slowFactor) return 0;
  print(`::error title=Runner too slow::This runner is ${factor.toFixed(1)} times slower than usual, so no suite runs.`);
  return 1;
};

if (import.meta.main) {
  if (Bun.argv.includes("--help")) {
    console.log(`Usage: bun scripts/runner-speed.ts

Measures this machine with a fixed calculation on every processor. Ends with exit code 1 when it is at least
${slowFactor} times slower than a usual CI runner. Takes about a second, at most ${limitMs / 1000}.`);
  } else if (Bun.argv.includes("--work")) work();
  else process.exitCode = await check();
}
