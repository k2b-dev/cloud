/**
 * What a test started and has to undo, such as processes, servers, and folders. Register `run` with `afterEach`.
 *
 * `run` takes the steps registered so far before it waits for the first one. A run that outlives its hook, because
 * a process is slow to end, therefore never reaches what the next test registers meanwhile (#6885).
 */
export const createCleanups = () => {
  const steps: (() => unknown)[] = [];
  return {
    defer: (step: () => unknown): void => {
      steps.push(step);
    },
    /** Undoes the steps in reverse order. */
    run: async (): Promise<void> => {
      for (const step of steps.splice(0).reverse()) await step();
    },
  };
};
