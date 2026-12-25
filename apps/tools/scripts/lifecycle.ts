/**
 * How the development scripts start and end their processes. After `stop`, or an interrupt or termination, no child
 * starts any more, and no line after `await stop()` or `await start()` runs: the promise ends in `process.exit`.
 */
export const lifecycle = (cleanup: () => Promise<void>) => {
  const children = new Set<Bun.Subprocess>();
  let stopping: Promise<never> | undefined;
  const stop = (code = 0): Promise<never> =>
    (stopping ??= (async () => {
      for (const child of children) child.kill("SIGTERM");
      await Promise.all([...children].map((child) => child.exited));
      await cleanup();
      process.exit(code);
    })());
  /** Waits for the exit if stopping has begun. */
  const unlessStopping = async () => {
    if (stopping) await stopping;
  };
  const start = async <Child extends Bun.Subprocess>(spawn: () => Child) => {
    await unlessStopping();
    const child = spawn();
    children.add(child);
    void child.exited.then(() => children.delete(child));
    return child;
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  return { start, stop, unlessStopping, isStopping: () => stopping !== undefined };
};
