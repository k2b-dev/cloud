/** How long a read waits for an answer. */
const LIMIT = 5000;

type Sent = {
  /** Resolves with the answer, or when a read has waited long enough for it. */
  readonly wait: Promise<unknown>;
  /** A read went on without the answer, so it may have shown the change already. */
  isLate: boolean;
};

/**
 * Keeps what the calendar reads apart from what this person sends for a series. The server can show a change before its
 * answer is there, and only the answer says what became of the change. So a read that ran at the same time is not shown:
 * it waits for the answer and runs again.
 */
export const createAnswers = () => {
  const open = new Set<Sent>();
  let sent = 0;
  return {
    /** Runs a change of a series until its answer is there and noted. */
    send: async <T>(change: (isLate: () => boolean) => Promise<T>): Promise<T> => {
      const { promise: wait, resolve } = Promise.withResolvers<void>();
      const entry: Sent = { wait, isLate: false };
      const timer = setTimeout(resolve, LIMIT);
      open.add(entry);
      sent++;
      try {
        return await change(() => entry.isLate);
      } finally {
        clearTimeout(timer);
        open.delete(entry);
        resolve();
      }
    },
    /** Runs a read, and again when a change was sent meanwhile. */
    read: async <T>(load: () => Promise<T>): Promise<T> => {
      while (true) {
        const waiting = [...open].filter(({ isLate }) => !isLate);
        if (waiting.length > 0) {
          await Promise.all(waiting.map(({ wait }) => wait));
          for (const entry of waiting) if (open.has(entry)) entry.isLate = true;
          // Another change can have been sent meanwhile.
          continue;
        }
        const before = sent;
        const read = await load();
        if (before === sent) return read;
      }
    },
  };
};
export type Answers = ReturnType<typeof createAnswers>;
