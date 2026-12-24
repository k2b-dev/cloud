/** Report a slow teardown before Bun's existing hook deadline, without retrying or extending it. */
export const withTeardownDiagnostics = async (
  step: string,
  cleanup: () => Promise<void>,
  describeActivity: () => Promise<string>,
): Promise<void> => {
  let snapshot: Promise<void> | undefined;
  // Diagnostic threshold only: cleanup continues immediately and keeps its existing deadline.
  const timer = setTimeout(() => {
    console.error(`${step} is still running after 1000 ms`);
    snapshot = Promise.resolve()
      .then(describeActivity)
      .then(
        (activity) => console.error(`${step}:\n${activity}`),
        (error: unknown) => console.error(`${step}: database activity unavailable: ${String(error)}`),
      );
  }, 1_000);
  try {
    await cleanup();
  } catch (error) {
    throw new Error(`${step} failed`, { cause: error });
  } finally {
    clearTimeout(timer);
    await snapshot;
  }
};
