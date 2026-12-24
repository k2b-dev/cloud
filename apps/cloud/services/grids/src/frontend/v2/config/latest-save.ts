/**
 * Saves one value at a time and always the newest: a value given while a save runs waits for it, and of several that
 * wait only the newest is saved. So a slow answer to an older save can never land after a newer one.
 */
export function latestSave<T>(save: (value: T) => Promise<void>) {
  let waiting: { value: T } | undefined;
  let running: Promise<void> | undefined;
  const drain = async () => {
    try {
      while (waiting) {
        const { value } = waiting;
        waiting = undefined;
        await save(value);
      }
    } finally {
      running = undefined;
    }
  };
  /** Saves `value` once the save before it is done; resolves when nothing waits any more. */
  return (value: T): Promise<void> => {
    waiting = { value };
    running ??= drain();
    return running;
  };
}
