import { test } from "bun:test";

/**
 * Bun fails a test at its time limit but lets it go on. A suite that empties shared tables between tests registers its
 * tests with `test` from here and awaits `ended` in the hook that empties them, so a late end never lands in the next
 * test (#6799).
 */
export const createTestBodies = () => {
  let last: Promise<unknown> = Promise.resolve();
  const body =
    <Args extends unknown[]>(run: (...args: Args) => Promise<void>) =>
    (...args: Args): Promise<void> => {
      const running = run(...args);
      // The test reports its own failure; `ended` only waits.
      last = running.catch(() => {});
      return running;
    };
  return {
    body,
    test: Object.assign((name: string, run: () => Promise<void>) => test(name, body(run)), {
      each:
        <Value>(values: readonly Value[]) =>
        (name: string, run: (value: Value) => Promise<void>) =>
          test.each(values.map((value): [Value] => [value]))(name, body(run)),
    }),
    ended: (): Promise<unknown> => last,
  };
};
